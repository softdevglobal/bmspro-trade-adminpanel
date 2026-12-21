import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
// @ts-expect-error Test runtime supports hooks; app targets Node 20 types.
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import type Stripe from "stripe";
import { fakeFirestore } from "./fake-firestore";

const fake = fakeFirestore();
let checkout: Stripe.Checkout.SessionCreateParams;
let subscription: Record<string, unknown>;
let invoice: Record<string, unknown>;
const sessions = new Map<string, { id: string; url: string }>();
const stripe = { checkout: { sessions: { create: async (body: Stripe.Checkout.SessionCreateParams, options: { idempotencyKey: string }) => {
  checkout = body;
  subscription = { id: "sub_software", metadata: body.subscription_data!.metadata, status: "active" };
  if (!sessions.has(options.idempotencyKey)) sessions.set(options.idempotencyKey, { id: "cs_software", url: "https://checkout.stripe.com/test" });
  return sessions.get(options.idempotencyKey);
}, retrieve: async () => ({ status: "expired" }) } }, subscriptions: { retrieve: async () => subscription }, invoices: { retrieve: async () => invoice } };
const globals = globalThis as typeof globalThis & { __softwareTest?: unknown };
globals.__softwareTest = { db: fake.db, stripe };
const folder = mkdtempSync(join(tmpdir(), "software-upgrade-"));
const fixtures: Record<string, string> = {
  "@/lib/firebase/admin": "exports.adminDb = globalThis.__softwareTest.db;",
  "@/lib/stripe/client": "exports.getStripe = () => globalThis.__softwareTest.stripe;",
  "./client": "exports.getStripe = () => globalThis.__softwareTest.stripe;",
  "./customers": "exports.getOrCreateStripeCustomerId = async () => 'cus_test';",
  "./config": "exports.getAppBaseUrl = () => 'http://localhost:3002'; exports.isStripeConfigured = () => false;",
};
const urls = new Map(Object.entries(fixtures).map(([key, source], i) => {
  const path = join(folder, `${i}.cjs`); writeFileSync(path, source); return [key, pathToFileURL(path).href];
}));
const hook = registerHooks({ resolve(s: string, context: { parentURL?: string }, next: (s: string, c: unknown) => unknown) {
  const url = s.startsWith("./") && !context.parentURL?.includes("software-upgrade") ? undefined : urls.get(s);
  return url ? { url, format: "commonjs", shortCircuit: true } : next(s, context);
} });
after(() => { hook.deregister(); delete globals.__softwareTest; rmSync(folder, { recursive: true, force: true }); });

test("AI Premium keeps its plan and minutes while a separate fully paid software tier grants ten total seats", async () => {
  const { getTenantSubscriptionSnapshot, listAvailablePlansForTenant, assessPlanChange, getBusinessStaffLimit, applyPlanChangeToTenant } = await import("../lib/subscription-plans/tenant-subscription");
  const { createSoftwareUpgradeCheckout, fulfillSoftwareUpgradeInvoice, cancelSoftwareUpgrade, confirmSoftwareUpgradeSession } = await import("../lib/stripe/software-upgrade");
  const now = Date.now();
  const ai = { offerType: "ai_agent", name: "AI Premium", price: 599, staff: 5, aiMinutes: 5000, active: true, billingCycle: "monthly" };
  fake.table("subscription_plans").set("ai", ai);
  fake.table("subscription_plans").set("starter", { name: "Starter", price: 29, staff: 5, active: true, billingCycle: "monthly" });
  fake.table("subscription_plans").set("pro", { name: "Trade Pro", price: 99, staff: 10, active: true, billingCycle: "monthly", validityDays: 28 });
  const business = { ownerUid: "owner", planId: "ai", plan: { ...ai, id: "ai" }, staffLimit: 5, stripeSubscriptionId: "sub_ai", smsLimit: 100, smsUsed: 12, subscriptionPeriodStart: now - 1000, subscriptionPeriodEnd: now + 31 * 86400_000 };
  fake.table("businesses").set("b", business);
  fake.table("users").set("owner", { businessId: "b", role: "business_owner" });
  const enrollment = { package: { id: "ai", name: "AI Premium", minutes: 5000, validityDays: 28 }, period: { start: now - 1000, end: now + 31 * 86400_000 }, pending: null };
  fake.table("ai_usage_accounts").set("b", { packageEnrollment: enrollment });
  const listed = await listAvailablePlansForTenant("b");
  const pro = listed.plans.find(p => p.id === "pro")!;
  assert.equal(pro.direction, "upgrade");
  assert.equal(pro.purchaseKind, "software_upgrade");
  assert.equal(pro.changeAllowed, true);
  assert.equal(listed.plans.find(p => p.id === "starter")!.changeAllowed, false);
  await assert.rejects(applyPlanChangeToTenant("b", "pro"), /verified Stripe payment/);
  await assert.rejects(createSoftwareUpgradeCheckout("b", "intruder", "pro"), /owner access/);
  await Promise.all([createSoftwareUpgradeCheckout("b", "owner", "pro"), createSoftwareUpgradeCheckout("b", "owner", "pro")]);
  assert.equal(sessions.size, 1);
  assert.equal(checkout.line_items!.length, 1);
  assert.equal(checkout.line_items![0].price_data!.unit_amount, 9900, "full price, no included-software credit");
  assert.deepEqual(checkout.line_items![0].price_data!.recurring, { interval: "day", interval_count: 28 });
  assert.equal(await getBusinessStaffLimit("b"), 5, "no seats before payment");
  const start = Math.floor(now / 1000);
  invoice = { id: "in_software", status: "paid", amount_paid: 9900, currency: "aud", parent: { subscription_details: { subscription: "sub_software" } }, lines: { has_more: false, data: [{ amount: 9900, quantity: 1, parent: { subscription_item_details: { subscription: "sub_software" } }, period: { start, end: start + 28 * 86400 } }] } };
  const fulfill = (value = invoice) => fulfillSoftwareUpgradeInvoice(value as unknown as Stripe.Invoice, subscription as unknown as Stripe.Subscription);
  await assert.rejects(fulfill({ ...invoice, amount_paid: 0 }), /does not match/);
  assert.equal(await getBusinessStaffLimit("b"), 5);
  await Promise.all([fulfill(), fulfill()]);
  assert.equal(await getBusinessStaffLimit("b"), 10, "ten total, never fifteen");
  assert.equal(fake.table("software_upgrade_invoices").size, 1);
  const after = fake.table("businesses").get("b")!;
  const { softwareUpgrade, ...unchanged } = after;
  assert.deepEqual(unchanged, business, "base plan, subscription, SMS and base period unchanged");
  assert.deepEqual(fake.table("ai_usage_accounts").get("b"), { packageEnrollment: enrollment }, "AI allowance unchanged");
  assert.equal((await getTenantSubscriptionSnapshot("b"))!.staffLimit, 10);
  assert.equal((await getTenantSubscriptionSnapshot("b"))!.softwareUpgrade!.planId, "pro");
  assert.equal((await assessPlanChange("b", "pro")).ok, true);
  await assert.rejects(createSoftwareUpgradeCheckout("b", "owner", "pro"), /already active/);
  await assert.rejects(confirmSoftwareUpgradeSession({ metadata: { type: "software_upgrade", businessId: "other" }, status: "complete", payment_status: "paid" } as unknown as Stripe.Checkout.Session, "b"), /belongs to another/);
  subscription = { ...subscription, status: "canceled" };
  await cancelSoftwareUpgrade(subscription as unknown as Stripe.Subscription);
  assert.equal(await getBusinessStaffLimit("b"), 10, "cancellation retains paid time");
  const stored = fake.table("businesses").get("b")!;
  fake.table("businesses").set("b", { ...stored, softwareUpgrade: { ...(softwareUpgrade as object), status: "canceled", periodStart: now - 2000, periodEnd: now - 1000 } });
  assert.equal(await getBusinessStaffLimit("b"), 5, "expired software falls back to included allowance");
  assert.equal(fake.table("businesses").get("b")!.planId, "ai");
  const { processStripeWebhookEvent } = await import("../lib/stripe/webhook-handlers");
  const preserved = { ...fake.table("businesses").get("b") };
  await processStripeWebhookEvent({ type: "invoice.paid", data: { object: invoice } } as unknown as Stripe.Event);
  assert.deepEqual(fake.table("businesses").get("b"), preserved, "shared webhook does not renew or replace the AI base plan");
  await processStripeWebhookEvent({ type: "customer.subscription.deleted", data: { object: subscription } } as unknown as Stripe.Event);
  assert.equal(fake.table("businesses").get("b")!.stripeSubscriptionId, "sub_ai");
});

test("ordinary software-only plan changes keep existing behavior", async () => {
  const { assessPlanChange, listAvailablePlansForTenant } = await import("../lib/subscription-plans/tenant-subscription");
  fake.table("businesses").set("normal", { ownerUid: "normal-owner", planId: "starter", plan: { id: "starter", name: "Starter", staff: 5 }, staffLimit: 5 });
  const check = await assessPlanChange("normal", "pro");
  assert.equal(check.ok, true);
  if (check.ok) { assert.equal(check.assessment.purchaseKind, undefined); assert.equal(check.assessment.allowed, true); }
  assert.equal((await listAvailablePlansForTenant("normal")).plans.find(p => p.id === "pro")!.purchaseKind, undefined);
});

test("an AI package includes Starter without offering a second Starter checkout", async () => {
  const { assessPlanChange, listAvailablePlansForTenant } = await import("../lib/subscription-plans/tenant-subscription");
  const now = Date.now();
  fake.table("subscription_plans").set("starter", { name: "Starter", offerType: "software_only", price: 29, staff: 5, active: true, billingCycle: "monthly" });
  fake.table("subscription_plans").set("pro", { name: "Trade Pro", offerType: "software_only", price: 99, staff: 10, active: true, billingCycle: "monthly" });
  fake.table("ai_subscription_plans").set("ai-starter", { name: "AI Agent Starter", offerType: "ai_agent", price: 299, staff: 5, aiMinutes: 2000, active: true, billingCycle: "monthly", includedSoftwarePlanId: "starter", includedSoftwarePackage: { id: "starter", name: "Starter", price: 29, priceLabel: "AU$29/28-day" } });
  fake.table("businesses").set("included", { ownerUid: "owner", planId: "ai-starter", plan: { id: "ai-starter", offerType: "ai_agent", name: "AI Agent Starter" }, staffLimit: 0, billing_status: "trialing" });
  fake.table("ai_usage_accounts").set("included", { packageEnrollment: { package: { id: "ai-starter", name: "AI Agent Starter", minutes: 2000, validityDays: 28 }, period: { start: now, end: now + 28 * 86400_000 }, pending: null } });
  const listed = await listAvailablePlansForTenant("included");
  const starter = listed.plans.find(plan => plan.id === "starter")!;
  assert.equal(starter.purchaseKind, "included_software");
  assert.equal(starter.changeAllowed, false);
  assert.equal(listed.snapshot.staffLimit, 5);
  assert.equal(listed.plans.find(plan => plan.id === "pro")!.changeAllowed, true);
  const checkout = await assessPlanChange("included", "starter");
  assert.equal(checkout.ok && checkout.assessment.allowed, false);
});
