import assert from "node:assert/strict";
import test from "node:test";
import { fakeFirestore } from "./fake-firestore";
import { activateAiPackage, cancelPendingAiPackage } from "../lib/ai/usage/package-server";
import { aiPackageFromPlan, validAiMinutes } from "../lib/ai/usage/packages";
import { getBusinessUsage, setUsageEvent } from "../lib/ai/usage/server";
import { taskUsage } from "../lib/ai/usage/calculation";

const DAY = 86_400_000;
const start = Date.UTC(2026, 11, 1);
const now = start + 8 * DAY;
const end = start + 28 * DAY;
function fixture() {
  const fake = fakeFirestore();
  const business = { ownerUid: "owner-a", businessName: "A", subscriptionPeriodStart: start, subscriptionPeriodEnd: end, planId: "paid-plan", stripeSubscriptionId: "sub-existing", staffLimit: 5, smsMessageLimit: 100 };
  fake.table("businesses").set("a", { ...business });
  // Packages that came with the onboarding subscription renew when read; Stripe renews paid ones.
  fake.table("ai_usage_accounts").set("a", { enrolledVia: "onboarding_subscription" });
  fake.table("ai_subscription_plans").set("small", { name: "Small", aiMinutes: 100, billingCycle: "monthly", active: true });
  fake.table("ai_subscription_plans").set("large", { name: "Large", aiMinutes: 200, billingCycle: "monthly", active: true });
  fake.table("ai_subscription_plans").set("weekly", { name: "Weekly", aiMinutes: 50, billingCycle: "weekly", active: true });
  fake.table("ai_subscription_plans").set("tiny", { name: "Tiny", aiMinutes: 50, billingCycle: "monthly", active: true });
  const usage = (at = now) => getBusinessUsage(fake.db, "a", business, at);
  const select = (id: string, at = now) => activateAiPackage(fake.db, "a", "owner-a", id, at);
  const record = async (id: string, at: number) => fake.db.runTransaction(async tx => { setUsageEvent(tx, fake.db, "a", taskUsage("email", id, at)); });
  return { ...fake, business, usage, select, record };
}

test("AI catalogue validates whole minutes, respects visibility and exposes no pricing fields", () => {
  for (const value of [-1, 0.5, Infinity, "100", NaN, 10_000_001]) assert.equal(validAiMinutes(value), false);
  assert.equal(validAiMinutes(0), true);
  assert.equal(aiPackageFromPlan("p", { name: "P", price: 100, aiMinutes: 0 })?.minutes, 0);
  for (const row of [{}, { aiMinutes: null }, { aiMinutes: 10, hidden: true }, { aiMinutes: 10, active: false }]) assert.equal(aiPackageFromPlan("p", row), null);
  const plan = aiPackageFromPlan("p", { aiMinutes: 100, price: 999, stripePriceId: "secret", staff: 20 });
  assert.ok(plan);
  assert.equal("price" in plan, false);
  assert.equal("stripePriceId" in plan, false);
  assert.equal("staff" in plan, false);
});

test("first activation retains existing usage and cannot change billing, staff or SMS", async () => {
  const f = fixture();
  await f.record("before", now - DAY);
  await f.select("small");
  const usage = await f.usage();
  assert.equal(usage.allowanceMinutes, 100);
  assert.equal(usage.usedMs, 60_000);
  assert.equal(usage.remainingMs, 99 * 60_000);
  assert.equal(usage.period.start, start);
  assert.equal(usage.period.end, end);
  assert.deepEqual(f.table("businesses").get("a"), f.business);
});

test("concurrent repeat activations do not reset the period or grant extra minutes", async () => {
  const f = fixture();
  await Promise.all(Array.from({ length: 8 }, () => f.select("small")));
  assert.equal((await f.usage()).allowanceMinutes, 100);
  assert.equal(f.table("ai_usage_accounts/a/package_history").size, 1);
});

test("same-cycle upgrades add only the allowance difference while retaining usage", async () => {
  const f = fixture();
  await f.select("small");
  await f.record("used", now);
  assert.equal((await f.select("large", now + 1000)).outcome, "changed");
  const usage = await f.usage(now + 1000);
  assert.equal(usage.remainingMs, 199 * 60_000);
  assert.equal(usage.period.start, start);
  assert.equal(usage.period.end, end);
});

test("downgrades wait until renewal; rollover starts fresh without deleting history", async () => {
  const f = fixture();
  await f.select("small"); await f.record("used", now);
  assert.equal((await f.select("tiny")).outcome, "scheduled");
  const before = await f.usage();
  assert.equal(before.allowanceMinutes, 100);
  assert.equal(before.pendingPackage?.id, "tiny");
  const after = await f.usage(end);
  assert.equal(after.package?.id, "tiny");
  assert.equal(after.allowanceMinutes, 50);
  assert.equal(after.usedMs, 0);
  assert.equal(after.period.start, end);
  assert.equal(after.period.end, end + 28 * DAY);
  assert.equal(f.table("ai_usage_accounts/a/events").size, 1);
  assert.equal(f.table("ai_usage_accounts/a/periods").size, 1);
  await Promise.all([f.usage(end), f.usage(end)]);
  assert.equal(f.table("ai_usage_accounts/a/periods").size, 1);
});

test("cycle changes wait for the boundary and missed renewals keep a stable anchor", async () => {
  const f = fixture();
  await f.select("small"); await f.select("weekly");
  assert.equal((await f.usage()).package?.id, "small");
  const after = await f.usage(end + 15 * DAY);
  assert.equal(after.package?.id, "weekly");
  assert.equal(after.period.start, end + 14 * DAY);
  assert.equal(after.period.end, end + 21 * DAY);
});

test("catalogue edits apply at renewal, not halfway through a selected package", async () => {
  const f = fixture();
  await f.select("small");
  f.table("ai_subscription_plans").get("small")!.aiMinutes = 300;
  assert.equal((await f.usage()).allowanceMinutes, 100);
  assert.equal((await f.usage(end)).allowanceMinutes, 300);
});

test("unavailable pending packages cannot be activated at renewal; archived current packages retain their snapshot", async () => {
  const f = fixture();
  await f.select("small"); await f.select("tiny");
  f.table("ai_subscription_plans").get("tiny")!.hidden = true;
  f.table("ai_subscription_plans").delete("small");
  const after = await f.usage(end);
  assert.equal(after.package?.id, "small");
  assert.equal(after.allowanceMinutes, 100);
  assert.equal(after.pendingPackage, null);
});

test("admin override, including zero, takes precedence and clearing it restores package allowance", async () => {
  const f = fixture();
  f.table("ai_usage_accounts").set("a", { allowanceMinutes: 0 });
  await f.select("small"); await f.record("used", now);
  assert.equal((await f.usage()).allowanceSource, "admin_override");
  assert.equal((await f.usage()).allowanceMinutes, 0);
  await f.db.collection("ai_usage_accounts").doc("a").set({ allowanceMinutes: null }, { merge: true });
  const usage = await f.usage();
  assert.equal(usage.allowanceSource, "package");
  assert.equal(usage.remainingMs, 99 * 60_000);
});

test("a pending change can be cancelled before renewal, but not retroactively", async () => {
  const f = fixture();
  await f.select("small"); await f.select("tiny");
  assert.equal(await cancelPendingAiPackage(f.db, "a", "owner-a", now), "cancelled");
  assert.equal((await f.usage()).pendingPackage, null);
  await f.select("tiny");
  assert.equal(await cancelPendingAiPackage(f.db, "a", "owner-a", end), "renewed");
  assert.equal((await f.usage(end)).package?.id, "tiny");
});

test("ownership, availability and stale-catalogue checks reject unsafe changes", async () => {
  const f = fixture();
  await assert.rejects(activateAiPackage(f.db, "a", "other-owner", "small", now), /owner access/);
  await assert.rejects(activateAiPackage(f.db, "other-business", "owner-a", "small", now), /owner access/);
  f.table("ai_subscription_plans").get("tiny")!.active = false;
  await assert.rejects(f.select("tiny"), /no longer available/);
  await assert.rejects(activateAiPackage(f.db, "a", "owner-a", "small", now, { minutes: 99, validityDays: 28 }), /changed since/);
  // Nothing written: only the fixture's own row, unchanged.
  assert.deepEqual([...f.table("ai_usage_accounts")], [["a", { enrolledVia: "onboarding_subscription" }]]);
});
