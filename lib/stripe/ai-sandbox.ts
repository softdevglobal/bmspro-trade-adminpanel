import "server-only";
import { reconcileSoftwareContinuation } from "./software-continuation";
import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { adminDb } from "@/lib/firebase/admin";
import { getAppBaseUrl } from "./config";
import { aiSandboxEnabled, getAiSandboxStripe } from "./ai-sandbox-config";
import { aiPackageFromPlan, type AiPackage } from "@/lib/ai/usage/packages";
import { AI_USAGE_COLLECTION } from "@/lib/ai/usage/collections";
import { AI_SUBSCRIPTION_PLANS_COLLECTION } from "@/lib/subscription-plans/types";

const CHECKOUTS = "ai_stripe_sandbox_checkouts";
const EVENTS = "ai_stripe_sandbox_events";
const SUBSCRIPTIONS = "ai_stripe_sandbox_subscriptions";
export class AiSandboxError extends Error {
  constructor(message: string, public status = 409) { super(message); }
}
function requireEnabled(businessId: string) {
  if (!aiSandboxEnabled(businessId)) throw new AiSandboxError("AI sandbox payments are not enabled on this server.", 403);
}
function stringId(value: unknown): string | null {
  return typeof value === "string" ? value : value && typeof value === "object" && "id" in value && typeof value.id === "string" ? value.id : null;
}

/** Separate test customers/prices: never reuses or replaces live billing IDs. */
export async function createAiSandboxCheckout(businessId: string, ownerUid: string, packageId: string, expected: { minutes: number; validityDays: number }) {
  requireEnabled(businessId);
  const stripe = getAiSandboxStripe();
  const [business, planDoc] = await Promise.all([
    adminDb.collection("businesses").doc(businessId).get(),
    adminDb.collection(AI_SUBSCRIPTION_PLANS_COLLECTION).doc(packageId).get(),
  ]);
  if (!business.exists || business.data()?.ownerUid !== ownerUid) throw new AiSandboxError("Business owner access required.", 403);
  const plan = planDoc.data();
  const pkg = plan && aiPackageFromPlan(packageId, plan);
  if (!pkg || !plan || pkg.minutes !== expected.minutes || pkg.validityDays !== expected.validityDays) throw new AiSandboxError("Package changed. Refresh and review it before checkout.");
  const cents = typeof plan.price === "number" ? Math.round(plan.price * 100) : NaN;
  if (!Number.isSafeInteger(cents) || cents < 50) throw new AiSandboxError("This package needs a price of at least AU$0.50.");
  const ref = adminDb.collection(CHECKOUTS).doc(businessId);
  const attempt = randomUUID();
  const prior = (await ref.get()).data();
  if (prior?.sessionId && !prior.completed) {
    const previous = await stripe.checkout.sessions.retrieve(prior.sessionId);
    if (previous.status === "complete") {
      await confirmAiSandboxCheckout(businessId, ownerUid, prior.sessionId);
      return { activated: true };
    }
  }
  // An expired local lease must not discard a completed checkout whose webhook
  // is delayed. Stripe, rather than elapsed wall time, decides whether it ended.
  if (prior && !prior.completed && prior.expiresAt <= Date.now() && !prior.sessionId) throw new AiSandboxError("An earlier checkout needs operator reconciliation before another can be created.");
  if (prior?.sessionId && !prior.completed && prior.expiresAt <= Date.now()) {
    const previous = await stripe.checkout.sessions.retrieve(prior.sessionId);
    if (previous.status !== "expired") throw new AiSandboxError("The previous checkout is still open or awaiting payment verification. Complete its verification before starting another.");
  }
  // Reserve one checkout per business. Retrying returns the same Stripe session.
  const reservation = await adminDb.runTransaction(async tx => {
    const account = (await tx.get(adminDb.collection(AI_USAGE_COLLECTION).doc(businessId))).data();
    const pending = (await tx.get(ref)).data();
    if (account?.sandboxBilling?.subscriptionId && account.sandboxBilling.status !== "canceled") throw new AiSandboxError("A sandbox subscription already exists. Cancel it in Stripe before starting another.");
    if (pending && !pending.completed && (pending.expiresAt > Date.now() || pending.attempt !== prior?.attempt)) {
      if (pending.packageId !== packageId) throw new AiSandboxError("Finish or expire the existing sandbox checkout before selecting another package.");
      return pending as { attempt: string; packageId: string; pkg: AiPackage; cents: number; expiresAt: number };
    }
    const value = { attempt, packageId, pkg, cents, expiresAt: Math.floor(Date.now() / 1000) * 1000 + 31 * 60_000 };
    tx.set(ref, value);
    tx.create(adminDb.collection(CHECKOUTS).doc(`attempt_${attempt}`), { ...value, businessId, ownerUid });
    return value;
  });
  const metadata = { type: "ai_sandbox", businessId, ownerUid, attempt: reservation.attempt };
  const origin = getAppBaseUrl();
  const session = await stripe.checkout.sessions.create({
    mode: "subscription", client_reference_id: businessId, metadata,
    subscription_data: { metadata }, payment_method_types: ["card"],
    line_items: [{ quantity: 1, price_data: { currency: "aud", unit_amount: reservation.cents,
      recurring: { interval: reservation.pkg.validityDays === 28 ? "month" : "week" },
      product_data: { name: reservation.pkg.name, metadata: { packageId: reservation.packageId } } } }],
    expires_at: Math.floor(reservation.expiresAt / 1000),
    success_url: `${origin}/dashboard/subscription/ai-packages?ai_checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/dashboard/subscription/ai-packages?ai_checkout=canceled`,
  }, { idempotencyKey: `ai-sandbox:${reservation.attempt}` });
  if (session.livemode || !session.url) throw new AiSandboxError("Stripe did not return a sandbox checkout URL.");
  await adminDb.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    if (current?.attempt === reservation.attempt) tx.set(ref, { sessionId: session.id }, { merge: true });
  });
  return { url: session.url };
}

/** Only a verified paid invoice grants minutes. Reads Stripe's subscription to
 * identify our own metadata; Connect/customer invoice events cannot enter here. */
export async function processAiSandboxEvent(event: Pick<Stripe.Event, "id" | "type" | "livemode" | "data">) {
  if (event.livemode) throw new AiSandboxError("Live events are not accepted by the AI sandbox.", 400);
  if (event.type !== "invoice.paid" && event.type !== "customer.subscription.deleted" && event.type !== "invoice.payment_failed") return;
  const stripe = getAiSandboxStripe();
  const invoice = event.type.startsWith("invoice.") ? event.data.object as Stripe.Invoice : null;
  const subscriptionId = invoice ? stringId(invoice.parent?.subscription_details?.subscription) ?? stringId((invoice as unknown as { subscription?: unknown }).subscription) : (event.data.object as Stripe.Subscription).id;
  if (!subscriptionId) return;
  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  // Checked before anything is written. Returning quietly stops Stripe retrying events for unlisted businesses.
  if (process.env.NODE_ENV === "production" && !aiSandboxEnabled(subscription.metadata.businessId ?? "")) return;
  if (!subscription.livemode && subscription.metadata.type === "software_continuation") {
    await reconcileSoftwareContinuation(subscription, invoice, event.type);
    return;
  }
  if (event.type === "customer.subscription.deleted" && subscription.metadata.type === "ai_sandbox") await reconcileSoftwareContinuation(subscription, null, event.type);
  if (subscription.livemode || subscription.metadata.type !== "ai_sandbox") return;
  const { businessId, ownerUid, attempt } = subscription.metadata;
  if (!businessId || !ownerUid || !attempt) throw new AiSandboxError("Sandbox subscription metadata is incomplete.");
  requireEnabled(businessId);
  const accountRef = adminDb.collection(AI_USAGE_COLLECTION).doc(businessId);
  const eventRef = adminDb.collection(EVENTS).doc(event.type === "invoice.paid" && invoice ? `paid_${invoice.id}` : event.id);
  await adminDb.runTransaction(async tx => {
    const checkoutRef = adminDb.collection(CHECKOUTS).doc(businessId);
    const [seen, business, checkout, accountDoc, bound, reservationDoc] = await Promise.all([
      tx.get(eventRef), tx.get(adminDb.collection("businesses").doc(businessId)),
      tx.get(adminDb.collection(CHECKOUTS).doc(`attempt_${attempt}`)), tx.get(accountRef),
      tx.get(adminDb.collection(SUBSCRIPTIONS).doc(subscriptionId)),
      tx.get(checkoutRef),
    ]);
    if (seen.exists) return;
    if (!business.exists || business.data()?.ownerUid !== ownerUid) throw new AiSandboxError("Sandbox subscription owner mismatch.");
    const account = accountDoc.data() ?? {};
    const source = bound.data() ?? checkout.data();
    if (!source || source.attempt !== attempt || source.businessId !== businessId || source.ownerUid !== ownerUid) throw new AiSandboxError("Unrecognized sandbox checkout.");
    if (account.sandboxBilling?.subscriptionId && account.sandboxBilling.subscriptionId !== subscriptionId && account.sandboxBilling.status !== "canceled") throw new AiSandboxError("A different sandbox subscription is already active.");
    if (invoice && event.type === "invoice.paid") {
      if (invoice.status !== "paid" || invoice.currency !== "aud" || invoice.amount_paid < source.cents) throw new AiSandboxError("Sandbox invoice is not fully paid.");
      const lines = invoice.lines.data.filter(line => stringId(line.parent?.subscription_item_details?.subscription) === subscriptionId);
      if (invoice.lines.has_more || lines.length !== 1 || lines[0].quantity !== 1 || lines[0].amount !== source.cents) throw new AiSandboxError("Sandbox invoice does not match the purchased package.");
      const period = { start: lines[0].period.start * 1000, end: lines[0].period.end * 1000, basis: "ai_package" as const };
      if (!(period.start < period.end)) throw new AiSandboxError("Invalid paid period.");
      // Late/repeated invoices never move the allowance backwards or reset usage.
      const old = account.packageEnrollment;
      if ((!old || period.start >= old.period.start || !account.sandboxBilling) && !(account.sandboxBilling?.subscriptionId === subscriptionId && account.sandboxBilling?.status === "canceled")) {
        if (old && old.period.start !== period.start) tx.set(accountRef.collection("periods").doc(String(old.period.start)), { ...old, closedAt: Date.now() });
        tx.set(accountRef, { packageEnrollment: { package: source.pkg, period, pending: null },
          sandboxBilling: { subscriptionId, status: subscription.status === "canceled" ? "canceled" : "active", invoiceId: invoice.id }, updatedAt: Date.now() }, { merge: true });
      }
      tx.set(adminDb.collection(SUBSCRIPTIONS).doc(subscriptionId), { ...source, businessId, ownerUid });
      if (reservationDoc.data()?.attempt === attempt) tx.set(checkoutRef, { completed: true }, { merge: true });
    } else if (account.sandboxBilling?.subscriptionId === subscriptionId) {
      // Preserve the paid period/history. No automatic unpaid renewals.
      tx.set(accountRef, { sandboxBilling: { ...account.sandboxBilling, status: event.type === "customer.subscription.deleted" ? "canceled" : subscription.status }, updatedAt: Date.now() }, { merge: true });
    }
    tx.create(eventRef, { type: event.type, businessId, subscriptionId, processedAt: Date.now() });
  });
}

/** Authenticated return reconciliation uses Stripe API data, never URL status. */
export async function confirmAiSandboxCheckout(businessId: string, ownerUid: string, sessionId: string) {
  requireEnabled(businessId);
  const stripe = getAiSandboxStripe();
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  if (session.livemode || session.metadata?.type !== "ai_sandbox" || session.metadata.businessId !== businessId || session.metadata.ownerUid !== ownerUid) throw new AiSandboxError("This sandbox checkout does not belong to your business.", 403);
  if (session.status !== "complete" || session.payment_status !== "paid") throw new AiSandboxError("Sandbox payment has not completed. Refresh after payment completes.");
  const invoiceId = stringId(session.invoice);
  if (!invoiceId) throw new AiSandboxError("The paid invoice is not available yet. Retry shortly.");
  const invoice = await stripe.invoices.retrieve(invoiceId);
  await processAiSandboxEvent({ id: `confirm_${invoice.id}`, type: "invoice.paid", livemode: false, data: { object: invoice } });
}
