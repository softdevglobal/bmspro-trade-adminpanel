import { Timestamp } from "firebase-admin/firestore";

import { AgentHoldError } from "@/lib/ai/agent/types";

import { autoReplyDailyCap, checkReplyGate, replyLimitsDisabled, THREAD_WINDOW_MS } from "../reply-gate";
import { isOptedOut, localDate, readReplyThread, recordReplySent, repliesToday, threadChangedSince } from "../replies";
import { senderKey } from "../senders";
import { emailAutoReplyEnabled, emailOfferTimesInReply, EMAIL_SETTINGS_COLLECTION, mapEmailSettings, safetyReplyApproved } from "../settings";
import { suggestFreeSessions, type FreeSession } from "../free-sessions";
import { mapStyle } from "../style";
import { guardRequest, longDate } from "../request-guard";
import { serviceAreaFrom } from "../service-area";
import { effectiveIdentity, mapIdentity } from "../appearance";
import { hoursAnswer, type HoursAsk } from "../hours";
import { replyByLabel, replyByTime } from "../complaints/cases";
import { statusFact } from "../status";
import { theOpenBooking } from "./reschedule";
import { complaintVisitCheck } from "./complaint";
import { upcomingVisitSentence } from "../complaints/visit-check";
import { loadApprovedTemplate, parseCustomTemplateRef } from "../reply-learning";
import { composable, isCustomTemplate, renderReply, replySubject, templateTitle, type CustomTemplateRef, type ReplyFacts, type TemplateId } from "../templates";
import { composeKey, composeReply, type ConversationTurn } from "../compose";
import { latestText } from "../latest-text";
import { needsSentence, threadDetails, type DetailNeed } from "../conversation";
import type { EmailTriageResult, ExtractedDetails } from "../types";
import { timeChoiceOf } from "./time-choice";
// customers.ts imports this file too: only used inside functions, so the cycle is safe.
import { emailRequestId } from "./customers";
import { EMAIL_TRIAGE_COLLECTION } from "../collections";
import { EMAIL_MESSAGES_COLLECTION } from "@/lib/email-integration/config";
import type { ConfirmedDetails } from "../details";
import type { ActionContext, ActionHandler, ActionOutcome } from "./context";

/**
 * The reply action (docs/sophie-email-learning-and-auto-reply.md step 8): a built-in template,
 * filled from records, through the reply gate (§8.2), into the outbox as Sophie's own automatic
 * mail. An email can't be unsent, so there's no Undo.
 */

const VERIFIED = new Set(["verified_sender", "verified_thread"]);
const toMillis = (value: unknown) => (value instanceof Timestamp ? value.toMillis() : null);

/**
 * The work a quote request names ("26 downlights installation"), as the sender wrote it, for the quote reply
 * only. Plain words only: anything with a link, an address, an email or odd characters is left out, and the
 * reply then just says "about a quote".
 */
/** The name this customer was registered under in the conversation (triage.ts): used from the first reply on, never changed. */
function collectedName(decision: unknown): string | null {
  const name = ((decision as { collected?: { customerName?: unknown } } | null | undefined)?.collected?.customerName);
  return typeof name === "string" && name.trim() ? name.trim() : null;
}

export function quotedWork(triage: { result?: unknown }): string | null {
  const service = (triage.result as { extracted?: { service?: unknown } } | null | undefined)?.extracted?.service;
  if (typeof service !== "string") return null;
  const text = service.replace(/\s+/g, " ").trim();
  if (!/^[\p{L}\p{N} ,.&'’()/-]{3,80}$/u.test(text) || /https?|www\.|@/i.test(text)) return null;
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/**
 * The work site the customer wrote, for the quote reply only. The classifier never takes it from a signature,
 * letterhead or office address. Plain words only, or nothing.
 */
export function quotedSite(triage: { result?: unknown }): string | null {
  const extracted = (triage.result as { extracted?: { address?: unknown; suburb?: unknown } } | null | undefined)?.extracted;
  const part = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
  const address = part(extracted?.address);
  const suburb = part(extracted?.suburb);
  if (!address) return null;
  const site = suburb && !address.toLowerCase().includes(suburb.toLowerCase()) ? `${address}, ${suburb}` : address;
  if (!/^[\p{L}\p{N} ,.'’/-]{5,100}$/u.test(site) || /https?|www\.|@|\b(office|po box|p\.o\.)/i.test(site)) return null;
  return site;
}

/** The facts and the rendered reply for one email, as the card preview and the action see them. */
export async function prepareReply(context: Pick<ActionContext, "deps" | "businessId" | "triage" | "message" | "decision"> & { triageId?: string }, requested: TemplateId | CustomTemplateRef, details?: ConfirmedDetails | null, now = Date.now()) {
  const { deps, businessId, triage, message } = context;
  const connectionId = String(message?.connectionId ?? triage.connectionId ?? "");
  const threadId = String(message?.threadId ?? triage.threadId ?? "");
  const [profile, thread, settings] = await Promise.all([
    deps.businessProfile(businessId),
    connectionId && threadId ? readReplyThread(deps.db, businessId, connectionId, threadId) : Promise.resolve(null),
    deps.db.collection(EMAIL_SETTINGS_COLLECTION).doc(businessId).get(),
  ]);
  const confirmed = details ?? (context.decision?.details as ConfirmedDetails | null | undefined) ?? null;
  // How the business appears: the owner's own trading name, sender name and phone first, then the business profile.
  // A profile phone that can't be a local number is left out, and the connected account's own name is never shown.
  const timeZone = await deps.timeZone(businessId);
  const look = effectiveIdentity(profile, mapIdentity(settings.data()), timeZone);
  // A date that has already passed, or a place the business never goes to, is answered as that: no times are offered.
  let template = requested;
  let pastDate: string | null = null;
  let areaPlace: string | null = null;
  let unclear: { written: string; readings: string } | null = null;
  if (requested === "request_received" || requested === "quote_request_received" || requested === "details_needed" || requested === "date_needed" || requested === "date_unclear" || requested === "out_of_area") {
    const extracted = ((context.decision?.collected ?? (triage.result as { extracted?: unknown } | null | undefined)?.extracted) ?? {}) as { preferredTimes?: string[]; suburb?: string; address?: string };
    const guard = guardRequest({
      // A quote isn't a visit, and a missing detail is asked for first: only a request or a date reply looks at the date.
      preferredTimes: requested === "request_received" || requested === "date_needed" || requested === "date_unclear" ? extracted.preferredTimes : undefined,
      suburb: confirmed?.address?.suburb || extracted.suburb,
      address: extracted.address,
      area: serviceAreaFrom(await deps.serviceAreas?.(businessId)),
      sentAt: toMillis(message?.sentAt) ?? now,
      now,
      timeZone,
    });
    if (!guard.ok && guard.reason === "past_date") { template = "date_needed"; pastDate = longDate(guard.asked); }
    if (!guard.ok && guard.reason === "out_of_area") { template = "out_of_area"; areaPlace = guard.place; }
    if (!guard.ok && guard.reason === "date_unclear") { template = "date_unclear"; unclear = { written: guard.written, readings: guard.readings }; }
  }
  // A complaint about a visit that, on record, hasn't happened yet: ask which visit they mean instead of "passed on".
  let upcomingVisits: string[] | null = null;
  const complaintResult = (triage.result ?? null) as EmailTriageResult | null;
  if (template === "complaint_received" || (template === "grounded_answer" && complaintResult?.kind === "complaint")) {
    const check = await complaintVisitCheck(context, now);
    if (check.outcome === "which_visit") {
      template = "complaint_which_visit";
      upcomingVisits = check.upcoming.map(upcomingVisitSentence);
    }
  }
  const known = await customerDetails(context, connectionId, threadId);
  // The times this reply offers, in the order the customer will read them (kept with the sent reply, below).
  const asksForDates = (triage.result as { asksAvailability?: unknown } | null | undefined)?.asksAvailability === true;
  const offeredNow = template === "request_received" || template === "times_updated" || template === "availability_answer" || (template === "grounded_answer" && asksForDates)
    ? await offeredSessions(context, template === "request_received" ? confirmed : null, now)
    : null;
  // "What times do you have?" with nothing free to show (or the calendar look-up is off): the ordinary "tell us more" reply.
  if (template === "availability_answer" && !offeredNow) template = "enquiry_received";
  const extra = { senderName: look.senderName, offered: offeredNow ? { slots: offeredNow.map(({ date, timeRange }) => ({ date, timeRange })), timeZone } : null };
  const facts: ReplyFacts = {
    pastDate,
    upcomingVisits,
    questionPassedOn: template === "quote_request_received" && followUpAssigned(context)
      && (((triage.result as { questions?: unknown } | null | undefined)?.questions as string[] | undefined) ?? []).length > 0,
    areaPlace,
    unclearDate: unclear?.written ?? null,
    unclearReadings: unclear?.readings ?? null,
    businessName: look.businessName,
    agentName: profile.agentName,
    businessPhone: look.businessPhone,
    ownerFirstName: profile.ownerFirstName,
    // A name from a record or the owner's confirmation only: never a guess from the email.
    firstName: confirmed?.fullName ?? collectedName(context.decision) ?? (VERIFIED.has(String(triage.identity)) && typeof triage.customerName === "string" ? triage.customerName : null),
    // What this customer already told us, in this thread and no one else's: never asked for again.
    serviceName: template === "quote_request_received" || template === "date_needed" || template === "date_unclear" ? quotedWork({ result: { extracted: known } }) : null,
    siteAddress: template === "quote_request_received" ? quotedSite({ result: { extracted: known } }) : null,
    chosenTime: template === "time_noted" ? timeChoiceOf(triage)?.label ?? null : null,
    missingDetails: template === "details_needed" && Array.isArray(context.decision?.missingDetails)
      ? needsSentence(context.decision.missingDetails as DetailNeed[]) || null
      : null,
    suburb: confirmed?.address?.suburb || (template === "enquiry_received" ? plainPlace(known.suburb) : null),
    originalSubject: String(message?.subject ?? triage.subject ?? ""),
    firstInThread: (thread?.replyCount ?? 0) === 0,
    hours: template === "hours_answer" ? await hoursFacts(context, now) : null,
    visitLine: template === "hours_answer" ? await upcomingVisitLine(context, now) : null,
    status: template === "status_answer" ? await statusFacts(context) : null,
    responseBy: template === "complaint_received" ? await complaintResponseBy(context, now) : null,
    // "Can we move our visit?": the one open booking they mean, from their own records.
    bookingCode: template === "reschedule_received" ? await openBookingCode(context) : null,
    // The owner's approved wording, read now: a template they removed since is never sent.
    customBody: isCustomTemplate(template) ? (await loadApprovedTemplate(deps.db, businessId, parseCustomTemplateRef(template) ?? ""))?.body ?? null : null,
    offerTimes: template === "complaint_return_visit_offer" ? ((context.decision?.offerTimes as string[] | undefined) ?? null) : null,
    // The checked draft saved at sorting time (grounded-draft.ts). The email body itself is never kept.
    groundedBody: template === "grounded_answer" ? groundedText(triage.groundedDraft) : null,
    freeTimes: offeredNow ? offeredNow.map((slot) => slot.label) : null,
    // The owner's own safety wording, only once approved as written (settings.ts safetyReplyApproved).
    safetyBody: template === "safety_holding" ? approvedSafetyBody(settings.data()) : null,
  };
  const variant = parseInt(String(context.triage.messageId ?? "").replace(/[^0-9a-f]/gi, "").slice(-6) || "0", 16) || 0;
  const style = mapStyle(settings.data()?.style);
  const rendered = renderReply(template, facts, style, variant);
  if (!rendered.ok || !composable(template) || !deps.compose) return { rendered, template, thread, connectionId, threadId, ...extra };

  // AI-written (compose.ts): this business's knowledge and the conversation, from the approved message. Any
  // failure keeps the template's own words. The draft is kept on the email's row under a key of the approved
  // message and conversation, so the owner's preview and the send are the same words.
  const composed = await composedBody(context, {
    businessName: facts.businessName ?? "",
    intent: templateTitle(template),
    approved: rendered.approved,
    subject: facts.originalSubject,
    ...(await conversationTurns(context, connectionId, threadId)),
    // Every question they asked is answered from a source or said to need checking; a follow-up is promised only
    // when the actions really tell the owner (compose.ts).
    questions: ((triage.result as { questions?: unknown } | null | undefined)?.questions as string[] | undefined) ?? [],
    followUp: followUpAssigned(context),
    noVisit: template === "quote_request_received",
  }).catch((error) => { console.error("[ai/email] compose failed", (error as Error)?.name); return null; });
  return { rendered: composed ? renderReply(template, facts, style, variant, composed) : rendered, template, thread, connectionId, threadId, ...extra };
}

/** A suburb written plainly, or null. */
const plainPlace = (value: unknown) => (typeof value === "string" && /^[\p{L} '’.-]{2,40}$/u.test(value.trim()) ? value.trim() : null);

/** What this customer (this sender, this mailbox) has said across the thread, newest winning. Never another person's words. */
async function customerDetails(context: Pick<ActionContext, "deps" | "businessId" | "triage">, connectionId: string, threadId: string): Promise<ExtractedDetails> {
  const result = (context.triage.result ?? null) as EmailTriageResult | null;
  if (!result) return {};
  const senderKey = typeof context.triage.senderKey === "string" ? context.triage.senderKey : "";
  if (!senderKey || !connectionId || !threadId) return result.extracted ?? {};
  return threadDetails(context.deps.db, { businessId: context.businessId, threadId, connectionId, senderKey, current: result }).catch(() => result.extracted ?? {});
}

/** Whether a person is really told about this email: the owner is notified by the decision, or by what the card suggests. */
function followUpAssigned(context: Pick<ActionContext, "triage" | "decision">): boolean {
  const actions = (context.decision?.actions ?? context.triage.kindActions ?? []) as { kind?: unknown }[];
  return Array.isArray(actions) && actions.some((action) => action?.kind === "notify_owner");
}

/** The last few messages of the thread, oldest first, as snippets: never the full bodies. */
/**
 * The thread so far, oldest first. `conversation` is the stored previews: stable, so it keys the saved draft.
 * `readConversation` reads the same messages' full words from the mailbox, only when a draft has to be written.
 */
async function conversationTurns(context: Pick<ActionContext, "deps" | "businessId" | "triage" | "message">, connectionId: string, threadId: string): Promise<{ conversation: ConversationTurn[]; readConversation: () => Promise<ConversationTurn[]> }> {
  const latest = (data: { subject?: unknown; snippet?: unknown } | null | undefined): string => String(data?.snippet ?? "").trim();
  const sender = String(context.message?.fromAddress ?? "").trim().toLowerCase();
  if (!connectionId || !threadId) {
    const only = latest(context.message);
    const conversation: ConversationTurn[] = only ? [{ from: "customer", text: only }] : [];
    return { conversation, readConversation: async () => conversation };
  }
  const snap = await context.deps.db.collection(EMAIL_MESSAGES_COLLECTION)
    .where("businessId", "==", context.businessId)
    .where("threadId", "==", threadId)
    .limit(20)
    .get();
  const messages = snap.docs
    .map((doc) => doc.data())
    // Only this customer's own messages and ours: never another person's words in the same thread.
    .filter((data) => data.connectionId === connectionId && (data.folder === "inbox" || data.folder === "sent" || data.folder === "archive")
      && (data.folder === "sent" || !sender || String(data.fromAddress ?? "").trim().toLowerCase() === sender))
    .sort((a, b) => (toMillis(a.sentAt) ?? 0) - (toMillis(b.sentAt) ?? 0))
    .slice(-6);
  const turn = (data: (typeof messages)[number], text: string): ConversationTurn => ({ from: data.folder === "sent" ? "business" : "customer", text });
  return {
    conversation: messages.map((data) => turn(data, latest(data))).filter((item) => item.text),
    readConversation: async () => {
      // Something we sent to someone else (a forward in the same thread) is never read in full.
      const ids = messages.map((data) => {
        const elsewhere = data.folder === "sent" && !!sender && !String(data.to ?? "").toLowerCase().includes(sender);
        return elsewhere ? "" : String(data.providerMessageId ?? "");
      });
      const texts = await ownWords(context, connectionId, ids.filter(Boolean));
      return messages.map((data, index) => turn(data, texts.get(ids[index]) || latest(data))).filter((item) => item.text);
    },
  };
}

/** What each writer said, without the earlier emails quoted underneath, by provider message id. Empty when unreadable. */
async function ownWords(context: Pick<ActionContext, "deps" | "businessId">, connectionId: string, ids: string[]): Promise<Map<string, string>> {
  if (!context.deps.messageTexts || ids.length === 0) return new Map();
  const texts = await context.deps.messageTexts(context.businessId, connectionId, ids).catch((error) => {
    console.error("[ai/email] thread not read", (error as Error)?.name);
    return [] as (string | null)[];
  });
  return new Map(ids.map((id, index): [string, string] => [id, latestText(texts[index] ?? "")]));
}

async function composedBody(
  context: Pick<ActionContext, "deps" | "businessId"> & { triageId?: string },
  { readConversation, ...input }: Omit<Parameters<typeof composeReply>[1], "businessId"> & { readConversation: () => Promise<ConversationTurn[]> },
): Promise<string | null> {
  const { deps, businessId, triageId } = context;
  if (!deps.compose) return null;
  const key = composeKey(input);
  const ref = triageId ? deps.db.collection(EMAIL_TRIAGE_COLLECTION).doc(triageId) : null;
  const cached = ref ? ((await ref.get()).data()?.composedReplies as Record<string, { ok?: boolean; text?: string }> | undefined)?.[key] : undefined;
  if (cached) return cached.ok && typeof cached.text === "string" ? cached.text : null;
  const result = await composeReply(deps.compose, { ...input, conversation: await readConversation(), businessId });
  if (ref) {
    await ref.set({ composedReplies: { [key]: result.ok ? { ok: true, text: result.text, sources: result.sources, at: Timestamp.now() } : { ok: false, reason: result.reason, at: Timestamp.now() } } }, { merge: true });
  }
  return result.ok ? result.text : null;
}

/**
 * The (up to three) sessions the "request received" reply offers, in the order the customer sees them.
 * Shared with the request Sophie adds, so the request lists exactly the days the customer was offered.
 */
export async function offeredSessions(context: Pick<ActionContext, "deps" | "businessId">, confirmed: Pick<ConfirmedDetails, "preferredSlots"> | null, now: number): Promise<FreeSession[] | null> {
  const { deps, businessId } = context;
  if (!emailOfferTimesInReply(deps.env ?? process.env) || !deps.sessionDays) return null;
  // Look wider than three, so a time the owner picked later in the fortnight is still found (and only if it is still free).
  const free = await suggestFreeSessions({ timeZone: deps.timeZone, businessHours: deps.businessHours, sessionDays: deps.sessionDays }, businessId, now, 28);
  const chosen = confirmed?.preferredSlots?.[0];
  const picked = chosen?.date ? free.find((slot) => slot.date === chosen.date && slot.timeRange === chosen.timeRange) : undefined;
  const ordered = picked ? [picked, ...free.filter((slot) => slot !== picked)] : free;
  const top = ordered.slice(0, 3);
  return top.length > 0 ? top : null;
}

/** The draft text from the triage row, only when it was written and passed every check. */
function groundedText(draft: unknown): string | null {
  const value = draft as { status?: unknown; text?: unknown } | null | undefined;
  return value?.status === "ready" && typeof value.text === "string" && value.text.trim() ? value.text : null;
}

/**
 * One line about the customer's own visit in the next 7 days, for an hours reply (§8.6). Only for a
 * verified customer writing alone, from the one scheduled booking; never an amount.
 */
async function upcomingVisitLine(context: Pick<ActionContext, "deps" | "businessId" | "triage" | "message">, now: number): Promise<string | null> {
  const timeZone = await context.deps.timeZone(context.businessId);
  const fact = await statusFacts({ ...context, triage: { ...context.triage, result: { customerIntent: "booking_status" } } });
  if (!fact?.date) return null;
  const today = localDate(now, timeZone);
  const limit = new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 24 * 60 * 60_000).toISOString().slice(0, 10);
  return fact.date >= today && fact.date <= limit ? fact.sentence : null;
}

/** When the owner will have replied by: the same time the case shows, worked out from the owner's answer. */
async function complaintResponseBy(context: Pick<ActionContext, "deps" | "businessId" | "decision">, now: number) {
  const timeZone = await context.deps.timeZone(context.businessId);
  const decided = context.decision?.decidedAt;
  const from = decided instanceof Timestamp ? decided.toMillis() : now;
  return replyByLabel(replyByTime(from, timeZone), timeZone);
}

/**
 * The one record that answers "where's my booking?" (§9.1). Only for a verified customer, writing
 * alone to the business (nobody else on the email), from the address on record.
 */
async function statusFacts(context: Pick<ActionContext, "deps" | "businessId" | "triage" | "message">) {
  const { deps, businessId, triage, message } = context;
  if (!VERIFIED.has(String(triage.identity)) || triage.hasOtherRecipients !== false) return null;
  const email = typeof message?.fromAddress === "string" ? message.fromAddress.trim().toLowerCase() : "";
  const intent = (triage.result as { customerIntent?: unknown } | null)?.customerIntent;
  if (!email) return null;
  const records = await deps.customerRecords(businessId, email);
  return records ? statusFact(intent, records, await deps.timeZone(businessId), Date.now()) : null;
}

/** The code of the customer's one open booking, for the reschedule acknowledgement; null when unclear. */
async function openBookingCode(context: Pick<ActionContext, "deps" | "businessId" | "triage" | "message">) {
  const found = await theOpenBooking(context);
  return found.ok ? found.job.code : null;
}

/** The answer to "are you open?", from the hours, open days and closed dates. Null when unclear (§8.6). */
async function hoursFacts(context: Pick<ActionContext, "deps" | "businessId" | "triage" | "message">, now: number) {
  const sentAt = toMillis(context.message?.sentAt) ?? toMillis(context.triage.createdAt);
  if (sentAt === null) return null;
  const timeZone = await context.deps.timeZone(context.businessId);
  const from = localDate(Math.min(sentAt, now), timeZone);
  const to = localDate(Math.max(sentAt, now) + 21 * 24 * 60 * 60_000, timeZone);
  const setup = await context.deps.businessHours(context.businessId, from, to);
  const result = hoursAnswer({
    ask: (context.triage.hoursAsk ?? null) as HoursAsk | null,
    sentAt,
    now,
    timeZone,
    setup: { ...setup, closedDates: new Set(setup.closedDates) },
  });
  return result.ok ? result.answer : null;
}

export const reply: ActionHandler = {
  async run(context) {
    if (context.action.kind !== "reply") throw new Error("Wrong action.");
    // "We'll be in touch to confirm a time" is wrong once Sophie booked the visit: the platform's own booking
    // confirmation already went to the customer, with the time and the technician.
    if (context.action.template === "request_received" && await bookedFromThisEmail(context)) {
      return { status: "skipped", summary: "No separate reply: the visit is booked, and the customer got the booking confirmation email." };
    }
    // "We've noted your time" is only true once the request has it: never when noting it didn't work.
    if (context.action.template === "time_noted") {
      const noted = (context.decision?.results as Record<string, { status?: string }> | undefined)?.note_preferred_time;
      if (noted?.status !== "done") return { status: "skipped", summary: "No reply: their choice wasn't noted on the request." };
    }
    return sendTemplateReply(context, context.action.template);
  },
};

/** The owner's safety reply, when they approved those exact words; otherwise null and nothing is sent. */
function approvedSafetyBody(data: Record<string, unknown> | undefined): string | null {
  const settings = mapEmailSettings(data);
  return safetyReplyApproved(settings) ? settings.safetyReplyBody : null;
}

/** Whether the request this email added was confirmed by Sophie under the owner's booking permission. */
async function bookedFromThisEmail(context: ActionContext): Promise<boolean> {
  const requests = context.deps.db.collection("requests");
  const snaps = await Promise.all((["inspection_request", "job_request"] as const).map((kind) => requests.doc(emailRequestId(context.triageId, kind)).get()));
  return snaps.some((snap) => {
    const data = snap.data();
    return data?.businessId === context.businessId && data.status === "scheduled" && data.aiBookingConfirmedBy === "sophie";
  });
}

const THANK_YOU_TEMPLATES: ReadonlySet<string> = new Set(["friendly_thanks", "compliment_thanks", "season_greeting"]);

/** Renders one template from records, checks the gate, and queues it. Shared with the safety reply. */
export async function sendTemplateReply(context: Omit<ActionContext, "action">, template: TemplateId | CustomTemplateRef): Promise<ActionOutcome> {
  const { deps, businessId, message, triage, now } = context;
  if (!message) return { status: "skipped", summary: "The email is no longer in the mailbox." };

  // An AI-written answer goes out on the owner's tap, or by itself only under the owner's own switch for
  // it (decision via "grounded", §8.4). A learned rule never sends one.
  if (template === "grounded_answer" && context.authority === "rule" && context.decision?.via !== "grounded" && context.decision?.via !== "acknowledge") {
    return { status: "manual", summary: "I didn't reply: an answer written from your knowledge is only sent when you tap Send on its card." };
  }
  const prepared = await prepareReply(context, template, undefined, now);
  const { thread, connectionId, threadId, senderName, offered } = prepared;
  // The wording actually used: a complaint can turn into "which visit do you mean?" (prepareReply).
  const sentTemplate = prepared.template;
  // The owner's own wording, when they edited this reply on the card before tapping "Do this" (edited-reply.ts). It is
  // only ever the owner's own answer: never a rule's or Sophie's, and it still goes through every check below.
  const edited = context.authority === "owner" ? (context.decision?.editedReply as { template?: unknown; body?: unknown } | undefined) : undefined;
  const ownWords = edited && edited.template === String(template) && typeof edited.body === "string" && edited.body.trim() ? edited.body : null;
  const rendered = ownWords !== null
    ? { ok: true as const, subject: prepared.rendered.ok ? prepared.rendered.subject : replySubject(String(message.subject ?? triage.subject ?? "")), body: ownWords, templateVersion: 0, approved: ownWords }
    : prepared.rendered;
  // A thank-you gets one acknowledgement. Once Sophie has replied in this conversation, "thanks heaps" on its own is
  // not answered again (a thank-you with a new question or request is a different kind of email and is answered).
  if (THANK_YOU_TEMPLATES.has(String(template)) && (thread?.replyCount ?? 0) > 0) {
    return { status: "skipped", summary: "No reply: they're only saying thanks, and I've already replied in this conversation." };
  }
  if (!rendered.ok) {
    return {
      status: "needs_details",
      summary: rendered.missing.includes("groundedBody")
        ? "I didn't reply: I have no checked answer from your knowledge for this email. Reply yourself."
        : rendered.missing.includes("customBody")
        ? "I didn't reply: that saved reply was removed or isn't approved any more. Reply yourself."
        : rendered.missing.includes("bookingCode")
        ? "I didn't reply: I couldn't tell which booking they mean, or they aren't a verified customer on their own. Reply yourself."
        : rendered.missing.includes("hours")
        ? "I didn't reply: set your open days and hours under Settings, or the day they asked about wasn't clear. Reply yourself."
        : rendered.missing.includes("status")
          ? "I didn't reply: I couldn't match one booking, request or quote to answer from, or they aren't a verified customer on their own. Reply yourself."
          : "I didn't reply: add your business name and phone under Settings, then reply yourself or answer again.",
    };
  }
  // A template must answer every question in the email; a rule never sends half an answer (§8.6).
  if (template === "hours_answer" && context.authority === "rule" && triage.hoursAsksMore === true) {
    return { status: "manual", summary: "I didn't reply: they asked more than the opening hours. Reply yourself." };
  }
  const address = typeof message.fromAddress === "string" ? message.fromAddress.trim().toLowerCase() : "";
  const timeZone = await deps.timeZone(businessId);
  const today = localDate(now, timeZone);
  const [mailbox, optedOut, changed, sentToday] = await Promise.all([
    deps.replyMailbox(businessId, connectionId),
    isOptedOut(deps.db, address ? senderKey(businessId, address) : null),
    threadChangedSince(deps.db, {
      businessId, connectionId, threadId, messageId: String(triage.messageId ?? ""),
      sentAt: toMillis(message.sentAt), ownMessageIds: thread?.sentMessageIds ?? [],
    }),
    repliesToday(deps.db, businessId, today),
  ]);
  const gate = checkReplyGate({
    now,
    authority: context.authority,
    autoReplyAllowed: emailAutoReplyEnabled(deps.env ?? process.env),
    neverReply: triage.neverReply === true,
    privateSender: triage.precheck === "private",
    optedOut,
    personRequested: thread?.personRequested === true,
    replyTo: address || null,
    threadChanged: changed,
    mailboxReady: mailbox !== null,
    lastSophieReplyAt: thread?.lastReplyAt ?? null,
    threadRepliesToday: (thread?.recentReplyAts ?? []).filter((at) => now - at < THREAD_WINDOW_MS).length,
    repliesToday: sentToday,
    dailyCap: autoReplyDailyCap(deps.env ?? process.env),
    limitsDisabled: replyLimitsDisabled(deps.env ?? process.env),
    timeZone,
    text: rendered.body,
  });
  if (gate.outcome === "skip") return { status: "skipped", summary: `I didn't reply: ${gate.reason}` };
  if (gate.outcome === "ask") return { status: "manual", summary: `I didn't reply: ${gate.reason} Reply yourself from the Emails page.` };
  if (gate.outcome === "hold") throw new AgentHoldError(gate.until, gate.reason);

  const sent = await mailbox!.send({
    // One of each template per email: the safety reply and a later answer don't collide.
    idempotencyKey: `sophie-reply-${context.triageId}-${template}`.slice(0, 100),
    to: address,
    subject: rendered.subject,
    bodyText: rendered.body,
    fromName: senderName,
    replyTo: {
      providerMessageId: String(message.providerMessageId ?? ""),
      threadId,
      messageIdHeader: String(message.messageIdHeader ?? ""),
      references: String(message.references ?? ""),
    },
    actorUid: context.actorUid,
  });
  // The same key with other words: a retry after this reply was already queued.
  const alreadyQueued = !sent.ok && sent.code === "idempotency_conflict";
  if (!sent.ok && !alreadyQueued) {
    if (sent.code === "needs_reconnect") return { status: "manual", summary: "I didn't reply: reconnect your mailbox, then reply yourself." };
    throw new Error("reply_not_queued");
  }
  if (sent.ok) {
    await recordReplySent(deps.db, { businessId, connectionId, threadId, messageIdHeader: sent.messageIdHeader, localDate: today }, now);
  }
  // The exact times offered, in order, with the time zone: a later "the second one" means this list, not whatever
  // order the request has now (conversation.ts threadPendingRequest, time-choice.ts).
  if (offered && context.triageId) {
    await deps.db.collection(EMAIL_TRIAGE_COLLECTION).doc(context.triageId)
      .set({ offeredSlots: { slots: offered.slots, timeZone: offered.timeZone, sentAt: now, template: String(template) } }, { merge: true });
  }
  return { status: "done", summary: `Replied with “${templateTitle(sentTemplate)}” to ${address}.` };
}
