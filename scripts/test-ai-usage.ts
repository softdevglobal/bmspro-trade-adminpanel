import assert from "node:assert/strict";
import test from "node:test";
import { usagePeriod, voiceUsage, taskUsage, summarizeUsage, serviceMsInPeriod } from "../lib/ai/usage/calculation";
import { createMeteredVoiceLog, getBusinessUsage, usageEventRef, setUsageEvent } from "../lib/ai/usage/server";
import { fakeFirestore } from "./fake-firestore";

const start = Date.UTC(2026, 11, 1);
const now = start + 8 * 86_400_000;
const period = usagePeriod({}, now);
const iso = (ms: number) => new Date(ms).toISOString();

test("voice counts connected time, excludes setup/unanswered, and rejects inconsistent clocks", () => {
  const call = { callId: "call-1", startedAt: iso(start), answeredAt: iso(start + 15_000), endedAt: iso(start + 90_123), durationMs: 90_123 };
  assert.equal(voiceUsage(call)?.serviceMs, 75_123);
  assert.equal(voiceUsage({ ...call, answeredAt: null }), null);
  assert.equal(voiceUsage({ ...call, endedAt: iso(start + 10_000) }), null);
  assert.equal(voiceUsage({ ...call, durationMs: 100 }), null);
});

test("subscription period is authoritative, with an explicit UTC month fallback", () => {
  assert.deepEqual(usagePeriod({ subscriptionPeriodStart: start - 2_000, subscriptionPeriodEnd: now + 60_000 }, now), { start: start - 2_000, end: now + 60_000, basis: "subscription" });
  assert.deepEqual(period, { start, end: Date.UTC(2027, 0, 1), basis: "calendar_month_utc" });
  assert.equal(usagePeriod({ subscriptionPeriodStart: start, subscriptionPeriodEnd: now }, now).basis, "calendar_month_utc");
});

test("voice spanning a reset splits exactly; workflows use completion time at exclusive boundaries", () => {
  const event = voiceUsage({ callId: "crossing", startedAt: iso(start - 30_000), answeredAt: iso(start - 30_000), endedAt: iso(start + 30_000), durationMs: 60_000 })!;
  assert.equal(serviceMsInPeriod(event, period), 30_000);
  assert.equal(serviceMsInPeriod(event, { start: start - 60_000, end: start, basis: "subscription" }), 30_000);
  assert.equal(serviceMsInPeriod(taskUsage("email", "e", start), period), 60_000);
  assert.equal(serviceMsInPeriod(taskUsage("chat", "c", period.end), period), 0);
});

test("balance preserves partial seconds, unknown allowances and zero allowances", () => {
  const events = [taskUsage("email", "e", now), taskUsage("chat", "c", now)];
  const unknown = summarizeUsage("a", "A", period, null, events);
  assert.equal(unknown.usedMs, 90_000);
  assert.equal(unknown.remainingMs, null);
  assert.equal(summarizeUsage("a", "A", period, 0, events).overageMs, 90_000);
  assert.equal(summarizeUsage("a", "A", period, 2, events).remainingMs, 30_000);
});

test("concurrent workflow retries produce one ledger entry and business balances stay isolated", async () => {
  const { db, table } = fakeFirestore();
  const event = taskUsage("email", "same-source", now);
  async function complete(businessId: string, fail = false) {
    return db.runTransaction(async tx => {
      const existing = await tx.get(usageEventRef(db, businessId, event));
      if (existing.exists) return;
      setUsageEvent(tx, db, businessId, event);
      if (fail) throw new Error("work commit failed");
    });
  }
  await assert.rejects(complete("business-a", true));
  assert.equal(table("ai_usage_accounts/business-a/events").size, 0);
  await Promise.all(Array.from({ length: 8 }, () => complete("business-a")));
  assert.equal(table("ai_usage_accounts/business-a/events").size, 1);
  table("ai_usage_accounts").set("business-a", { allowanceMinutes: 10 });
  const a = await getBusinessUsage(db, "business-a", { businessName: "A" }, now);
  const b = await getBusinessUsage(db, "business-b", { businessName: "B" }, now);
  assert.equal(a.usedMs, 60_000);
  assert.equal(a.remainingMs, 9 * 60_000);
  assert.equal(b.usedMs, 0);
  assert.equal(b.remainingMs, null);
});

test("the actual call-log transaction meters once and cannot change usage on redelivery", async () => {
  const { db, table } = fakeFirestore();
  const input = { callId: "call-1", startedAt: iso(now), answeredAt: iso(now + 10_000), endedAt: iso(now + 70_123), durationMs: 70_123 };
  const ref = db.collection("ai_call_logs").doc(input.callId);
  assert.equal(await createMeteredVoiceLog(db, "a", ref, { businessId: "a" }, voiceUsage(input)), true);
  assert.equal(await createMeteredVoiceLog(db, "a", ref, { businessId: "a" }, voiceUsage({ ...input, endedAt: iso(now + 100_000), durationMs: 100_000 })), false);
  assert.equal(table("ai_call_logs").size, 1);
  assert.equal((await getBusinessUsage(db, "a", {}, now)).usedMs, 60_123);
  // An unanswered call is logged but adds no service time.
  await createMeteredVoiceLog(db, "a", db.collection("ai_call_logs").doc("unanswered"), { businessId: "a" }, voiceUsage({ ...input, answeredAt: null }));
  assert.equal(table("ai_call_logs").size, 2);
  assert.equal(table("ai_usage_accounts/a/events").size, 1);
});
