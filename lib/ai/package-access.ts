import "server-only";
import type { Firestore } from "firebase-admin/firestore";
import { AI_USAGE_COLLECTION } from "./usage/collections";
import { holdCallMinutes } from "./usage/holds";
import { serviceMsInPeriod, timestampMs, type UsageEvent } from "./usage/calculation";
import { offerType } from "@/lib/subscription-plans/offers";
import { validAiMinutes } from "./usage/packages";

/** Reads the same enrollment as AI usage. A software tier, manual minutes
 * override or enabled voice permission is not itself an AI subscription. */
export async function hasActiveAiPackage(db: Firestore, businessId: string, now = Date.now()): Promise<boolean> {
  return await remainingAiMs(db, businessId, now) > 0;
}

/** For a new phone call: minutes must remain after other calls in progress, and this call holds some. */
export function holdAiCall(db: Firestore, businessId: string, callId: string, now = Date.now()): Promise<boolean> {
  return holdCallMinutes(db, businessId, callId, () => remainingAiMs(db, businessId, now), now);
}

/** Zero without an active package. */
async function remainingAiMs(db: Firestore, businessId: string, now: number): Promise<number> {
  const [businessDoc, accountDoc] = await Promise.all([
    db.collection("businesses").doc(businessId).get(), db.collection(AI_USAGE_COLLECTION).doc(businessId).get(),
  ]);
  const business = businessDoc.data();
  if (!business || business.isActive === false) return 0;
  const account = accountDoc.data();
  if (process.env.NODE_ENV === "production" && account?.sandboxBilling && !account?.liveBilling) return 0;
  if (account?.cancellation?.subscriptionId && [account?.sandboxBilling?.subscriptionId, account?.liveBilling?.subscriptionId].includes(account.cancellation.subscriptionId) && account?.cancellation?.effectiveAt <= now) return 0;
  const enrollment = account?.packageEnrollment;
  let period: { start: number; end: number };
  let minutes: number;
  if (enrollment) {
    if (typeof enrollment.package?.id !== "string" || !validAiMinutes(enrollment.package?.minutes) ||
        !Number.isFinite(enrollment.period?.start) || !Number.isFinite(enrollment.period?.end) ||
        enrollment.period.start > now || enrollment.period.end <= now) return 0;
    period = enrollment.period;
    minutes = enrollment.package.minutes;
  } else {
  // A paid/in-trial AI onboarding plan can precede its first usage read.
  // A pending checkout, expired base period or software-only plan cannot qualify.
  const plan = business.plan;
  if (!plan || typeof plan !== "object" || offerType(plan) !== "ai_agent") return 0;
  const paid = business.billing_status === "active";
  const trial = business.billing_status === "trialing" || business.accountStatus === "active_trial";
  const start = timestampMs(trial ? business.trial_start : business.subscriptionPeriodStart);
  const end = timestampMs(trial ? business.trial_end : business.subscriptionPeriodEnd);
    if (!((paid || trial) && start !== null && start <= now && end !== null && end > now) || !validAiMinutes(plan.aiMinutes)) return 0;
    period = { start, end };
    minutes = plan.aiMinutes;
  }
  if (validAiMinutes(account?.allowanceMinutes)) minutes = account.allowanceMinutes;
  if (minutes === 0) return 0;
  const rows = await db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("events")
    .where("endedAt", ">=", period.start).orderBy("endedAt").limit(10_001).get();
  if (rows.size > 10_000) return 0;
  const usedMs = rows.docs.reduce((sum, doc) => sum + serviceMsInPeriod(doc.data() as UsageEvent,
    { ...period, basis: "ai_package" }), 0);
  return Math.max(0, minutes * 60_000 - usedMs);
}

export async function aiCancellationEffective(db: Firestore, businessId: string, now = Date.now()) {
  if (!await hasActiveAiPackage(db, businessId, now)) return true;
  const account = (await db.collection(AI_USAGE_COLLECTION).doc(businessId).get()).data();
  const change = account?.cancellation;
  return Boolean(change && [account?.sandboxBilling?.subscriptionId, account?.liveBilling?.subscriptionId].includes(change.subscriptionId) &&
    ["scheduled", "completed"].includes(change.status) && change.effectiveAt <= now);
}
