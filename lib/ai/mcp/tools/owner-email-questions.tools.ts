import "server-only";

import { z } from "zod";

import { writeAgentEvent } from "@/lib/ai/agent/events";
import { actionLabel, defaultActions, PICKABLE_EXAMPLES } from "@/lib/ai/email/action-list";
import type { ActionDeps } from "@/lib/ai/email/actions/context";
import { COMPLAINT_STAGES } from "@/lib/ai/email/complaints/buttons";
import type { TemplateId } from "@/lib/ai/email/templates";
import type { EmailAction } from "@/lib/ai/email/types";
import { parseEditedReply, type EditedReply } from "@/lib/ai/email/edited-reply";
import { applyReplyEdit, ownerEmailApprovalsEnabled, VOICE_APPROVALS_OFF } from "@/lib/ai/email/voice-approvals";
import { cardView, listCards } from "@/lib/ai/email/cards";
import { EMAIL_TRIAGE_COLLECTION } from "@/lib/ai/email/collections";
import { complaintTypeLabel, listOpenCases, replyByLabel } from "@/lib/ai/email/complaints/cases";
import { saveReturnVisitPolicy } from "@/lib/ai/email/complaints/policies";
import { describeReturnVisitPolicy, parseReturnVisitPolicy } from "@/lib/ai/email/complaints/return-visit-policy";
import { decideCard, type CardChoice } from "@/lib/ai/email/decisions";
import { needsDetails } from "@/lib/ai/email/details";
import { kindChoices } from "@/lib/ai/email/kinds";
import { createEmailMemory } from "@/lib/ai/email/memory";
import { listRules, offerRuleAfterDecision, ruleView, setRuleLevel } from "@/lib/ai/email/rules";
import { emailComplaintsEnabled, emailTriageAvailable, updateEmailSettings } from "@/lib/ai/email/settings";
import { EMAIL_SUMMARIES_COLLECTION } from "@/lib/ai/email/summary";
import { EMAIL_AUTOMATION_CONTENT_NOTE } from "@/lib/ai/owner-call/owner-email-questions";
import type { VoiceResult } from "@/lib/ai/owner-call/owner-team";
import type { Firestore } from "firebase-admin/firestore";
import { PLATFORM_TIME_ZONE } from "@/lib/platform/timezone";

import type { ActionOwner } from "./owner-actions.tools";
import { approvalOffers } from "./owner-email-approvals.tools";
import { emailQuickAction, getEmailActivity, getEmailComplaint, sophieDeps, withoutContacts } from "./owner-sophie-email.tools";

/**
 * What the owner's voice tools for Sophie's email do (lib/ai/owner-call/owner-email-questions.ts).
 * They call the same Sophie functions the app's routes call, as the owner, so every check and audit
 * row is the same as a tap in the app. Results are short, spoken-friendly, and hold no email bodies,
 * addresses or phone numbers.
 */

/** The real database, loaded only when no other is given (tests give a fake). */
const realDb = async (): Promise<Firestore> => (await import("@/lib/firebase/admin")).adminDb;

const UNAVAILABLE: VoiceResult = { status: "UNAVAILABLE", message: "Sophie's email assistant isn't available right now. Use the Emails page." };
const NOTE = { note: EMAIL_AUTOMATION_CONTENT_NOTE };
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value);
const rejected = (message: string): { ok: false; result: VoiceResult } => ({ ok: false, result: { status: "REJECTED", message } });

function waited(since: number | null, now = Date.now()): string {
  if (since === null) return "a while";
  const minutes = Math.max(1, Math.round((now - since) / 60_000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} hour${hours === 1 ? "" : "s"}` : `${Math.round(hours / 24)} days`;
}

const paging = z.object({ limit: z.number().int().min(1).max(10).optional(), offset: z.number().int().min(0).max(1000).optional() });

// ---- Reads -----------------------------------------------------------------------------------

async function emailQuestions(owner: ActionOwner, args: unknown, db: Firestore): Promise<VoiceResult> {
  const parsed = paging.safeParse(args ?? {});
  if (!parsed.success) return { status: "REJECTED", message: "Use a limit of 1 to 5." };
  const limit = Math.min(parsed.data.limit ?? 3, 5);
  const offset = parsed.data.offset ?? 0;
  const cards = await listCards(db, owner.businessId, 50);
  const page = cards.slice(offset, offset + limit);
  return {
    status: "OK",
    total: cards.length,
    nextOffset: offset + limit < cards.length ? offset + limit : null,
    questions: page.map((card) => ({
      id: card.triageId,
      from: card.sender.name || "an unknown sender",
      subject: clip(card.subject || "(no subject)", 80),
      looksLike: card.kindLabel,
      surePercent: card.confidence === null ? null : Math.round(card.confidence * 100),
      urgency: card.urgency,
      sophieSuggests: card.shadow ? ["Nothing yet: practice mode, your answer teaches her"] : card.suggestions.map((item) => item.label),
      needsScreen: !card.shadow && needsDetails(card.suggestions.map((item) => item.action.kind)),
      waitingFor: waited(card.createdAt),
      ...(card.fromRule ? { fromYourRule: true, whyAsking: card.ruleNote } : {}),
    })),
    ...NOTE,
    message: cards.length === 0
      ? "Nothing is waiting for the owner."
      : "Read the first one out and ask what to do. Use answer_email_question with its id. Ones marked needsScreen must be answered on the Emails page.",
  };
}

/** One card in full, with the reply Sophie would send. Never an address or a phone number. */
async function emailQuestion(owner: ActionOwner, triageId: string, db: Firestore): Promise<VoiceResult> {
  const row = /^[0-9a-f]{40}$/.test(triageId) ? (await db.collection(EMAIL_TRIAGE_COLLECTION).doc(triageId).get()).data() : null;
  if (!row || row.businessId !== owner.businessId || row.status !== "new" || row.decisionId || row.precheck === "private" || row.precheck === "blocked") {
    return { status: "NOT_FOUND", message: "That email isn't waiting for an answer any more. Ask for the list again." };
  }
  const card = cardView(triageId, row);
  const reply = card.suggestions.find((item) => item.action.kind === "reply")?.action;
  return {
    status: "OK",
    id: triageId,
    from: card.sender.name || "an unknown sender",
    subject: withoutContacts(clip(card.subject || "(no subject)", 120)),
    summary: card.summary ? withoutContacts(card.summary) : null,
    looksLike: card.kindLabel,
    why: card.why,
    asksIfPrivate: card.askPrivate,
    flags: card.flags,
    suggestions: card.suggestions.map((item) => ({ action: item.action.kind, label: item.label })),
    otherActions: PICKABLE_EXAMPLES.map((action) => action.kind),
    needsScreen: !card.shadow && needsDetails(card.suggestions.map((item) => item.action.kind)),
    replySheWouldSend: reply?.kind === "reply" ? await replyPreview(owner, triageId, row, reply.template, db) : null,
    ...NOTE,
    message: "Read it briefly. Read the whole reply only if the owner asks.",
  };
}

/** The same rendering as the card's "Read the reply", with contacts hidden for speaking. Sends nothing. */
async function replyPreview(owner: ActionOwner, triageId: string, row: Record<string, unknown>, template: string, db: Firestore) {
  const real = await renderReplyFor(owner, triageId, row, template, db);
  return real ? { subject: withoutContacts(real.subject), body: withoutContacts(clip(real.body, 900)) } : null;
}

/** The exact reply, as it would be sent. Used to apply the owner's changes to. Null when it can't be written. */
async function renderReplyFor(owner: ActionOwner, triageId: string, row: Record<string, unknown>, template: string, db: Firestore) {
  try {
    const [{ prepareReply }, { EMAIL_MESSAGES_COLLECTION }] = await Promise.all([
      import("@/lib/ai/email/actions/reply"), import("@/lib/email-integration/config"),
    ]);
    const deps: ActionDeps = await (await sophieDeps(db)).actions();
    const message = (await db.collection(EMAIL_MESSAGES_COLLECTION).doc(String(row.messageId ?? "")).get()).data() ?? null;
    const { rendered } = await prepareReply({
      deps, businessId: owner.businessId, triageId, triage: row, message: message && message.businessId === owner.businessId ? message : null, decision: {},
    }, template as TemplateId);
    return rendered.ok ? { subject: rendered.subject, body: rendered.body } : null;
  } catch {
    return null;
  }
}

const localDay = (at: number, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));

async function emailSummary(owner: ActionOwner, args: unknown, db: Firestore): Promise<VoiceResult> {
  const timeZone = owner.timezone || PLATFORM_TIME_ZONE;
  const wanted = typeof (args as { date?: unknown } | null)?.date === "string" ? String((args as { date: string }).date).trim().toLowerCase() : "";
  let data: Record<string, unknown> | undefined;
  if (!wanted) {
    const snap = await db.collection(EMAIL_SUMMARIES_COLLECTION).where("businessId", "==", owner.businessId).orderBy("createdAt", "desc").limit(1).get();
    data = snap.docs[0]?.data();
  } else {
    const day = wanted === "today" ? localDay(Date.now(), timeZone)
      : wanted === "yesterday" ? localDay(Date.now() - 86_400_000, timeZone)
        : /^\d{4}-\d{2}-\d{2}$/.test(wanted) ? wanted : null;
    if (!day) return { status: "REJECTED", message: "Use today, yesterday or a date like 2026-11-26." };
    data = (await db.collection(EMAIL_SUMMARIES_COLLECTION).doc(`${owner.businessId}_${day}`).get()).data();
  }
  const summary = data && data.businessId === owner.businessId ? (data.summary as Record<string, unknown> | undefined) : undefined;
  if (!summary) return { status: "NO_SUMMARY", message: "There isn't a summary for that day yet. Sophie writes one each evening." };
  const list = (value: unknown, pick: (item: Record<string, unknown>) => string, max = 5) =>
    (Array.isArray(value) ? value : []).slice(0, max).map((item) => pick(item as Record<string, unknown>));
  return {
    status: "OK",
    day: summary.dateLabel,
    handled: list(summary.handled, (item) => String(item.label)),
    waitingForYou: Number(summary.waitingTotal) || 0,
    waiting: list(summary.waiting, (item) => String(item.line)),
    newKindsToTeachHer: list(summary.newKinds, (item) => String(item.label)),
    kindWords: list(summary.kindWords, (item) => String(item)),
    openComplaints: list(summary.openComplaints, (item) => String(item.line)),
    decisionsToCheck: Array.isArray(summary.spotChecks) ? summary.spotChecks.length : 0,
    keptPrivate: Number(summary.privateCount) || 0,
    ...NOTE,
    message: "Read the highlights out loud, short: what was handled, what is waiting, and any complaints.",
  };
}

async function emailRules(owner: ActionOwner, db: Firestore): Promise<VoiceResult> {
  const rules = (await listRules(db, owner.businessId)).map(ruleView);
  const words = { auto: "Sophie does it herself", suggest: "she asks first", off: "off" } as const;
  return {
    status: "OK",
    rules: rules.slice(0, 15).map((rule) => ({
      id: rule.id,
      rule: rule.sentence,
      now: rule.status === "offered" ? "waiting for the owner to approve it" : words[rule.level],
      version: rule.version,
      timesRun: rule.autoCount,
      timesUndone: rule.undoCount,
      reviewDue: rule.reviewAt ? new Date(rule.reviewAt).toISOString().slice(0, 10) : null,
    })),
    message: rules.length === 0 ? "Sophie hasn't learnt any rules yet." : ownerEmailApprovalsEnabled() ? "A waiting rule can be approved with prepare_email_approval (or on screen)." : "A rule waiting for approval is approved in the app, never by voice.",
  };
}

async function openComplaints(owner: ActionOwner, args: unknown, db: Firestore): Promise<VoiceResult> {
  if (!emailComplaintsEnabled()) return { status: "OK", cases: [], message: "Complaint handling isn't switched on." };
  const parsed = paging.safeParse(args ?? {});
  if (!parsed.success) return { status: "REJECTED", message: "Use a limit of 1 to 10." };
  const limit = parsed.data.limit ?? 5;
  const offset = parsed.data.offset ?? 0;
  const timeZone = owner.timezone || PLATFORM_TIME_ZONE;
  const cases = await listOpenCases(db, owner.businessId, 50);
  return {
    status: "OK",
    total: cases.length,
    nextOffset: offset + limit < cases.length ? offset + limit : null,
    cases: cases.slice(offset, offset + limit).map((item) => ({
      id: item.id,
      received: new Intl.DateTimeFormat("en-AU", { timeZone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(item.createdAt)),
      customer: item.customerName ?? "an unverified sender",
      job: item.facts.find((fact) => fact.label === "Job")?.value ?? "not linked to a job",
      kind: complaintTypeLabel(item.type),
      stage: COMPLAINT_STAGES[item.status] ?? "open",
      replyBy: item.replyBy ? replyByLabel(item.replyBy, timeZone) : null,
    })),
    ...NOTE,
    message: cases.length === 0 ? "No complaints are open." : "Read them out briefly, numbered. If two look alike, say when each came in.",
  };
}

// ---- Changes made straight away: they only make Sophie do less -----------------------------

const ruleLevelArgs = z.object({ ruleId: z.string().regex(/^[0-9a-f]{40}$/), level: z.enum(["suggest", "off", "auto"]) });

async function ruleLevel(owner: ActionOwner, args: unknown, db: Firestore): Promise<VoiceResult> {
  const parsed = ruleLevelArgs.safeParse(args);
  if (!parsed.success) return { status: "REJECTED", message: "Use a ruleId from get_email_rules, and a level of suggest or off." };
  if (parsed.data.level === "auto") {
    return {
      status: "REFUSED",
      message: ownerEmailApprovalsEnabled()
        ? "This tool only lowers a rule. A rule Sophie has offered is approved with prepare_email_approval (or on screen)."
        : "Making a rule automatic is only done in the app, by approving the exact rule. Ask the owner to open Emails → Sophie.",
    };
  }
  const result = await setRuleLevel(db, { businessId: owner.businessId, ruleId: parsed.data.ruleId, level: parsed.data.level });
  if (!result.ok) return { status: "REJECTED", message: result.error };
  return {
    status: "DONE",
    message: parsed.data.level === "off" ? "Done: that rule is off." : "Done: Sophie will ask first about emails like that. Tell the owner.",
  };
}

async function pause(owner: ActionOwner, db: Firestore): Promise<VoiceResult> {
  await updateEmailSettings(db, owner.businessId, { paused: true }, owner.uid);
  return { status: "DONE", message: "Done: Sophie's email actions are paused. She keeps sorting so nothing is missed. The owner resumes in Settings or on the Emails page." };
}

const policyArgs = z.object({
  window: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("saturdays"), count: z.number().int().min(1).max(6).optional(), startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(), endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional() }),
    z.object({ kind: z.literal("weekday"), day: z.enum(["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]), count: z.number().int().min(1).max(6).optional(), startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(), endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional() }),
    z.object({ kind: z.literal("within_days"), days: z.number().int().min(1).max(14) }),
    z.object({ kind: z.literal("first_free"), withinDays: z.number().int().min(1).max(30).optional() }),
  ]),
  complaintTypes: z.array(z.enum(["work_unfinished", "repeat_fault", "quality", "missed_visit", "late_arrival", "no_update"])).max(6).optional(),
  noCharge: z.boolean().optional(),
  maxPerWeek: z.number().int().min(1).max(20).optional(),
});

async function returnVisitDraft(owner: ActionOwner, args: unknown, db: Firestore): Promise<VoiceResult> {
  const parsed = policyArgs.safeParse(args);
  if (!parsed.success) {
    return { status: "NEEDS_INFO", message: "Ask the owner: a set day each week such as Thursdays (how many, and between which hours), within how many business days, or the first free time? And which complaints, and is it at no charge?" };
  }
  const { window } = parsed.data;
  if ((window.kind === "saturdays" || window.kind === "weekday") && (!window.startTime || !window.endTime)) {
    const dayName = window.kind === "weekday" ? window.day[0].toUpperCase() + window.day.slice(1) : "Saturday";
    return { status: "NEEDS_INFO", message: `Between which hours on ${dayName}? For example 8 am to 12 pm.` };
  }
  const policy = {
    window: window.kind === "saturdays" ? { kind: "saturdays", count: window.count ?? 2, startTime: window.startTime, endTime: window.endTime }
      : window.kind === "weekday" ? { kind: "weekday", day: ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].indexOf(window.day), count: window.count ?? 2, startTime: window.startTime, endTime: window.endTime }
      : window.kind === "within_days" ? { kind: "business_days", days: window.days }
        : { kind: "first_free", withinDays: window.withinDays ?? 14 },
    appliesTo: parsed.data.complaintTypes,
    noCharge: parsed.data.noCharge === true,
    weeklyLimit: parsed.data.maxPerWeek ?? 5,
  };
  const checked = parseReturnVisitPolicy(policy);
  if (!checked.ok) return { status: "REJECTED", message: checked.error };
  const saved = await saveReturnVisitPolicy(db, { businessId: owner.businessId, policy, actorUid: owner.uid });
  if (!saved.ok) return { status: "REJECTED", message: saved.error };
  return {
    status: "DRAFT_SAVED",
    version: saved.value.version,
    rule: describeReturnVisitPolicy(checked.policy),
    message: `Read this back: ${describeReturnVisitPolicy(checked.policy)} It is saved as a draft and does nothing yet. ${ownerEmailApprovalsEnabled() ? "The owner can approve this exact rule with you (return_visit_rule), or in Settings → Sophie." : "Tell the owner they approve this exact rule in Settings → Sophie → Return visits and compensation. You cannot approve it."}`,
  };
}

// ---- Answering a card, with the owner's yes -------------------------------------------------

const answerArgs = z.object({
  triageId: z.string().regex(/^[0-9a-f]{40}$/), choice: z.enum(["do_this", "other_actions", "ignore", "not_this_type", "mark_private"]),
  correctKind: z.string().max(80).optional(), actions: z.array(z.string().max(40)).min(1).max(6).optional(),
  replyText: z.string().max(3_000).optional(), replaceThis: z.string().max(500).optional(),
});
export type PreparedEmailAnswer = { triageId: string; choice: z.infer<typeof answerArgs>["choice"]; kind?: string; actions?: EmailAction[]; editedReply?: EditedReply };
const NEEDS_SCREEN = "This one saves a customer or adds a request, which needs the customer's details checked on screen. Answer it on the Emails page.";

export async function prepareEmailAnswer(owner: ActionOwner, args: unknown, given?: Firestore, render = renderReplyFor): Promise<{ ok: true; payload: PreparedEmailAnswer; summary: string } | { ok: false; result: VoiceResult }> {
  const db = given ?? await realDb();
  const parsed = answerArgs.safeParse(args);
  if (!parsed.success) return rejected("Use an id from get_email_questions and one of the listed choices.");
  const { triageId, choice, correctKind } = parsed.data;
  const row = (await db.collection(EMAIL_TRIAGE_COLLECTION).doc(triageId).get()).data();
  if (!row || row.businessId !== owner.businessId || row.status !== "new" || row.decisionId || row.precheck === "private" || row.precheck === "blocked") {
    return rejected("That email isn't waiting for an answer any more. Ask for the list again.");
  }
  const card = cardView(triageId, row);
  const who = card.sender.name || "that sender";
  if (choice === "mark_private") {
    return { ok: true, payload: { triageId, choice }, summary: `Mark ${who} as private. Sophie will never read their email again.` };
  }
  if (card.askPrivate) return rejected("Sophie thinks this one is private. Answer it on the Emails page: it asks whether to keep the sender private.");

  if (choice === "ignore") {
    return { ok: true, payload: { triageId, choice }, summary: `Ignore the email from ${who}. Sophie learns that you ignore emails like this.` };
  }
  // The owner's own wording for the reply on this card ("Edit this reply"), then "Do this".
  if (parsed.data.replyText !== undefined) {
    if (!ownerEmailApprovalsEnabled()) return rejected(VOICE_APPROVALS_OFF);
    if (choice !== "do_this" || card.shadow) return rejected("A reply can only be changed with do_this, and not in practice mode.");
    const actions = card.suggestions.map((item) => item.action)
      .filter((action) => !parsed.data.actions || parsed.data.actions.includes(action.kind));
    const reply = actions.find((action) => action.kind === "reply");
    if (reply?.kind !== "reply") return rejected("Sophie isn't suggesting a reply for this one.");
    if (needsDetails(actions.map((action) => action.kind))) return rejected(NEEDS_SCREEN);
    const real = await render(owner, triageId, row, reply.template, db);
    if (!real) return rejected("I couldn't write that reply. Reply from the Emails page.");
    const changed = applyReplyEdit(real.body, parsed.data.replyText, parsed.data.replaceThis);
    if (!changed.ok) return rejected(changed.error);
    const edited = parseEditedReply({ template: reply.template, body: changed.body }, actions);
    if (!edited.ok || !edited.value) return rejected(edited.ok ? "Say the reply again." : edited.error);
    return {
      ok: true, payload: { triageId, choice, actions, editedReply: edited.value },
      summary: `Email ${who} exactly this: "${edited.value.body}" Then: ${actions.map(actionLabel).join("; ")}.`,
    };
  }

  if (choice === "other_actions" || (choice === "do_this" && parsed.data.actions)) {
    const from = choice === "do_this" ? card.suggestions.map((item) => item.action) : PICKABLE_EXAMPLES;
    const picked = (parsed.data.actions ?? []).map((name) => from.find((action) => action.kind === name));
    if (picked.length === 0 || picked.some((action) => !action)) {
      return { ok: false, result: { status: "NEEDS_INFO", message: `Which actions? Choose from: ${from.map((action) => action.kind).join(", ")}.` } };
    }
    const chosen = picked as EmailAction[];
    if (!card.shadow && needsDetails(chosen.map((action) => action.kind))) return rejected(NEEDS_SCREEN);
    const what = card.shadow ? "Nothing is done yet in practice mode; your answer teaches her." : `Then only: ${chosen.map(actionLabel).join("; ")}.`;
    return { ok: true, payload: { triageId, choice, actions: chosen }, summary: `For the email from ${who}. ${what}` };
  }
  if (choice === "do_this") {
    if (!card.kind || card.suggestions.length === 0) return rejected("Sophie has no suggestion for this one. Answer it on the Emails page, or say what type it is.");
    if (!card.shadow && needsDetails(card.suggestions.map((item) => item.action.kind))) {
      return rejected(NEEDS_SCREEN);
    }
    const what = card.shadow ? "Nothing is done yet in practice mode; her guess is recorded as right." : `Then: ${card.suggestions.map((item) => item.label).join("; ")}.`;
    return { ok: true, payload: { triageId, choice }, summary: `Mark the email from ${who} as "${card.kindLabel}". ${what}` };
  }
  const { kinds, defaults } = await kindChoices(db, owner.businessId);
  const kind = correctKind?.trim();
  if (!kind || !kinds.has(kind) || kind === "private" || kind === "system") {
    return { ok: false, result: { status: "NEEDS_INFO", message: `Which type is it? Choose one of: ${[...kinds].filter((item) => item !== "private" && item !== "system").slice(0, 25).join(", ")}.` } };
  }
  const actions = defaults.get(kind) ?? defaultActions(kind as never);
  if (!card.shadow && needsDetails(actions.map((action) => action.kind))) {
    return rejected("That type saves a customer or adds a request, which needs the customer's details checked on screen. Answer it on the Emails page.");
  }
  return { ok: true, payload: { triageId, choice, kind }, summary: `Mark the email from ${who} as "${kind.replace(/^custom:/, "").replace(/_/g, " ")}" instead of "${card.kindLabel}", and do what Sophie suggests for that type.` };
}

export async function confirmEmailAnswer(owner: ActionOwner, payload: PreparedEmailAnswer, given?: Firestore): Promise<VoiceResult> {
  if (payload.editedReply && !ownerEmailApprovalsEnabled()) return { status: "REFUSED", message: `${VOICE_APPROVALS_OFF} Nothing was done.` };
  const db = given ?? await realDb();
  const { kinds, defaults } = await kindChoices(db, owner.businessId);
  const choice: CardChoice = payload.choice === "do_this" ? { choice: "confirm", actions: payload.actions }
    : payload.choice === "other_actions" ? { choice: "other_actions", actions: payload.actions }
    : payload.choice === "mark_private" ? { choice: "mark_private" }
    : payload.choice === "ignore" ? { choice: "ignore" }
      : { choice: "change_kind", kind: payload.kind };
  const result = await decideCard(db, {
    businessId: owner.businessId, triageId: payload.triageId, actorUid: owner.uid, via: "voice", choice, kinds, defaults,
    memory: createEmailMemory(db), timeZone: owner.timezone, editedReply: payload.editedReply,
  });
  if (!result.ok) {
    return { status: result.code === "rule_changed" ? "STALE" : "REJECTED", message: `${result.error} Nothing was done. Ask for the list again.` };
  }
  // The runner carries the actions out, with retries, within a few minutes.
  if (result.decision.actionsStatus === "pending") {
    await writeAgentEvent(db, { businessId: owner.businessId, type: "email.decided", entityId: payload.triageId });
  }
  // The owner's phone removes this card's notification (mobile doc §8.4). Best effort; not in tests.
  if (!given) {
    await import("@/lib/notifications/push")
      .then(({ sendCardAnsweredPush }) => sendCardAnsweredPush(owner.uid, payload.triageId))
      .catch(() => undefined);
  }
  const offer = await offerRuleAfterDecision(db, result.decision).catch(() => null);
  return {
    status: "DONE",
    message: `Done. ${result.decision.actionsStatus === "pending" ? "Sophie is doing it now." : "Sophie has learnt from it."}${offer ? " She also has a question about doing emails like this herself: the owner answers it in the app." : ""} Tell the owner.`,
  };
}

// ---- Dispatch --------------------------------------------------------------------------------

/** The read and immediate tools. The prepare tool goes through the pending-change store instead. */
export async function runOwnerEmailAutomation(owner: ActionOwner, name: string, args: unknown, given?: Firestore): Promise<VoiceResult> {
  if (!emailTriageAvailable()) return UNAVAILABLE;
  try {
    const db = given ?? await realDb();
    switch (name) {
      case "get_email_questions": {
        const one = (args as { triageId?: unknown } | null)?.triageId;
        return typeof one === "string" && one ? await emailQuestion(owner, one, db) : await emailQuestions(owner, args, db);
      }
      case "get_email_complaint": return await getEmailComplaint(owner, args, await sophieDeps(db));
      case "get_email_activity": {
        const activity = await getEmailActivity(owner, args, await sophieDeps(db));
        const wanted = (args as { approvals?: unknown } | null)?.approvals === true && ownerEmailApprovalsEnabled();
        return wanted ? { ...activity, waitingForApproval: await approvalOffers(db, owner.businessId) } : activity;
      }
      case "email_quick_action": return await emailQuickAction(owner, args, await sophieDeps(db));
      case "get_email_summary": return await emailSummary(owner, args, db);
      case "get_email_rules": return await emailRules(owner, db);
      case "get_open_complaints": return await openComplaints(owner, args, db);
      case "set_email_rule_level": return await ruleLevel(owner, args, db);
      case "pause_email_automation": return await pause(owner, db);
      case "prepare_return_visit_policy": return await returnVisitDraft(owner, args, db);
      default: return { status: "UNAVAILABLE", message: "That tool isn't available." };
    }
  } catch {
    // Never leak details (§14.8).
    return { status: "UNAVAILABLE", message: UNAVAILABLE.message };
  }
}

