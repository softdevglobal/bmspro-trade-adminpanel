import "server-only";

import { FieldValue } from "firebase-admin/firestore";

import { logAuditEvent } from "@/lib/audit/server";
import { JOBS_COLLECTION } from "@/lib/bookings/types";
import { adminDb } from "@/lib/firebase/admin";
import { CAREPLUS_OUTBOX_COLLECTION } from "@/lib/integrations/careplus/constants";
import {
  evidenceEventTarget,
  visitEvidenceSendProblem,
  type EvidenceSendProblem,
} from "@/lib/ndis/visit-evidence-delivery";
import {
  NDIS_VISIT_EVIDENCE_COLLECTION,
  evidenceRevisionDocId,
  mapEvidenceRevision,
} from "@/lib/ndis/visit-evidence-records";
import { parseNdisVisitScope } from "@/lib/ndis/visit-scope";
import { ndisSchedulingContext } from "@/lib/ndis/visit-scope-server";

function parse(rawBody: string): unknown {
  try {
    return JSON.parse(rawBody);
  } catch {
    return null;
  }
}

/**
 * Checks queued visit evidence against Trade's records right before it is
 * sent: still approved, unchanged, and the visit still scoped to an Active
 * group. Returns why it must not go, or null.
 */
export async function checkQueuedVisitEvidence(
  businessId: string,
  rawBody: string,
): Promise<EvidenceSendProblem | null> {
  const body = parse(rawBody);
  const target = evidenceEventTarget(body);
  if (!target) {
    return visitEvidenceSendProblem(body, { businessId, revision: null, visit: null, activeCodes: [] });
  }
  const [revisionSnap, jobSnap, scheduling] = await Promise.all([
    adminDb
      .collection(NDIS_VISIT_EVIDENCE_COLLECTION)
      .doc(evidenceRevisionDocId(target.jobId, target.revision))
      .get(),
    adminDb.collection(JOBS_COLLECTION).doc(target.jobId).get(),
    ndisSchedulingContext(businessId),
  ]);
  const revision = revisionSnap.exists ? mapEvidenceRevision(revisionSnap.data() ?? {}) : null;
  const job = jobSnap.exists ? jobSnap.data() ?? null : null;
  return visitEvidenceSendProblem(body, {
    businessId,
    revision,
    visit: job
      ? {
          businessId: typeof job.businessId === "string" ? job.businessId : "",
          status: typeof job.status === "string" ? job.status : "",
          scope: parseNdisVisitScope(job.ndisScope),
        }
      : null,
    activeCodes: scheduling.options.map((option) => option.code),
  });
}

/**
 * Stops a queued evidence event: the outbox entry is parked with the reason
 * and the revision shows Held, so a supervisor sees why and can send it
 * again once it's fixed. Nothing is deleted.
 */
export async function holdQueuedVisitEvidence(
  eventId: string,
  businessId: string,
  rawBody: string,
  problem: EvidenceSendProblem,
): Promise<void> {
  const target = evidenceEventTarget(parse(rawBody));
  const outboxRef = adminDb.collection(CAREPLUS_OUTBOX_COLLECTION).doc(eventId);
  const revisionRef = target
    ? adminDb.collection(NDIS_VISIT_EVIDENCE_COLLECTION).doc(evidenceRevisionDocId(target.jobId, target.revision))
    : null;
  await adminDb.runTransaction(async (tx) => {
    const revisionSnap = revisionRef ? await tx.get(revisionRef) : null;
    tx.update(outboxRef, {
      status: "failed",
      lastErrorKind: problem.code,
      lastErrorCode: problem.message,
      nextAttemptAt: null,
    });
    const data = revisionSnap?.exists ? revisionSnap.data() : null;
    const sync = data?.sync as { eventId?: unknown } | null | undefined;
    // Only the revision this event belongs to, and never another business's.
    if (revisionRef && data && data.businessId === businessId && sync?.eventId === eventId) {
      tx.update(revisionRef, {
        sync: { eventId, state: "held", reason: problem.message, at: Date.now() },
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
  });
  await logAuditEvent({
    businessId,
    category: "booking",
    action: "booking.ndis_evidence_held",
    actor: { uid: null, role: "system", name: "BMS Trade", email: null },
    source: "system",
    summary: target
      ? `NDIS visit evidence revision ${target.revision} held before sending: ${problem.message}`
      : `Queued NDIS visit evidence held before sending: ${problem.message}`,
    targetId: target?.jobId ?? eventId,
    targetLabel: null,
    metadata: { eventId, code: problem.code, revision: target?.revision ?? null },
  });
}
