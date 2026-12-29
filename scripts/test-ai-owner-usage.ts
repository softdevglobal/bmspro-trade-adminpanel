import assert from "node:assert/strict";
import test from "node:test";
import { createOwnerUsageSession, ownerUsageInput, recordOwnerSessionUsage } from "../lib/ai/usage/owner-session";
import { createOwnerUsageReporter } from "../lib/ai/usage/owner-reporter";
import { getBusinessUsage } from "../lib/ai/usage/server";
import { fakeFirestore } from "./fake-firestore";

const now = Date.UTC(2026, 11, 9);

test("dashboard voice counts connected time, preserves partial seconds and ignores repeated or late receipts", async () => {
  const { db, table } = fakeFirestore({ aiPackage: ["a", "b"] });
  const sessionId = await createOwnerUsageSession(db, "a", "owner-a", "voice", now);
  const receipt = (action: "connected" | "heartbeat" | "close", elapsedMs: number) => ({ sessionId, action, elapsedMs });
  await recordOwnerSessionUsage(db, "a", "owner-a", receipt("connected", 0), now + 20_000);
  await recordOwnerSessionUsage(db, "a", "owner-a", receipt("heartbeat", 15_000), now + 35_000);
  await recordOwnerSessionUsage(db, "a", "owner-a", receipt("heartbeat", 15_000), now + 36_000);
  await recordOwnerSessionUsage(db, "a", "owner-a", receipt("close", 60_123), now + 80_123);
  await recordOwnerSessionUsage(db, "a", "owner-a", receipt("heartbeat", 90_000), now + 110_000);
  const usage = await getBusinessUsage(db, "a", {}, now + 111_000);
  assert.equal(usage.usedMs, 60_123);
  assert.equal(usage.eventCount, 1);
  assert.equal(table("ai_usage_accounts/a/events").size, 1);
});

test("final voice receipt can arrive first without including setup or being counted twice", async () => {
  const { db } = fakeFirestore({ aiPackage: ["a", "b"] });
  const sessionId = await createOwnerUsageSession(db, "a", "owner-a", "voice", now);
  await recordOwnerSessionUsage(db, "a", "owner-a", { sessionId, action: "close", elapsedMs: 30_000 }, now + 45_000);
  await recordOwnerSessionUsage(db, "a", "owner-a", { sessionId, action: "connected", elapsedMs: 0 }, now + 46_000);
  assert.equal((await getBusinessUsage(db, "a", {}, now + 50_000)).usedMs, 30_000);
});

test("usage cannot be written across businesses, owners or transport modes, or after expiry", async () => {
  const { db } = fakeFirestore({ aiPackage: ["a", "b"] });
  const sessionId = await createOwnerUsageSession(db, "a", "owner-a", "voice", now);
  const input = { sessionId, action: "heartbeat" as const, elapsedMs: 15_000 };
  assert.equal(await recordOwnerSessionUsage(db, "b", "owner-a", input, now + 20_000), "forbidden");
  assert.equal(await recordOwnerSessionUsage(db, "a", "owner-b", input, now + 20_000), "forbidden");
  assert.equal(await recordOwnerSessionUsage(db, "a", "owner-a", { sessionId, action: "reply", responseId: "resp-1" }, now + 20_000), "forbidden");
  assert.equal(await recordOwnerSessionUsage(db, "a", "owner-a", input, now + 721_000), "forbidden");
  assert.equal(ownerUsageInput.safeParse({ ...input, elapsedMs: 600_001 }).success, false);
  assert.equal(ownerUsageInput.safeParse({ ...input, businessId: "b" }).success, false);
});

test("two completed chat replies use one minute; concurrent redelivery uses no extra time", async () => {
  const { db } = fakeFirestore({ aiPackage: ["a", "b"] });
  const sessionId = await createOwnerUsageSession(db, "a", "owner-a", "chat", now);
  const input = { sessionId, action: "reply" as const, responseId: "resp-1" };
  await Promise.all(Array.from({ length: 5 }, () => recordOwnerSessionUsage(db, "a", "owner-a", input, now + 10_000)));
  await recordOwnerSessionUsage(db, "a", "owner-a", { ...input, responseId: "resp-2" }, now + 20_000);
  // A heartbeat on a chat session only keeps it open: it adds no voice time (checked below).
  assert.equal(await recordOwnerSessionUsage(db, "a", "owner-a", { sessionId, action: "heartbeat", elapsedMs: 20_000 }, now + 30_000), "saved");
  const usage = await getBusinessUsage(db, "a", {}, now + 40_000);
  assert.equal(usage.breakdown.chat, 60_000);
  assert.equal(usage.breakdown.voice, 0);
});

test("browser voice reporter starts on connection and sends one final duration, excluding setup", () => {
  let clock = 0;
  const receipts: unknown[] = [];
  const reporter = createOwnerUsageReporter({ sessionId: "session", mode: "voice", clock: () => clock, send: async receipt => { receipts.push(receipt); }, onError: () => assert.fail() });
  clock = 20_000;
  reporter.connected();
  clock = 35_123;
  reporter.heartbeat();
  clock = 50_456;
  reporter.close(); reporter.close(); reporter.heartbeat();
  assert.deepEqual(receipts, [
    { sessionId: "session", action: "connected", elapsedMs: 0 },
    { sessionId: "session", action: "heartbeat", elapsedMs: 15_123 },
    { sessionId: "session", action: "close", elapsedMs: 30_456 },
  ]);
});

test("unconnected sessions use nothing and browser chat reports only unique successful response IDs", () => {
  const receipts: unknown[] = [];
  const options = { sessionId: "session", send: async (receipt: unknown) => { receipts.push(receipt); }, onError: () => assert.fail() };
  const failed = createOwnerUsageReporter({ ...options, mode: "voice" });
  failed.close();
  assert.equal(receipts.length, 0);
  const chat = createOwnerUsageReporter({ ...options, mode: "chat" });
  chat.connected(); chat.heartbeat(); chat.reply(undefined); chat.reply("resp-1"); chat.reply("resp-1"); chat.close();
  assert.deepEqual(receipts, [{ sessionId: "session", action: "reply", responseId: "resp-1" }]);
});
