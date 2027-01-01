import assert from "node:assert/strict";
import test from "node:test";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import {
  enqueueSms,
  failStaleSends,
  runSmsQueue,
  SMS_QUEUE_COLLECTION,
  SMS_QUEUE_STATE_COLLECTION,
  type QueueSendResult,
} from "../lib/sms/queue-core";

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error("These tests only run against the Firestore emulator.");
}
const app = initializeApp({ projectId: "demo-bms-security-test" }, "sms-queue-tests");
const db = getFirestore(app);
test.after(async () => { await db.terminate(); await deleteApp(app); });
test.beforeEach(async () => {
  for (const name of [SMS_QUEUE_COLLECTION, SMS_QUEUE_STATE_COLLECTION]) {
    await db.recursiveDelete(db.collection(name));
  }
});

const ok: QueueSendResult = { ok: true, status: "sent", statusDetail: "gateway_queued" };
const add = (recipient: string, source: string, now: number) =>
  enqueueSms(db, [{ recipient, message: "hi", businessId: "biz", senderName: "Shop", receiverName: null, source, creditsReserved: true }], now);

test("two concurrent workers never duplicate a message or break the gap", async () => {
  const gapMs = 300;
  for (let i = 0; i < 5; i++) await add(`+6140000000${i}`, "custom_message", Date.now() - 1000 + i);
  const sends: { to: string; start: number; end: number }[] = [];
  const worker = () => runSmsQueue({
    db, slotKey: "device", gapMs, budgetMs: 10_000,
    send: async ({ recipient: to }) => {
      const start = Date.now();
      await new Promise((resolve) => setTimeout(resolve, 50));
      sends.push({ to, start, end: Date.now() });
      return ok;
    },
    onFinal: async () => {},
  });
  await Promise.all([worker(), worker()]);
  assert.equal(sends.length, 5);
  assert.equal(new Set(sends.map((s) => s.to)).size, 5);
  sends.sort((a, b) => a.start - b.start);
  for (let i = 1; i < sends.length; i++) assert.ok(sends[i]!.start - sends[i - 1]!.end >= gapMs);
});

test("account messages go before campaigns, and a closed slot is respected", async () => {
  await add("bulk", "custom_message", 1);
  await add("reset", "password_reset", 2);
  const sends: string[] = [];
  const run = () => runSmsQueue({
    db, slotKey: "device", gapMs: 60_000, budgetMs: 0,
    send: async ({ recipient }) => { sends.push(recipient); return ok; },
    onFinal: async () => {},
  });
  await run();
  await run();
  assert.deepEqual(sends, ["reset"]);
});

test("429 is retried later; other failures are final", async () => {
  await add("limited", "custom_message", 1);
  await add("broken", "custom_message", 2);
  const finals: string[] = [];
  const summary = await runSmsQueue({
    db, slotKey: "device", gapMs: 0, budgetMs: 5_000,
    send: async ({ recipient: to }) => ({ ok: false, status: "failed", statusDetail: "gateway_rejected", httpStatus: to === "limited" ? 429 : 400 }),
    onFinal: async (item) => { finals.push(item.recipient); },
  });
  assert.deepEqual(finals, ["broken"]);
  assert.deepEqual(summary, { sent: 0, failed: 1, retried: 1 });
  const pending = await db.collection(SMS_QUEUE_COLLECTION).where("status", "==", "pending").get();
  assert.ok(pending.docs[0]!.data().availableAt > Date.now());
});

test("an interrupted send is failed once, without resend or refund", async () => {
  await add("stuck", "custom_message", 1);
  const doc = (await db.collection(SMS_QUEUE_COLLECTION).get()).docs[0]!;
  await doc.ref.update({ status: "sending", attempts: 1, claimedAt: 1 });
  const finals: boolean[] = [];
  const onFinal = async (item: { creditsReserved: boolean }) => { finals.push(item.creditsReserved); };
  await failStaleSends(db, onFinal);
  await failStaleSends(db, onFinal);
  assert.deepEqual(finals, [false]);
});

test("a skipped message does not hold back the next one", async () => {
  await add("opted-out", "custom_message", 1);
  await add("next", "custom_message", 2);
  const sends: string[] = [];
  await runSmsQueue({
    db, slotKey: "device", gapMs: 60_000, budgetMs: 0,
    send: async ({ recipient }) => {
      sends.push(recipient);
      return recipient === "opted-out" ? { ok: false, status: "skipped", statusDetail: "opted_out" } : ok;
    },
    onFinal: async () => {},
  });
  assert.deepEqual(sends, ["opted-out", "next"]);
});
