import "server-only";

import { createHash } from "node:crypto";
import { taskUsage } from "@/lib/ai/usage/calculation";
import { AI_USAGE_COLLECTION, setUsageEvent, usageEventRef } from "@/lib/ai/usage/server";
import { getAiAllowanceBudget } from "@/lib/ai/package-access";
import { releaseAiAllowance, reserveAiAllowance } from "@/lib/ai/usage/allowance-ledger";
import { FieldValue, Timestamp, type DocumentData, type DocumentReference, type Firestore } from "firebase-admin/firestore";

import type { AgentHandler } from "@/lib/ai/agent/agent";
import { recordAgentAction } from "@/lib/ai/agent/audit";
import { writeAgentEvent } from "@/lib/ai/agent/events";
import type { ClaimedAgentEvent } from "@/lib/ai/agent/types";
import type { WriterResult } from "@/lib/ai/agent/writer";
import { EMAIL_MESSAGES_COLLECTION } from "@/lib/email-integration/config";
import type { MessageBody, MessageHeaders } from "@/lib/email-integration/mailbox/provider";
import type { EmailProvider, MailboxFolder, MailboxMatch, PlatformDocumentRef } from "@/lib/email-integration/types";

import { EMAIL_TRIAGE_COLLECTION } from "./collections";
import { applyCodeChecks, CLASSIFIER_TEXT_CHARS, codeFlags, type ClassifierInput } from "./classify";
import { classifierKinds } from "./kinds";
import { readTriageHeaders, type TriageHeaders } from "./headers";
import { pickCustomerName } from "./details";
import { checkSenderAuthentication, senderIdentity, type IdentityResult } from "./identity";
import { examplesAgree, memoryText } from "./memory";
import { acknowledgeBlockedReason, complaintGuideDraftUsable, recordAcknowledgeDecision } from "./complaint-ack";
import { isRoutineKind, recordRoutineDecision } from "./routine-auto";
import { precheck, saysItIsAutomatic, type PrecheckResult } from "./precheck";
import { askedDay, asksMoreThanHours } from "./hours";
import { defaultActions } from "./action-list";
import type { GroundedDraft, GroundedInput } from "./grounded-draft";
import { recordGroundedDecision } from "./grounded-auto";
import { AVAILABILITY_ACTIONS, conversationActions, missingDetails, threadDetails, threadHasOtherSenders, threadOpenQuestion, threadPendingRequest, TIME_CHOICE_ACTIONS } from "./conversation";
import { splitQuoted } from "./latest-text";
import { contentKeyOf, isDuplicateContent } from "./duplicates";
import { chooseOffered } from "./time-choice";
import { EMAIL_DECISIONS_COLLECTION } from "./collections";
import { applyReplyCommand } from "./replies";
import { approvedTemplateForKind, customTemplateRef, withLearnedReply } from "./reply-learning";
import { isSafetyEmail } from "./safety";
import { matchRule, recordRuleDecision } from "./rules";
import { lookupSender, senderKey } from "./senders";
import { emailAutoEnabled, emailAutoReplyEnabled, emailGroundedAutoSendEnabled, emailComplaintsEnabled, emailGroundedDraftsEnabled, emailOfferTimesInReply, emailTriageAvailable, emailTriageDryRun, getEmailSettings, triageCutoff } from "./settings";
import type { EmailAction, EmailTriageResult, EmailUrgency, ExampleHit } from "./types";

/**
 * Sorts one new email: the `email.received` handler (docs/sophie-email-learning-and-auto-reply.md
 * §14.3). In order: the stored message, the switch, the mailbox, the private list, the headers,
 * the pre-check, identity, the body, memory, the classifier, then one triage row and one audit row.
 *
 * Nothing is acted on here. Cards (step 5) and actions (step 6) read the triage row. In shadow mode
 * (AI_EMAIL_TRIAGE_DRY_RUN, on by default) the row is marked `shadow`.
 *
 * All I/O comes in through `deps`, so the order of checks is tested without Firebase or OpenAI.
 */

export { EMAIL_TRIAGE_COLLECTION };
const TRIAGE_TTL_MS = 180 * 24 * 60 * 60_000;

export type TriageConnection = { id: string; businessId: string; provider: EmailProvider; address: string; status: string };

export type TriageMailbox = {
  /** Null when the message no longer exists. Throws on provider errors. */
  getHeaders(providerMessageId: string): Promise<MessageHeaders | null>;
  getBody(providerMessageId: string, maxChars: number): Promise<MessageBody | null>;
};

export type TriageDeps = {
  db: Firestore;
  env?: Readonly<Record<string, string | undefined>>;
  loadConnection(businessId: string, connectionId: string): Promise<TriageConnection | null>;
  /** Null when the mailbox can't be read now (for example, the sign-in expired). */
  openMailbox(connection: TriageConnection): Promise<TriageMailbox | null>;
  /** Customer email -> the names on records with it (BusinessMailContext.customers). */
  customers(businessId: string): Promise<Map<string, Set<string>>>;
  /** The addresses the platform sent this thread to, when the platform started it. */
  threadRecipients(businessId: string, threadId: string): Promise<string[] | null>;
  embed(text: string): Promise<number[]>;
  /** The model behind `embed`, saved with the vector so memory never mixes models. */
  embeddingModel: string;
  nearestExamples(businessId: string, vector: number[]): Promise<ExampleHit[]>;
  classify(input: ClassifierInput): Promise<WriterResult<EmailTriageResult>>;
  /** §8.3a: an answer to a general question from published knowledge (grounded-draft.ts). Off unless AI_EMAIL_GROUNDED_DRAFTS_ENABLED. */
  groundedDraft?(input: GroundedInput): Promise<GroundedDraft>;
  /** Tells the owner about a new card, by urgency (cards.ts notifyNewCard). Best effort. */
  notify?(card: { businessId: string; triageId: string; urgency: EmailUrgency; senderName: string; subject: string }): Promise<unknown>;
};

/**
 * One row per email, keyed on the mailbox and the Message-ID header. IMAP gives a message a new id
 * when it changes folder, so the same email can arrive as a second event; this key absorbs it.
 */
export function triageId(connectionId: string, messageIdHeader: string, messageDocId: string): string {
  const header = messageIdHeader.trim().replace(/^<|>$/g, "").trim().toLowerCase();
  const key = header ? `${connectionId}\nmid:${header}` : `${connectionId}\ndoc:${messageDocId}`;
  return createHash("sha256").update(key).digest("hex").slice(0, 40);
}

type StoredMessage = {
  connectionId: string;
  providerMessageId: string;
  threadId: string;
  folder: MailboxFolder | null;
  fromName: string | null;
  fromAddress: string;
  to: string;
  cc: string;
  subject: string;
  sentAt: number | null;
  messageIdHeader: string;
  match: MailboxMatch;
};

const text = (value: unknown) => (typeof value === "string" ? value : "");

function readStoredMessage(data: DocumentData): StoredMessage {
  const method = data.matchMethod;
  return {
    connectionId: text(data.connectionId),
    providerMessageId: text(data.providerMessageId),
    threadId: text(data.threadId),
    folder: ["inbox", "sent", "archive", "trash"].includes(data.folder) ? data.folder : null,
    fromName: typeof data.fromName === "string" ? data.fromName : null,
    fromAddress: text(data.fromAddress).toLowerCase(),
    to: text(data.to),
    cc: text(data.cc),
    subject: text(data.subject),
    sentAt: data.sentAt instanceof Timestamp ? data.sentAt.toMillis() : null,
    messageIdHeader: text(data.messageIdHeader),
    match: {
      method: method === "platform_thread" || method === "customer" || method === "thread" ? method : "none",
      customerEmails: Array.isArray(data.customerEmails) ? data.customerEmails.filter((item: unknown) => typeof item === "string") : [],
      customerName: typeof data.customerName === "string" ? data.customerName : null,
      document: (data.platformDocument as PlatformDocumentRef | null) ?? null,
    },
  };
}

/** Takes the row for this event. A retry of the same event carries on; any other event is a duplicate. */
async function claimRow(db: Firestore, ref: DocumentReference, eventId: string, now: number): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      const data = snap.data();
      return data?.eventId === eventId && data?.status === "processing";
    }
    tx.set(ref, {
      eventId,
      status: "processing",
      createdAt: Timestamp.fromMillis(now),
      expireAt: Timestamp.fromMillis(now + TRIAGE_TTL_MS),
    });
    return true;
  });
}

const precheckFields = (check: PrecheckResult) => ({
  precheck: check.outcome,
  // The quote or invoice whose thread this is, for resending it (step 8b).
  platformDocument: check.document?.kind === "document" && (check.document.type === "quote" || check.document.type === "invoice") && check.document.id
    ? { type: check.document.type, id: check.document.id, code: check.document.code ?? null }
    : null,
  signals: check.signals,
  promotionSignals: check.promotionSignals,
  neverReply: check.neverReply,
  blocked: check.blocked,
});

const identityFields = (identity: IdentityResult) => ({
  identity: identity.level,
  // Someone else on the email: then no private details go into a reply (T22).
  hasOtherRecipients: identity.otherRecipients.length > 0,
  identityReasons: identity.reasons,
  authResult: identity.auth,
  customerName: identity.customerName,
});

export async function triageEmail(
  deps: TriageDeps,
  event: Pick<ClaimedAgentEvent, "id" | "businessId" | "type" | "entityId">,
  now = Date.now(),
): Promise<string> {
  const { db } = deps;
  const env = deps.env ?? process.env;

  const snap = await db.collection(EMAIL_MESSAGES_COLLECTION).doc(event.entityId).get();
  const data = snap.data();
  if (!snap.exists || !data) return "message_missing";
  if (data.businessId !== event.businessId) return "foreign_message";
  const message = readStoredMessage(data);

  // The owner may have switched sorting off (or off and on again) since the event was written.
  if (!emailTriageAvailable(env)) return "sorting_off";
  const settings = await getEmailSettings(db, event.businessId);
  const cutoff = triageCutoff(settings);
  if (cutoff === null) return "sorting_off";
  if (message.sentAt !== null && message.sentAt < cutoff) return "before_cutoff";
  if (message.folder === null) return "message_gone";

  const connection = await deps.loadConnection(event.businessId, message.connectionId);
  if (!connection || connection.status === "disconnected") return "no_mailbox";
  if (message.folder === "sent" || message.fromAddress === connection.address.trim().toLowerCase()) return "sent_by_us";

  const ref = db.collection(EMAIL_TRIAGE_COLLECTION).doc(triageId(connection.id, message.messageIdHeader, event.entityId));
  if (!(await claimRow(db, ref, event.id, now))) return "duplicate";

  const shadow = emailTriageDryRun(env);
  let allowanceReservationId: string | null = null;
  // What a card and a push show. Never stored for a private sender.
  const shown = {
    sender: { name: message.fromName, address: message.fromAddress },
    subject: message.subject.slice(0, 500),
  };
  // The second key for "the same email again" (duplicates.ts), kept on the row once the words have been read.
  let content: { contentKey: string; contentAt: number } | null = null;
  const finish = async (row: Record<string, unknown>, code: string) => {
    const result = (row.result ?? null) as EmailTriageResult | null;
    const status = row.status as string;
    const precheckOutcome = (row.precheck as string | undefined) ?? "none";
    const waiting = status === "new" && precheckOutcome !== "blocked";
    const urgency: EmailUrgency | null = waiting ? (result?.urgency ?? "routine") : null;
    const completedRow = {
      businessId: event.businessId,
      connectionId: connection.id,
      messageId: event.entityId,
      threadId: message.threadId,
      // Who wrote it, as the one-way key the sender lists use: a thread's details are only ever read from the same sender.
      senderKey: senderKey(event.businessId, message.fromAddress),
      eventId: event.id,
      shadow,
      sender: null,
      subject: null,
      urgency,
      memoryModel: null,
      pushedAt: null,
      precheck: "none",
      signals: [],
      promotionSignals: [],
      neverReply: false,
      blocked: null,
      identity: null,
      hasOtherRecipients: true,
      identityReasons: [],
      authResult: null,
      customerName: null,
      result: null,
      aiError: null,
      codeFlags: [],
      similarExampleIds: [],
      examplesAgree: false,
      memoryVector: null,
      ruleId: null,
      ruleVersion: null,
      ruleActions: null,
      kindActions: null,
      groundedDraft: null,
      safety: false,
      ruleReason: null,
      replyCommand: null,
      spotCheck: false,
      decisionId: null,
      ...(content ?? {}),
      ...row,
      updatedAt: Timestamp.fromMillis(now),
    };
    // One service minute for a successful live email workflow. Approvals, sending,
    // retrieval and retries belong to this same workflow, with no extra deduction.
    if (!shadow && result && status !== "ignored" && !row.aiError) {
      const usage = taskUsage("email", ref.id, now);
      await db.runTransaction(async tx => {
        const eventRef = usageEventRef(db, event.businessId, usage);
        const recorded = await tx.get(eventRef);
        const reservationRef = allowanceReservationId
          ? db.collection(AI_USAGE_COLLECTION).doc(event.businessId).collection("allowance_reservations").doc(allowanceReservationId)
          : null;
        const reservationSnap = reservationRef ? await tx.get(reservationRef) : null;
        const reservation = reservationSnap?.data();
        if (!reservationRef || !reservationSnap?.exists || !Number.isFinite(reservation?.periodStart)) {
          throw new Error("Email usage reservation is unavailable; retry the workflow.");
        }
        const periodStart = Number(reservation?.periodStart);
        const balanceRef = periodStart !== null
          ? db.collection(AI_USAGE_COLLECTION).doc(event.businessId).collection("allowance_periods").doc(String(periodStart))
          : null;
        const balanceSnap = balanceRef ? await tx.get(balanceRef) : null;
        if (!balanceRef || !balanceSnap?.exists) throw new Error("Email allowance balance is unavailable; retry the workflow.");
        if (!recorded.exists) setUsageEvent(tx, db, event.businessId, usage);
        if (balanceRef && balanceSnap && reservation?.state === "reserved" && reservationRef) {
          const reservedMs = Math.max(0, Number(reservation.reservedMs ?? 0));
          tx.set(balanceRef, { usedMs: Number(balanceSnap.get("usedMs") ?? 0) + usage.serviceMs,
            reservedMs: Math.max(0, Number(balanceSnap.get("reservedMs") ?? 0) - reservedMs),
            revision: Number(balanceSnap.get("revision") ?? 0) + 1, updatedAt: now }, { merge: true });
          tx.update(reservationRef, { state: "settled", actualMs: usage.serviceMs, settledAt: now });
        } else if (balanceRef && balanceSnap && !recorded.exists) {
          // If the reservation expired while a worker was running, preserve the
          // completed usage in the same period instead of silently losing it.
          tx.set(balanceRef, { usedMs: Number(balanceSnap.get("usedMs") ?? 0) + usage.serviceMs,
            revision: Number(balanceSnap.get("revision") ?? 0) + 1, updatedAt: now }, { merge: true });
        }
        tx.set(ref, completedRow, { merge: true });
      });
    } else {
      await ref.set(completedRow, { merge: true });
      if (allowanceReservationId) await releaseAiAllowance(db, event.businessId, allowanceReservationId, now);
    }
    await recordAgentAction(db, {
      businessId: event.businessId,
      eventId: event.id,
      eventType: event.type,
      actionKey: "sort",
      action: "sort",
      status: shadow ? "dry_run" : "done",
      // Codes only: no email content goes into the audit log (§15).
      reason: code,
    }, now);

    // The type badge on the conversation in the mailbox.
    const badge = result?.kind ?? (precheckOutcome === "private" || precheckOutcome === "system" ? precheckOutcome : null);
    if (badge) {
      await db.collection(EMAIL_MESSAGES_COLLECTION).doc(event.entityId)
        .set({ sophieKind: badge, sophieTriageId: ref.id }, { merge: true })
        .catch((error) => console.error("[ai/email] badge failed", (error as Error)?.name));
    }
    if (waiting && urgency && deps.notify) {
      await deps.notify({ businessId: event.businessId, triageId: ref.id, urgency, senderName: message.fromName || message.fromAddress, subject: message.subject })
        .catch((error) => console.error("[ai/email] card push failed", (error as Error)?.name));
    }
    return code;
  };

  // A private sender: nothing more is read. No headers, no body, no AI, no memory (T03).
  const lists = await lookupSender(db, event.businessId, message.fromAddress);
  if (lists.private) {
    return finish({ precheck: "private", neverReply: true, status: "ignored" }, "private");
  }

  const mailbox = await deps.openMailbox(connection);
  let headers: TriageHeaders | null = null;
  if (mailbox) {
    // null: the message is gone. A provider error: carry on without headers (identity fails safe).
    const raw = await mailbox.getHeaders(message.providerMessageId).catch(() => undefined);
    if (raw === null) return finish({ ...shown, status: "ignored", aiError: "message_gone" }, "message_gone");
    headers = raw ? readTriageHeaders(raw) : null;
  }

  const customers = await deps.customers(event.businessId);
  let check = precheck({
    from: message.fromAddress,
    subject: message.subject,
    folder: message.folder,
    ownAddress: connection.address,
    headers,
    senderLists: lists,
    match: message.match,
    senderIsCustomer: customers.has(message.fromAddress),
  });
  // System mail and blocked senders stop here. Blocked mail waits to be filed (step 6).
  if (check.stop) {
    return finish({ ...shown, ...precheckFields(check), status: check.outcome === "blocked" ? "new" : "ignored" }, check.outcome);
  }

  const recipients = message.match.method === "platform_thread"
    ? await deps.threadRecipients(event.businessId, message.threadId)
    : null;
  const identity = senderIdentity({
    from: message.fromAddress,
    to: message.to,
    cc: message.cc,
    subject: message.subject,
    ownAddress: connection.address,
    replyTo: headers?.replyTo ?? [],
    auth: checkSenderAuthentication({
      provider: connection.provider,
      authenticationResults: headers?.authenticationResults ?? null,
      fromAddress: message.fromAddress,
    }),
    customers,
    platformThreadRecipients: recipients,
  });
  let known = { ...shown, ...precheckFields(check), ...identityFields(identity) };

  if (!mailbox) return finish({ ...known, status: "new", aiError: "mailbox_unavailable" }, "mailbox_unavailable");
  // Provider errors here throw, so the runner tries the event again later.
  const body = await mailbox.getBody(message.providerMessageId, CLASSIFIER_TEXT_CHARS);
  if (!body) return finish({ ...known, status: "ignored", aiError: "message_gone" }, "message_gone");

  // An email that says it is automatic ("do not reply to this email") is sorted like any other but never answered.
  if (!check.neverReply && saysItIsAutomatic(body.text)) {
    check = { ...check, neverReply: true, signals: [...check.signals, "auto_generated"] };
    known = { ...shown, ...precheckFields(check), ...identityFields(identity) };
  }
  const flags = codeFlags(message.subject, body.text);
  // The customer's newest words, apart from the earlier messages their mail app quoted. The newest words decide what
  // this email is; the quoted history is background only (latest-text.ts).
  const { latest, history } = splitQuoted(body.text);
  // The same email delivered again under a new message id is the same email: no second reply, customer or request.
  const contentKey = contentKeyOf(senderKey(event.businessId, message.fromAddress), message.subject, latest);
  const contentAt = message.sentAt ?? now;
  if (contentKey) content = { contentKey, contentAt };
  if (await isDuplicateContent(db, { businessId: event.businessId, connectionId: connection.id, ownRowId: ref.id, contentKey, at: contentAt }).catch(() => false)) {
    return finish({ ...known, status: "ignored", aiError: null }, "duplicate_content");
  }
  // "STOP" or "person" in answer to one of Sophie's replies (§8.5): recorded straight away.
  const command = await applyReplyCommand(db, {
    businessId: event.businessId, connectionId: connection.id, threadId: message.threadId,
    senderKey: senderKey(event.businessId, message.fromAddress), text: body.text,
  }, now).catch(() => null);
  // Reserve before the embedding request as well as classification. A duplicate or
  // non-AI outcome releases this reservation in finish(); a successful workflow
  // consumes the existing one-minute task allowance.
  if (!shadow) {
    const budget = await getAiAllowanceBudget(db, event.businessId, now);
    const usageReservationId = ref.id;
    if (!budget || budget.allowanceMs - budget.usedMs < 60_000) {
      return finish({ ...known, status: "new", aiError: "allowance_unavailable" }, "allowance_unavailable");
    }
    const reserved = await reserveAiAllowance(db, { businessId: event.businessId, id: usageReservationId,
      period: budget.period, allowanceMs: budget.allowanceMs, baselineUsedMs: budget.usedMs,
      reserveMs: 60_000, now });
    if (reserved === "unavailable") return finish({ ...known, status: "new", aiError: "allowance_unavailable" }, "allowance_unavailable");
    allowanceReservationId = usageReservationId;
  }
  const vector = await deps.embed(memoryText(message.subject, body.text)).catch(() => null);
  const examples = vector ? await deps.nearestExamples(event.businessId, vector).catch(() => []) : [];
  // The owner's own types join the list (step 7b).
  const kindList = await classifierKinds(db, event.businessId);
  const answer = await deps.classify({
    sender: { name: message.fromName, address: message.fromAddress },
    subject: message.subject,
    text: latest,
    history,
    attachments: body.attachments.filter((file) => !file.inline).map((file) => ({ name: file.name, type: file.mimeType })),
    hints: {
      knownCustomer: customers.has(message.fromAddress),
      platformThread: check.outcome === "platform_thread" ? (check.document?.type ?? null) : null,
      promotionSignals: check.promotionSignals,
      automatedSender: check.neverReply,
    },
    examples,
    kinds: kindList.options,
  });
  const checked = answer.ok ? applyCodeChecks(answer.value, flags, latest) : null;
  // Danger now: the owner hears at once (U1), and the safety reply goes out (§10.5).
  const safety = isSafetyEmail(checked);
  const result = checked && safety ? { ...checked, urgency: "now" as const } : checked;

  // Types the owner switched off just sit in the inbox (§5.1): no card, no push. Unless something
  // in it needs the owner anyway.
  if (result && settings.kindsOff.includes(result.kind) && result.flags.length === 0 && flags.length === 0) {
    return finish({ ...known, status: "ignored", result, codeFlags: flags }, `kind_off:${result.kind}`);
  }

  // Learned rules (§5). Only an approved rule acts alone, and only when nothing says to ask.
  let ruleFields: Record<string, unknown> = { ruleId: null, ruleVersion: null, ruleActions: null };
  let status: "new" | "auto_done" = "new";
  let code = result ? `sorted:${result.kind}` : "ai_failed";
  if (result) {
    const match = await matchRule(db, {
      businessId: event.businessId,
      result,
      codeFlags: flags,
      senderAddress: message.fromAddress,
      senderIsCustomer: customers.has(message.fromAddress),
      identity: identity.level,
      examples,
    }, now).catch(() => ({ outcome: "none" as const, reason: null }));
    if (match.outcome !== "none") {
      ruleFields = { ruleId: match.rule.id, ruleVersion: match.rule.version, ruleActions: match.rule.actions };
    }
    // A rule that replies acts alone only where automatic replies are allowed (step 8 pilot).
    const repliesAllowed = match.outcome === "none" || !match.rule.actions.some((action) => action.kind === "reply" || action.kind === "resend_document") || emailAutoReplyEnabled(env);
    if (match.outcome === "auto" && repliesAllowed && !shadow && !settings.paused && emailAutoEnabled(env)) {
      // The decision and its event first: a run that dies before the row is written redoes both safely.
      const recorded = await recordRuleDecision(db, {
        businessId: event.businessId,
        triageId: ref.id,
        messageId: event.entityId,
        rule: match.rule,
        senderKey: senderKey(event.businessId, message.fromAddress),
        guessedKind: result.kind,
      }, now);
      await writeAgentEvent(db, { businessId: event.businessId, type: "email.decided", entityId: ref.id }, now);
      ruleFields = { ...ruleFields, decisionId: ref.id, spotCheck: recorded.spotCheck };
      status = "auto_done";
      code = `auto:${result.kind}`;
    } else if (match.outcome === "suggest" && match.reason) {
      ruleFields = { ...ruleFields, ruleReason: match.reason };
    }
  }

  // The thread's owner: this customer, through this mailbox, in this business. Nothing from anyone else in the thread is used.
  const owner = { businessId: event.businessId, threadId: message.threadId, connectionId: connection.id, senderKey: senderKey(event.businessId, message.fromAddress) };
  // "Wednesday morning suits": a reply picking one of the times offered for Sophie's pending request in this
  // thread. The choice is kept on the row; the card suggests putting it first on the request, or Sophie does it
  // herself when the owner lets her book from conversations. Never for a complaint, a flagged or automated email.
  // The name this customer was registered under earlier in the thread, carried onto every reply so the greeting never changes.
  const threadName = result
    ? identity.customerName ?? ((await threadDetails(db, { ...owner, current: result }).catch(() => null))?.customerName || pickCustomerName("", message.fromName) || null)
    : null;
  let timeChoice: { requestId: string; date: string; timeRange: string; offeredAt: number | null } | null = null;
  const choosing = result && status === "new" && !safety && !check.neverReply && command === null
    && result.flags.length === 0 && flags.length === 0
    && !["complaint", "suspicious", "private", "system", "promotion", "quote_request", "supplier_bill", "supplier_other"].includes(result.kind);
  if (choosing) {
    const pending = await threadPendingRequest(db, owner).catch(() => null);
    // The list that was sent, in the order the customer read it: "the second one" means that list.
    const picked = pending ? chooseOffered(`${message.subject}\n${latest}`, pending.offered?.slots ?? pending.slots) : null;
    if (pending && picked) timeChoice = { requestId: pending.id, date: picked.date, timeRange: picked.timeRange, offeredAt: pending.offered?.sentAt ?? null };
  }
  if (timeChoice && result && settings.conversationBooking && !shadow && !settings.paused && emailAutoEnabled(env) && emailAutoReplyEnabled(env)
    && (identity.level !== "none" || identity.auth === "pass")) {
    const decisionRef = db.collection(EMAIL_DECISIONS_COLLECTION).doc(ref.id);
    await db.runTransaction(async (tx) => {
      if ((await tx.get(decisionRef)).exists) return;
      tx.set(decisionRef, {
        businessId: event.businessId, triageId: ref.id, messageId: event.entityId,
        confirmedKind: result.kind, guessedKind: result.kind,
        actions: TIME_CHOICE_ACTIONS, actionsKey: TIME_CHOICE_ACTIONS.map((action) => action.kind).join("|"),
        replyEdited: false, matchedSuggestion: true, senderKey: senderKey(event.businessId, message.fromAddress),
        decidedBy: "sophie", via: "conversation", actionsStatus: "pending", spotCheck: false,
        collected: threadName ? { customerName: threadName } : null,
        decidedAt: Timestamp.fromMillis(now),
      });
    });
    await writeAgentEvent(db, { businessId: event.businessId, type: "email.decided", entityId: ref.id }, now);
    ruleFields = { ...ruleFields, decisionId: ref.id };
    status = "auto_done";
    code = "conversation:time_choice";
  }

  // Booking from a conversation (conversation.ts): the owner let Sophie collect the details and add a pending
  // request herself. Only a trusted sender, nothing flagged, no rule already acting, and never a quote-only request.
  const mayConverse = !!result && status === "new" && !timeChoice
    && !shadow && !settings.paused && settings.conversationBooking && emailAutoEnabled(env) && emailAutoReplyEnabled(env)
    && !safety && !check.neverReply && command === null && result.flags.length === 0 && flags.length === 0
    && (identity.level !== "none" || identity.auth === "pass");
  // The next turn of a conversation Sophie started: the reply gives something she asked for ("I'm in Ryde, 0400…")
  // and asks nothing new. Anything else ("never mind", a question) stays with the owner.
  let continuing: "inspection_request" | "job_request" | null = null;
  if (result && mayConverse && (result.questions ?? []).length === 0 && ["customer_question", "customer_enquiry"].includes(result.kind)) {
    const open = await threadOpenQuestion(db, owner).catch(() => null);
    const stillMissing = missingDetails(result.extracted, null);
    if (open && open.needs.some((need) => !stillMissing.includes(need))) continuing = open.kind;
  }
  const requestKind = continuing ?? (result?.kind === "inspection_request" || result?.kind === "job_request" ? result.kind : null);
  const conversational = mayConverse && requestKind !== null;
  // Two people writing in one thread: whose job it is isn't clear, so Sophie adds nothing herself. The owner decides.
  const shared = conversational ? await threadHasOtherSenders(db, owner).catch(() => true) : false;
  if (conversational && shared) {
    ruleFields = { ...ruleFields, ruleReason: "More than one person has written in this thread, so I haven't added a request. Check whose job this is." };
    code = "conversation:other_senders";
  }
  if (result && conversational && !shared && requestKind) {
    const collected = await threadDetails(db, { ...owner, current: result });
    // One name per customer, kept: a saved record's name first, then the name they were first registered under in
    // this thread (details.ts), then the name their mail account shows. A later email never renames them or asks again.
    const knownName = identity.customerName ?? (pickCustomerName(collected.customerName, message.fromName) || null);
    const needs = missingDetails(collected, knownName);
    if (knownName) { collected.customerName = knownName; ruleFields = { ...ruleFields, threadName: knownName }; }
    const actions = conversationActions(requestKind, needs, identity.level !== "none");
    const decisionRef = db.collection(EMAIL_DECISIONS_COLLECTION).doc(ref.id);
    await db.runTransaction(async (tx) => {
      if ((await tx.get(decisionRef)).exists) return;
      tx.set(decisionRef, {
        businessId: event.businessId,
        triageId: ref.id,
        messageId: event.entityId,
        confirmedKind: requestKind,
        guessedKind: result.kind,
        actions,
        actionsKey: actions.map((action) => action.kind).join("|"),
        replyEdited: false,
        matchedSuggestion: true,
        senderKey: senderKey(event.businessId, message.fromAddress),
        decidedBy: "sophie",
        via: "conversation",
        actionsStatus: "pending",
        spotCheck: false,
        collected,
        missingDetails: needs,
        decidedAt: Timestamp.fromMillis(now),
      });
    });
    await writeAgentEvent(db, { businessId: event.businessId, type: "email.decided", entityId: ref.id }, now);
    ruleFields = { ...ruleFields, decisionId: ref.id };
    status = "auto_done";
    code = needs.length > 0 ? `conversation:ask:${needs.join(",")}` : `conversation:request:${requestKind}`;
  }

  // "Are you open on Saturday?": the day asked about, read now because the body isn't kept (§8.6).
  const hoursFields = result?.kind === "hours_question"
    ? { hoursAsk: askedDay(`${message.subject}
${body.text}`), hoursAsksMore: asksMoreThanHours(body.text) }
    : { hoursAsk: null, hoursAsksMore: false };
  // What one of the owner's own types suggests, for the card.
  const ownKindActions = result ? kindList.custom.find((kind) => kind.kind === result.kind)?.actions ?? null : null;
  // A reply the owner saved and approved for this kind of email (R2, §8.1) is suggested instead of the built-in one.
  const learned = result && !safety ? await approvedTemplateForKind(db, event.businessId, result.kind).catch(() => null) : null;
  const kindActions = learned && result
    ? withLearnedReply(ownKindActions ?? defaultActions(result.kind, {
      friendlyType: result.friendlyType, customerIntent: result.customerIntent, complaintType: result.complaintType,
      documentType: check.document?.type === "quote" || check.document?.type === "invoice" ? check.document.type : null,
    }), customTemplateRef(learned.id))
    : ownKindActions;
  // §8.3a: a general question is answered from published knowledge, for the owner to read and send.
  // Only a plain, unflagged enquiry from a real person that no rule has already settled. A failure
  // here never fails the sort: the card is simply the ordinary one.
  let grounded: (GroundedDraft & { at: number }) | null = null;
  if (
    result && result.kind === "customer_enquiry" && status === "new" && !safety && !check.neverReply
    && result.flags.length === 0 && flags.length === 0 && command === null
    && deps.groundedDraft && emailGroundedDraftsEnabled(env)
  ) {
    const draft = await deps.groundedDraft({ businessId: event.businessId, subject: message.subject, text: body.text, questions: result.questions })
      .catch((error): GroundedDraft => { console.error("[ai/email] grounded draft failed", (error as Error)?.name); return { status: "none", reason: "ai_failed" }; });
    grounded = { ...draft, at: now };
  }
  // With a draft, the suggested reply is the answer instead of "we'll get back to you". The owner's own
  // saved reply for this type (R2) keeps priority, and so does one of the owner's own types.
  let suggestedActions = timeChoice && status === "new" ? TIME_CHOICE_ACTIONS : kindActions;
  if (grounded?.status === "ready" && result) {
    const base = kindActions ?? defaultActions(result.kind, {
      friendlyType: result.friendlyType, customerIntent: result.customerIntent, complaintType: result.complaintType,
      documentType: check.document?.type === "quote" || check.document?.type === "invoice" ? check.document.type : null,
    });
    const swapped = base.map((action): EmailAction => action.kind === "reply" && action.template === "enquiry_received" ? { kind: "reply", template: "grounded_answer" } : action);
    if (swapped.some((action, index) => action !== base[index])) suggestedActions = swapped;
  }
  // "What times do you have next week?" and no knowledge answer: the suggested reply lists the calendar's free
  // times (reply.ts falls back to "tell us more" when none are free). Never when knowledge already answered.
  if (result?.kind === "customer_enquiry" && result.asksAvailability && grounded?.status !== "ready" && !timeChoice) {
    const base = suggestedActions ?? kindActions ?? defaultActions(result.kind, { friendlyType: result.friendlyType, customerIntent: result.customerIntent, complaintType: result.complaintType });
    const swapped = base.map((action): EmailAction => action.kind === "reply" && action.template === "enquiry_received" ? { kind: "reply", template: "availability_answer" } : action);
    if (swapped.some((action, index) => action !== base[index])) suggestedActions = swapped;
  }
  // The owner let Sophie answer these herself (§8.4): the decision and its event first, like a rule's, so a
  // run that dies before the row is written redoes both safely. Never in practice mode or while paused.
  // The send is checked again when it runs, and anything the reply gate refuses goes back to a card.
  if (
    result && grounded?.status === "ready" && status === "new" && !shadow && !settings.paused
    && settings.groundedAutoSend && emailGroundedAutoSendEnabled(env)
  ) {
    // A stranger whose email passed the provider's own authentication is registered as a customer on her own
    // (no invite), when the email gives a name and phone. Anyone else, or a spoofable From, is not.
    const registerStranger = identity.level === "none" && identity.auth === "pass" && !check.neverReply;
    await recordGroundedDecision(db, {
      businessId: event.businessId, triageId: ref.id, messageId: event.entityId,
      senderKey: senderKey(event.businessId, message.fromAddress), guessedKind: result.kind, customerName: threadName,
      register: registerStranger ? { fullName: pickCustomerName(result.extracted.customerName, message.fromName) || result.extracted.customerName || message.fromName, phone: result.extracted.phone } : null,
    }, now);
    await writeAgentEvent(db, { businessId: event.businessId, type: "email.decided", entityId: ref.id }, now);
    ruleFields = { ...ruleFields, decisionId: ref.id };
    status = "auto_done";
    code = "auto:grounded_answer";
  }
  // "Any appointments next week?" with no knowledge answer: under the same switch as booking from conversations,
  // Sophie sends the free times herself. One question only, so she never sends half an answer. With no free times
  // to list, the action hands it back to the owner (actions/index.ts).
  if (
    result && result.kind === "customer_enquiry" && mayConverse && status === "new" && emailOfferTimesInReply(env) && (result.questions ?? []).length <= 1
    && suggestedActions?.some((action) => action.kind === "reply" && action.template === "availability_answer")
  ) {
    const decisionRef = db.collection(EMAIL_DECISIONS_COLLECTION).doc(ref.id);
    await db.runTransaction(async (tx) => {
      if ((await tx.get(decisionRef)).exists) return;
      tx.set(decisionRef, {
        businessId: event.businessId, triageId: ref.id, messageId: event.entityId,
        confirmedKind: result.kind, guessedKind: result.kind,
        actions: AVAILABILITY_ACTIONS, actionsKey: AVAILABILITY_ACTIONS.map((action) => action.kind).join("|"),
        replyEdited: false, matchedSuggestion: true, senderKey: senderKey(event.businessId, message.fromAddress),
        decidedBy: "sophie", via: "conversation", actionsStatus: "pending", spotCheck: false,
        collected: threadName ? { customerName: threadName } : null,
        decidedAt: Timestamp.fromMillis(now),
      });
    });
    await writeAgentEvent(db, { businessId: event.businessId, type: "email.decided", entityId: ref.id }, now);
    ruleFields = { ...ruleFields, decisionId: ref.id };
    status = "auto_done";
    code = "conversation:availability";
  }
  // A complaint about timing, unfinished work, quality or no update, when the owner let Sophie acknowledge them (complaint-ack.ts):
  // the fixed "passed on" reply, a case and a notice. Never for damage, conduct, billing or safety, a flagged or automatic email,
  // or a sender she can't trust. The reply gate and every switch are checked again when it runs.
  const ackWhy = result && result.kind === "complaint" && status === "new" && !safety
    ? acknowledgeBlockedReason({
      complaintType: result.complaintType, switchedOn: settings.complaintAcknowledge, paused: settings.paused, practiceMode: shadow,
      platformAllows: emailAutoEnabled(env) && emailAutoReplyEnabled(env) && emailComplaintsEnabled(env),
      automaticSender: check.neverReply, stopCommand: command !== null,
      flags: [...result.flags, ...flags], senderTrusted: identity.level !== "none" || identity.auth === "pass",
    })
    : "skip";
  if (result && ackWhy === null) {
    // The owner's own complaint guide, when it is in their published knowledge (complaint-ack.ts).
    let useGuide = false;
    if (deps.groundedDraft && emailGroundedDraftsEnabled(env)) {
      const draft = await deps.groundedDraft({ businessId: event.businessId, subject: message.subject, text: body.text, questions: result.questions })
        .catch((): GroundedDraft => ({ status: "none", reason: "ai_failed" }));
      if (complaintGuideDraftUsable(draft)) { grounded = { ...draft, at: now }; useGuide = true; }
    }
    await recordAcknowledgeDecision(db, {
      businessId: event.businessId, triageId: ref.id, messageId: event.entityId,
      senderKey: senderKey(event.businessId, message.fromAddress), guessedKind: result.kind, useGuide,
    }, now);
    await writeAgentEvent(db, { businessId: event.businessId, type: "email.decided", entityId: ref.id }, now);
    ruleFields = { ...ruleFields, decisionId: ref.id };
    status = "auto_done";
    code = "auto:complaint_ack";
  } else if (ackWhy && ackWhy !== "skip") {
    // The card says why Sophie didn't act, so the owner never has to guess.
    ruleFields = { ...ruleFields, ruleReason: ackWhy };
  }
  // Routine mail (promotions, supplier notices, automatic notices) is filed by Sophie when the owner let her (routine-auto.ts):
  // nothing is sent to anyone, and nothing flagged is ever filed without the owner.
  if (
    result && status === "new" && isRoutineKind(result.kind) && !safety && !shadow && !settings.paused && settings.routineMail
    && emailAutoEnabled(env) && command === null && result.flags.length === 0 && flags.length === 0
  ) {
    await recordRoutineDecision(db, {
      businessId: event.businessId, triageId: ref.id, messageId: event.entityId,
      senderKey: senderKey(event.businessId, message.fromAddress), kind: result.kind,
    }, now);
    await writeAgentEvent(db, { businessId: event.businessId, type: "email.decided", entityId: ref.id }, now);
    ruleFields = { ...ruleFields, decisionId: ref.id };
    status = "auto_done";
    code = `auto:routine:${result.kind}`;
  }
  const sorted = await finish({
    ...known,
    ...ruleFields,
    timeChoice,
    kindActions: suggestedActions,
    groundedDraft: grounded,
    safety,
    ...hoursFields,
    replyCommand: command,
    status,
    result,
    // An AI failure still makes a row: step 5 turns it into a manual card (T20).
    aiError: answer.ok ? null : answer.reason,
    codeFlags: flags,
    similarExampleIds: examples.map((example) => example.id),
    examplesAgree: examplesAgree(examples),
    // Kept so the owner's decision can join the memory without embedding the email again.
    memoryVector: vector ? FieldValue.vector(vector) : null,
    memoryModel: vector ? deps.embeddingModel : null,
  }, code);
  // After the row is written, so the safety reply finds it.
  if (safety && !shadow) {
    await writeAgentEvent(db, { businessId: event.businessId, type: "email.safety", entityId: ref.id }, now);
  }
  return sorted;
}

/** The `email.received` handler. `makeDeps` gets the runner's Firestore and the owner to notify. */
export function emailReceivedHandler(makeDeps: (db: Firestore, ownerUid: string) => TriageDeps): AgentHandler {
  return (context) => triageEmail(makeDeps(context.db, context.principal.ownerUid), context.event, context.now);
}
