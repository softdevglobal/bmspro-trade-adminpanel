import { getNdisGroup } from "@/lib/ndis/catalogue";
import { isNdisVisit, type NdisVisitScope } from "@/lib/ndis/visit-scope";

/**
 * NDIS visit checklist and review (R04 §03, T04). Pure: safe on client and
 * server. The worker records each task, a different authorised person returns
 * or approves the exact revision, and nothing is ever deleted: a return or a
 * correction makes a new revision and an approved correction supersedes the
 * earlier approval. Visit status, evidence status and sync status stay
 * separate.
 */

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export type ChecklistTemplateItem = { key: string; label: string };

export type ChecklistTemplate = {
  id: string;
  version: number;
  groupCode: string;
  title: string;
  items: readonly ChecklistTemplateItem[];
};

/** Versioned. Change the version, never the meaning of an existing key. */
export const VISIT_CHECKLIST_TEMPLATES: Readonly<Record<string, ChecklistTemplate>> = {
  "0120": {
    id: "ndis-0120-household-tasks",
    version: 1,
    groupCode: "0120",
    title: "Household tasks visit",
    items: [
      { key: "tasks_confirmed", label: "Confirmed today's household tasks with the person or their representative" },
      { key: "kitchen", label: "Kitchen cleaned: benches, sink and stovetop" },
      { key: "bathroom", label: "Bathroom and toilet cleaned" },
      { key: "floors", label: "Floors vacuumed or mopped" },
      { key: "rubbish", label: "Rubbish and recycling taken out" },
      { key: "laundry", label: "Laundry or bed linen done as agreed" },
      { key: "hazards", label: "Home checked for hazards; any concern reported to the supervisor" },
      { key: "secure", label: "Home left clean, safe and secure" },
    ],
  },
};

export function checklistTemplateFor(groupCode: string | null | undefined): ChecklistTemplate | null {
  return (groupCode && VISIT_CHECKLIST_TEMPLATES[groupCode]) || null;
}

// ---------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------

export const CHECKLIST_RESULTS = ["done", "not_done", "not_applicable"] as const;
export type ChecklistResult = (typeof CHECKLIST_RESULTS)[number];

export const CHECKLIST_RESULT_LABELS: Record<ChecklistResult, string> = {
  done: "Done",
  not_done: "Not done",
  not_applicable: "Not applicable",
};

export const CHECKLIST_REASON_MAX = 280;
export const REVIEW_NOTE_MAX = 500;
export const AMENDMENT_REASON_MAX = 280;

export type ChecklistEntry = {
  key: string;
  result: ChecklistResult | null;
  /** Required for Not done and Not applicable. No health or personal details. */
  reason: string;
};

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

export function emptyEntries(template: ChecklistTemplate): ChecklistEntry[] {
  return template.items.map((item) => ({ key: item.key, result: null, reason: "" }));
}

/**
 * Reads entries in template order. Unknown keys are dropped and a missing
 * item reads as unanswered, so a browser can never add or rename a task.
 */
export function normaliseEntries(raw: unknown, template: ChecklistTemplate): ChecklistEntry[] {
  const byKey = new Map<string, Record<string, unknown>>();
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (entry && typeof entry === "object" && typeof (entry as { key?: unknown }).key === "string") {
        byKey.set((entry as { key: string }).key, entry as Record<string, unknown>);
      }
    }
  }
  return template.items.map((item) => {
    const entry = byKey.get(item.key);
    const result =
      typeof entry?.result === "string" && (CHECKLIST_RESULTS as readonly string[]).includes(entry.result)
        ? (entry.result as ChecklistResult)
        : null;
    return { key: item.key, result, reason: cleanText(entry?.reason, CHECKLIST_REASON_MAX) };
  });
}

export function needsReason(result: ChecklistResult | null): boolean {
  return result === "not_done" || result === "not_applicable";
}

/** What still stops a submission, one line per task. Empty when ready. */
export function submitProblems(
  entries: readonly ChecklistEntry[],
  template: Pick<ChecklistTemplate, "items">,
): string[] {
  const problems: string[] = [];
  for (const item of template.items) {
    const entry = entries.find((row) => row.key === item.key);
    if (!entry?.result) problems.push(`Answer “${item.label}”.`);
    else if (needsReason(entry.result) && !entry.reason) {
      problems.push(`Give a reason for “${item.label}” (${CHECKLIST_RESULT_LABELS[entry.result]}).`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Revisions
// ---------------------------------------------------------------------------

export const EVIDENCE_STATUSES = ["draft", "submitted", "returned", "approved", "superseded"] as const;
export type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];

export const EVIDENCE_STATUS_LABELS: Record<EvidenceStatus, string> = {
  draft: "Draft",
  submitted: "Submitted for review",
  returned: "Returned",
  approved: "Approved",
  superseded: "Superseded",
};

export type EvidencePerson = { uid: string; name: string | null; role: string };

export type EvidenceReview = {
  decision: "returned" | "approved";
  reviewer: EvidencePerson;
  at: number;
  note: string;
  /** Items sent back, each with the reviewer's reason. */
  returnedItems: Array<{ key: string; reason: string }>;
};

export type EvidenceSyncRecord = {
  eventId: string;
  /** queued: handed to the signed outbox. held: not sent, with the reason. */
  state: "queued" | "held";
  reason: string | null;
  at: number;
};

export type EvidenceRevision = {
  jobId: string;
  businessId: string;
  revision: number;
  status: EvidenceStatus;
  templateId: string;
  templateVersion: number;
  groupCode: string;
  /** The visit scope version this revision was recorded under; frozen at submit. */
  scopeVersion: number;
  items: ChecklistEntry[];
  author: EvidencePerson;
  createdAt: number | null;
  updatedAt: number | null;
  submittedAt: number | null;
  /** Set when this revision corrects an approved one. */
  amendmentOf: number | null;
  amendmentReason: string | null;
  review: EvidenceReview | null;
  supersededBy: number | null;
  supersededAt: number | null;
  sync: EvidenceSyncRecord | null;
};

export type EvidenceHead = {
  latestRevision: number;
  latestStatus: EvidenceStatus;
  approvedRevision: number | null;
};

/** Newest first. */
export function sortRevisions(revisions: readonly EvidenceRevision[]): EvidenceRevision[] {
  return [...revisions].sort((a, b) => b.revision - a.revision);
}

export function latestRevision(revisions: readonly EvidenceRevision[]): EvidenceRevision | null {
  return sortRevisions(revisions)[0] ?? null;
}

export function approvedRevision(revisions: readonly EvidenceRevision[]): EvidenceRevision | null {
  return sortRevisions(revisions).find((row) => row.status === "approved") ?? null;
}

export function evidenceHead(revisions: readonly EvidenceRevision[]): EvidenceHead | null {
  const latest = latestRevision(revisions);
  if (!latest) return null;
  return {
    latestRevision: latest.revision,
    latestStatus: latest.status,
    approvedRevision: approvedRevision(revisions)?.revision ?? null,
  };
}

export function parseEvidenceHead(raw: unknown): EvidenceHead | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;
  const latest = data.latestRevision;
  const status = data.latestStatus;
  if (typeof latest !== "number" || !Number.isInteger(latest) || latest < 1) return null;
  if (typeof status !== "string" || !(EVIDENCE_STATUSES as readonly string[]).includes(status)) return null;
  const approved = data.approvedRevision;
  return {
    latestRevision: latest,
    latestStatus: status as EvidenceStatus,
    approvedRevision: typeof approved === "number" && Number.isInteger(approved) ? approved : null,
  };
}

/**
 * Once any revision has been submitted, the visit's scope is frozen: only
 * re-confirming the same group is allowed, never a new group or Standard.
 */
export function evidenceLocksScope(head: EvidenceHead | null | undefined): boolean {
  if (!head) return false;
  return head.latestStatus !== "draft" || head.approvedRevision !== null || head.latestRevision > 1;
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

export type EvidenceViewer = { uid: string; role: "owner" | "admin" | "staff" };

export type EvidenceVisitFacts = {
  status: string;
  scheduledDate: string | null;
  /** Today in the business time zone (YYYY-MM-DD). */
  today: string;
  assignedUid: string | null;
  scope: NdisVisitScope | null;
  /** Groups Active for the workspace right now. */
  activeCodes: readonly string[];
};

export type EvidenceDecision<T = undefined> =
  | ({ ok: true } & (T extends undefined ? object : { value: T }))
  | { ok: false; status: number; error: string };

function fail(status: number, error: string): { ok: false; status: number; error: string } {
  return { ok: false, status, error };
}

export function isSupervisorRole(role: string): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Why the visit can't take evidence right now, or null. Checked for every
 * worker write and again at approval.
 */
export function visitEvidenceBlocker(visit: EvidenceVisitFacts): string | null {
  const scope = visit.scope;
  if (!scope || !isNdisVisit(scope)) {
    return "This visit is Standard Trade. Only a visit scoped as NDIS work has an NDIS checklist.";
  }
  const group = getNdisGroup(scope.groupCode ?? "");
  const name = group ? `${group.code} ${group.label}` : scope.groupCode;
  if (scope.status !== "scoped") {
    return "This visit's NDIS scope needs review. A scheduler must confirm it before evidence can be recorded or approved.";
  }
  if (!visit.activeCodes.includes(scope.groupCode ?? "")) {
    return `${name} is not active for your workspace right now, so evidence can't be recorded or approved.`;
  }
  if (!checklistTemplateFor(scope.groupCode)) {
    return `There is no released checklist for ${name} yet.`;
  }
  if (visit.status === "missed" || visit.status === "cancelled") {
    return "A missed or cancelled visit never gets completed visit evidence.";
  }
  if (visit.status === "awaiting" || !visit.scheduledDate) {
    return "Schedule the visit before recording evidence.";
  }
  if (visit.status === "scheduled" && visit.scheduledDate > visit.today) {
    return "The checklist opens on the day of the visit.";
  }
  return null;
}

export type EvidencePermissions = {
  isWorker: boolean;
  isSupervisor: boolean;
  /** The worker can edit the current draft or start one. */
  canRecord: boolean;
  canSubmit: boolean;
  canReview: boolean;
  canStartCorrection: boolean;
  canResend: boolean;
  /** Why the worker can't record, shown instead of a disabled button. */
  recordBlocker: string | null;
  /** Why this person can't review the submitted revision. */
  reviewBlocker: string | null;
};

export function evidencePermissions(
  viewer: EvidenceViewer,
  visit: EvidenceVisitFacts,
  revisions: readonly EvidenceRevision[],
): EvidencePermissions {
  const latest = latestRevision(revisions);
  const isWorker = Boolean(visit.assignedUid) && visit.assignedUid === viewer.uid;
  const isSupervisor = isSupervisorRole(viewer.role);
  const blocker = visitEvidenceBlocker(visit);

  let recordBlocker: string | null = null;
  if (!isWorker) recordBlocker = "Only the worker assigned to this visit records its checklist.";
  else if (blocker) recordBlocker = blocker;
  else if (latest?.status === "submitted") recordBlocker = "Submitted. Waiting for a supervisor to review it.";
  else if (latest?.status === "approved") recordBlocker = "Approved. Start a correction if something needs to change.";
  // A draft left by a previously assigned worker stays in the history; the
  // current worker starts a fresh revision rather than editing it.
  const canRecord = recordBlocker === null;

  let reviewBlocker: string | null = null;
  if (!isSupervisor) reviewBlocker = "Only the business owner or an admin can review visit evidence.";
  else if (latest?.status !== "submitted") reviewBlocker = "Nothing is waiting for review.";
  else if (latest.author.uid === viewer.uid) {
    reviewBlocker = "You recorded this visit. A second authorised reviewer must return or approve it.";
  } else if (blocker) reviewBlocker = blocker;

  return {
    isWorker,
    isSupervisor,
    canRecord,
    canSubmit: canRecord,
    canReview: reviewBlocker === null,
    canStartCorrection: isWorker && !blocker && latest?.status === "approved",
    // Approved but never handed to the outbox (held, or interrupted).
    canResend:
      isSupervisor &&
      revisions.some((row) => row.status === "approved" && (!row.sync || row.sync.state === "held")),
    recordBlocker,
    reviewBlocker,
  };
}

/** Next revision number. Revisions are never reused or deleted. */
export function nextRevisionNumber(revisions: readonly EvidenceRevision[]): number {
  return (latestRevision(revisions)?.revision ?? 0) + 1;
}

/**
 * Starting entries for a new draft: the returned or approved revision's
 * answers, with returned items cleared so the worker must answer them again.
 */
export function seedEntries(
  template: ChecklistTemplate,
  previous: EvidenceRevision | null,
): ChecklistEntry[] {
  if (!previous || previous.templateId !== template.id || previous.templateVersion !== template.version) {
    return emptyEntries(template);
  }
  const returned = new Set(previous.review?.decision === "returned" ? previous.review.returnedItems.map((row) => row.key) : []);
  return normaliseEntries(previous.items, template).map((entry) =>
    returned.has(entry.key) ? { key: entry.key, result: null, reason: "" } : entry,
  );
}

/** Validates a supervisor's return: at least one item, each with a reason. */
export function parseReturnedItems(
  raw: unknown,
  template: ChecklistTemplate,
): EvidenceDecision<Array<{ key: string; reason: string }>> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return fail(400, "Choose at least one item to send back, with a reason.");
  }
  const keys = new Set(template.items.map((item) => item.key));
  const seen = new Set<string>();
  const value: Array<{ key: string; reason: string }> = [];
  for (const entry of raw) {
    const key = entry && typeof entry === "object" ? (entry as { key?: unknown }).key : null;
    if (typeof key !== "string" || !keys.has(key)) return fail(400, "Send back items from the checklist only.");
    if (seen.has(key)) continue;
    seen.add(key);
    const reason = cleanText((entry as { reason?: unknown }).reason, CHECKLIST_REASON_MAX);
    if (!reason) {
      const label = template.items.find((item) => item.key === key)?.label ?? key;
      return fail(400, `Give a reason for sending back “${label}”.`);
    }
    value.push({ key, reason });
  }
  return { ok: true, value };
}

export function cleanReviewNote(raw: unknown): string {
  return cleanText(raw, REVIEW_NOTE_MAX);
}

export function cleanAmendmentReason(raw: unknown): string {
  return cleanText(raw, AMENDMENT_REASON_MAX);
}

// ---------------------------------------------------------------------------
// Sync status (separate from visit and evidence status)
// ---------------------------------------------------------------------------

export type EvidenceSyncState = "not_ready" | "queued" | "received" | "failed" | "paused";

export const EVIDENCE_SYNC_LABELS: Record<EvidenceSyncState, string> = {
  not_ready: "Not ready",
  queued: "Pending",
  received: "Received",
  failed: "Failed",
  paused: "Held",
};

export type OutboxFacts = {
  status: string;
  careplusRecordId: string | null;
  receiptSourceRecordId: string | null;
  receiptSourceRevision: number | null;
  lastErrorCode: string | null;
} | null;

/**
 * Received only when CarePlus's receipt names this visit and this exact
 * revision. A transport acknowledgement alone stays Pending.
 */
export function evidenceSyncState(
  revision: Pick<EvidenceRevision, "jobId" | "revision" | "status" | "sync">,
  outbox: OutboxFacts,
): { state: EvidenceSyncState; detail: string } {
  if (revision.status !== "approved" && revision.status !== "superseded") {
    return { state: "not_ready", detail: "Sent to CarePlus only after a supervisor approves it." };
  }
  if (!revision.sync) {
    return { state: "not_ready", detail: "Not sent to CarePlus." };
  }
  if (revision.sync.state === "held") {
    return { state: "paused", detail: revision.sync.reason ?? "Held. Nothing was sent." };
  }
  if (!outbox) return { state: "queued", detail: "Waiting for CarePlus." };
  if (outbox.status === "failed") {
    return { state: "failed", detail: outbox.lastErrorCode || "CarePlus did not accept it. Support can review the delivery." };
  }
  if (outbox.status === "sent" && outbox.careplusRecordId) {
    if (outbox.receiptSourceRecordId === revision.jobId && outbox.receiptSourceRevision === revision.revision) {
      return { state: "received", detail: "CarePlus confirmed this exact revision." };
    }
    return { state: "failed", detail: "CarePlus's receipt doesn't match this revision. Support will check it." };
  }
  return { state: "queued", detail: "Waiting for CarePlus to confirm." };
}

// ---------------------------------------------------------------------------
// CarePlus event
// ---------------------------------------------------------------------------

export const VISIT_EVIDENCE_EVENT_TYPE = "visit.evidence.approved";
export const VISIT_EVIDENCE_SCHEMA_VERSION = 1;

/** Stable per visit, revision and kind: a retry always reuses it. */
export function visitEvidenceEventId(jobId: string, revision: number): string {
  return `bms-ndis-visit-${jobId}-r${revision}`;
}

function iso(ms: number | null): string {
  return ms ? new Date(ms).toISOString() : "";
}

/** A display name only. Never an email address, which CarePlus doesn't need. */
export function evidencePersonName(person: EvidencePerson | null | undefined, fallback: string): string {
  const name = person?.name?.trim();
  if (!name || name.includes("@")) return fallback;
  return name.slice(0, 120);
}

/**
 * The approved-evidence event. Minimal: task facts, who did and reviewed it,
 * the revision trail and IDs. No customer name, address, notes or photos.
 */
export function buildVisitEvidenceEvent(input: {
  businessId: string;
  revision: EvidenceRevision;
  template: ChecklistTemplate;
  visitDate: string;
  supersedesRevision: number | null;
  careplusStaffId: string;
  careplusParticipantId: string;
}) {
  const { revision, template } = input;
  return {
    eventId: visitEvidenceEventId(revision.jobId, revision.revision),
    eventType: VISIT_EVIDENCE_EVENT_TYPE,
    businessId: input.businessId,
    occurredAt: iso(revision.review?.at ?? Date.now()),
    source: {
      recordId: revision.jobId,
      jobId: revision.jobId,
      revision: revision.revision,
      staffId: input.careplusStaffId,
      customerId: input.careplusParticipantId,
    },
    record: {
      schemaVersion: VISIT_EVIDENCE_SCHEMA_VERSION,
      groupCode: revision.groupCode,
      scopeVersion: revision.scopeVersion,
      templateId: template.id,
      templateVersion: template.version,
      visitDate: input.visitDate,
      revision: revision.revision,
      supersedesRevision: input.supersedesRevision,
      amendmentReason: revision.amendmentReason ?? "",
      workerName: evidencePersonName(revision.author, "Worker"),
      submittedAt: iso(revision.submittedAt),
      reviewerName: evidencePersonName(revision.review?.reviewer, "Supervisor"),
      reviewedAt: iso(revision.review?.at ?? null),
      items: revision.items.map((entry) => ({
        key: entry.key,
        label: template.items.find((item) => item.key === entry.key)?.label ?? entry.key,
        result: entry.result,
        reason: entry.reason,
      })),
    },
  };
}

/** Outbound policy check for the event above (strict shape, stable ID). */
export function isVisitEvidenceEventAllowed(payload: Record<string, unknown>): boolean {
  const source = payload.source as Record<string, unknown> | undefined;
  const record = payload.record as Record<string, unknown> | undefined;
  if (payload.eventType !== VISIT_EVIDENCE_EVENT_TYPE || !source || !record) return false;
  const jobId = source.recordId;
  const revision = source.revision;
  if (typeof jobId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(jobId)) return false;
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) return false;
  const template = checklistTemplateFor(typeof record.groupCode === "string" ? record.groupCode : null);
  return (
    payload.eventId === visitEvidenceEventId(jobId, revision) &&
    source.jobId === jobId &&
    record.schemaVersion === VISIT_EVIDENCE_SCHEMA_VERSION &&
    record.revision === revision &&
    Boolean(template) &&
    record.templateId === template!.id &&
    Array.isArray(record.items) &&
    record.items.length === template!.items.length
  );
}
