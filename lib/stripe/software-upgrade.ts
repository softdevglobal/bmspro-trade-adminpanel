import "server-only";
import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { adminDb } from "@/lib/firebase/admin";
import { getStripe } from "./client";
import { getAppBaseUrl } from "./config";
import { getOrCreateStripeCustomerId } from "./customers";
import { assessPlanChange } from "@/lib/subscription-plans/tenant-subscription";

const CHECKOUTS = "software_upgrade_checkouts";
const RECEIPTS = "software_upgrade_invoices";
export async function createSoftwareUpgradeCheckout(businessId: string, ownerUid: string, planId: string) {
  const check = await assessPlanChange(businessId, planId);
  if (!check.ok || !check.assessment.allowed || check.assessment.purchaseKind !== "software_upgrade") throw new Error(check.ok ? check.assessment.blockReason ?? "Software upgrade is not available." : check.error);
  const plan = check.targetPlan;
  const cents = Math.round(plan.price * 100);
  if (!Number.isSafeInteger(cents) || cents < 50) throw new Error("Software upgrade price must be at least AU$0.50.");
  if (![7, 28].includes(plan.validityDays)) throw new Error("Software upgrade needs a supported 7-day or 28-day cycle.");
  const stripe = getStripe();
  const ref = adminDb.collection(CHECKOUTS).doc(businessId);
  const prior = (await ref.get()).data();
  if (prior && !prior.completed && prior.expiresAt <= Date.now()) {
    if (!prior.sessionId || (await stripe.checkout.sessions.retrieve(prior.sessionId)).status !== "expired") throw new Error("The earlier software checkout needs verification before another can be started.");
  }
  const reservation = await adminDb.runTransaction(async tx => {
    const business = (await tx.get(adminDb.collection("businesses").doc(businessId))).data();
    const pending = (await tx.get(ref)).data();
    if (!business || business.ownerUid !== ownerUid) throw new Error("Business owner access required.");
    if (business.softwareUpgrade?.subscriptionId && business.softwareUpgrade.status !== "canceled") throw new Error("A separate software subscription already exists. Manage it in Stripe.");
    if (pending && !pending.completed && (pending.expiresAt > Date.now() || pending.attempt !== prior?.attempt)) {
      if (pending.planId !== planId) throw new Error("Finish or expire the existing software checkout first.");
      return pending as { attempt: string; planId: string; name: string; staff: number; cents: number; days: number; expiresAt: number; priceLabel: string };
    }
    const value = { attempt: randomUUID(), businessId, ownerUid, planId, name: plan.name, staff: plan.staff, cents,
      days: plan.validityDays, priceLabel: `AU$${plan.price}/${plan.validityDays}-day`, expiresAt: Math.floor(Date.now() / 1000) * 1000 + 31 * 60_000 };
    tx.set(ref, value);
    tx.create(adminDb.collection(CHECKOUTS).doc(`attempt_${value.attempt}`), value);
    return value;
  });
  const customer = await getOrCreateStripeCustomerId(businessId);
  const metadata = { type: "software_upgrade", businessId, ownerUid, attempt: reservation.attempt };
  const origin = getAppBaseUrl();
  const session = await stripe.checkout.sessions.create({ mode: "subscription", customer, metadata, subscription_data: { metadata },
    client_reference_id: businessId, payment_method_types: ["card"], expires_at: Math.floor(reservation.expiresAt / 1000),
    line_items: [{ quantity: 1, price_data: { currency: "aud", unit_amount: reservation.cents,
      recurring: { interval: "day", interval_count: reservation.days }, product_data: { name: `${reservation.name} — separate software`, metadata: { planId } } } }],
    success_url: `${origin}/dashboard/subscription?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/dashboard/subscription?checkout=canceled`,
  }, { idempotencyKey: `software-upgrade:${reservation.attempt}` });
  if (!session.url) throw new Error("Stripe did not return a software checkout URL.");
  await adminDb.runTransaction(async tx => { if ((await tx.get(ref)).data()?.attempt === reservation.attempt) tx.set(ref, { sessionId: session.id }, { merge: true }); });
  return { url: session.url, sessionId: session.id };
}

function id(value: unknown): string | null {
  return typeof value === "string" ? value : value && typeof value === "object" && "id" in value && typeof value.id === "string" ? value.id : null;
}

/** Separate invoice receipts atomically grant software seats without writing
 * the main plan, AI account, staffLimit, SMS balance or main subscription ID. */
export async function fulfillSoftwareUpgradeInvoice(invoice: Stripe.Invoice, subscription: Stripe.Subscription) {
  if (subscription.metadata.type !== "software_upgrade" || invoice.status !== "paid") throw new Error("A verified paid software invoice is required.");
  const { businessId, ownerUid, attempt } = subscription.metadata;
  if (!businessId || !ownerUid || !attempt || businessId.includes("/") || attempt.includes("/")) throw new Error("Invalid software subscription metadata.");
  const receipt = adminDb.collection(RECEIPTS).doc(invoice.id);
  const ref = adminDb.collection("businesses").doc(businessId);
  return adminDb.runTransaction(async tx => {
    const [seen, business, sourceDoc, pending] = await Promise.all([
      tx.get(receipt), tx.get(ref), tx.get(adminDb.collection(CHECKOUTS).doc(`attempt_${attempt}`)), tx.get(adminDb.collection(CHECKOUTS).doc(businessId)),
    ]);
    if (seen.exists) return true;
    const source = sourceDoc.data();
    const data = business.data();
    if (!source || !data || source.businessId !== businessId || source.ownerUid !== ownerUid || data.ownerUid !== ownerUid) throw new Error("Software invoice ownership mismatch.");
    const lines = invoice.lines.data.filter(line => id(line.parent?.subscription_item_details?.subscription) === subscription.id);
    if (invoice.currency !== "aud" || invoice.amount_paid < source.cents || invoice.lines.has_more || lines.length !== 1 || lines[0].quantity !== 1 || lines[0].amount !== source.cents) throw new Error("Software invoice does not match its checkout.");
    const periodStart = lines[0].period.start * 1000;
    const periodEnd = lines[0].period.end * 1000;
    if (!(periodStart < periodEnd)) throw new Error("Invalid software invoice period.");
    const old = data.softwareUpgrade;
    if (old?.subscriptionId && old.subscriptionId !== subscription.id && old.status !== "canceled") throw new Error("Another software subscription is already active.");
    if (!old || periodStart >= old.periodStart) {
      tx.update(ref, { softwareUpgrade: { planId: source.planId, name: source.name, staff: source.staff, priceLabel: source.priceLabel,
        subscriptionId: subscription.id, status: subscription.status, periodStart, periodEnd } });
    }
    if (data.stripeSubscriptionId === subscription.id && data.planId === source.planId && periodStart >= (data.subscriptionPeriodStart ?? 0)) {
      tx.update(ref, { subscriptionPeriodStart: periodStart, subscriptionPeriodEnd: periodEnd, billing_status: "active", accountStatus: "active" });
      tx.update(adminDb.collection("users").doc(ownerUid), { billing_status: "active", accountStatus: "active" });
    }
    tx.create(receipt, { businessId, subscriptionId: subscription.id, periodStart, periodEnd, fulfilledAt: Date.now() });
    if (pending.data()?.attempt === attempt) tx.set(adminDb.collection(CHECKOUTS).doc(businessId), { completed: true }, { merge: true });
    return false;
  });
}

export async function cancelSoftwareUpgrade(subscription: Stripe.Subscription) {
  const businessId = subscription.metadata.businessId;
  if (!businessId || subscription.metadata.type !== "software_upgrade") return;
  const ref = adminDb.collection("businesses").doc(businessId);
  await adminDb.runTransaction(async tx => {
    const value = (await tx.get(ref)).data()?.softwareUpgrade;
    if (value?.subscriptionId === subscription.id) tx.update(ref, { softwareUpgrade: { ...value, status: "canceled" } });
  });
}

export async function confirmSoftwareUpgradeSession(session: Stripe.Checkout.Session, businessId: string) {
  if (session.metadata?.businessId !== businessId || session.metadata.type !== "software_upgrade" || session.status !== "complete" || session.payment_status !== "paid") throw new Error("Software checkout is unpaid or belongs to another business.");
  const subscriptionId = id(session.subscription);
  const invoiceId = id(session.invoice);
  if (!subscriptionId || !invoiceId) throw new Error("Software payment is awaiting its invoice.");
  const stripe = getStripe();
  const [invoice, subscription] = await Promise.all([stripe.invoices.retrieve(invoiceId), stripe.subscriptions.retrieve(subscriptionId)]);
  if (id(invoice.parent?.subscription_details?.subscription) !== subscriptionId) throw new Error("Software invoice subscription mismatch.");
  return fulfillSoftwareUpgradeInvoice(invoice, subscription);
}
