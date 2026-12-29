import "server-only";
import { createHash } from "node:crypto";
import type { DocumentReference, Firestore, Transaction } from "firebase-admin/firestore";
import { summarizeUsage, usagePeriod, type UsageEvent } from "./calculation";
import { AI_USAGE_COLLECTION } from "./collections";
import { releaseCallHold } from "./holds";
import { getAiPackageAccount, initializeOnboardingAiPackage } from "./package-server";
import { offerType } from "@/lib/subscription-plans/offers";
import { validAiMinutes } from "./packages";

export { AI_USAGE_COLLECTION } from "./collections";

export function usageEventRef(db: Firestore, businessId: string, event: UsageEvent) {
  const key = createHash("sha256").update(`${event.kind}:${event.sourceId}`).digest("hex");
  return db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("events").doc(key);
}

/** The caller reads this reference before any writes and commits it with the completed work. */
export function setUsageEvent(tx: Transaction, db: Firestore, businessId: string, event: UsageEvent) {
  tx.create(usageEventRef(db, businessId, event), { ...event, recordedAt: Date.now() });
}

export async function createMeteredVoiceLog(db: Firestore, businessId: string, logRef: DocumentReference, record: Record<string, unknown>, usage: UsageEvent | null, callId?: string) {
  return db.runTransaction(async tx => {
    if ((await tx.get(logRef)).exists) return false;
    const releaseHold = callId ? await releaseCallHold(tx, db, businessId, callId) : () => {};
    releaseHold();
    if (usage) setUsageEvent(tx, db, businessId, usage);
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
