import "server-only";
import type Stripe from "stripe";
import { adminDb } from "@/lib/firebase/admin";
import { AI_USAGE_COLLECTION } from "@/lib/ai/usage/collections";

/** Process the first software period and subsequent invoices using provider periods. */
export async function reconcileSoftwareContinuation(sub: Stripe.Subscription, invoice: Stripe.Invoice | null, eventType: string) {
  const businessId = sub.metadata.businessId;
  if (!businessId) return;
  const ref = adminDb.collection(AI_USAGE_COLLECTION).doc(businessId);
  const businessRef = adminDb.collection("businesses").doc(businessId);
  await adminDb.runTransaction(async tx => {
    const [accountDoc, businessDoc] = await Promise.all([tx.get(ref), tx.get(businessRef)]);
    const account = accountDoc.data();
    const business = businessDoc.data();
    const change = account?.cancellation;
    if (!business || !change || change.subscriptionId !== sub.id || business.ownerUid !== sub.metadata.ownerUid) return;
    if (Date.now() < change.effectiveAt) return;
    let start = change.effectiveAt;
    let end = start;
    let active = false;
    if (change.existingId) {
      if (eventType !== "customer.subscription.deleted") return;
      const upgrade = business.softwareUpgrade;
      if (upgrade?.subscriptionId === change.existingId) {
        start = upgrade.periodStart;
        end = upgrade.periodEnd;
        active = end > Date.now();
      } else if (business.stripeSubscriptionId === change.existingId) {
        start = business.subscriptionPeriodStart;
        end = business.subscriptionPeriodEnd;
        active = business.billing_status === "active";
      } else throw new Error("Existing software subscription needs reconciliation.");
    } else {
      if (sub.metadata.type !== "software_continuation") return;
      if (invoice) {
        const line = invoice.lines.data.find(row => row.parent?.subscription_item_details?.subscription === sub.id && row.period.start * 1000 >= change.effectiveAt);
        if (!line) return;
        start = line.period.start * 1000;
        end = line.period.end * 1000;
        active = invoice.status === "paid" && invoice.currency === "aud" && invoice.amount_paid >= change.cents;
        if (business.planId === change.planId && (business.subscriptionPeriodStart > start || (!active && business.subscriptionPeriodEnd >= end && business.billing_status === "active"))) return;
      }
      if (sub.status === "canceled") active = false;
    }
    const status = active ? "active" : "pending_payment";
    const common = { planId: change.planId, staffLimit: change.staff, billing_status: active ? "active" : "pending", accountStatus: status, hasFreeTrial: false, trialDays: 0, trial_end: null };
    tx.update(businessRef, { ...common, plan: change.plan, stripeSubscriptionId: change.existingId ?? sub.id, subscriptionPeriodStart: start, subscriptionPeriodEnd: end });
    tx.update(adminDb.collection("users").doc(business.ownerUid), { ...common, plan: change.name, price: change.plan.priceLabel });
    tx.update(ref, { packageEnrollment: null, [`${sub.livemode ? "liveBilling" : "sandboxBilling"}.status`]: "canceled", "cancellation.status": "completed" });
  });
}
