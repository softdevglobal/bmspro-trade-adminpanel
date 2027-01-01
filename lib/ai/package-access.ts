import "server-only";
import type { Firestore } from "firebase-admin/firestore";
import { AI_USAGE_COLLECTION } from "./usage/collections";
import { timestampMs } from "./usage/calculation";
import { USAGE_LIMIT_ERROR, usageTotals } from "./usage/totals";
import { offerType } from "@/lib/subscription-plans/offers";
import { validAiMinutes } from "./usage/packages";
import { releaseExpiredAiAllowances } from "./usage/allowance-ledger";
import { testPaymentsCount } from "./sandbox-businesses";

/** Reads the same enrollment as AI usage. A software tier, manual minutes
 * override or enabled voice permission is not itself an AI subscription. */
export async function getAiAllowanceBudget(db: Firestore, businessId: string, now = Date.now()): Promise<{
  period: { start: number; end: number; basis: "ai_package" };
  allowanceMs: number;
  usedMs: number;
} | null> {
  const [businessDoc, accountDoc] = await Promise.all([
    db.collection("businesses").doc(businessId).get(), db.collection(AI_USAGE_COLLECTION).doc(businessId).get(),
  ]);
  const business = businessDoc.data();
  if (!business || business.isActive === false) return null;
  const account = accountDoc.data();
  if (account?.sandboxBilling && !account?.liveBilling && !testPaymentsCount(businessId)) return null;
  if (account?.cancellation?.subscriptionId && [account?.sandboxBilling?.subscriptionId, account?.liveBilling?.subscriptionId].includes(account.cancellation.subscriptionId) && account?.cancellation?.effectiveAt <= now) return null;
  const enrollment = account?.packageEnrollment;
  let period: { start: number; end: number };
  let minutes: number;
  if (enrollment) {
    if (typeof enrollment.package?.id !== "string" || !validAiMinutes(enrollment.package?.minutes) ||
        !Number.isFinite(enrollment.period?.start) || !Number.isFinite(enrollment.period?.end) ||
        enrollment.period.start > now || enrollment.period.end <= now) return null;
    period = enrollment.period;
    minutes = enrollment.package.minutes;
  } else {
  // A paid/in-trial AI onboarding plan can precede its first usage read.
  // A pending checkout, expired base period or software-only plan cannot qualify.
  const plan = business.plan;
  if (!plan || typeof plan !== "object" || offerType(plan) !== "ai_agent") return null;
  const paid = business.billing_status === "active";
  const trial = business.billing_status === "trialing" || business.accountStatus === "active_trial";
  const start = timestampMs(trial ? business.trial_start : business.subscriptionPeriodStart);
  const end = timestampMs(trial ? business.trial_end : business.subscriptionPeriodEnd);
    if (!((paid || trial) && start !== null && start <= now && end !== null && end > now) || !validAiMinutes(plan.aiMinutes)) return null;
    period = { start, end };
    minutes = plan.aiMinutes;
  }
  if (validAiMinutes(account?.allowanceMinutes)) minutes = account.allowanceMinutes;
  if (minutes === 0) return null;
  const periodRef = db.collection(AI_USAGE_COLLECTION).doc(businessId)
    .collection("allowance_periods").doc(String(period.start));
  const savedBalance = await periodRef.get();
  if (savedBalance.exists && savedBalance.get("periodEnd") === period.end) {
    return { period: { ...period, basis: "ai_package" }, allowanceMs: minutes * 60_000,
      usedMs: Math.max(0, Number(savedBalance.get("usedMs") ?? 0)) };
  }
  // The first read of a period has no balance yet: add up its events with Firestore, at about one
  // read per 1,000 events, so a busy period is still counted exactly instead of being refused.
  let usedMs: number;
  try {
    const { breakdown } = await usageTotals(db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("events"),
      { ...period, basis: "ai_package" });
    usedMs = breakdown.voice + breakdown.chat + breakdown.email;
  } catch (error) {
    // Only without the indexes: the slow count stops at 10,000 events, and a partial count must not unlock calls.
    if (error instanceof Error && error.message === USAGE_LIMIT_ERROR) return null;
    throw error;
  }
  await db.runTransaction(async tx => {
    const current = await tx.get(periodRef);
    if (current.exists && current.get("periodEnd") === period.end) return;
    tx.set(periodRef, { periodStart: period.start, periodEnd: period.end, allowanceMs: minutes * 60_000,
      usedMs: Math.max(usedMs, Number(current.get("usedMs") ?? 0)), reservedMs: Number(current.get("reservedMs") ?? 0),
      revision: Number(current.get("revision") ?? 0) + 1, updatedAt: now, initializedFromEventHistoryAt: now }, { merge: true });
  });
  return { period: { ...period, basis: "ai_package" }, allowanceMs: minutes * 60_000, usedMs };
}

export async function hasActiveAiPackage(db: Firestore, businessId: string, now = Date.now(), reservationId?: string | null): Promise<boolean> {
  const budget = await getAiAllowanceBudget(db, businessId, now);
  if (!budget) return false;
  if (reservationId && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(reservationId)) {
    const reservation = await db.collection(AI_USAGE_COLLECTION).doc(businessId)
      .collection("allowance_reservations").doc(reservationId).get();
    const row = reservation.data();
    if (row?.businessId === businessId && row.state === "reserved" && row.periodStart === budget.period.start && Number(row.expiresAt) > now) return true;
  }
  await releaseExpiredAiAllowances(db, businessId, budget.period.start, now);
  const ledger = await db.collection(AI_USAGE_COLLECTION).doc(businessId)
    .collection("allowance_periods").doc(String(budget.period.start)).get();
  const usedMs = Math.max(budget.usedMs, Math.max(0, Number(ledger.get("usedMs") ?? 0)));
  const reservedMs = Math.max(0, Number(ledger.get("reservedMs") ?? 0));
  return usedMs + reservedMs < budget.allowanceMs;
}

export async function aiCancellationEffective(db: Firestore, businessId: string, now = Date.now()) {
  if (!await hasActiveAiPackage(db, businessId, now)) return true;
  const account = (await db.collection(AI_USAGE_COLLECTION).doc(businessId).get()).data();
  const change = account?.cancellation;
  return Boolean(change && [account?.sandboxBilling?.subscriptionId, account?.liveBilling?.subscriptionId].includes(change.subscriptionId) &&
    ["scheduled", "completed"].includes(change.status) && change.effectiveAt <= now);
}
