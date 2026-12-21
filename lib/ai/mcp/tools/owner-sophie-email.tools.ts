import "server-only";

import { z } from "zod";

import { undoDecisionAction } from "@/lib/ai/email/actions";
import type { ActionDeps } from "@/lib/ai/email/actions/context";
import { listRecentDecisions } from "@/lib/ai/email/activity";
import {
  complaintButtonAllowed, complaintButtonRefusal, COMPLAINT_STAGES, VOICE_COMPLAINT_EMAILS, voiceComplaintEmailKey,
} from "@/lib/ai/email/complaints/buttons";
import {
  COMPLAINT_CASES_COLLECTION, complaintTypeLabel, isClosed, listClosedCases, mapCase, moveCase, type ComplaintCase,
} from "@/lib/ai/email/complaints/cases";
import { sendFollowUp } from "@/lib/ai/email/complaints/follow-up";
import { bookReturnVisit, linkReturnVisit, offerReturnVisit, previewReturnVisit } from "@/lib/ai/email/complaints/return-visit";
import { expireQuestionAfterClose, questionForCase } from "@/lib/ai/email/complaints/staff-questions";
import { answerSpotCheck } from "@/lib/ai/email/rules";
import { emailComplaintsEnabled } from "@/lib/ai/email/settings";
import { EMAIL_SUMMARIES_COLLECTION } from "@/lib/ai/email/summary";
import { EMAIL_AUTOMATION_CONTENT_NOTE } from "@/lib/ai/owner-call/owner-email-questions";
import type { VoiceResult } from "@/lib/ai/owner-call/owner-team";
import { PLATFORM_TIME_ZONE } from "@/lib/platform/timezone";
import type { Firestore } from "firebase-admin/firestore";

import type { ActionOwner } from "./owner-actions.tools";

/**
 * Owner voice tools for complaints, Done recently and undo (docs/owner-voice-sophie-email.md). They
 * call the same functions the app's routes call, as the owner. Results hold no email addresses or
 * phone numbers, and anything that emails a customer, books a visit or closes a case is only prepared
 * here: confirm_owner_change applies it after the owner's yes.
 */

export type SophieDeps = {
  db: Firestore;
  /** The services email actions use; loaded only when needed (tests give a fake). */
  actions: () => Promise<ActionDeps>;
  /** True while the owner is under the hourly voice limit for complaint emails. */
  allowEmail: (uid: string) => Promise<boolean>;
};

export async function sophieDeps(db?: Firestore): Promise<SophieDeps> {
  const database = db ?? (await import("@/lib/firebase/admin")).adminDb;
  return {
    db: database,
    actions: async () => (await import("@/lib/ai/agent/handlers")).emailActionDeps(database),
    allowEmail: async (uid) => (await import("@/lib/security/rate-limit"))
      .consumeRateLimits([{ key: voiceComplaintEmailKey(uid), ...VOICE_COMPLAINT_EMAILS }]),
  };
}

type Prepared<T> = { ok: true; payload: T; summary: string } | { ok: false; result: VoiceResult };
const refuse = (status: string, message: string): { ok: false; result: VoiceResult } => ({ ok: false, result: { status, message } });
const NOTE = { note: EMAIL_AUTOMATION_CONTENT_NOTE };
const NOT_ON: VoiceResult = { status: "UNAVAILABLE", message: "Complaint handling isn't switched on." };
const ID = z.string().regex(/^[0-9a-f]{40}$/);

/** Case text comes partly from customers' emails: addresses and phone numbers are never spoken. */
export const withoutContacts = (value: string) => value
  .replace(/[^\s<>()"']+@[^\s<>()"']+\.[a-z]{2,}/gi, "(email address)")
  .replace(/(?:\+61|\b0)[\d ()-]{7,}\d/g, "(phone number)");

const when = (at: number, timeZone: string) =>
  new Intl.DateTimeFormat("en-AU", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(at));
const zone = (owner: ActionOwner) => owner.timezone || PLATFORM_TIME_ZONE;

async function loadCase(db: Firestore, businessId: string, caseId: string): Promise<ComplaintCase | null> {
  const data = (await db.collection(COMPLAINT_CASES_COLLECTION).doc(caseId).get()).data();
  return data && data.businessId === businessId ? mapCase(caseId, data) : null;
}

/** "the Late arrival complaint from Sam Carter, received Wed 2 Dec, 4:46 pm". */
const caseName = (item: ComplaintCase, timeZone: string) =>
  `the ${complaintTypeLabel(item.type)} complaint from ${item.customerName ?? "an unverified sender"}, received ${when(item.createdAt, timeZone)}`;

const stage = (item: ComplaintCase) => COMPLAINT_STAGES[item.status] ?? "open";

// ---- Reads -----------------------------------------------------------------------------------

const complaintArgs = z.object({
  caseId: ID.optional(), closed: z.boolean().optional(), offset: z.number().int().min(0).max(1000).optional(),
  returnVisit: z.boolean().optional(), ourWork: z.boolean().optional(),
});

export async function getEmailComplaint(owner: ActionOwner, args: unknown, deps: SophieDeps): Promise<VoiceResult> {
  if (!emailComplaintsEnabled()) return NOT_ON;
  const parsed = complaintArgs.safeParse(args ?? {});
  if (!parsed.success) return { status: "REJECTED", message: "Use a caseId from get_open_complaints, or closed true for finished ones." };
  const { caseId, closed, returnVisit } = parsed.data;
  const timeZone = zone(owner);

  if (!caseId) {
    if (!closed) return { status: "REJECTED", message: "Use get_open_complaints for the open ones, then give a caseId. closed true lists finished ones." };
    const offset = parsed.data.offset ?? 0;
    const cases = await listClosedCases(deps.db, owner.businessId);
    return {
      status: "OK", total: cases.length, nextOffset: offset + 5 < cases.length ? offset + 5 : null,
      cases: cases.slice(offset, offset + 5).map((item) => ({
        id: item.id, customer: item.customerName ?? "an unverified sender", kind: complaintTypeLabel(item.type), outcome: stage(item),
        received: when(item.createdAt, timeZone), closed: item.closedAt ? when(item.closedAt, timeZone) : null,
        summary: withoutContacts(item.summary).slice(0, 160),
      })),
      ...NOTE, message: cases.length === 0 ? "No complaints are finished yet." : "Read the newest few briefly.",
    };
  }

  const item = await loadCase(deps.db, owner.businessId, caseId);
  if (!item) return { status: "NOT_FOUND", message: "That case wasn't found. Ask for the list again." };

  if (returnVisit) {
    if (isClosed(item.status)) return { status: "REJECTED", message: "This case is closed." };
    const actions = await deps.actions();
    const preview = await previewReturnVisit(actions, { businessId: owner.businessId, caseId, ownerConfirmsOurWork: parsed.data.ourWork === true });
    if (!preview) return { status: "NOT_FOUND", message: "That case wasn't found." };
    const jobs = item.customerEmail ? await actions.complaintJobs(owner.businessId, item.customerEmail) : [];
    return {
      status: "OK",
      rule: preview.policyText, ruleApproved: preview.policyApproved, noCharge: preview.noCharge, applies: preview.applies,
      freeTimes: preview.slots.map((slot) => ({ date: slot.date, startTime: slot.startTime, label: slot.label })),
      whyNoTimes: preview.noSlotsReason,
      compensationGuide: preview.compensation.map((entry) => ({ item: entry.label, verdict: entry.verdict, youCould: entry.proposal, why: entry.why })),
      timesOffered: item.remedy?.offeredSlots?.map((slot) => ({ date: slot.date, startTime: slot.startTime, label: slot.label })) ?? [],
      jobsToLink: jobs.filter((job) => job.id !== item.jobId && job.status !== "cancelled" && job.status !== "completed")
        .slice(0, 10).map((job) => ({ jobId: job.id, code: job.code, date: job.date, service: job.serviceName })),
      message: "Read the free times. Only the owner can say it is their work to put right. Changing an invoice or paying money is never done by voice.",
    };
  }

  const question = await questionForCase(deps.db, owner.businessId, caseId).catch(() => null);
  return {
    status: "OK",
    case: {
      id: item.id, customer: item.customerName ?? "an unverified sender", kind: complaintTypeLabel(item.type), stage: stage(item),
      received: when(item.createdAt, timeZone), replyBy: isClosed(item.status) || !item.replyBy ? null : when(item.replyBy, timeZone),
      summary: withoutContacts(item.summary), jobNote: item.jobNote ? withoutContacts(item.jobNote) : null,
      facts: item.facts.map((fact) => `${fact.label}: ${withoutContacts(fact.value)}`),
      technician: question ? {
        name: question.staffName, status: question.status,
        answer: question.answer ? withoutContacts(`${question.answer.choice} ${question.answer.note ?? ""}`.trim()) : null,
      } : null,
      history: item.timeline.slice(-8).map((event) => `${when(event.at, timeZone)}: ${withoutContacts(event.event)}`),
    },
    ...NOTE,
    message: "Tell the owner briefly. Never admit fault or offer money.",
  };
}

export async function getEmailActivity(owner: ActionOwner, args: unknown, deps: SophieDeps): Promise<VoiceResult> {
  const parsed = z.object({ limit: z.number().int().min(1).max(10).optional() }).safeParse(args ?? {});
  if (!parsed.success) return { status: "REJECTED", message: "Use a limit of 1 to 10." };
  const [decisions, summaries] = await Promise.all([
    listRecentDecisions(deps.db, owner.businessId, parsed.data.limit ?? 5),
    deps.db.collection(EMAIL_SUMMARIES_COLLECTION).where("businessId", "==", owner.businessId).orderBy("createdAt", "desc").limit(1).get(),
  ]);
  const spotChecks = (summaries.docs[0]?.data()?.summary?.spotChecks ?? []) as { triageId: string; line: string }[];
  return {
    status: "OK",
    doneRecently: decisions.map((decision) => ({
      triageId: decision.triageId, kind: decision.kindLabel, from: decision.sender.includes("@") ? "an unknown sender" : decision.sender,
      subject: withoutContacts(decision.subject).slice(0, 80), byYourRule: decision.byRule,
      actions: decision.actions.map((action) => ({ action: action.kind, what: withoutContacts(action.summary), canUndo: action.canUndo })),
    })),
    checkOneOfMine: spotChecks.map((entry) => ({ triageId: entry.triageId, line: withoutContacts(entry.line) })),
    ...NOTE,
    message: decisions.length === 0 ? "Sophie hasn't done anything recently." : "Read the newest few. Undo one with prepare_email_undo.",
  };
}

// ---- Changes made straight away: they send nothing ------------------------------------------

const quickArgs = z.discriminatedUnion("action", [
  z.object({ action: z.literal("acknowledge"), caseId: ID }),
  z.object({ action: z.literal("spot_check"), triageId: ID, verdict: z.enum(["right", "wrong"]) }),
]);

export async function emailQuickAction(owner: ActionOwner, args: unknown, deps: SophieDeps): Promise<VoiceResult> {
  const parsed = quickArgs.safeParse(args);
  if (!parsed.success) return { status: "REJECTED", message: "acknowledge needs a caseId; spot_check needs a triageId and a verdict of right or wrong." };
  if (parsed.data.action === "spot_check") {
    const result = await answerSpotCheck(deps.db, { businessId: owner.businessId, triageId: parsed.data.triageId, verdict: parsed.data.verdict });
    return result.ok
      ? { status: "DONE", message: result.demoted ? "Saved. Sophie will ask about emails like that again." : "Saved." }
      : { status: "REJECTED", message: result.error };
  }
  if (!emailComplaintsEnabled()) return NOT_ON;
  const item = await loadCase(deps.db, owner.businessId, parsed.data.caseId);
  if (!item) return { status: "NOT_FOUND", message: "That case wasn't found." };
  if (!complaintButtonAllowed(item.status, "acknowledge")) return { status: "REJECTED", message: "Only an overdue case needs that." };
  const moved = await moveCase(deps.db, { businessId: owner.businessId, caseId: item.id, to: "waiting_owner", event: "The owner saw the overdue case.", by: owner.uid });
  return moved.ok ? { status: "DONE", message: "Marked as seen." } : { status: "REJECTED", message: moved.error };
}

// ---- Prepared changes: applied by confirm_owner_change --------------------------------------

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const TIME = z.string().regex(/^\d{2}:\d{2}$/);
const prepareArgs = z.object({
  caseId: ID,
  action: z.enum(["resolve", "close", "reopen", "follow_up", "offer", "book", "link"]),
  note: z.string().max(500).optional(),
  times: z.array(z.object({ date: DATE, startTime: TIME })).min(1).max(2).optional(),
  date: DATE.optional(),
  startTime: TIME.optional(),
  jobId: z.string().min(1).max(100).optional(),
  ourWork: z.boolean().optional(),
});

export type PreparedComplaintAction = z.infer<typeof prepareArgs> & { status: string };

export async function prepareComplaintAction(owner: ActionOwner, args: unknown, deps: SophieDeps): Promise<Prepared<PreparedComplaintAction>> {
  if (!emailComplaintsEnabled()) return { ok: false, result: NOT_ON };
  const parsed = prepareArgs.safeParse(args);
  if (!parsed.success) return refuse("REJECTED", "Give the caseId and the action. Dates are YYYY-MM-DD and times HH:mm.");
  const input = parsed.data;
  const item = await loadCase(deps.db, owner.businessId, input.caseId);
  if (!item) return refuse("NOT_FOUND", "That case wasn't found. Ask for the list again.");
  if (isClosed(item.status)) return refuse("REJECTED", "This case is already closed.");
  const name = caseName(item, zone(owner));
  const ready = (summary: string): Prepared<PreparedComplaintAction> => ({ ok: true, payload: { ...input, status: item.status }, summary });

  if (input.action === "resolve" || input.action === "close" || input.action === "reopen" || input.action === "follow_up") {
    if (!complaintButtonAllowed(item.status, input.action)) return refuse("REJECTED", complaintButtonRefusal(item.status));
    const note = input.note ? ` Note: "${input.note}".` : "";
    if (input.action === "resolve") return ready(`Mark ${name}, as resolved. A closed case can't be reopened.${note}`);
    if (input.action === "close") return ready(`Close ${name}, without resolving it. A closed case can't be reopened.${note}`);
    if (input.action === "reopen") return ready(`Record that ${name}, is still not fixed.${note}`);
    return ready(`Email the customer once to ask whether it's fixed, for ${name}.`);
  }

  const actions = await deps.actions();
  if (input.action === "offer") {
    if (input.ourWork !== true) return refuse("NEEDS_INFO", "Ask the owner: is this your work to put right? Only they can say so.");
    if (!input.times) return refuse("NEEDS_INFO", "Which one or two free times? Use get_email_complaint with returnVisit true.");
    if (item.remedy) return refuse("REJECTED", "A return visit was already offered for this case.");
    const preview = await previewReturnVisit(actions, { businessId: owner.businessId, caseId: item.id, ownerConfirmsOurWork: true });
    const picked = input.times.map((time) => preview?.slots.find((slot) => slot.date === time.date && slot.startTime === time.startTime));
    if (!preview || picked.some((slot) => !slot)) return refuse("REJECTED", preview?.noSlotsReason ?? "One of those times isn't free. Look at the free times again.");
    return ready(`Email the customer these times${preview.noCharge ? " at no charge" : ""}: ${picked.map((slot) => slot!.label).join(" or ")}, for ${name}. You've said this is your work to put right.`);
  }
  if (input.action === "book") {
    const slot = item.remedy?.noCharge && !item.remedy.revisitJobId
      ? item.remedy.offeredSlots?.find((offered) => offered.date === input.date && offered.startTime === input.startTime) : undefined;
    if (!slot) return refuse("REJECTED", "Only a time that was offered for a no-charge visit can be booked here.");
    return ready(`Book ${slot.label} at no charge, for ${name}. The customer gets the usual booking email.`);
  }
  const jobs = item.customerEmail ? await actions.complaintJobs(owner.businessId, item.customerEmail) : [];
  const job = jobs.find((candidate) => candidate.id === input.jobId && candidate.id !== item.jobId && candidate.status !== "cancelled" && candidate.status !== "completed");
  if (!job) return refuse("REJECTED", "Choose one of the jobs from get_email_complaint with returnVisit true.");
  return ready(`Link job ${job.code}${job.date ? ` on ${job.date}` : ""} as the return visit, for ${name}.`);
}

export async function confirmComplaintAction(owner: ActionOwner, payload: PreparedComplaintAction, deps: SophieDeps): Promise<VoiceResult> {
  if (!emailComplaintsEnabled()) return { status: "UNAVAILABLE", message: "Complaint handling is switched off. Nothing was changed." };
  const { businessId, uid: actorUid } = owner;
  const { caseId, action } = payload;
  const item = await loadCase(deps.db, businessId, caseId);
  if (!item || item.status !== payload.status) {
    return { status: "STALE", message: "The case changed since I read it back, so nothing was done. Ask to see it again." };
  }
  const failed = (message: string): VoiceResult => ({ status: "FAILED", message: `${message} Nothing was changed.` });
  const done = (message: string): VoiceResult => ({ status: "DONE", kind: "complaint_action", message: `${message} Tell the owner.` });

  if (action === "resolve" || action === "close" || action === "reopen") {
    const moved = await moveCase(deps.db, {
      businessId, caseId, by: actorUid, note: payload.note,
      to: action === "resolve" ? "resolved" : action === "close" ? "closed_by_owner" : "waiting_owner",
      event: action === "resolve" ? "The owner marked it resolved." : action === "close" ? "The owner closed the case." : "The customer says it's still not fixed.",
    });
    if (!moved.ok) return failed(moved.error);
    if (action !== "reopen") await expireQuestionAfterClose(deps.db, businessId, caseId, Date.now()).catch(() => undefined);
    return done(action === "resolve" ? "Marked resolved." : action === "close" ? "Closed without resolving." : "Back with you as not fixed.");
  }
  if ((action === "follow_up" || action === "offer") && !await deps.allowEmail(actorUid)) {
    return { status: "LIMIT_REACHED", message: "Too many complaint emails by voice this hour. The owner can use the button on the Emails page." };
  }
  const actions = await deps.actions();
  if (action === "follow_up") {
    const result = await sendFollowUp(actions, { businessId, caseId, actorUid });
    return result.ok ? done("Asked the customer if it's fixed.") : failed(result.error);
  }
  if (action === "offer") {
    const result = await offerReturnVisit(actions, { businessId, caseId, actorUid, chosen: payload.times ?? [], ownerConfirmsOurWork: payload.ourWork === true });
    return result.ok ? done(`Offer sent: ${result.offered.join(" or ")}.`) : failed(result.error);
  }
  if (action === "book") {
    const result = await bookReturnVisit(actions, { businessId, caseId, date: payload.date ?? "", startTime: payload.startTime ?? "", actorUid });
    return result.ok ? done(`Booked as ${result.code}.`) : failed(result.error);
  }
  const result = await linkReturnVisit(actions, { businessId, caseId, jobId: payload.jobId ?? "", actorUid });
  return result.ok ? done("Linked the return visit.") : failed(result.error);
}

const undoArgs = z.object({ triageId: ID, action: z.string().min(1).max(40) });
export type PreparedEmailUndo = z.infer<typeof undoArgs>;

export async function prepareEmailUndo(owner: ActionOwner, args: unknown, deps: SophieDeps): Promise<Prepared<PreparedEmailUndo>> {
  const parsed = undoArgs.safeParse(args);
  if (!parsed.success) return refuse("REJECTED", "Give the triageId and action from get_email_activity.");
  const decision = (await listRecentDecisions(deps.db, owner.businessId, 20)).find((item) => item.triageId === parsed.data.triageId);
  const action = decision?.actions.find((item) => item.kind === parsed.data.action);
  if (!action?.canUndo) return refuse("REJECTED", "That one can't be undone. Check get_email_activity again.");
  const warns = action.kind === "create_inspection" || action.kind === "create_job_request"
    ? " This cancels the request, and the customer may get the usual cancellation email." : "";
  return { ok: true, payload: parsed.data, summary: `Undo: ${withoutContacts(action.summary)}${warns}` };
}

export async function confirmEmailUndo(owner: ActionOwner, payload: PreparedEmailUndo, deps: SophieDeps): Promise<VoiceResult> {
  const result = await undoDecisionAction(await deps.actions(), {
    businessId: owner.businessId, triageId: payload.triageId, kind: payload.action, actorUid: owner.uid,
  });
  return result.ok
    ? { status: "DONE", kind: "email_undo", message: `${withoutContacts(result.summary)} Tell the owner.` }
    : { status: "FAILED", message: `${result.error} Nothing was changed.` };
}
