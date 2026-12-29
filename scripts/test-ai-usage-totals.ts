// Runs against the local Firestore emulator only: npm run test:ai-usage-totals
import assert from "node:assert/strict";
import test from "node:test";
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { summarizeUsage, type UsageEvent, type UsagePeriod } from "../lib/ai/usage/calculation";
import { recentUsage, usageTotals } from "../lib/ai/usage/totals";

assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "Refusing to run without the Firestore emulator.");
const db = getFirestore(getApps()[0] ?? initializeApp({ projectId: "demo-bms-security-test" }));

const HOUR = 3_600_000;
const period: UsagePeriod = { start: 1_000 * HOUR, end: 1_200 * HOUR, basis: "ai_package" };
let seed = 7;
const random = (max: number) => (seed = (seed * 48271) % 2147483647) % max;

/** Calls and tasks spread from before the period to after it, including ones across each edge. */
function events(): UsageEvent[] {
  const list: UsageEvent[] = [];
  const add = (kind: UsageEvent["kind"], startedAt: number, endedAt: number, serviceMs: number) =>
    list.push({ kind, sourceId: `e${list.length}`, startedAt, endedAt, serviceMs, policyVersion: "service-time-v1" });
  for (let i = 0; i < 300; i += 1) {
    const at = period.start - 20 * HOUR + random(240) * HOUR + random(HOUR);
    if (i % 3 === 0) add("voice", at - (1 + random(HOUR)), at, 0);
    else if (i % 3 === 1) add("chat", at, at, 30_000);
    else add("email", at, at, 60_000);
    if (i % 3 === 0) list[list.length - 1].serviceMs = at - list[list.length - 1].startedAt;
  }
  add("voice", period.start - HOUR, period.start + HOUR, 2 * HOUR);
  add("voice", period.start - HOUR, period.start, HOUR);
  add("voice", period.end - HOUR, period.end + HOUR, 2 * HOUR);
  add("voice", period.start + HOUR, period.start + HOUR, 0);
  add("email", period.start, period.start, 60_000);
  add("email", period.end, period.end, 60_000);
  return list;
}

test("totals added up by Firestore equal adding up every event", async () => {
  const collection = db.collection(`ai_usage_accounts/totals-${Date.now()}/events`);
  const all = events();
  const batch = db.batch();
  for (const event of all) batch.set(collection.doc(event.sourceId), event);
  await batch.commit();

  const expected = summarizeUsage("b", "B", period, 100, all);
  const totals = await usageTotals(collection, period);
  assert.deepEqual(totals.breakdown, expected.breakdown);
  assert.equal(totals.eventCount, expected.eventCount);
  assert.deepEqual((await recentUsage(collection, period)).map(e => e.endedAt), expected.recent.map(e => e.endedAt));
});

test("an empty period is zero, and a period past 10,000 events is still exact", async () => {
  const empty = db.collection(`ai_usage_accounts/empty-${Date.now()}/events`);
  assert.deepEqual(await usageTotals(empty, period), { breakdown: { voice: 0, chat: 0, email: 0 }, eventCount: 0 });
  assert.deepEqual(await recentUsage(empty, period), []);

  const busy = db.collection(`ai_usage_accounts/busy-${Date.now()}/events`);
  const all: UsageEvent[] = Array.from({ length: 10_001 }, (_, i) => {
    const at = period.start + HOUR + i * 1000;
    return { kind: i % 2 ? "chat" : "email", sourceId: `b${i}`, startedAt: at, endedAt: at, serviceMs: 30_000, policyVersion: "service-time-v1" };
  });
  for (let i = 0; i < all.length; i += 500) {
    const batch = db.batch();
    for (const event of all.slice(i, i + 500)) batch.set(busy.doc(event.sourceId), event);
    await batch.commit();
  }
  const expected = summarizeUsage("b", "B", period, 100, all);
  const totals = await usageTotals(busy, period);
  assert.equal(totals.eventCount, 10_001);
  assert.deepEqual(totals.breakdown, expected.breakdown);
});
