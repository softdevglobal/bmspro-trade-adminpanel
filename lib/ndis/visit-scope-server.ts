import "server-only";

import { FieldValue } from "firebase-admin/firestore";

import { logAuditEvent } from "@/lib/audit/server";
import { mapBookingDoc } from "@/lib/bookings/map-booking-doc";
import { JOBS_COLLECTION, type BookingDetail } from "@/lib/bookings/types";
import { adminDb } from "@/lib/firebase/admin";
import {
  NdisError,
  getNdisEntitlement,
  getNdisSetup,
  isNdisSetupEnabled,
  type NdisActor,
} from "@/lib/ndis/server";
import { computeNdisStatusRows, type NdisStatusRow } from "@/lib/ndis/status";
import { evidenceLocksScope, parseEvidenceHead } from "@/lib/ndis/visit-checklist";
import {
  NDIS_VISIT_SCOPE_FIELD,
  canScheduleNdisScope,
  decideNdisScopeChange,
  isNdisVisit,
  ndisScopeLabel,
  ndisScopeOptions,
  parseNdisVisitScope,
  recheckNdisVisitScope,
  type NdisScopeOption,
  type NdisVisitScope,
} from "@/lib/ndis/visit-scope";

export type NdisSchedulingContext = {
  /** The owner confirmed the NDIS path and the feature is deployed. */
  available: boolean;
  rows: NdisStatusRow[];
  options: NdisScopeOption[];
};

/**
 * Status rows the scope decision reads. Deployed dark or not opted in means no
 * group is Active, so every visit stays Standard Trade.
 */
export async function ndisSchedulingContext(businessId: string): Promise<NdisSchedulingContext> {
  if (!isNdisSetupEnabled()) return { available: false, rows: [], options: [] };
  const [setup, entitlement] = await Promise.all([getNdisSetup(businessId), getNdisEntitlement(businessId)]);
  if (!setup || setup.operatingPath !== "ndis" || !setup.ownerOptIn) {
    return { available: false, rows: [], options: [] };
  }
  const rows = computeNdisStatusRows(setup, entitlement);
  return { available: true, rows, options: ndisScopeOptions(rows) };
}

function scopeToFirestore(scope: NdisVisitScope): Record<string, unknown> {
  return { ...scope, setBy: scope.setBy ? { ...scope.setBy } : null };
}

async function actorName(uid: string): Promise<string | null> {
  const data = (await adminDb.collection("users").doc(uid).get()).data();
  const name = typeof data?.fullName === "string" ? data.fullName.trim() : "";
  return name || null;
}

/**
 * An authorised scheduler sets one visit to an Active NDIS group, or back to
 * Standard Trade. Only that visit changes: never its series, the customer's
 * other jobs or anything already sent.
 */
export async function setVisitNdisScope(
  actor: NdisActor,
  jobId: string,
  groupCode: string | null,
): Promise<BookingDetail> {
  if (!canScheduleNdisScope(actor.role)) {
    throw new NdisError(403, "Only the business owner or an admin who schedules work can change a visit's NDIS scope.");
  }
  const context = await ndisSchedulingContext(actor.businessId);
  if (groupCode !== null && !context.available) {
    throw new NdisError(409, "NDIS work is not turned on for this workspace, so visits stay Standard Trade.");
  }
  const name = await actorName(actor.uid);
  const ref = adminDb.collection(JOBS_COLLECTION).doc(jobId);

  const outcome = await adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data();
    if (!snap.exists || !data || data.businessId !== actor.businessId) {
      throw new NdisError(404, "Job not found.");
    }
    const current = parseNdisVisitScope(data[NDIS_VISIT_SCOPE_FIELD]);
    const decision = decideNdisScopeChange({
      actor: { uid: actor.uid, name: name ?? actor.email, role: actor.role },
      visitStatus: typeof data.status === "string" ? data.status : "",
      current,
      groupCode,
      rows: context.rows,
      now: Date.now(),
      evidenceLocked: evidenceLocksScope(parseEvidenceHead(data.ndisEvidence)),
    });
    if (!decision.ok) throw new NdisError(decision.status, decision.error);
    if (decision.changed) {
      tx.update(ref, {
        [NDIS_VISIT_SCOPE_FIELD]: scopeToFirestore(decision.scope),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    return {
      changed: decision.changed,
      previous: current,
      scope: decision.scope,
      bookingCode: typeof data.bookingCode === "string" ? data.bookingCode : null,
    };
  });

  if (outcome.changed) {
    const toNdis = isNdisVisit(outcome.scope);
    await logAuditEvent({
      businessId: actor.businessId,
      category: "booking",
      action: toNdis ? "booking.ndis_scope_set" : "booking.ndis_scope_cleared",
      actor: { uid: actor.uid, role: actor.role, name, email: actor.email },
      source: "admin_panel",
      summary: toNdis
        ? `Visit ${outcome.bookingCode ?? jobId} scoped as ${ndisScopeLabel(outcome.scope)}`
        : `Visit ${outcome.bookingCode ?? jobId} returned to Standard Trade`,
      targetId: jobId,
      targetLabel: outcome.bookingCode,
      metadata: {
        serviceScope: outcome.scope.serviceScope,
        groupCode: outcome.scope.groupCode,
        scopeVersion: outcome.scope.scopeVersion,
        previousGroupCode: outcome.previous?.groupCode ?? null,
        previousStatus: outcome.previous?.status ?? "standard",
      },
    });
  }

  const saved = await ref.get();
  const booking = mapBookingDoc(saved.id, saved.data() ?? {});
  if (isNdisVisit(outcome.scope)) {
    const { enqueueNdisVisitStatus } = await import('@/lib/ndis/careplus-visit-status');
    await enqueueNdisVisitStatus(booking, 'scheduled');
  }
  return booking;
}

/**
 * Checks a scoped visit again after a reassignment or reschedule. Ordinary
 * visits are skipped without any extra reads beyond the job itself. Never
 * throws: the reassignment or reschedule has already been saved.
 */
export async function recheckVisitNdisScopeSafe(
  businessId: string,
  jobId: string,
  trigger: "assignment" | "reschedule",
): Promise<void> {
  try {
    const ref = adminDb.collection(JOBS_COLLECTION).doc(jobId);
    const first = await ref.get();
    const scope = parseNdisVisitScope(first.data()?.[NDIS_VISIT_SCOPE_FIELD]);
    if (!scope || !isNdisVisit(scope) || first.data()?.businessId !== businessId) return;

    const context = await ndisSchedulingContext(businessId);
    const result = await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const current = parseNdisVisitScope(snap.data()?.[NDIS_VISIT_SCOPE_FIELD]);
      // A scheduler changed it meanwhile: their newer decision stands.
      if (!current || !isNdisVisit(current) || current.scopeVersion !== scope.scopeVersion) return null;
      const next = recheckNdisVisitScope(current, context.rows, trigger, Date.now());
      tx.update(ref, { [NDIS_VISIT_SCOPE_FIELD]: scopeToFirestore(next.scope) });
      return next;
    });
    if (!result?.changed) return;
    const bookingCode = typeof first.data()?.bookingCode === "string" ? first.data()!.bookingCode : null;
    await logAuditEvent({
      businessId,
      category: "booking",
      action: "booking.ndis_scope_review",
      actor: { uid: null, role: "system", name: null, email: null },
      source: "system",
      summary: `Visit ${bookingCode ?? jobId} NDIS scope needs review after ${trigger === "assignment" ? "reassignment" : "reschedule"}`,
      targetId: jobId,
      targetLabel: bookingCode,
      metadata: {
        groupCode: result.scope.groupCode,
        scopeVersion: result.scope.scopeVersion,
        trigger,
      },
    });
  } catch (error) {
    console.error("[ndis] visit scope recheck failed", error);
  }
}
