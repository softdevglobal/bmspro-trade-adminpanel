import type { Firestore } from "firebase-admin/firestore";

import { EMAIL_TRIAGE_COLLECTION } from "./collections";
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
      if (value) merged[key] = value;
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

/** Earlier emails in the same thread, with what was read from each, oldest first (this one last). */
export async function threadDetails(db: Firestore, input: { businessId: string; threadId: string; current: EmailTriageResult }): Promise<ExtractedDetails> {
  const snap = input.threadId
    ? await db.collection(EMAIL_TRIAGE_COLLECTION).where("businessId", "==", input.businessId).where("threadId", "==", input.threadId).limit(20).get()
    : null;
  const earlier = (snap?.docs ?? [])
    .map((doc) => doc.data())
    .filter((data) => data.businessId === input.businessId && data.result)
    .sort((a, b) => (a.updatedAt?.toMillis?.() ?? 0) - (b.updatedAt?.toMillis?.() ?? 0))
    .map((data) => (data.result as EmailTriageResult).extracted);
  return mergeDetails([...earlier, input.current.extracted]);
}

/** The newest pending request Sophie added from an email in this thread, with its times. Null when none. */
export async function threadPendingRequest(db: Firestore, input: { businessId: string; threadId: string }): Promise<{ id: string; slots: { date: string; timeRange: string }[] } | null> {
  if (!input.threadId) return null;
  const rows = await db.collection(EMAIL_TRIAGE_COLLECTION).where("businessId", "==", input.businessId).where("threadId", "==", input.threadId).limit(10).get();
  const ids = rows.docs.map((doc) => doc.id);
  if (ids.length === 0) return null;
  const snap = await db.collection("requests").where("businessId", "==", input.businessId).where("sophieEmailTriageId", "in", ids).limit(10).get();
  const pending = snap.docs
    .map((doc) => ({ id: doc.id, data: doc.data() }))
    .filter((item) => item.data.status === "pending" && Array.isArray(item.data.preferredSlots))
    .sort((a, b) => String(b.data.createdAt ?? "").localeCompare(String(a.data.createdAt ?? "")));
  const newest = pending[0];
  if (!newest) return null;
  const slots = (newest.data.preferredSlots as { date?: unknown; timeRange?: unknown }[])
    .filter((slot): slot is { date: string; timeRange: string } => typeof slot.date === "string" && typeof slot.timeRange === "string");
  return { id: newest.id, slots };
}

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
