import type { Firestore } from "firebase-admin/firestore";

import { EMAIL_DECISIONS_COLLECTION, EMAIL_TRIAGE_COLLECTION } from "./collections";
import type { EmailAction, EmailTriageResult, ExtractedDetails } from "./types";

/**
 * Booking from a conversation (owner switch "Sophie books requests from conversations").
 *
 * A customer rarely puts everything in one email: "Do you install intercoms?", then "Yes please, can someone
 * come and look?", then "I'm at 12 Smith St, 0412 345 678". Sophie gathers the details from every email the
 * customer sent in the thread (newest wins), and:
 *  - while something is missing, replies asking for exactly that;
 *  - once she has a name, a phone number, the work and where it is, saves the customer, adds a PENDING site
 *    inspection or job request (the owner still confirms the visit), replies with the free times, and tells
 *    the owner.
 * Only for a sender she can trust (a known customer, or mail that passed the provider's authentication), never
 * for a flagged email, a quote-only request or an automated sender. Every detail still goes through the same
 * checks as the owner's card when the action runs (rule-details.ts).
 */

export type DetailNeed = "name" | "phone" | "work" | "site";

const NEED_LABELS: Record<DetailNeed, string> = {
  name: "your name",
  phone: "the best phone number to reach you",
  work: "what work you need done",
  site: "the address where the work is",
};

/** "your name, the best phone number to reach you and the address where the work is". */
export function needsSentence(needs: readonly DetailNeed[]): string {
  const labels = needs.map((need) => NEED_LABELS[need]);
  return labels.length <= 1 ? (labels[0] ?? "") : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

const text = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

/** The customer's details across the conversation: later emails win, and nothing is invented. Pure. */
export function mergeDetails(oldestFirst: readonly (ExtractedDetails | null | undefined)[]): ExtractedDetails {
  const merged: ExtractedDetails = {};
  for (const extracted of oldestFirst) {
    if (!extracted) continue;
    for (const key of ["customerName", "phone", "address", "suburb", "service"] as const) {
      const value = text(extracted[key]);
      // The name they were first registered under stays: a later email never renames them (the rest: later emails win).
      if (value && !(key === "customerName" && merged.customerName)) merged[key] = value;
    }
    if (Array.isArray(extracted.preferredTimes) && extracted.preferredTimes.length > 0) merged.preferredTimes = extracted.preferredTimes;
  }
  return merged;
}

/** What's still missing before a request can be added. The name may come from the sender or the customer record. */
export function missingDetails(details: ExtractedDetails, knownName: string | null): DetailNeed[] {
  const needs: DetailNeed[] = [];
  if (!text(details.customerName) && !text(knownName)) needs.push("name");
  if (text(details.phone).replace(/\D/g, "").length < 8) needs.push("phone");
  if (!text(details.service)) needs.push("work");
  if (!text(details.address) && !text(details.suburb)) needs.push("site");
  return needs;
}

/**
 * Who a thread belongs to. A thread can have several people in it (a tenant and a landlord, a partner, a forward):
 * Sophie only ever uses what THIS customer wrote, through the same mailbox, in the same business. A row without a
 * stored sender (written before this check existed) is never trusted as theirs.
 */
export type ThreadOwner = { businessId: string; threadId: string; connectionId: string; senderKey: string };

const sameCustomer = (data: Record<string, unknown>, owner: ThreadOwner) =>
  data.businessId === owner.businessId && data.connectionId === owner.connectionId && data.senderKey === owner.senderKey;

/** Earlier emails in the same thread FROM THIS CUSTOMER, with what was read from each, oldest first (this one last). */
export async function threadDetails(db: Firestore, input: ThreadOwner & { current: EmailTriageResult }): Promise<ExtractedDetails> {
  const snap = input.threadId
    ? await db.collection(EMAIL_TRIAGE_COLLECTION).where("businessId", "==", input.businessId).where("threadId", "==", input.threadId).limit(20).get()
    : null;
  const earlier = (snap?.docs ?? [])
    .map((doc) => doc.data())
    .filter((data) => sameCustomer(data, input) && data.result)
    .sort((a, b) => (a.updatedAt?.toMillis?.() ?? 0) - (b.updatedAt?.toMillis?.() ?? 0))
    // `threadName` is the name Sophie used for them at that email (the sender's own when the email gave none).
    .map((data) => {
      const extracted = ((data.result as EmailTriageResult).extracted ?? {}) as ExtractedDetails;
      return typeof data.threadName === "string" && data.threadName ? { ...extracted, customerName: data.threadName } : extracted;
    });
  return mergeDetails([...earlier, input.current.extracted]);
}

/**
 * True when someone other than this customer has also written in the thread (or an earlier email's sender is
 * unknown). Whose job it is then isn't clear, so Sophie doesn't add a request herself: the owner decides.
 */
export async function threadHasOtherSenders(db: Firestore, input: ThreadOwner): Promise<boolean> {
  if (!input.threadId) return false;
  const snap = await db.collection(EMAIL_TRIAGE_COLLECTION).where("businessId", "==", input.businessId).where("threadId", "==", input.threadId).limit(20).get();
  return snap.docs.some((doc) => {
    const data = doc.data();
    if (data.businessId !== input.businessId || data.connectionId !== input.connectionId) return false;
    // A placeholder row for the email being sorted right now has no result yet and is this customer's own.
    return data.senderKey !== input.senderKey && (data.senderKey !== undefined || data.result);
  });
}

/** The newest pending request Sophie added from THIS CUSTOMER's emails in this thread, with its times. Null when none. */
export type PendingRequest = {
  id: string;
  /** The request's own times, in its own order (the owner may have changed it). */
  slots: { date: string; timeRange: string }[];
  /** The times Sophie's newest reply to this customer offered, in the order they read them, and when it was sent. Null when none was kept. */
  offered: { slots: { date: string; timeRange: string }[]; sentAt: number } | null;
};

export async function threadPendingRequest(db: Firestore, input: ThreadOwner): Promise<PendingRequest | null> {
  if (!input.threadId) return null;
  const rows = await db.collection(EMAIL_TRIAGE_COLLECTION).where("businessId", "==", input.businessId).where("threadId", "==", input.threadId).limit(10).get();
  const own = rows.docs.filter((doc) => sameCustomer(doc.data(), input));
  const ids = own.map((doc) => doc.id);
  if (ids.length === 0) return null;
  const offers = own
    .map((doc) => doc.data().offeredSlots as { slots?: unknown; sentAt?: unknown } | undefined)
    .filter((offer): offer is { slots: unknown[]; sentAt: number } => !!offer && Array.isArray(offer.slots) && typeof offer.sentAt === "number")
    .sort((a, b) => b.sentAt - a.sentAt);
  const newestOffer = offers[0]
    ? {
      slots: offers[0].slots.filter((slot): slot is { date: string; timeRange: string } => {
        const value = slot as { date?: unknown; timeRange?: unknown };
        return typeof value?.date === "string" && typeof value.timeRange === "string";
      }),
      sentAt: offers[0].sentAt,
    }
    : null;
  const snap = await db.collection("requests").where("businessId", "==", input.businessId).where("sophieEmailTriageId", "in", ids).limit(10).get();
  const pending = snap.docs
    .map((doc) => ({ id: doc.id, data: doc.data() }))
    .filter((item) => item.data.status === "pending" && Array.isArray(item.data.preferredSlots))
    .sort((a, b) => String(b.data.createdAt ?? "").localeCompare(String(a.data.createdAt ?? "")));
  const newest = pending[0];
  if (!newest) return null;
  const slots = (newest.data.preferredSlots as { date?: unknown; timeRange?: unknown }[])
    .filter((slot): slot is { date: string; timeRange: string } => typeof slot.date === "string" && typeof slot.timeRange === "string");
  return { id: newest.id, slots, offered: newestOffer && newestOffer.slots.length > 0 ? newestOffer : null };
}

export type OpenQuestion = { kind: "inspection_request" | "job_request"; needs: DetailNeed[] };

/**
 * What Sophie is still waiting for from THIS CUSTOMER in this thread: the missing details her newest request
 * conversation asked for. A reply that only gives them ("I'm in Ryde, 0400 000 000") is sorted as an ordinary
 * question, so this is how it is recognised as the next turn. Null when nothing is outstanding.
 */
export async function threadOpenQuestion(db: Firestore, input: ThreadOwner): Promise<OpenQuestion | null> {
  if (!input.threadId) return null;
  const rows = await db.collection(EMAIL_TRIAGE_COLLECTION).where("businessId", "==", input.businessId).where("threadId", "==", input.threadId).limit(20).get();
  const decisions = await Promise.all(rows.docs
    .filter((doc) => sameCustomer(doc.data(), input))
    .map((doc) => db.collection(EMAIL_DECISIONS_COLLECTION).doc(doc.id).get()));
  const newest = decisions
    .map((snap) => snap.data())
    .filter((data) => data?.businessId === input.businessId && data.via === "conversation"
      && (data.confirmedKind === "inspection_request" || data.confirmedKind === "job_request"))
    .sort((a, b) => (b!.decidedAt?.toMillis?.() ?? 0) - (a!.decidedAt?.toMillis?.() ?? 0))[0];
  const needs = Array.isArray(newest?.missingDetails) ? (newest.missingDetails as DetailNeed[]) : [];
  return newest && needs.length > 0 ? { kind: newest.confirmedKind as OpenQuestion["kind"], needs } : null;
}

/** "When are you free?" with no knowledge answer: Sophie lists the calendar's free times herself. Nothing is booked. */
export const AVAILABILITY_ACTIONS: EmailAction[] = [
  { kind: "reply", template: "availability_answer" },
  { kind: "notify_owner", urgency: "routine" },
];

/** The actions for the customer picking an offered time. */
export const TIME_CHOICE_ACTIONS: EmailAction[] = [
  { kind: "note_preferred_time" },
  { kind: "reply", template: "time_noted" },
  { kind: "notify_owner", urgency: "today" },
];

/** The actions for one turn of the conversation. */
export function conversationActions(kind: "inspection_request" | "job_request", needs: readonly DetailNeed[], knownCustomer: boolean): EmailAction[] {
  if (needs.length > 0) return [{ kind: "reply", template: "details_needed" }];
  return [
    ...(knownCustomer ? [] : [{ kind: "save_customer" } as EmailAction]),
    { kind: kind === "job_request" ? "create_job_request" : "create_inspection" },
    { kind: "reply", template: "request_received" },
    { kind: "notify_owner", urgency: "today" },
  ];
}
