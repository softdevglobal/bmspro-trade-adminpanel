import assert from "node:assert/strict";
import test from "node:test";
import { fakeFirestore } from "./fake-firestore";

// R01 page 30: bounded lists, no silent cap, no false empty list.
// The helper loaded with --import serves "@/lib/firebase/admin" from globalThis.testDb. No live data.
const fake = fakeFirestore();
let failStatusQuery = false;

type AnyQuery = { where: (field: string, op: string, value: unknown) => AnyQuery; get: () => Promise<unknown> } & Record<string, unknown>;

// Wraps a query so the "status in [...]" read can be made to fail, like an index still building.
function wrapQuery(query: AnyQuery, failing = false): AnyQuery {
  return new Proxy(query, {
    get(target, key) {
      if (key === "where") {
        return (field: string, op: string, value: unknown) =>
          wrapQuery(target.where(field, op, value), failing || (failStatusQuery && field === "status" && op === "in"));
      }
      if (key === "limit") return (n: number) => wrapQuery((target.limit as (n: number) => AnyQuery)(n), failing);
      if (key === "get" && failing) return async () => { throw Object.assign(new Error("index needed"), { name: "FirestoreError" }); };
      const value = target[key as string];
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as AnyQuery;
}

(globalThis as { testDb?: unknown }).testDb = new Proxy(fake.db as unknown as Record<string, unknown>, {
  get(target, key) {
    if (key === "collection") return (name: string) => wrapQuery((target.collection as (name: string) => AnyQuery)(name));
    const value = target[key as string];
    return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
  },
});

const outbox = fake.table("careplus_outbox");
function add(id: string, businessId: string, status: string, processingStatus = "", createdAt = 1_000) {
  outbox.set(id, { businessId, status, processingStatus, eventType: "incident.captured", rawBody: "{}", createdAt, attempts: 1 });
}

// Business A: 100 applied, 20 failed, 5 pending, 5 rejected receipts (sent, then rejected by CarePlus).
// The ids put applied rows first, so a plain capped read would fill up with them.
for (let i = 0; i < 100; i += 1) add(`a-0-applied-${String(i).padStart(3, "0")}`, "biz-a", "sent", "applied", 2_000 + i);
for (let i = 0; i < 20; i += 1) add(`a-1-failed-${i}`, "biz-a", "failed", "", 1_000 + i);
for (let i = 0; i < 5; i += 1) add(`a-2-pending-${i}`, "biz-a", "pending", "", 1_100 + i);
for (let i = 0; i < 5; i += 1) add(`a-3-rejected-${i}`, "biz-a", "sent", "rejected", 1_200 + i);
// Business B: small, and its rows must never reach business A.
for (let i = 0; i < 3; i += 1) add(`b-${i}`, "biz-b", i === 0 ? "failed" : "sent", i === 0 ? "" : "applied");

test("a large business list keeps every record that needs action and says it is not complete", async () => {
  const { listCareplusOutboxPage } = await import("../lib/integrations/careplus/outbox");
  const list = await listCareplusOutboxPage("biz-a", 80);
  assert.equal(list.total, 130);
  assert.equal(list.complete, false);
  assert.ok(list.rows.every((row) => row.businessId === "biz-a"), "no other business's records");
  const ids = new Set(list.rows.map((row) => row.eventId));
  for (let i = 0; i < 20; i += 1) assert.ok(ids.has(`a-1-failed-${i}`), `failed ${i} listed`);
  for (let i = 0; i < 5; i += 1) assert.ok(ids.has(`a-2-pending-${i}`), `pending ${i} listed`);
  for (let i = 0; i < 5; i += 1) assert.ok(ids.has(`a-3-rejected-${i}`), `rejected ${i} listed`);
  // Records that need action come first.
  const firstApplied = list.rows.findIndex((row) => row.processingStatus === "applied");
  assert.ok(firstApplied >= 30, "attention rows are sorted before applied ones");
  assert.ok(list.rows.length <= 80 + 2 * 100, "the reply stays bounded");
});

test("a small business list is complete", async () => {
  const { listCareplusOutboxPage } = await import("../lib/integrations/careplus/outbox");
  const list = await listCareplusOutboxPage("biz-b", 80);
  assert.equal(list.total, 3);
  assert.equal(list.complete, true);
  assert.equal(list.rows.length, 3);
  assert.equal(list.rows[0]?.status, "failed");
});

test("a failed attention read marks the list incomplete instead of breaking it", async () => {
  const { listCareplusOutboxPage } = await import("../lib/integrations/careplus/outbox");
  failStatusQuery = true;
  try {
    const list = await listCareplusOutboxPage("biz-b", 80);
    assert.equal(list.rows.length, 3, "the plain read still lists the records");
    assert.equal(list.complete, false);
  } finally {
    failStatusQuery = false;
  }
});

test("the platform list counts every record and never claims to be complete when it is not", async () => {
  const { listCareplusOutboxPage } = await import("../lib/integrations/careplus/outbox");
  const list = await listCareplusOutboxPage(undefined, 80);
  assert.equal(list.total, 133);
  assert.equal(list.complete, false);
  assert.ok(list.rows.some((row) => row.eventId === "b-0"));
});

test("one record is read directly, and only for its own business", async () => {
  const { getCareplusOutboxEvent } = await import("../lib/integrations/careplus/outbox");
  assert.equal((await getCareplusOutboxEvent("biz-a", "a-0-applied-099"))?.eventId, "a-0-applied-099");
  assert.equal(await getCareplusOutboxEvent("biz-b", "a-0-applied-099"), null);
  assert.equal(await getCareplusOutboxEvent("biz-a", "missing"), null);
});

test("screens say when a list is cut or could not be fully read", async () => {
  const { careplusOutboxListNote } = await import("../lib/integrations/careplus/outbox-summary");
  assert.equal(careplusOutboxListNote(3, 3, true), null);
  assert.equal(careplusOutboxListNote(3, undefined, undefined), null, "older servers send nothing");
  assert.match(careplusOutboxListNote(110, 130, false) ?? "", /^Showing 110 of 130 records\./);
  assert.match(careplusOutboxListNote(3, 3, false) ?? "", /could not be read/);
  assert.match(careplusOutboxListNote(3, null, false) ?? "", /could not be read/);
});
