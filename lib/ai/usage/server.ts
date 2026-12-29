import "server-only";
import { createHash } from "node:crypto";
import type { DocumentReference, Firestore, Transaction } from "firebase-admin/firestore";
import { serviceMsInPeriod, summarizeUsage, usagePeriod, type UsageEvent } from "./calculation";
import { AI_USAGE_COLLECTION } from "./collections";
import { getAiPackageAccount, initializeOnboardingAiPackage } from "./package-server";
import { offerType } from "@/lib/subscription-plans/offers";
import { validAiMinutes } from "./packages";
import { getAiAllowanceBudget } from "../package-access";

export { AI_USAGE_COLLECTION } from "./collections";

export function usageEventRef(db: Firestore, businessId: string, event: UsageEvent) {
  const key = createHash("sha256").update(`${event.kind}:${event.sourceId}`).digest("hex");
  return db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("events").doc(key);
}

/** The caller reads this reference before any writes and commits it with the completed work. */
export function setUsageEvent(tx: Transaction, db: Firestore, businessId: string, event: UsageEvent) {
  tx.create(usageEventRef(db, businessId, event), { ...event, recordedAt: Date.now() });
}

export async function createMeteredVoiceLog(db: Firestore, businessId: string, logRef: DocumentReference, record: Record<string, unknown>, usage: UsageEvent | null, reservationId?: string) {
  const baseline = usage ? await getAiAllowanceBudget(db, businessId) : null;
  return db.runTransaction(async tx => {
    const logSnap = await tx.get(logRef);
    if (logSnap.exists) return false;
    const reservationRef = reservationId
      ? db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("allowance_reservations").doc(reservationId)
      : null;
    const reservationSnap = reservationRef ? await tx.get(reservationRef) : null;
    const reservation = reservationSnap?.data();
    const balanceRef = reservation?.state === "reserved"
      ? db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("allowance_periods").doc(String(reservation.periodStart))
      : null;
    const balanceSnap = balanceRef ? await tx.get(balanceRef) : null;
    if (reservation?.state === "reserved" && (!balanceRef || !balanceSnap?.exists)) {
      throw new Error("AI allowance balance is unavailable for the active call reservation.");
    }
    const legacyBalanceRef = usage && baseline && reservation?.state !== "reserved"
      ? db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("allowance_periods").doc(String(baseline.period.start))
      : null;
    const legacyBalanceSnap = legacyBalanceRef ? await tx.get(legacyBalanceRef) : null;
    const reservedMs = reservation?.state === "reserved" ? Math.max(0, Number(reservation.reservedMs ?? 0)) : 0;
    const actualMs = usage ? Math.min(reservedMs || usage.serviceMs, Math.max(0, usage.serviceMs)) : 0;
    if (usage) {
      const adjusted = actualMs === usage.serviceMs ? usage : { ...usage, serviceMs: actualMs, endedAt: Math.min(usage.endedAt, usage.startedAt + actualMs) };
      setUsageEvent(tx, db, businessId, adjusted);
    }
    if (reservation?.state === "reserved" && reservationRef && balanceRef && balanceSnap) {
      tx.set(balanceRef, { usedMs: Number(balanceSnap.get("usedMs") ?? 0) + actualMs,
        reservedMs: Math.max(0, Number(balanceSnap.get("reservedMs") ?? 0) - reservedMs),
        revision: Number(balanceSnap.get("revision") ?? 0) + 1, updatedAt: Date.now() }, { merge: true });
      tx.update(reservationRef, { state: "settled", actualMs, settledAt: Date.now() });
    } else if (usage && baseline && reservation?.state !== "settled") {
      const contribution = serviceMsInPeriod(usage, baseline.period);
      tx.set(legacyBalanceRef!, { periodStart: baseline.period.start, periodEnd: baseline.period.end,
        allowanceMs: baseline.allowanceMs, usedMs: Math.max(Number(legacyBalanceSnap?.get("usedMs") ?? 0), baseline.usedMs) + contribution,
        reservedMs: Number(legacyBalanceSnap?.get("reservedMs") ?? 0), revision: Number(legacyBalanceSnap?.get("revision") ?? 0) + 1,
        updatedAt: Date.now() }, { merge: true });
    }
    tx.create(logRef, record);
    return true;
  });
}

export async function getBusinessUsage(db: Firestore, businessId: string, business: Record<string, unknown>, now = Date.now()) {
  let settings = await getAiPackageAccount(db, businessId, now);
  if (!settings.packageEnrollment && business.plan && typeof business.plan === "object" && offerType(business.plan) === "ai_agent") {
    await initializeOnboardingAiPackage(db, businessId, now);
    settings = await getAiPackageAccount(db, businessId, now);
  }
  // A historical test checkout must not look like a paid package in production.
  const enrollment = process.env.NODE_ENV === "production" && settings.sandboxBilling && !settings.liveBilling
    ? null : settings.packageEnrollment;
  const period = enrollment?.period ?? usagePeriod(business, now);
  const account = db.collection(AI_USAGE_COLLECTION).doc(businessId);
  // Single-field index; completed calls crossing the boundary are clipped by the calculator.
  const rows = await account.collection("events").where("endedAt", ">=", period.start).orderBy("endedAt").limit(10_001).get();
  // Never display a partial balance as an accurate one.
  if (rows.size > 10_000) throw new Error("Usage period exceeds reporting limit");
  const override = validAiMinutes(settings.allowanceMinutes) ? settings.allowanceMinutes : null;
  const allowance = override ?? ((settings.sandboxBilling || settings.liveBilling) && enrollment && now >= enrollment.period.end ? 0 : enrollment?.package.minutes ?? null);
  return { ...summarizeUsage(businessId, String(business.businessName ?? business.name ?? businessId), period, allowance, rows.docs.map(doc => doc.data() as UsageEvent)),
    package: enrollment?.package ?? null, pendingPackage: enrollment?.pending ?? null, adminOverrideMinutes: override,
    allowanceSource: override !== null ? "admin_override" as const : enrollment ? "package" as const : "not_configured" as const };
}
