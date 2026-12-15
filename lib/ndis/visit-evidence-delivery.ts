import { CAREPLUS_TRADE_SYNC_PAUSED } from "@/lib/integrations/careplus/outbound-policy";
import { getNdisGroup } from "@/lib/ndis/catalogue";
import {
  CHECKLIST_RESULTS,
  checklistTemplateFor,
  VISIT_EVIDENCE_EVENT_TYPE,
  visitEvidenceEventId,
  type EvidenceRevision,
} from "@/lib/ndis/visit-checklist";
import { isNdisVisit, type NdisVisitScope } from "@/lib/ndis/visit-scope";

/**
 * Delivery of approved NDIS visit evidence to CarePlus (T05). Pure: safe on
 * client and server.
 *
 * Trade checks a queued revision again right before every send, so only
 * approved, in-scope evidence leaves the outbox, whatever queued it. The card
 * then shows CarePlus's receipt for that exact revision, or why it didn't
 * arrive. Visit, evidence and delivery status stay separate.
 */

// ---------------------------------------------------------------------------
// Send check
// ---------------------------------------------------------------------------

export const EVIDENCE_SEND_PROBLEM_CODES = [
  "evidence_changed",
  "evidence_not_found",
  "evidence_not_approved",
  "visit_not_found",
  "visit_closed",
  "visit_out_of_scope",
  "group_not_active",
] as const;
export type EvidenceSendProblemCode = (typeof EVIDENCE_SEND_PROBLEM_CODES)[number];

export type EvidenceSendProblem = { code: EvidenceSendProblemCode; message: string };

export function isEvidenceSendProblemCode(value: unknown): value is EvidenceSendProblemCode {
  return typeof value === "string" && (EVIDENCE_SEND_PROBLEM_CODES as readonly string[]).includes(value);
}

/** What Trade knows right now about the visit and the revision being sent. */
export type EvidenceSendFacts = {
  businessId: string;
  revision: EvidenceRevision | null;
  visit: { businessId: string; status: string; scope: NdisVisitScope | null } | null;
  /** Groups Active for the workspace right now. */
  activeCodes: readonly string[];
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** The visit and revision an evidence event is about, or null if it isn't one. */
export function evidenceEventTarget(body: unknown): { jobId: string; revision: number } | null {
  const payload = record(body);
  const source = record(payload?.source);
  if (!payload || payload.eventType !== VISIT_EVIDENCE_EVENT_TYPE || !source) return null;
  const jobId = source.recordId;
  const revision = source.revision;
  if (typeof jobId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(jobId)) return null;
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) return null;
  return { jobId, revision };
}

function groupName(code: string): string {
  const group = getNdisGroup(code);
  return group ? `NDIS ${group.code} ${group.label}` : `NDIS ${code}`;
}

/**
 * True when the queued body carries exactly the approved revision: the same
 * group, scope, template and answers, and only that group's checklist tasks.
 */
export function evidenceBodyMatchesRevision(body: unknown, revision: EvidenceRevision): boolean {
  const payload = record(body);
  const data = record(payload?.record);
  const template = checklistTemplateFor(revision.groupCode);
  if (!payload || !data || !template) return false;
  if (payload.eventId !== visitEvidenceEventId(revision.jobId, revision.revision)) return false;
  if (
    data.groupCode !== revision.groupCode ||
    data.scopeVersion !== revision.scopeVersion ||
    data.templateId !== revision.templateId ||
    data.templateVersion !== revision.templateVersion ||
    data.revision !== revision.revision ||
    revision.templateId !== template.id
  ) {
    return false;
  }
  const items = Array.isArray(data.items) ? data.items : null;
  if (!items || items.length !== template.items.length || revision.items.length !== template.items.length) {
    return false;
  }
  return template.items.every((task, index) => {
    const sent = record(items[index]);
    const kept = revision.items[index];
    return (
      Boolean(sent) &&
      kept?.key === task.key &&
      sent!.key === task.key &&
      typeof kept.result === "string" &&
      (CHECKLIST_RESULTS as readonly string[]).includes(kept.result) &&
      sent!.result === kept.result &&
      sent!.reason === kept.reason
    );
  });
}

/**
 * Why this evidence must not be sent right now, or null. Checked when it is
 * queued and again right before every delivery attempt.
 */
export function visitEvidenceSendProblem(body: unknown, facts: EvidenceSendFacts): EvidenceSendProblem | null {
  const target = evidenceEventTarget(body);
  if (!target || record(body)?.businessId !== facts.businessId) {
    return { code: "evidence_changed", message: "What's queued isn't approved visit evidence for this business, so nothing was sent." };
  }
  const { revision } = facts;
  if (
    !revision ||
    revision.businessId !== facts.businessId ||
    revision.jobId !== target.jobId ||
    revision.revision !== target.revision
  ) {
    return {
      code: "evidence_not_found",
      message: `Trade can't find revision ${target.revision} of this visit's evidence, so nothing was sent.`,
    };
  }
  const approved =
    (revision.status === "approved" || revision.status === "superseded") && revision.review?.decision === "approved";
  if (!approved) {
    return {
      code: "evidence_not_approved",
      message: `Revision ${revision.revision} isn't approved, so nothing was sent. Only approved evidence goes to CarePlus.`,
    };
  }
  if (!evidenceBodyMatchesRevision(body, revision)) {
    return {
      code: "evidence_changed",
      message: `What's queued doesn't match approved revision ${revision.revision}, so nothing was sent.`,
    };
  }
  const visit = facts.visit;
  if (!visit || visit.businessId !== facts.businessId) {
    return { code: "visit_not_found", message: "This visit is no longer in Trade, so its evidence wasn't sent." };
  }
  if (visit.status === "missed" || visit.status === "cancelled") {
    return {
      code: "visit_closed",
      message: `This visit is now marked ${visit.status}, so its evidence wasn't sent.`,
    };
  }
  const name = groupName(revision.groupCode);
  const scope = visit.scope;
  if (!scope || !isNdisVisit(scope) || scope.groupCode !== revision.groupCode) {
    return {
      code: "visit_out_of_scope",
      message: `This visit is no longer scoped to ${name}, so its evidence wasn't sent.`,
    };
  }
  if (scope.status !== "scoped") {
    return {
      code: "visit_out_of_scope",
      message: "This visit's NDIS scope needs review. Send the evidence again once a scheduler confirms it.",
    };
  }
  if (!facts.activeCodes.includes(revision.groupCode)) {
    return {
      code: "group_not_active",
      message: `${name} isn't active for your workspace right now, so nothing was sent. Send it again once it's active.`,
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// What the outbox knows
// ---------------------------------------------------------------------------

export type OutboxFacts = {
  status: string;
  careplusRecordId: string | null;
  receiptSourceRecordId: string | null;
  receiptSourceRevision: number | null;
  /** The last failure as a sentence, or CarePlus's message on a receipt. */
  lastErrorCode: string | null;
  /** The last failure as a code: timeout, unreachable, http_422, group_not_active… */
  lastErrorKind?: string | null;
  lastStatus?: number | null;
  processingStatus?: string | null;
  corrections?: ReadonlyArray<{ field: string; message: string }>;
  attempts?: number;
  nextAttemptAt?: number | null;
  sentAt?: number | null;
} | null;

// ---------------------------------------------------------------------------
// Delivery view
// ---------------------------------------------------------------------------

export type EvidenceDeliveryState =
  | "not_ready"
  | "held"
  | "queued"
  | "retrying"
  | "awaiting_receipt"
  | "received"
  | "failed";

export const EVIDENCE_DELIVERY_LABELS: Record<EvidenceDeliveryState, string> = {
  not_ready: "Not ready",
  held: "Held",
  queued: "Queued",
  retrying: "Retrying",
  awaiting_receipt: "Awaiting receipt",
  received: "Received",
  failed: "Not delivered",
};

export type EvidenceReceipt = {
  /** CarePlus's own ID for the stored record. */
  careplusRecordId: string;
  status: string;
  statusLabel: string;
  /** When Trade got the receipt. */
  receivedAt: number | null;
};

export type EvidenceDeliveryProblem = {
  title: string;
  detail: string;
  /** What happens next, or what to do. */
  nextStep: string;
  /** When Trade tries again by itself, if it will. */
  retryAt: number | null;
  attempts: number;
};

export type EvidenceDelivery = {
  state: EvidenceDeliveryState;
  label: string;
  detail: string;
  receipt: EvidenceReceipt | null;
  problem: EvidenceDeliveryProblem | null;
  /** A supervisor may queue it again: held in Trade, or the delivery stopped. */
  canSendAgain: boolean;
};

export const RECEIPT_STATUS_LABELS: Record<string, string> = {
  pending_review: "Stored for provider review",
  applied: "Applied in CarePlus",
  processed: "Stored in CarePlus",
  duplicate: "Already stored in CarePlus",
};

const SEND_AGAIN = "Fix this, then send it again.";

function clip(text: string, max = 300): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** A failed or retried delivery in plain words. Never a raw code or setting name. */
export function deliveryFailure(outbox: NonNullable<OutboxFacts>): { title: string; detail: string } {
  const kind = outbox.lastErrorKind ?? "";
  const message = clip(outbox.lastErrorCode ?? "");
  const status = outbox.lastStatus ?? 0;
  if (isEvidenceSendProblemCode(kind)) {
    return { title: "Held in Trade", detail: message || "Trade stopped this before sending it." };
  }
  if (kind === CAREPLUS_TRADE_SYNC_PAUSED || message === CAREPLUS_TRADE_SYNC_PAUSED) {
    return { title: "Sending is paused", detail: "Trade's sending to CarePlus is paused for this record, so nothing was sent." };
  }
  if (kind === "secret_missing") {
    return { title: "Connection not set up", detail: "The CarePlus connection isn't configured on this server, so nothing was sent." };
  }
  if (kind === "timeout" || status === 408) {
    return { title: "CarePlus didn't answer in time", detail: "CarePlus took too long to answer." };
  }
  if (
    kind === "unreachable" ||
    kind === "network_error" ||
    message === "network_error" ||
    /could not reach careplus/i.test(message)
  ) {
    return { title: "Couldn't reach CarePlus", detail: "Trade couldn't reach CarePlus." };
  }
  if (status === 401 || status === 403) {
    return {
      title: "CarePlus refused the connection",
      detail: "CarePlus didn't accept Trade's signed request. Support needs to check the connection.",
    };
  }
  if (status === 429 || kind === "rate_limited") {
    return { title: "CarePlus is busy", detail: "CarePlus asked Trade to slow down." };
  }
  if (status >= 500) {
    return { title: "CarePlus had a problem", detail: "CarePlus couldn't take it right now." };
  }
  if (status >= 400) {
    return { title: "CarePlus refused it", detail: message || "CarePlus refused the evidence." };
  }
  return { title: "Not delivered", detail: message || "The delivery stopped. Support can check it." };
}

function view(
  state: EvidenceDeliveryState,
  detail: string,
  extra: Partial<Pick<EvidenceDelivery, "receipt" | "problem" | "canSendAgain">> = {},
): EvidenceDelivery {
  return {
    state,
    label: EVIDENCE_DELIVERY_LABELS[state],
    detail,
    receipt: extra.receipt ?? null,
    problem: extra.problem ?? null,
    canSendAgain: extra.canSendAgain ?? false,
  };
}

function problem(
  title: string,
  detail: string,
  nextStep: string,
  outbox: OutboxFacts,
  retryAt: number | null = null,
): EvidenceDeliveryProblem {
  return { title, detail, nextStep, retryAt, attempts: outbox?.attempts ?? 0 };
}

/**
 * Where an approved revision is on its way to CarePlus. Received only when
 * CarePlus's receipt names this visit and this exact revision; a transport
 * acknowledgement alone never counts.
 */
export function evidenceDelivery(
  revision: Pick<EvidenceRevision, "jobId" | "revision" | "status" | "sync">,
  outbox: OutboxFacts,
): EvidenceDelivery {
  if (revision.status !== "approved" && revision.status !== "superseded") {
    return view("not_ready", "Sent to CarePlus only after a supervisor approves it.");
  }
  // Only the current approval is ever queued again; a superseded one keeps its trail.
  const current = revision.status === "approved";
  if (!revision.sync) {
    const detail = "Not sent to CarePlus.";
    return view("held", detail, {
      problem: problem("Not sent", "The approval finished but the evidence never reached Trade's outbox.", SEND_AGAIN, outbox),
      canSendAgain: current,
    });
  }
  // Held, unless the outbox has since moved on (support queued it again from the outbox list).
  if (revision.sync.state === "held" && (!outbox || outbox.status === "failed")) {
    const detail = revision.sync.reason ?? "Held. Nothing was sent.";
    return view("held", detail, {
      problem: problem("Held in Trade", detail, SEND_AGAIN, outbox),
      canSendAgain: current,
    });
  }
  if (!outbox) return view("queued", "Waiting for CarePlus.");

  switch (outbox.status) {
    case "pending":
      return view("queued", "Queued in Trade's outbox for CarePlus.");
    case "retry": {
      const failure = deliveryFailure(outbox);
      return view("retrying", `${failure.detail} Trade will try again automatically.`, {
        problem: problem(failure.title, failure.detail, "Trade will try again automatically.", outbox, outbox.nextAttemptAt ?? null),
      });
    }
    case "awaiting_receipt":
      return view("awaiting_receipt", "CarePlus accepted it. Waiting for CarePlus to confirm.");
    case "failed": {
      const failure = deliveryFailure(outbox);
      return view("failed", failure.detail, {
        problem: problem(failure.title, failure.detail, SEND_AGAIN, outbox),
        canSendAgain: current,
      });
    }
    case "sent":
      break;
    default:
      return view("queued", "Waiting for CarePlus to confirm.");
  }

  const processing = outbox.processingStatus ?? "";
  if (processing === "rejected" || processing === "correction_required") {
    const reasons = (outbox.corrections ?? []).map((row) => row.message).filter(Boolean);
    const detail = clip(reasons.join(" ") || outbox.lastErrorCode || "CarePlus didn't store it.");
    const title = processing === "rejected" ? "CarePlus rejected it" : "CarePlus asked for a correction";
    return view("failed", detail, {
      problem: problem(title, detail, "Start a correction in Trade, or ask support.", outbox),
    });
  }
  if (
    outbox.careplusRecordId &&
    outbox.receiptSourceRecordId === revision.jobId &&
    outbox.receiptSourceRevision === revision.revision
  ) {
    const status = processing || "processed";
    const statusLabel = RECEIPT_STATUS_LABELS[status] ?? "Stored in CarePlus";
    return view("received", `CarePlus confirmed this exact revision. ${statusLabel}.`, {
      receipt: { careplusRecordId: outbox.careplusRecordId, status, statusLabel, receivedAt: outbox.sentAt ?? null },
    });
  }
  const detail = "CarePlus's receipt doesn't match this revision. Support will check it.";
  return view("failed", detail, {
    problem: problem("Receipt doesn't match", detail, "Support will check it.", outbox),
  });
}

/** Whether this person may queue this revision again from the card. */
export function canSendEvidenceAgain(
  isSupervisor: boolean,
  revision: Pick<EvidenceRevision, "jobId" | "revision" | "status" | "sync">,
  outbox: OutboxFacts,
): boolean {
  return isSupervisor && revision.status === "approved" && evidenceDelivery(revision, outbox).canSendAgain;
}

// ---------------------------------------------------------------------------
// Short status, kept for app versions that read syncState and syncDetail
// ---------------------------------------------------------------------------

export type EvidenceSyncState = "not_ready" | "queued" | "received" | "failed" | "paused";

export const EVIDENCE_SYNC_LABELS: Record<EvidenceSyncState, string> = {
  not_ready: "Not ready",
  queued: "Pending",
  received: "Received",
  failed: "Failed",
  paused: "Held",
};

export function evidenceSyncState(
  revision: Pick<EvidenceRevision, "jobId" | "revision" | "status" | "sync">,
  outbox: OutboxFacts,
): { state: EvidenceSyncState; detail: string } {
  const delivery = evidenceDelivery(revision, outbox);
  let state: EvidenceSyncState;
  switch (delivery.state) {
    case "not_ready":
      state = "not_ready";
      break;
    case "held":
      state = revision.sync ? "paused" : "not_ready";
      break;
    case "received":
      state = "received";
      break;
    case "failed":
      state = "failed";
      break;
    default:
      state = "queued";
  }
  return { state, detail: delivery.detail };
}
