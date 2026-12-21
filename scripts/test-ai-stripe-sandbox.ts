import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
// @ts-expect-error Node runtime supports hooks; app uses Node 20 types.
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import Stripe from "stripe";
import { fakeFirestore } from "./fake-firestore";

const fake = fakeFirestore();
let enabled = true;
let sessions = 0;
let lastCheckout: Stripe.Checkout.SessionCreateParams;
const created = new Map<string, object>();
let subscription = { id: "sub_test", livemode: false, status: "active", metadata: {} };
let session: Record<string, unknown> = {};
let invoice: Record<string, unknown> = {};
const stripe = {
  webhooks: new Stripe("sk_test_fake").webhooks,
  checkout: { sessions: {
    create: async (input: Stripe.Checkout.SessionCreateParams, options: { idempotencyKey: string }) => {
      lastCheckout = input;
      subscription.metadata = input.subscription_data!.metadata as Record<string, string>;
      if (!created.has(options.idempotencyKey)) created.set(options.idempotencyKey, { id: `cs_test_${++sessions}`, url: "https://checkout.stripe.com/test", livemode: false });
      return created.get(options.idempotencyKey);
    },
    retrieve: async () => session,
  } },
  subscriptions: { retrieve: async () => subscription },
  invoices: { retrieve: async () => invoice },
};
const globals = globalThis as typeof globalThis & { __sandboxTest?: unknown };
globals.__sandboxTest = { db: fake.db, stripe, enabled: () => enabled };
const folder = mkdtempSync(join(tmpdir(), "ai-stripe-test-"));
const fixtures: Record<string, string> = {
  "@/lib/firebase/admin": "exports.adminDb = globalThis.__sandboxTest.db;",
  "@/lib/stripe/client": "exports.getStripe = () => globalThis.__sandboxTest.stripe;",
  "sandbox-config": "exports.aiSandboxEnabled = () => globalThis.__sandboxTest.enabled(); exports.getAiSandboxStripe = () => globalThis.__sandboxTest.stripe; exports.getAiSandboxWebhookSecrets = () => [process.env.AI_STRIPE_SANDBOX_WEBHOOK_SECRET];",
  "./config": "exports.getAppBaseUrl = () => 'http://localhost:3002';",
  "@/lib/onboarding/services/server": `exports.requireBusinessOwner = async req => req.headers.get('authorization') === 'Bearer owner' ? { ok:true,uid:'owner',businessId:'test-business' } : {ok:false,status:401,error:'Sign in.'};`,
  "@/lib/security/rate-limit": "exports.consumeRateLimits = async () => true;",
};
const urls = new Map(Object.entries(fixtures).map(([key, source], index) => {
  const file = join(folder, `${index}.cjs`); writeFileSync(file, source); return [key, pathToFileURL(file).href];
}));
const hook = registerHooks({ resolve(specifier: string, context: { parentURL?: string }, next: (s: string, c: unknown) => unknown) {
  const key = specifier === "@/lib/stripe/ai-sandbox-config" || specifier === "./ai-sandbox-config" ? "sandbox-config" : specifier;
  const url = key === "./config" && !context.parentURL?.includes("ai-sandbox") ? undefined : urls.get(key);
  return url ? { url, format: "commonjs", shortCircuit: true } : next(specifier, context);
} });
after(() => { hook.deregister(); rmSync(folder, { recursive: true, force: true }); delete globals.__sandboxTest; });

test("sandbox configuration uses existing test keys without business IDs and rejects live keys", async () => {
  const { aiSandboxEnabled, getAiSandboxStripe } = await import("../lib/stripe/ai-sandbox-config");
  process.env.AI_STRIPE_SANDBOX_ENABLED = "true";
  process.env.AI_STRIPE_SANDBOX_SECRET_KEY = "sk_live_refuse";
  assert.equal(aiSandboxEnabled(), true);
  assert.throws(() => getAiSandboxStripe(), /test secret/);
  process.env.AI_STRIPE_SANDBOX_SECRET_KEY = "sk_test_fake";
  delete process.env.AI_STRIPE_SANDBOX_WEBHOOK_SECRET;
  assert.throws(() => getAiSandboxStripe(), /webhook signing/);
  delete process.env.AI_STRIPE_SANDBOX_ENABLED;
  delete process.env.AI_STRIPE_SANDBOX_SECRET_KEY;
  process.env.STRIPE_SECRET_KEY = "sk_test_existing";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_existing";
  assert.equal(aiSandboxEnabled(), true);
  assert.ok(getAiSandboxStripe());
  process.env.AI_STRIPE_SANDBOX_ENABLED = "false";
  assert.equal(aiSandboxEnabled(), false);
  delete process.env.AI_STRIPE_SANDBOX_ENABLED;
  process.env.STRIPE_SECRET_KEY = "sk_live_refuse";
  assert.equal(aiSandboxEnabled(), false);
  assert.throws(() => getAiSandboxStripe(), /test secret/);
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
});

test("sandbox checkout and invoice fulfillment enforce payment, ownership, idempotency and paid renewals", async () => {
  const { createAiSandboxCheckout, processAiSandboxEvent, confirmAiSandboxCheckout } = await import("../lib/stripe/ai-sandbox");
  const { getBusinessUsage } = await import("../lib/ai/usage/server");
  const { activateAiPackage } = await import("../lib/ai/usage/package-server");
  const business = { ownerUid: "owner", stripeSubscriptionId: "sub_live_untouched", staffLimit: 5 };
  fake.table("businesses").set("test-business", business);
  fake.table("ai_subscription_plans").set("ai", { name: "AI custom", offerType: "ai_agent", active: true, price: 399, aiMinutes: 3000, billingCycle: "monthly" });
  const expected = { minutes: 3000, validityDays: 28 };
  await assert.rejects(createAiSandboxCheckout("other", "owner", "ai", expected), /owner access/);
  await assert.rejects(createAiSandboxCheckout("test-business", "intruder", "ai", expected), /owner access/);
  await assert.rejects(createAiSandboxCheckout("test-business", "owner", "ai", { ...expected, minutes: 5 }), /Package changed/);
  await Promise.all([1, 2].map(() => createAiSandboxCheckout("test-business", "owner", "ai", expected)));
  assert.equal(sessions, 1);
  assert.equal(fake.table("ai_usage_accounts").size, 0, "checkout creation cannot activate minutes");
  assert.equal(lastCheckout.mode, "subscription");
  assert.equal(lastCheckout.line_items?.length, 1, "no second software charge");
  assert.equal(lastCheckout.line_items?.[0].price_data?.unit_amount, 39900);
  assert.equal(lastCheckout.line_items?.[0].price_data?.recurring?.interval, "month");
  const start = Math.floor(Date.now() / 1000);
  invoice = { id: "in_test", status: "paid", currency: "aud", amount_paid: 39900,
    parent: { subscription_details: { subscription: "sub_test" } },
    lines: { has_more: false, data: [{ quantity: 1, amount: 39900, period: { start, end: start + 31 * 86400 }, parent: { subscription_item_details: { subscription: "sub_test" } } }] } };
  const event = (id = "evt_paid", type = "invoice.paid", object = invoice) => ({ id, type, livemode: false, data: { object } }) as unknown as Stripe.Event;
  await assert.rejects(processAiSandboxEvent({ ...event(), livemode: true }), /Live events/);
  await assert.rejects(processAiSandboxEvent(event("evt_bad", "invoice.paid", { ...invoice, amount_paid: 0 })), /fully paid/);
  assert.equal(fake.table("ai_usage_accounts").size, 0);
  await Promise.all([processAiSandboxEvent(event()), processAiSandboxEvent(event("evt_duplicate"))]);
  let usage = await getBusinessUsage(fake.db, "test-business", business, start * 1000 + 100);
  assert.equal(usage.allowanceMinutes, 3000);
  assert.equal(usage.period.end, (start + 31 * 86400) * 1000, "actual Stripe calendar-month boundary");
  assert.deepEqual(fake.table("businesses").get("test-business"), business);
  assert.equal(fake.table("ai_stripe_sandbox_events").size, 1);
  subscription = { ...subscription, status: "past_due" };
  await processAiSandboxEvent(event("evt_failed", "invoice.payment_failed"));
  assert.equal((await getBusinessUsage(fake.db, "test-business", business, start * 1000 + 100)).period.start, start * 1000);
  subscription = { ...subscription, status: "active" };
  await assert.rejects(createAiSandboxCheckout("test-business", "owner", "ai", expected), /already exists/);
  await assert.rejects(activateAiPackage(fake.db, "test-business", "owner", "ai"), /through Stripe/);
  usage = await getBusinessUsage(fake.db, "test-business", business, (start + 32 * 86400) * 1000);
  assert.equal(usage.allowanceMinutes, 0, "no free lazy renewal");
  session = { livemode: false, metadata: { ...subscription.metadata, businessId: "other" }, status: "complete", payment_status: "paid", invoice: "in_test" };
  await assert.rejects(confirmAiSandboxCheckout("test-business", "owner", "cs_test_1"), /does not belong/);
  session = { ...session, metadata: subscription.metadata, payment_status: "unpaid" };
  await assert.rejects(confirmAiSandboxCheckout("test-business", "owner", "cs_test_1"), /not completed/);
  session.payment_status = "paid";
  await confirmAiSandboxCheckout("test-business", "owner", "cs_test_1");
  assert.equal(fake.table("ai_stripe_sandbox_events").size, 2, "redirect and webhook share an invoice receipt");
  const renewalStart = start + 31 * 86400;
  const renewal = { ...invoice, id: "in_renewal", lines: { has_more: false, data: [{ quantity: 1, amount: 39900, period: { start: renewalStart, end: renewalStart + 30 * 86400 }, parent: { subscription_item_details: { subscription: "sub_test" } } }] } };
  await processAiSandboxEvent(event("evt_renewal", "invoice.paid", renewal));
  usage = await getBusinessUsage(fake.db, "test-business", business, renewalStart * 1000 + 100);
  assert.equal(usage.period.start, renewalStart * 1000);
  assert.equal(usage.allowanceMinutes, 3000);
  await processAiSandboxEvent(event("evt_late", "invoice.paid", invoice));
  assert.equal((await getBusinessUsage(fake.db, "test-business", business, renewalStart * 1000 + 100)).period.start, renewalStart * 1000);
  subscription = { ...subscription, status: "canceled" };
  await processAiSandboxEvent(event("evt_cancel", "customer.subscription.deleted", subscription));
  assert.equal((fake.table("ai_usage_accounts").get("test-business")!.sandboxBilling as { status: string }).status, "canceled");
  enabled = false;
  await assert.rejects(createAiSandboxCheckout("test-business", "owner", "ai", expected), /not enabled/);
});

test("checkout endpoint rejects unauthenticated, spoofed and malformed requests; webhook verifies signatures", async () => {
  const { POST } = await import("../app/api/business/ai-packages/checkout/route");
  const req = (body: object, auth = true) => new Request("http://localhost/api/business/ai-packages/checkout", { method: "POST", headers: { "Content-Type": "application/json", ...(auth ? { authorization: "Bearer owner" } : {}) }, body: JSON.stringify(body) });
  assert.equal((await POST(req({}, false))).status, 401);
  assert.equal((await POST(req({ action: "checkout", packageId: "../x" }))).status, 400);
  assert.equal((await POST(req({ action: "confirm", sessionId: "cs_test_1", businessId: "other" }))).status, 400);
  enabled = true;
  const { GET, POST: freeActivation } = await import("../app/api/business/ai-packages/route");
  const ownerRequest = new Request("http://localhost/api/business/ai-packages", { headers: { authorization: "Bearer owner" } });
  const listing = await (await GET(ownerRequest)).json();
  assert.equal(listing.sandbox, true);
  assert.equal(listing.prices.ai.price, 399);
  assert.equal((await freeActivation(req({ action: "select", packageId: "ai", expectedMinutes: 3000, expectedValidityDays: 28 }))).status, 409);
  const { processStripeWebhookEvent } = await import("../lib/stripe/webhook-handlers");
  const before = { ...fake.table("businesses").get("test-business") };
  await processStripeWebhookEvent({ type: "invoice.paid", data: { object: invoice } } as unknown as Stripe.Event);
  await processStripeWebhookEvent({ type: "customer.subscription.deleted", data: { object: subscription } } as unknown as Stripe.Event);
  assert.deepEqual(fake.table("businesses").get("test-business"), before, "shared webhook cannot change software billing for AI sandbox events");
  const { POST: webhook } = await import("../app/api/stripe/ai-sandbox/webhook/route");
  process.env.AI_STRIPE_SANDBOX_WEBHOOK_SECRET = "whsec_test";
  const payload = JSON.stringify({ id: "evt_irrelevant", type: "something.else", livemode: false });
  assert.equal((await webhook(new Request("http://localhost", { method: "POST", body: payload }))).status, 400);
  assert.equal((await webhook(new Request("http://localhost", { method: "POST", body: payload, headers: { "stripe-signature": "bad" } }))).status, 400);
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_test" });
  assert.equal((await webhook(new Request("http://localhost", { method: "POST", body: payload, headers: { "stripe-signature": signature } }))).status, 200);
});


test("software continuation applies only after expiry and ignores replayed older invoices", async () => {
  const { reconcileSoftwareContinuation } = await import("../lib/stripe/software-continuation");
  const start = Math.floor(Date.now() / 1000) - 60;
  const businessId = "transition-test";
  const sub = { id: "sub_transition", livemode: false, status: "active", metadata: { type: "software_continuation", businessId, ownerUid: "owner" } } as unknown as Stripe.Subscription;
  const change = { subscriptionId: sub.id, planId: "pro", plan: { id: "pro", priceLabel: "$99" }, name: "Pro", staff: 10, cents: 9900, effectiveAt: start * 1000 };
  fake.table("businesses").set(businessId, { ownerUid: "owner", planId: "ai" });
  fake.table("users").set("owner", { planId: "ai" });
  fake.table("ai_usage_accounts").set(businessId, { cancellation: change, packageEnrollment: { package: { id: "ai" } } });
  const invoice = { status: "paid", currency: "aud", amount_paid: 9900, lines: { data: [{ parent: { subscription_item_details: { subscription: sub.id } }, period: { start, end: start + 28 * 86400 } }] } } as unknown as Stripe.Invoice;
  await reconcileSoftwareContinuation(sub, invoice, "invoice.paid");
  await reconcileSoftwareContinuation(sub, invoice, "invoice.paid");
  assert.equal(fake.table("businesses").get(businessId)?.planId, "pro");
  assert.equal(fake.table("ai_usage_accounts").get(businessId)?.packageEnrollment, null);
  assert.equal(fake.table("businesses").get(businessId)?.stripeSubscriptionId, sub.id);
});
