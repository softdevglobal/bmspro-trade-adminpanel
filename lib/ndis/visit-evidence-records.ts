import type { DocumentData } from "firebase-admin/firestore";

import {
  EVIDENCE_STATUSES,
  checklistTemplateFor,
  normaliseEntries,
  type EvidencePerson,
  type EvidenceRevision,
  type EvidenceStatus,
} from "@/lib/ndis/visit-checklist";

/**
 * Where evidence revisions live and how a stored one is read. Kept apart from
 * the evidence server so the outbox can check a revision before sending it.
 */
export const NDIS_VISIT_EVIDENCE_COLLECTION = "ndis_visit_evidence";

export function evidenceRevisionDocId(jobId: string, revision: number): string {
  return `${jobId}__r${revision}`;
}

function millis(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value && typeof value === "object" && "toMillis" in value) {
    const fn = (value as { toMillis?: () => number }).toMillis;
    if (typeof fn === "function") return fn.call(value);
  }
  return null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function person(raw: unknown): EvidencePerson {
  const data = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return { uid: str(data.uid) ?? "", name: str(data.name), role: str(data.role) ?? "staff" };
}

export function mapEvidenceRevision(data: DocumentData): EvidenceRevision | null {
  const template = checklistTemplateFor(str(data.groupCode));
  const revision = typeof data.revision === "number" && Number.isInteger(data.revision) ? data.revision : 0;
  const status = (EVIDENCE_STATUSES as readonly string[]).includes(data.status) ? (data.status as EvidenceStatus) : null;
  if (!template || revision < 1 || !status || !str(data.jobId)) return null;
  const review = data.review && typeof data.review === "object" ? (data.review as Record<string, unknown>) : null;
  const sync = data.sync && typeof data.sync === "object" ? (data.sync as Record<string, unknown>) : null;
  return {
    jobId: str(data.jobId)!,
    businessId: str(data.businessId) ?? "",
    revision,
    status,
    templateId: str(data.templateId) ?? template.id,
    templateVersion: typeof data.templateVersion === "number" ? data.templateVersion : template.version,
    groupCode: template.groupCode,
    scopeVersion: typeof data.scopeVersion === "number" ? data.scopeVersion : 0,
    items: normaliseEntries(data.items, template),
    author: person(data.author),
    createdAt: millis(data.createdAt),
    updatedAt: millis(data.updatedAt),
    submittedAt: millis(data.submittedAt),
    amendmentOf: typeof data.amendmentOf === "number" ? data.amendmentOf : null,
    amendmentReason: str(data.amendmentReason),
    review:
      review && (review.decision === "returned" || review.decision === "approved")
        ? {
            decision: review.decision,
            reviewer: person(review.reviewer),
            at: millis(review.at) ?? 0,
            note: typeof review.note === "string" ? review.note : "",
            returnedItems: Array.isArray(review.returnedItems)
              ? review.returnedItems
                  .filter((row): row is { key: string; reason: string } =>
                    Boolean(row) && typeof row.key === "string" && typeof row.reason === "string")
                  .map((row) => ({ key: row.key, reason: row.reason }))
              : [],
          }
        : null,
    supersededBy: typeof data.supersededBy === "number" ? data.supersededBy : null,
    supersededAt: millis(data.supersededAt),
    sync:
      sync && typeof sync.eventId === "string" && (sync.state === "queued" || sync.state === "held")
        ? { eventId: sync.eventId, state: sync.state, reason: str(sync.reason), at: millis(sync.at) ?? 0 }
        : null,
  };
}

/** The outbox fields the evidence card needs, read from a stored outbox entry. */
export function mapEvidenceOutboxFacts(data: DocumentData) {
  const corrections = Array.isArray(data.corrections)
    ? data.corrections.flatMap((row: unknown) => {
        if (!row || typeof row !== "object") return [];
        const entry = row as Record<string, unknown>;
        return typeof entry.message === "string"
          ? [{ field: typeof entry.field === "string" ? entry.field : "record", message: entry.message }]
          : [];
      })
    : [];
  return {
    status: typeof data.status === "string" ? data.status : "",
    careplusRecordId: str(data.careplusRecordId),
    receiptSourceRecordId: str(data.receiptSourceRecordId),
    receiptSourceRevision: typeof data.receiptSourceRevision === "number" ? data.receiptSourceRevision : null,
    lastErrorCode: str(data.lastErrorCode),
    lastErrorKind: str(data.lastErrorKind),
    lastStatus: typeof data.lastStatus === "number" ? data.lastStatus : null,
    processingStatus: str(data.processingStatus),
    corrections,
    attempts: typeof data.attempts === "number" ? data.attempts : 0,
    nextAttemptAt: millis(data.nextAttemptAt),
    sentAt: millis(data.sentAt),
  };
}
