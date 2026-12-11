import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PlanBundleDetails } from "../components/plan-bundle-details";
import { offerType, onboardingPlanGroups } from "../lib/subscription-plans/offers";
import { TRADE_OFFER_PRESETS } from "../lib/subscription-plans/offer-seed-data";
import { planTradeOfferSeed, seedTradeOffers } from "../lib/subscription-plans/seed-trade-offers";
import { fakeFirestore } from "./fake-firestore";
import { getBusinessUsage } from "../lib/ai/usage/server";

test("confirmed AI offers include one software bundle, five seats and the agreed allowances", () => {
  const agents = TRADE_OFFER_PRESETS.filter(plan => plan.offerType === "ai_agent");
  assert.deepEqual(agents.map(plan => [plan.price, plan.aiMinutes, plan.staff]), [[299, 2000, 5], [399, 3000, 5], [599, 5000, 5]]);
  for (const plan of agents) {
    const html = renderToStaticMarkup(createElement(PlanBundleDetails, { plan: { ...plan, includedSoftwarePackage: { id: "software", name: "Software Starter", price: 29, priceLabel: "AU$29/month" } } }));
    assert.match(html, /Software Starter included FREE/);
    assert.match(html, /AU\$29\/month software value/);
    assert.match(html, /No additional software subscription/);
    assert.match(html, new RegExp(plan.aiMinutes.toLocaleString()));
  }
  const software = TRADE_OFFER_PRESETS[0];
  assert.equal(software.price, 29);
  assert.match(renderToStaticMarkup(createElement(PlanBundleDetails, { plan: software })), /AI Agent is not included/);
});

test("bundle labels use the selected software package and its actual catalogue value", () => {
  const html = renderToStaticMarkup(createElement(PlanBundleDetails, { plan: { offerType: "ai_agent", aiMinutes: 4321,
    includedSoftwarePackage: { id: "custom", name: "Business Suite", price: 79, priceLabel: "AU$79/month" } } }));
  assert.match(html, /Business Suite included FREE/);
  assert.match(html, /AU\$79\/month/);
  assert.ok(!html.includes("$29"));
});

test("a historical $299 staff plan is never inferred to be an AI bundle", () => {
  assert.equal(offerType({}), "legacy");
  const legacy = { price: 299, aiMinutes: null };
  assert.equal(offerType(legacy), "legacy");
  const grouped = onboardingPlanGroups([...TRADE_OFFER_PRESETS, legacy]);
  assert.deepEqual(grouped.map(group => [group.type, group.plans.length]), [["ai_agent", 3], ["software_only", 2]]);
  assert.match(renderToStaticMarkup(createElement(PlanBundleDetails, { plan: legacy })), /AI Agent is not included/);
});

test("offer setup is idempotent and preserves legacy prices, seats and contracts", async () => {
  const { db, table } = fakeFirestore();
  table("subscription_plans").set("software-29", { name: "Starter", price: 29, staff: 5, active: true });
  table("subscription_plans").set("legacy-299", { name: "50 staff", price: 299, staff: 50, active: true });
  const before = { ...table("subscription_plans").get("legacy-299") };
  const preview = await seedTradeOffers(db);
  assert.equal(preview.length, 4);
  assert.equal(table("subscription_plans").size, 2);
  await seedTradeOffers(db, true);
  assert.equal(table("subscription_plans").size, 2);
  assert.equal(table("ai_subscription_plans").size, 3);
  assert.equal(table("subscription_plans").get("software-29")?.offerType, "software_only");
  assert.deepEqual(table("subscription_plans").get("legacy-299"), before);
  assert.equal((await seedTradeOffers(db, true)).length, 0);
});

test("offer setup refuses conflicting or ambiguous catalogue values", () => {
  assert.throws(() => planTradeOfferSeed([{ id: "conflict", data: { plan_key: "AI_AGENT_STARTER", price: 328, staff: 5, aiMinutes: 2000 } }]), /different commercial terms/);
  assert.throws(() => planTradeOfferSeed([{ id: "one", data: { price: 29, staff: 5 } }, { id: "two", data: { price: 29, staff: 5 } }]), /Multiple candidates/);
});

test("an onboarding AI selection initializes its allowance once, with no separate software enrollment", async () => {
  const { db, table } = fakeFirestore();
  const now = Date.UTC(2026, 11, 9);
  const business = { businessName: "A", ownerUid: "owner-a", subscriptionPeriodStart: now, subscriptionPeriodEnd: now + 28 * 86_400_000,
    plan: { id: "agent-299", name: "AI Agent Starter", offerType: "ai_agent", aiMinutes: 2000, billingCycle: "monthly", price: 299, staff: 5 } };
  table("businesses").set("a", business);
  const usage = await getBusinessUsage(db, "a", business, now);
  assert.equal(usage.allowanceMinutes, 2000);
  assert.equal(usage.package?.id, "agent-299");
  await getBusinessUsage(db, "a", business, now + 1000);
  assert.equal(table("ai_usage_accounts/a/package_history").size, 1);
  assert.equal(table("businesses").size, 1);
  assert.equal(table("businesses").get("a")?.plan, business.plan);
});
