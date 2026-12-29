import assert from "node:assert/strict";
import test from "node:test";
import { fakeFirestore } from "./fake-firestore";

// The helper loaded with --import serves this as "@/lib/firebase/admin". No credentials or live data are used.
const fake = fakeFirestore();
(globalThis as { testDb?: unknown }).testDb = fake.db;

test("the ledger check compares each saved balance with its events and counts expired holds", async () => {
  const { checkAiUsageLedger } = await import("./check-ai-usage-ledger");
  const now = 10_000_000;
  const period = { periodStart: now - 1_000_000, periodEnd: now + 1_000_000 };
  const chat = (id: string, at: number, serviceMs: number) =>
    ({ kind: "chat", sourceId: id, startedAt: at, endedAt: at, serviceMs, policyVersion: "service-time-v1" });

  // Matches its events.
  fake.table("ai_usage_accounts/a/events").set("1", chat("1", now - 500, 60_000));
  fake.table("ai_usage_accounts/a/events").set("2", chat("2", now - 400, 60_000));
  fake.table("ai_usage_accounts/a/allowance_periods").set(String(period.periodStart), { ...period, usedMs: 120_000, reservedMs: 0 });
  // Saved balance one minute short of its events, with no account document above it.
  fake.table("ai_usage_accounts/b/events").set("1", chat("1", now - 500, 120_000));
  fake.table("ai_usage_accounts/b/allowance_periods").set(String(period.periodStart), { ...period, usedMs: 60_000, reservedMs: 0 });
  // An older period charged more than its events, one balance missing its end, and one expired hold.
  fake.table("ai_usage_accounts").set("c", { packageEnrollment: null });
  fake.table("ai_usage_accounts/c/allowance_periods").set("100", { periodStart: 100, periodEnd: 1_000, usedMs: 30_000 });
  fake.table("ai_usage_accounts/c/allowance_periods").set("2000", { periodStart: 2_000, usedMs: 0 });
  fake.table("ai_usage_accounts/c/allowance_reservations").set("old", { state: "reserved", expiresAt: now - 1 });
  fake.table("ai_usage_accounts/c/allowance_reservations").set("live", { state: "reserved", expiresAt: now + 60_000 });
  fake.table("ai_usage_accounts/c/allowance_reservations").set("done", { state: "settled", expiresAt: now - 1 });

  assert.deepEqual(await checkAiUsageLedger(fake.db, now), {
    accounts: 3, balances: 4, currentBalances: 2, matching: 1, balanceBelowEvents: 1, balanceAboveEvents: 1,
    balancesWithoutPeriod: 1, expiredHolds: 1, largestGapMinutes: 1,
  });
});
