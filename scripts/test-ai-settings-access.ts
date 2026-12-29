import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
// @ts-expect-error Runtime module hooks are supported; app targets Node 20 types.
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import { fakeFirestore } from "./fake-firestore";

const fake = fakeFirestore();
const globals = globalThis as typeof globalThis & { __settingsDb?: unknown };
globals.__settingsDb = fake.db;
const folder = mkdtempSync(join(tmpdir(), "ai-settings-access-"));
const auth = `async req => req.headers.get('authorization') === 'Bearer owner' ? { ok:true, uid:'owner', businessId:'b', role:'owner' } : {ok:false,status:401,error:'Sign in.'}`;
const fixtures: Record<string, string> = {
  "@/lib/firebase/admin": "exports.adminDb = globalThis.__settingsDb;",
  "@/lib/onboarding/services/server": `exports.requireBusinessOwner = ${auth};`,
  "@/lib/ai/owner-call/auth": `exports.requireSophieOwner = ${auth};`,
};
const urls = new Map(Object.entries(fixtures).map(([key, source], i) => {
  const path = join(folder, `${i}.cjs`); writeFileSync(path, source); return [key, pathToFileURL(path).href];
}));
const hook = registerHooks({ resolve(s: string, context: unknown, next: (s: string, c: unknown) => unknown) {
  const url = urls.get(s); return url ? { url, format: "commonjs", shortCircuit: true } : next(s, context);
} });
after(() => { hook.deregister(); delete globals.__settingsDb; rmSync(folder, { recursive: true, force: true }); });

test("AI settings require an active package, not a software tier, permissions or manual minute override", async () => {
  const { hasActiveAiPackage } = await import("../lib/ai/package-access");
  const now = Date.now();
  const business = { ownerUid: "owner", isActive: true, status: "active", plan: { offerType: "software_only", staff: 10 }, sophieTalkEnabled: true };
  fake.table("businesses").set("b", business);
  fake.table("ai_usage_accounts").set("b", { allowanceMinutes: 9999 });
  assert.equal(await hasActiveAiPackage(fake.db, "b", now), false);
  assert.equal(await hasActiveAiPackage(fake.db, "missing", now), false);
  const packageEnrollment = { package: { id: "ai", minutes: 2000, validityDays: 28 }, period: { start: now - 1000, end: now + 1000 }, pending: null };
  fake.table("ai_usage_accounts").set("b", { packageEnrollment });
  assert.equal(await hasActiveAiPackage(fake.db, "b", now), true, "software-first owner with a separate active AI enrollment qualifies");
  fake.table("ai_usage_accounts").set("b", { packageEnrollment, allowanceMinutes: 1 });
  fake.table("ai_usage_accounts/b/events").set("used", { kind: "chat", sourceId: "used", startedAt: now, endedAt: now, serviceMs: 60_000, policyVersion: "service-time-v1" });
  // Usage written outside the metered paths: with no saved balance the period is counted from its events.
  fake.table("ai_usage_accounts/b/allowance_periods").clear();
  assert.equal(await hasActiveAiPackage(fake.db, "b", now), false, "exhausted minutes disable AI access");
  fake.table("ai_usage_accounts/b/events").delete("used");
  fake.table("ai_usage_accounts/b/allowance_periods").clear();
  fake.table("ai_usage_accounts").set("b", { packageEnrollment, sandboxBilling: { status: "canceled" } });
  assert.equal(await hasActiveAiPackage(fake.db, "b", now), true, "already-paid canceled period stays usable");
  assert.equal(await hasActiveAiPackage(fake.db, "b", now + 1000), false, "expiry is exclusive and Stripe periods cannot renew freely");
  assert.equal(await hasActiveAiPackage(fake.db, "b", now - 2000), false, "future enrollment cannot unlock settings early");
  fake.table("businesses").set("b", { ...business, isActive: false });
  assert.equal(await hasActiveAiPackage(fake.db, "b", now), false);
  fake.table("ai_usage_accounts").delete("b");
  const aiBusiness = { ...business, plan: { offerType: "ai_agent", aiMinutes: 2000 }, subscriptionPeriodStart: now - 1000, subscriptionPeriodEnd: now + 1000 };
  fake.table("businesses").set("b", { ...aiBusiness, billing_status: "pending" });
  assert.equal(await hasActiveAiPackage(fake.db, "b", now), false, "selecting a package before payment is not activation");
  fake.table("businesses").set("b", { ...aiBusiness, billing_status: "active" });
  assert.equal(await hasActiveAiPackage(fake.db, "b", now), true);
  assert.equal(await hasActiveAiPackage(fake.db, "b", now + 1000), false);
});

test("software-only API requests return an activation warning and cannot write voice, booking or email settings", async () => {
  const business = { ownerUid: "owner", isActive: true, status: "active", plan: { offerType: "software_only" }, sophieTalkEnabled: false };
  fake.table("businesses").set("b", business);
  fake.table("ai_usage_accounts").delete("b");
  const req = (method: string, body?: object, signedIn = true) => new Request("http://localhost/api/settings?businessId=other", { method, headers: { ...(signedIn ? { authorization: "Bearer owner" } : {}), "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const { GET } = await import("../app/api/business/ai-package-access/route");
  assert.equal((await GET(req("GET", undefined, false))).status, 401);
  const access = await (await GET(req("GET"))).json();
  assert.equal(access.active, false);
  assert.equal(access.code, "AI_PACKAGE_REQUIRED");
  assert.equal(access.activationUrl, "/dashboard/subscription/ai-packages");
  const { PATCH: voice } = await import("../app/api/business/sophie-permissions/route");
  const denied = await voice(req("PATCH", { sophieTalkEnabled: true }));
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, "AI_PACKAGE_REQUIRED");
  const { PATCH: booking } = await import("../app/api/business/profile/route");
  assert.equal((await booking(req("PATCH", { sophieBookingAuthority: true, sophieJobAuthority: true }))).status, 403);
  const { PATCH: email, GET: emailRead } = await import("../app/api/ai/email/settings/route");
  assert.equal((await email(req("PATCH", { enabled: true }))).status, 403);
  assert.equal((await emailRead(req("GET"))).status, 403);
  assert.deepEqual(fake.table("businesses").get("b"), business, "no settings were saved");
  const now = Date.now();
  fake.table("ai_usage_accounts").set("b", { packageEnrollment: { package: { id: "ai", minutes: 2000 }, period: { start: now - 1000, end: now + 86400_000 } } });
  assert.equal((await (await GET(req("GET"))).json()).active, true);
  assert.equal((await voice(req("PATCH", { sophieTalkEnabled: true }))).status, 200);
  assert.equal(fake.table("businesses").get("b")!.sophieTalkEnabled, true);
});

test("a period past 10,000 events with no saved balance is counted exactly, not refused", async () => {
  const { getAiAllowanceBudget, hasActiveAiPackage } = await import("../lib/ai/package-access");
  const now = Date.now();
  const period = { start: now - 100_000, end: now + 100_000 };
  fake.table("businesses").set("busy", { ownerUid: "owner", isActive: true, status: "active", plan: { offerType: "software_only", staff: 10 } });
  fake.table("ai_usage_accounts").set("busy", { packageEnrollment: { package: { id: "ai", minutes: 2000, validityDays: 28 }, period, pending: null }, allowanceMinutes: 1 });
  const events = fake.table("ai_usage_accounts/busy/events");
  for (let i = 0; i < 10_001; i += 1) {
    const at = now - 50_000 + (i % 1000);
    events.set(`e${i}`, { kind: "chat", sourceId: `e${i}`, startedAt: at, endedAt: at, serviceMs: 1, policyVersion: "service-time-v1" });
  }
  assert.equal((await getAiAllowanceBudget(fake.db, "busy", now))?.usedMs, 10_001);
  assert.equal(fake.table("ai_usage_accounts/busy/allowance_periods").get(String(period.start))?.usedMs, 10_001, "the count is saved as the period balance");
  assert.equal(await hasActiveAiPackage(fake.db, "busy", now), true, "10,001 ms used of a 60,000 ms allowance leaves time");
});
