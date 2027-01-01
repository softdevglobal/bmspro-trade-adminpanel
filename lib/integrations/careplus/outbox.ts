import "server-only";

import { logAuditEvent } from "@/lib/audit/server";
import { adminDb } from "@/lib/firebase/admin";
import { CAREPLUS_TRADE_SYNC_PAUSED, isCareplusOutboundBodyAllowed } from "@/lib/integrations/careplus/outbound-policy";
import {
  CareplusClientError,
  fetchCareplusReceipt,
  retryAfterSecondsFromError,
  sendCareplusJobCompleted,
  sendCareplusRecord,
} from "@/lib/integrations/careplus/client";
import {
  CAREPLUS_BACKOFF_SECONDS,
  CAREPLUS_OUTBOX_BATCH_SIZE,
  CAREPLUS_OUTBOX_COLLECTION,
  CAREPLUS_OUTBOX_MAX_ATTEMPTS,
  CAREPLUS_REQUEST_TIMEOUT_MS,
} from "@/lib/integrations/careplus/constants";
import {
  getCareplusIntegration,
  touchCareplusIntegration,
} from "@/lib/integrations/careplus/mapping";
import { VISIT_EVIDENCE_EVENT_TYPE } from "@/lib/ndis/visit-checklist";
import type {
  CareplusOutboxRecord,
  CareplusOutboxStatus,
  CareplusReceipt,
  CareplusReceiptCorrection,
} from "@/lib/integrations/careplus/types";
import {
  FieldValue,
  Timestamp,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
} from "firebase-admin/firestore";

function toMillis(value: unknown): number | null {
  if (value && typeof value === "object" && "toMillis" in value) {
    const fn = (value as { toMillis?: () => number }).toMillis;
    if (typeof fn === "function") return fn.call(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function mapOutboxDoc(
  eventId: string,
  data: DocumentData,
): CareplusOutboxRecord {
  const status = (
    ["pending", "retry", "awaiting_receipt", "sent", "failed"] as CareplusOutboxStatus[]
  ).includes(data.status)
    ? (data.status as CareplusOutboxStatus)
    : "pending";
  const corrections = Array.isArray(data.corrections)
    ? data.corrections.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const row = item as Record<string, unknown>;
        if (typeof row.message !== "string") return [];
        const correction: CareplusReceiptCorrection = {
          field: typeof row.field === "string" ? row.field : "record",
          message: row.message,
        };
        return [correction];
      })
    : [];
  return {
    eventId,
    businessId: asString(data.businessId) ?? "",
    eventType: asString(data.eventType) ?? "job.completed",
    jobId: asString(data.jobId) ?? "",
    payloadHash: asString(data.payloadHash) ?? "",
    rawBody: asString(data.rawBody) ?? "",
    status,
    attempts: typeof data.attempts === "number" ? data.attempts : 0,
    nextAttemptAt: toMillis(data.nextAttemptAt),
    lastStatus: typeof data.lastStatus === "number" ? data.lastStatus : null,
    lastErrorCode: asString(data.lastErrorCode),
    processingStatus: asString(data.processingStatus),
    careplusRecordId: asString(data.careplusRecordId),
    careplusResource: asString(data.careplusResource),
    corrections,
    origin: data.origin === "tenant" ? "tenant" : "system",
    createdAt: toMillis(data.createdAt),
    sentAt: toMillis(data.sentAt),
  };
}

function nextBackoffMs(attempts: number): number {
  const seconds =
    CAREPLUS_BACKOFF_SECONDS[
      Math.min(attempts, CAREPLUS_BACKOFF_SECONDS.length) - 1
    ] ?? CAREPLUS_BACKOFF_SECONDS[CAREPLUS_BACKOFF_SECONDS.length - 1];
  return seconds * 1000;
}

function shouldRetryStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

const OPEN_RECEIPT_STATUSES = new Set([
  "",
  "accepted",
  "received",
  "pending_mapping",
]);

const TERMINAL_RECEIPT_STATUSES = new Set([
  "applied",
  "pending_review",
  "rejected",
  "correction_required",
  "processed",
  "duplicate",
]);

function receiptStillOpen(receipt: CareplusReceipt | null): boolean {
  if (!receipt) return true;
  return OPEN_RECEIPT_STATUSES.has(receipt.status);
}

function attentionRank(row: CareplusOutboxRecord): number {
  if (
    row.status === "failed" ||
    row.processingStatus === "rejected" ||
    row.processingStatus === "correction_required"
  ) {
    return 0;
  }
  if (row.status === "retry" || row.status === "pending") return 1;
  if (row.status === "awaiting_receipt") return 2;
  return 3;
}

function sortOutbox(rows: CareplusOutboxRecord[]): CareplusOutboxRecord[] {
  return rows.sort((a, b) => {
    const rank = attentionRank(a) - attentionRank(b);
    if (rank !== 0) return rank;
    return (b.createdAt ?? 0) - (a.createdAt ?? 0);
  });
}

/**
 * A bounded list of CarePlus records that says whether it is complete
 * (R01 page 30: bounded lists, no silent cap, no false empty list).
 */
export type CareplusOutboxList = {
  rows: CareplusOutboxRecord[];
  /** Every record in scope, or null when the count could not be read. */
  total: number | null;
  /** True only when every record in scope is in `rows`. */
  complete: boolean;
};

/** Records someone has to act on: never left out of a business list for lack of room. */
export const CAREPLUS_OUTBOX_ATTENTION_STATUSES = ["pending", "retry", "awaiting_receipt", "failed"] as const;
export const CAREPLUS_OUTBOX_ATTENTION_RECEIPTS = ["rejected", "correction_required"] as const;
/** Upper bound for each attention query, so one list reply stays bounded. */
export const CAREPLUS_OUTBOX_ATTENTION_MAX = 100;

type OutboxQuery = Query<DocumentData>;
type OutboxDoc = QueryDocumentSnapshot<DocumentData>;

/** Extra attention reads may fail (e.g. an index still building): the list is then marked incomplete, never broken. */
async function optionalDocs(query: OutboxQuery, label: string): Promise<OutboxDoc[] | null> {
  try {
    return (await query.get()).docs;
  } catch (error) {
    console.error(`[careplus] outbox ${label} read failed`, error instanceof Error ? error.name : "Error");
    return null;
  }
}

async function optionalCount(query: OutboxQuery): Promise<number | null> {
  try {
    const count = (await query.count().get()).data().count;
    return typeof count === "number" && Number.isFinite(count) ? count : null;
  } catch (error) {
    console.error("[careplus] outbox count failed", error instanceof Error ? error.name : "Error");
    return null;
  }
}

function outboxList(groups: Array<OutboxDoc[] | null>, total: number | null): CareplusOutboxList {
  const seen = new Set<string>();
  const rows: CareplusOutboxRecord[] = [];
  for (const doc of groups.flatMap((group) => group ?? [])) {
    if (seen.has(doc.id)) continue;
    seen.add(doc.id);
    rows.push(mapOutboxDoc(doc.id, doc.data() ?? {}));
  }
  const complete = total !== null && groups.every((group) => group !== null) && rows.length >= total;
  return { rows: sortOutbox(rows), total, complete };
}

/**
 * CarePlus records for one business (or, for platform admins, records that
 * need attention across businesses). For a business, every record that needs
 * action is fetched on its own (up to CAREPLUS_OUTBOX_ATTENTION_MAX per kind)
 * and the rest are filled up to `limit`; `total` and `complete` say whether
 * anything was left out, so a screen never shows a cut list as the full one.
 */
export async function listCareplusOutboxPage(
  businessId?: string,
  limit = 80,
): Promise<CareplusOutboxList> {
  const col = adminDb.collection(CAREPLUS_OUTBOX_COLLECTION);
  const max = Math.min(100, Math.max(1, limit));
  if (businessId?.trim()) {
    const scoped = col.where("businessId", "==", businessId.trim());
    const [attention, receipts, recent, total] = await Promise.all([
      optionalDocs(
        scoped.where("status", "in", [...CAREPLUS_OUTBOX_ATTENTION_STATUSES]).limit(CAREPLUS_OUTBOX_ATTENTION_MAX),
        "attention",
      ),
      optionalDocs(
        scoped.where("processingStatus", "in", [...CAREPLUS_OUTBOX_ATTENTION_RECEIPTS]).limit(CAREPLUS_OUTBOX_ATTENTION_MAX),
        "receipt",
      ),
      scoped.limit(max).get().then((snap) => snap.docs),
      optionalCount(scoped),
    ]);
    return outboxList([attention, receipts, recent], total);
  }

  const [attention, sent, total] = await Promise.all([
    col
      .where("status", "in", [...CAREPLUS_OUTBOX_ATTENTION_STATUSES])
      .limit(max)
      .get()
      .then((snap) => snap.docs),
    col.where("status", "==", "sent").limit(Math.min(20, max)).get().then((snap) => snap.docs),
    optionalCount(col),
  ]);
  return outboxList([attention, sent], total);
}

/** The rows only, for callers that do not show a list. Prefer listCareplusOutboxPage for screens. */
export async function listCareplusOutbox(
  businessId?: string,
  limit = 80,
): Promise<CareplusOutboxRecord[]> {
  return (await listCareplusOutboxPage(businessId, limit)).rows;
}

/** One record of this business, read directly (a list can leave it out). */
export async function getCareplusOutboxEvent(
  businessId: string,
  eventId: string,
): Promise<CareplusOutboxRecord | null> {
  if (!businessId.trim() || !eventId.trim()) return null;
  const snap = await adminDb.collection(CAREPLUS_OUTBOX_COLLECTION).doc(eventId.trim()).get();
  const data = snap.data();
  if (!snap.exists || !data || data.businessId !== businessId.trim()) return null;
  return mapOutboxDoc(snap.id, data);
}

export async function deliverCareplusOutboxEvent(
  eventId: string,
  options?: {
    ignoreBackoff?: boolean;
    mapping?: Awaited<ReturnType<typeof getCareplusIntegration>>;
  },
): Promise<"sent" | "awaiting" | "retried" | "failed" | "skipped"> {
  const snap = await adminDb
    .collection(CAREPLUS_OUTBOX_COLLECTION)
    .doc(eventId)
    .get();
  if (!snap.exists) return "skipped";

  const stored = snap.data() ?? {};
  if (!isCareplusOutboundBodyAllowed(
    typeof stored.rawBody === "string" ? stored.rawBody : "",
    typeof stored.eventType === "string" ? stored.eventType : undefined,
  )) {
    // Park historical Trade events so the retry batch can reach allowed records.
    // Keep the payload for a future explicit resumption of Trade sync.
    if (["pending", "retry", "awaiting_receipt"].includes(stored.status)) {
      await snap.ref.update({
        status: "failed",
        lastErrorCode: CAREPLUS_TRADE_SYNC_PAUSED,
        nextAttemptAt: null,
      });
    }
    return "skipped";
  }

  const businessId = asString(snap.data()?.businessId) ?? "";
  const mapping =
    options?.mapping ??
    (businessId ? await getCareplusIntegration(businessId) : null);
  if (!mapping || mapping.status !== "active") return "skipped";

  const claimed = await claimOutboxEvent(eventId, options?.ignoreBackoff);
  if (!claimed) return "skipped";

  const started = Date.now();
  if (claimed.status !== "awaiting_receipt" && claimed.eventType === VISIT_EVIDENCE_EVENT_TYPE) {
    // Only approved, in-scope evidence leaves the outbox: checked again right
    // before every send, whatever queued it (approval, retry, cron or support).
    try {
      const { checkQueuedVisitEvidence, holdQueuedVisitEvidence } = await import("@/lib/ndis/visit-evidence-gate");
      const problem = await checkQueuedVisitEvidence(claimed.businessId, claimed.rawBody);
      if (problem) {
        await holdQueuedVisitEvidence(claimed.eventId, claimed.businessId, claimed.rawBody, problem);
        return "failed";
      }
    } catch (error) {
      // Not sent. The claim already pushed the next attempt back, so the cron checks again.
      console.error("[careplus] evidence check deferred", error instanceof Error ? error.name : "error");
      return "skipped";
    }
  }
  try {
    if (claimed.status === "awaiting_receipt") {
      const receipt = await fetchCareplusReceipt({
        businessId: claimed.businessId,
        eventId: claimed.eventId,
      });
      if (receiptStillOpen(receipt) && !TERMINAL_RECEIPT_STATUSES.has(receipt.status)) {
        await markOutboxAwaitingReceipt(claimed.eventId, claimed.lastStatus ?? 202, receipt);
        return "awaiting";
      }
      await markOutboxSent(claimed.eventId, claimed.lastStatus ?? 200, receipt);
      return "sent";
    }

    const result =
      claimed.eventType === "job.completed"
        ? await sendCareplusJobCompleted({
            businessId: claimed.businessId,
            rawBody: claimed.rawBody,
          })
        : await sendCareplusRecord({
            businessId: claimed.businessId,
            rawBody: claimed.rawBody,
          });
    if (receiptStillOpen(result.receipt)) {
      await markOutboxAwaitingReceipt(claimed.eventId, result.status, result.receipt);
      return "awaiting";
    }
    await markOutboxSent(claimed.eventId, result.status, result.receipt);
    await touchCareplusIntegration(claimed.businessId, {
      lastEventStatus: result.receipt?.status || String(result.status),
      lastEventAt: FieldValue.serverTimestamp(),
      lastErrorCode: result.receipt?.corrections[0]?.message ?? null,
    });
    await logAuditEvent({
      businessId: claimed.businessId,
      category: "integration",
      action: "careplus.event_sent",
      actor: { uid: null, role: "system", name: "BMS Trade", email: null },
      source: "system",
      summary: `CarePlus ${claimed.eventType} sent for ${claimed.jobId}`,
      targetId: claimed.eventId,
      targetLabel: claimed.jobId,
      metadata: {
        eventId: claimed.eventId,
        jobId: claimed.jobId,
        eventType: claimed.eventType,
        httpStatus: result.status,
        processingStatus: result.receipt?.status ?? null,
        durationMs: Date.now() - started,
      },
    });
    return "sent";
  } catch (error) {
    const recovered = await recoverDeliveredReceipt(claimed);
    if (recovered) return recovered;

    const status = error instanceof CareplusClientError ? error.status : 0;
    const code =
      error instanceof CareplusClientError
        ? error.message || error.code
        : "network_error";
    const kind = error instanceof CareplusClientError ? error.code : "network_error";
    const retryAfter = retryAfterSecondsFromError(error);
    const willRetry =
      shouldRetryStatus(status || 503) &&
      claimed.attempts < CAREPLUS_OUTBOX_MAX_ATTEMPTS;

    await markOutboxAttempt({
      eventId: claimed.eventId,
      attempts: claimed.attempts,
      status,
      code,
      kind,
      retry: willRetry,
      retryAfterSeconds: retryAfter,
    });
    await touchCareplusIntegration(claimed.businessId, {
      lastEventStatus: status ? String(status) : "error",
      lastEventAt: FieldValue.serverTimestamp(),
      lastErrorCode: code,
    });
    await logAuditEvent({
      businessId: claimed.businessId,
      category: "integration",
      action: willRetry ? "careplus.event_retry" : "careplus.event_failed",
      actor: { uid: null, role: "system", name: "BMS Trade", email: null },
      source: "system",
      summary: willRetry
        ? `CarePlus ${claimed.eventType} will retry for ${claimed.jobId}`
        : `CarePlus ${claimed.eventType} failed for ${claimed.jobId}`,
      targetId: claimed.eventId,
      targetLabel: claimed.jobId,
      metadata: {
        eventId: claimed.eventId,
        jobId: claimed.jobId,
        httpStatus: status || null,
        errorCode: code,
        durationMs: Date.now() - started,
      },
    });
    return willRetry ? "retried" : "failed";
  }
}

export async function processCareplusOutbox(options?: {
  businessId?: string;
  eventId?: string;
  limit?: number;
  ignoreBackoff?: boolean;
}): Promise<{ scanned: number; sent: number; failed: number; retried: number }> {
  const snap = await adminDb
    .collection(CAREPLUS_OUTBOX_COLLECTION)
    .where("status", "in", ["pending", "retry", "awaiting_receipt"])
    .limit(CAREPLUS_OUTBOX_BATCH_SIZE)
    .get();

  const now = Date.now();
  const due = snap.docs.filter((doc) => {
    const data = doc.data() ?? {};
    if (options?.eventId && doc.id !== options.eventId.trim()) {
      return false;
    }
    if (
      options?.businessId &&
      data.businessId !== options.businessId.trim()
    ) {
      return false;
    }
    if (options?.ignoreBackoff) return true;
    const nextAttemptAt = toMillis(data.nextAttemptAt);
    return nextAttemptAt == null || nextAttemptAt <= now;
  });

  let sent = 0;
  let failed = 0;
  let retried = 0;
  const mappingCache = new Map<string, Awaited<ReturnType<typeof getCareplusIntegration>>>();

  for (const doc of due.slice(0, options?.limit ?? due.length)) {
    const businessId = asString(doc.data()?.businessId) ?? "";
    if (businessId && !mappingCache.has(businessId)) {
      mappingCache.set(businessId, await getCareplusIntegration(businessId));
    }
    const mapping = businessId ? mappingCache.get(businessId) : null;
    const result = await deliverCareplusOutboxEvent(doc.id, {
      ignoreBackoff: options?.ignoreBackoff,
      mapping,
    });
    if (result === "sent") sent += 1;
    else if (result === "failed") failed += 1;
    else if (result === "retried" || result === "awaiting") retried += 1;
  }

  return { scanned: due.length, sent, failed, retried };
}

async function claimOutboxEvent(
  eventId: string,
  ignoreBackoff = false,
): Promise<CareplusOutboxRecord | null> {
  const ref = adminDb.collection(CAREPLUS_OUTBOX_COLLECTION).doc(eventId);
  return adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const current = mapOutboxDoc(snap.id, snap.data() ?? {});
    if (
      current.status !== "pending" &&
      current.status !== "retry" &&
      current.status !== "awaiting_receipt"
    ) {
      return null;
    }
    if (
      !ignoreBackoff &&
      current.nextAttemptAt &&
      current.nextAttemptAt > Date.now()
    ) {
      return null;
    }
    tx.update(ref, {
      attempts: current.attempts + 1,
      lastErrorCode: null,
      lastErrorKind: null,
      nextAttemptAt: Timestamp.fromMillis(Date.now() + CAREPLUS_REQUEST_TIMEOUT_MS + 15_000),
    });
    return { ...current, attempts: current.attempts + 1 };
  });
}

async function recoverDeliveredReceipt(
  claimed: CareplusOutboxRecord,
): Promise<"sent" | "awaiting" | null> {
  try {
    const receipt = await fetchCareplusReceipt({
      businessId: claimed.businessId,
      eventId: claimed.eventId,
    });
    if (!receipt.eventId) return null;
    if (
      receiptStillOpen(receipt) &&
      !TERMINAL_RECEIPT_STATUSES.has(receipt.status) &&
      !receipt.careplusRecordId
    ) {
      await markOutboxAwaitingReceipt(claimed.eventId, claimed.lastStatus ?? 202, receipt);
      return "awaiting";
    }
    await markOutboxSent(claimed.eventId, claimed.lastStatus ?? 200, receipt);
    await touchCareplusIntegration(claimed.businessId, {
      lastEventStatus: receipt.status || "processed",
      lastEventAt: FieldValue.serverTimestamp(),
      lastErrorCode: receipt.corrections[0]?.message ?? null,
    });
    return "sent";
  } catch {
    return null;
  }
}

export async function reconcileCareplusOutboxReceipts(
  rows: CareplusOutboxRecord[],
): Promise<void> {
  const open = rows
    .filter(
      (row) =>
        row.status === "retry" ||
        row.status === "pending" ||
        row.status === "awaiting_receipt",
    )
    .slice(0, 5);
  await Promise.all(open.map((row) => recoverDeliveredReceipt(row)));
}

async function markOutboxSent(
  eventId: string,
  httpStatus: number,
  receipt: CareplusReceipt | null,
): Promise<void> {
  await adminDb.collection(CAREPLUS_OUTBOX_COLLECTION).doc(eventId).update({
    status: "sent",
    lastStatus: httpStatus,
    lastErrorKind: null,
    lastErrorCode: receipt?.corrections[0]?.message ?? receipt?.actionMessage ?? null,
    processingStatus: receipt?.status ?? "processed",
    careplusRecordId: receipt?.careplusRecordId ?? null,
    careplusResource: receipt?.careplusResource ?? null,
    receiptSourceRecordId: receipt?.sourceRecordId || null,
    receiptSourceRevision: receipt?.sourceRevision || null,
    corrections: receipt?.corrections ?? [],
    sentAt: FieldValue.serverTimestamp(),
    nextAttemptAt: null,
  });
}

async function markOutboxAwaitingReceipt(
  eventId: string,
  httpStatus: number,
  receipt: CareplusReceipt | null,
): Promise<void> {
  await adminDb.collection(CAREPLUS_OUTBOX_COLLECTION).doc(eventId).update({
    status: "awaiting_receipt",
    lastStatus: httpStatus,
    lastErrorKind: null,
    lastErrorCode: receipt?.corrections[0]?.message ?? receipt?.actionMessage ?? null,
    processingStatus: receipt?.status ?? "accepted",
    careplusRecordId: receipt?.careplusRecordId ?? null,
    careplusResource: receipt?.careplusResource ?? null,
    receiptSourceRecordId: receipt?.sourceRecordId || null,
    receiptSourceRevision: receipt?.sourceRevision || null,
    corrections: receipt?.corrections ?? [],
    nextAttemptAt: Timestamp.fromMillis(Date.now() + nextBackoffMs(1)),
  });
}

async function markOutboxAttempt(input: {
  eventId: string;
  attempts: number;
  status: number;
  code: string;
  /** The failure as a code (timeout, unreachable, http_422…) so screens can explain it. */
  kind: string;
  retry: boolean;
  retryAfterSeconds: number | null;
}): Promise<void> {
  const delayMs =
    input.retryAfterSeconds && input.retryAfterSeconds > 0
      ? input.retryAfterSeconds * 1000
      : nextBackoffMs(input.attempts);
  await adminDb.collection(CAREPLUS_OUTBOX_COLLECTION).doc(input.eventId).update({
    status: input.retry ? "retry" : "failed",
    lastStatus: input.status || null,
    lastErrorCode: input.code,
    lastErrorKind: input.kind,
    nextAttemptAt: input.retry
      ? Timestamp.fromMillis(Date.now() + delayMs)
      : null,
  });
}

export async function parkCareplusOutboxFailure(
  eventId: string,
  code: string,
): Promise<void> {
  await adminDb.collection(CAREPLUS_OUTBOX_COLLECTION).doc(eventId).update({
    status: "failed",
    lastErrorCode: code,
    nextAttemptAt: null,
  });
}

/** @deprecated Use parkCareplusOutboxFailure — tenants retry their own failed sends. */
export const parkCareplusOutboxForSuperAdmin = parkCareplusOutboxFailure;

export async function retryCareplusOutboxEventForBusiness(
  eventId: string,
  businessId: string,
): Promise<CareplusOutboxRecord> {
  const id = eventId.trim();
  const tenant = businessId.trim();
  if (!id || !tenant) throw new Error("Record id is required.");
  const ref = adminDb.collection(CAREPLUS_OUTBOX_COLLECTION).doc(id);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("Record not found.");
  const current = mapOutboxDoc(snap.id, snap.data() ?? {});
  if (current.businessId !== tenant) {
    throw new Error("That record belongs to another business.");
  }
  return retryCareplusOutboxEvent(id);
}

export async function retryCareplusOutboxEvent(eventId: string): Promise<CareplusOutboxRecord> {
  const ref = adminDb.collection(CAREPLUS_OUTBOX_COLLECTION).doc(eventId.trim());
  const snap = await ref.get();
  if (!snap.exists) throw new Error("Outbox event not found.");
  const current = mapOutboxDoc(snap.id, snap.data() ?? {});
  if (
    current.status !== "failed" &&
    current.status !== "retry" &&
    current.status !== "pending" &&
    current.status !== "sent" &&
    current.status !== "awaiting_receipt" &&
    current.processingStatus !== "correction_required" &&
    current.processingStatus !== "accepted"
  ) {
    throw new Error("Only failed, waiting, corrected, incomplete, or delivered events can be queued again.");
  }
  await ref.update({
    status: "pending",
    nextAttemptAt: Timestamp.fromMillis(Date.now()),
    lastErrorCode: null,
    lastErrorKind: null,
  });
  const saved = await ref.get();
  return mapOutboxDoc(saved.id, saved.data() ?? {});
}

export async function deleteCareplusOutboxEvent(
  eventId: string,
  businessId: string,
): Promise<void> {
  const id = eventId.trim();
  const tenant = businessId.trim();
  if (!id || !tenant) throw new Error("Record id is required.");
  const ref = adminDb.collection(CAREPLUS_OUTBOX_COLLECTION).doc(id);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("Record not found.");
  const current = mapOutboxDoc(snap.id, snap.data() ?? {});
  if (current.businessId !== tenant) {
    throw new Error("That record belongs to another business.");
  }
  await ref.delete();
}
