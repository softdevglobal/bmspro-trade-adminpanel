import assert from "node:assert/strict";
import test from "node:test";
import { fakeFirestore } from "./fake-firestore";
import { migrateAiPlans } from "../lib/subscription-plans/migrate-ai-plans";

test("migration preserves IDs and data, leaves software alone, and is idempotent", async () => {
  const { db, table } = fakeFirestore();
  const ai = { name: "AI", offerType: "ai_agent", aiMinutes: 2000, includedSoftwarePlanId: "software", customField: { keep: true } };
  const software = { name: "Legacy 299", price: 299, staff: 50 };
  table("subscription_plans").set("ai", ai);
  table("subscription_plans").set("software", software);
  assert.equal((await migrateAiPlans(db)).length, 1);
  assert.equal(table("subscription_plans").size, 2);
  assert.equal(table("ai_subscription_plans").size, 0);
  await migrateAiPlans(db, true);
  assert.deepEqual(table("ai_subscription_plans").get("ai"), ai);
  assert.deepEqual(table("subscription_plans").get("software"), software);
  assert.equal(table("subscription_plans").size, 1);
  assert.equal((await migrateAiPlans(db, true)).length, 0);
});

test("a destination conflict aborts without removing any original plans", async () => {
  const { db, table } = fakeFirestore();
  table("subscription_plans").set("ai", { offerType: "ai_agent", price: 299 });
  table("ai_subscription_plans").set("ai", { offerType: "ai_agent", price: 399 });
  await assert.rejects(migrateAiPlans(db, true), /conflict/);
  assert.equal(table("subscription_plans").get("ai")?.price, 299);
  assert.equal(table("ai_subscription_plans").get("ai")?.price, 399);
});

test("AI allowance identifies older AI records without classifying legacy staff plans", async () => {
  const { db, table } = fakeFirestore();
  table("subscription_plans").set("old-ai", { aiMinutes: 100 });
  table("subscription_plans").set("software", { offerType: "software_only", aiMinutes: 0 });
  await migrateAiPlans(db, true);
  assert.ok(table("ai_subscription_plans").has("old-ai"));
  assert.ok(table("subscription_plans").has("software"));
});
