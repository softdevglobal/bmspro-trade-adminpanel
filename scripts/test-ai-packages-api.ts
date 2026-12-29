import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
// @ts-expect-error The test runtime supports module hooks; the app uses Node 20 types.
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { fakeFirestore } from "./fake-firestore";

const fake = fakeFirestore();
(globalThis as typeof globalThis & { __aiPackageDb?: unknown }).__aiPackageDb = fake.db;
const folder = mkdtempSync(join(tmpdir(), "trade-ai-packages-"));
const fixtures: Record<string, string> = {
  "@/lib/firebase/admin": "exports.adminDb = globalThis.__aiPackageDb;",
  "@/lib/onboarding/services/server": `exports.requireBusinessOwner = async req => {
    if (req.headers.get('authorization') !== 'Bearer owner') return {ok:false,status:401,error:'Sign in.'};
    return {ok:true,uid:'owner-a',businessId:'a'};
  };`,
  "@/lib/security/rate-limit": "exports.consumeRateLimits = async () => true;",
};
const paths = new Map(Object.entries(fixtures).map(([key, source], i) => {
  const file = join(folder, `fixture-${i}.cjs`);
  writeFileSync(file, source);
  return [key, pathToFileURL(file).href];
}));
const hooks = registerHooks({ resolve(specifier: string, context: unknown, next: (specifier: string, context: unknown) => unknown) {
  const url = paths.get(specifier);
  return url ? { url, format: "commonjs", shortCircuit: true } : next(specifier, context);
} });
after(() => {
  hooks.deregister();
  assert.equal(dirname(folder), resolve(tmpdir()));
  rmSync(folder, { recursive: true, force: true });
  delete (globalThis as typeof globalThis & { __aiPackageDb?: unknown }).__aiPackageDb;
});

const request = (body?: unknown, signedIn = true) => new Request("http://localhost/api/business/ai-packages?businessId=other", {
  method: body ? "POST" : "GET", headers: { ...(signedIn ? { Authorization: "Bearer owner" } : {}), "Content-Type": "application/json" },
  ...(body ? { body: JSON.stringify(body) } : {}),
});

test("AI package API authenticates reads and writes, rejects spoofed scope, and activates without touching billing", async () => {
  fake.table("businesses").set("a", { ownerUid: "owner-a", businessName: "A", planId: "paid-plan", stripeSubscriptionId: "sub-existing", staffLimit: 5 });
  fake.table("businesses").set("other", { ownerUid: "other-owner" });
  fake.table("ai_subscription_plans").set("available", { name: "AI", aiMinutes: 100, billingCycle: "monthly", active: true, price: 999, stripePriceId: "price-existing" });
  fake.table("ai_subscription_plans").set("hidden", { name: "Hidden", aiMinutes: 200, hidden: true });
  fake.table("ai_subscription_plans").set("legacy", { name: "Legacy" });
  const { GET, POST } = await import("../app/api/business/ai-packages/route");
  assert.equal((await GET(request(undefined, false))).status, 401);
  assert.equal((await POST(request({ action: "cancel_pending" }, false))).status, 401);
  const response = await GET(request());
  assert.equal(response.status, 200);
  const listed = await response.json();
  assert.deepEqual(listed.packages.map((pkg: { id: string }) => pkg.id), ["available"]);
  assert.equal(listed.usage.businessId, "a");
  assert.equal("price" in listed.packages[0], false);
  assert.equal("stripePriceId" in listed.packages[0], false);
  const selection = { action: "select", packageId: "available", expectedMinutes: 100, expectedValidityDays: 28 };
  assert.equal((await POST(request({ ...selection, businessId: "other" }))).status, 400);
  assert.equal((await POST(request({ ...selection, expectedMinutes: 99 }))).status, 409);
  const before = { ...fake.table("businesses").get("a") };
  // Packages are bought through checkout: a direct selection is refused and changes nothing.
  const selected = await POST(request(selection));
  assert.equal(selected.status, 409);
  assert.match((await selected.json()).error, /requires checkout/);
  assert.deepEqual(fake.table("businesses").get("a"), before);
  assert.equal(fake.table("ai_usage_accounts").get("a")?.packageEnrollment ?? null, null);
  assert.equal(fake.table("ai_usage_accounts").has("other"), false);
});

test("the real package catalogue persists AI minutes, preserves omitted values and supports explicit clearing", async () => {
  const { createSubscriptionPlan, updateSubscriptionPlan, getSubscriptionPlanById } = await import("../lib/subscription-plans/server");
  const software = await createSubscriptionPlan({ name: "Software", offerType: "software_only", description: "Software package", price: 29, staff: 5 });
  const plan = await createSubscriptionPlan({ name: "AI test", includedSoftwarePlanId: software.id, description: "AI package test", price: 99, staff: 1, billingCycle: "monthly", aiMinutes: 100 });
  assert.equal(plan.aiMinutes, 100);
  await updateSubscriptionPlan(plan.id, { name: "AI test renamed" });
  assert.equal((await getSubscriptionPlanById(plan.id))?.aiMinutes, 100);
  await updateSubscriptionPlan(plan.id, { aiMinutes: 0 });
  assert.equal((await getSubscriptionPlanById(plan.id))?.aiMinutes, 0);
  await updateSubscriptionPlan(plan.id, { aiMinutes: null });
  assert.equal((await getSubscriptionPlanById(plan.id))?.aiMinutes, null);
  assert.equal((await getSubscriptionPlanById(plan.id))?.price, 99);
  await assert.rejects(updateSubscriptionPlan(plan.id, { aiMinutes: -1 }), /AI minutes/);
});

test("onboarding subscription snapshots contain one AI base price and included software, not a second software subscription", async () => {
  const { buildTenantSubscriptionFields, createSubscriptionPlan } = await import("../lib/subscription-plans/server");
  const software = await createSubscriptionPlan({ name: "Software Starter", offerType: "software_only", description: "Software package", price: 29, staff: 5 });
  const plan = await createSubscriptionPlan({ name: "AI Agent Starter", includedSoftwarePlanId: software.id, offerType: "ai_agent", description: "Software included free", price: 299, staff: 5, billingCycle: "monthly", aiMinutes: 2000 });
  const fields = buildTenantSubscriptionFields(plan);
  const snapshot = fields.business.plan as Record<string, unknown>;
  assert.equal(snapshot.price, 299);
  assert.equal(snapshot.softwareIncluded, true);
  assert.equal(snapshot.softwareBundleValue, 29);
  assert.equal(snapshot.aiMinutes, 2000);
  assert.equal(fields.business.staffLimit, 5);
  assert.equal(fields.ownerUser.planId, plan.id);
});

test("super-admin CRUD supports custom AI prices, minutes and included software without code presets", async () => {
  const { createSubscriptionPlan, updateSubscriptionPlan, getSubscriptionPlanById, listSubscriptionPlans, deleteSubscriptionPlan } = await import("../lib/subscription-plans/server");
  const software = await createSubscriptionPlan({ name: "Custom Software", offerType: "software_only", description: "Custom software features", price: 79, staff: 12 });
  const ai = await createSubscriptionPlan({ name: "Custom Agent", offerType: "ai_agent", description: "Custom agent features", price: 479, aiMinutes: 4321, includedSoftwarePlanId: software.id, staff: 12 });
  assert.equal(ai.price, 479);
  assert.equal(ai.aiMinutes, 4321);
  assert.equal(ai.includedSoftwarePlanId, software.id);
  assert.equal(ai.includedSoftwarePackage?.price, 79);
  await updateSubscriptionPlan(software.id, { price: 89 });
  assert.equal((await getSubscriptionPlanById(ai.id))?.includedSoftwarePackage?.price, 89);
  assert.equal((await getSubscriptionPlanById(ai.id))?.includedSoftwarePackage?.priceLabel, "AU$89/week");
  assert.equal((await listSubscriptionPlans({ includeAi: true })).find(plan => plan.id === ai.id)?.includedSoftwarePackage?.price, 89);
  assert.ok(!(await listSubscriptionPlans()).some(plan => plan.id === ai.id));
  assert.ok(fake.table("ai_subscription_plans").has(ai.id));
  assert.ok(!fake.table("subscription_plans").has(ai.id));
  assert.equal((await getSubscriptionPlanById(ai.id))?.price, 479);
  await assert.rejects(deleteSubscriptionPlan(software.id), /included in an AI package/);
  await assert.rejects(createSubscriptionPlan({ name: "Missing software", offerType: "ai_agent", description: "Invalid bundle", price: 499, aiMinutes: 5000, staff: 5 }), /Select the software/);
  await assert.rejects(updateSubscriptionPlan(ai.id, { includedSoftwarePlanId: ai.id }), /include itself/);
  await assert.rejects(createSubscriptionPlan({ name: "AI nesting", offerType: "ai_agent", description: "Invalid bundle", price: 499, aiMinutes: 5000, includedSoftwarePlanId: ai.id, staff: 5 }), /not another AI package/);
  await updateSubscriptionPlan(ai.id, { price: 519, aiMinutes: 6000, active: false });
  assert.equal((await getSubscriptionPlanById(ai.id))?.aiMinutes, 6000);
  assert.equal(await deleteSubscriptionPlan(ai.id), true);
  assert.equal(await deleteSubscriptionPlan(software.id), true);
});
