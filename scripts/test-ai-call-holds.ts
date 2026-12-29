import assert from "node:assert/strict";
import test from "node:test";
import { CALL_HOLD_TTL_MS } from "../lib/ai/usage/holds";
import { hasActiveAiPackage, holdAiCall } from "../lib/ai/package-access";
import { createMeteredVoiceLog } from "../lib/ai/usage/server";
import { fakeFirestore } from "./fake-firestore";

const NOW = Date.now();
const BIZ = "business-a";

async function world(minutes: number) {
  const { db } = fakeFirestore({ aiPackage: [BIZ], minutes });
  return db;
}

test("two calls at the same time cannot both take the last minutes", async () => {
  const db = await world(1);
  const results = await Promise.all([holdAiCall(db, BIZ, "call-1", NOW), holdAiCall(db, BIZ, "call-2", NOW)]);
  assert.deepEqual(results.filter(Boolean).length, 1);
});

test("plenty of minutes lets several calls through, and a retry is not held twice", async () => {
  const db = await world(11);
  assert.equal(await holdAiCall(db, BIZ, "call-1", NOW), true);
  assert.equal(await holdAiCall(db, BIZ, "call-1", NOW), true);
  assert.equal(await holdAiCall(db, BIZ, "call-2", NOW), true);
});

test("the call log releases the hold", async () => {
  const db = await world(1);
  assert.equal(await holdAiCall(db, BIZ, "call-1", NOW), true);
  await createMeteredVoiceLog(db, BIZ, db.collection("logs").doc("call-1"), {}, null, "call-1");
  assert.equal(await holdAiCall(db, BIZ, "call-2", NOW), true);
});

test("a call with no log stops holding minutes after the time limit", async () => {
  const db = await world(1);
  assert.equal(await holdAiCall(db, BIZ, "call-1", NOW), true);
  assert.equal(await holdAiCall(db, BIZ, "call-2", NOW + CALL_HOLD_TTL_MS + 1), true);
});

test("holds do not block the tools of the call that made them", async () => {
  const db = await world(1);
  await holdAiCall(db, BIZ, "call-1", NOW);
  assert.equal(await hasActiveAiPackage(db, BIZ, NOW), true);
});

test("no package or no minutes holds nothing", async () => {
  assert.equal(await holdAiCall(fakeFirestore().db, BIZ, "call-1", NOW), false);
  assert.equal(await holdAiCall(await world(0), BIZ, "call-1", NOW), false);
});
