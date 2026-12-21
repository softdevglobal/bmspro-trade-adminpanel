import "server-only";
import type { Firestore } from "firebase-admin/firestore";
import { AI_USAGE_COLLECTION } from "./usage/collections";
import { getAiPackageAccount } from "./usage/package-server";
import { timestampMs } from "./usage/calculation";
import { offerType } from "@/lib/subscription-plans/offers";

/** Reads the same enrollment as AI usage. A software tier, manual minutes
 * override or enabled voice permission is not itself an AI subscription. */
export async function hasActiveAiPackage(db: Firestore, businessId: string, now = Date.now()): Promise<boolean> {
  const [businessDoc, accountDoc] = await Promise.all([
    db.collection("businesses").doc(businessId).get(), db.collection(AI_USAGE_COLLECTION).doc(businessId).get(),
  ]);
  const business = businessDoc.data();
  if (!business || business.isActive === false) return false;
  let account = accountDoc.data();
  // Keep previously activated no-payment enrollments consistent with their
  // existing renewal policy. Stripe-managed periods never renew on a read.
  if (account?.packageEnrollment && !account.sandboxBilling) account = await getAiPackageAccount(db, businessId, now);
  if (account?.cancellation?.subscriptionId === account?.sandboxBilling?.subscriptionId && account?.cancellation?.effectiveAt <= now) return false;
  const enrollment = account?.packageEnrollment;
  if (enrollment) return typeof enrollment.package?.id === "string" &&
    enrollment.period?.start <= now && enrollment.period?.end > now;
  // A paid/in-trial AI onboarding plan can precede its first usage read.
  // A pending checkout, expired base period or software-only plan cannot qualify.
  const plan = business.plan;
  if (!plan || typeof plan !== "object" || offerType(plan) !== "ai_agent") return false;
  const paid = business.billing_status === "active";
  const trial = business.billing_status === "trialing" || business.accountStatus === "active_trial";
  const start = timestampMs(trial ? business.trial_start : business.subscriptionPeriodStart);
  const end = timestampMs(trial ? business.trial_end : business.subscriptionPeriodEnd);
  return (paid || trial) && start !== null && start <= now && end !== null && end > now;
}

export async function aiCancellationEffective(db: Firestore, businessId: string, now = Date.now()) {
  const account = (await db.collection(AI_USAGE_COLLECTION).doc(businessId).get()).data();
  const change = account?.cancellation;
  return Boolean(change && change.subscriptionId === account?.sandboxBilling?.subscriptionId &&
    ["scheduled", "completed"].includes(change.status) && change.effectiveAt <= now);
}
