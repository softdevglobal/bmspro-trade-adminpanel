import assert from "node:assert/strict";
import test from "node:test";
import { Timestamp } from "firebase-admin/firestore";
import { fakeFirestore } from "./fake-firestore";
import { mergeCustomerDirectory, type DirectorySourceRecord } from "../lib/customer/directory";

// The helper loaded with --import serves this as "@/lib/firebase/admin". No credentials or live data are used.
const fake = fakeFirestore();
(globalThis as { testDb?: unknown }).testDb = fake.db;

const record = (over: Partial<DirectorySourceRecord> & Pick<DirectorySourceRecord, "kind" | "id">): DirectorySourceRecord => ({
  customerId: null, name: "", email: "", phone: "", at: null, ...over,
});

test("records of one customer merge by id, then email, then phone", () => {
  const rows = mergeCustomerDirectory([
    record({ kind: "saved", id: "c1", customerId: "c1", name: "Ana Lee", email: "Ana@Example.com", phone: "0400 111 222" }),
    record({ kind: "job", id: "j1", customerId: "c1", name: "Ana", at: 3 }),
    record({ kind: "job", id: "j2", email: " ana@example.com ", at: 5 }),
    record({ kind: "request", id: "r1", phone: "+61 400 111 222", at: 9 }),
  ]);
  assert.equal(rows.length, 1);
  assert.deepEqual(
    { key: rows[0].key, name: rows[0].name, saved: rows[0].saved, jobs: rows[0].jobs, requests: rows[0].requests, last: rows[0].lastActivityAt },
    { key: "c:c1", name: "Ana Lee", saved: true, jobs: 2, requests: 1, last: 9 },
  );
});

test("two saved customers, or a different customer id, are never merged by a shared email or phone", () => {
  const rows = mergeCustomerDirectory([
    record({ kind: "saved", id: "c1", customerId: "c1", name: "Sam", email: "home@example.com" }),
    record({ kind: "saved", id: "c2", customerId: "c2", name: "Alex", email: "home@example.com" }),
    record({ kind: "job", id: "j1", customerId: "c3", name: "Jo", email: "home@example.com", at: 1 }),
  ]);
  assert.deepEqual(rows.map((row) => row.key).sort(), ["c:c1", "c:c2", "c:c3"]);
});

test("a name alone never merges two people", () => {
  const rows = mergeCustomerDirectory([
    record({ kind: "job", id: "j1", name: "John Smith", at: 1 }),
    record({ kind: "job", id: "j2", name: "John Smith", at: 2 }),
    record({ kind: "request", id: "r1", name: "John Smith", phone: "0400 000 001", at: 3 }),
  ]);
  assert.equal(rows.length, 3);
  assert.equal(rows.filter((row) => row.key.startsWith("r:")).length, 2);
});

test("the result does not depend on the order records are read in, and records with nothing are skipped", () => {
  const records = [
    record({ kind: "saved", id: "c1", customerId: "c1", name: "Kim", email: "kim@example.com" }),
    record({ kind: "job", id: "j1", email: "kim@example.com", name: "Kim N", at: 4 }),
    record({ kind: "job", id: "j2", phone: "0412 345 678", name: "Lou", at: 2 }),
    record({ kind: "request", id: "r1", phone: "0412345678", email: "lou@example.com", name: "Louise", at: 7 }),
    record({ kind: "request", id: "r2", at: 8 }),
  ];
  const forward = mergeCustomerDirectory(records);
  const backward = mergeCustomerDirectory([...records].reverse());
  assert.deepEqual(forward, backward);
  assert.deepEqual(forward.map((row) => [row.name, row.jobs, row.requests]), [["Kim", 1, 0], ["Louise", 1, 1]]);
});

test("the directory reads only what each viewer may see", async () => {
  const at = (day: number) => Timestamp.fromMillis(Date.UTC(2026, 11, day));
  await fake.db.collection("customers").doc("cust-1").set({ registeredBusinessId: "biz", fullName: "Saved One", email: "one@example.com", phone: "0400 000 111", notes: "private" });
  await fake.db.collection("customers").doc("cust-x").set({ registeredBusinessId: "other", fullName: "Other Business", email: "x@example.com" });
  await fake.db.collection("jobs").doc("job-1").set({ businessId: "biz", customer: { fullName: "Saved One", email: "one@example.com" }, scheduledSlot: { date: "2026-12-20" }, createdAt: at(1), assignedTo: { uid: "staff-1" } });
  await fake.db.collection("jobs").doc("job-2").set({ businessId: "biz", customer: { fullName: "Walk In", phone: "0411 222 333" }, createdAt: at(5) });
  await fake.db.collection("jobs").doc("job-3").set({ businessId: "other", customer: { fullName: "Not Ours", email: "no@example.com" }, createdAt: at(2) });
  await fake.db.collection("jobs").doc("job-4").set({ businessId: "biz", client: "Old App", clientEmail: "old@example.com", createdAt: at(3) });
  await fake.db.collection("requests").doc("req-1").set({ businessId: "biz", customer: { fullName: "Walk In", phone: "+61411222333" }, createdAt: at(6), assignedTo: { uid: "staff-2" } });

  const { getCustomerDirectory } = await import("../lib/customer/directory.server");

  const owner = await getCustomerDirectory("biz", { uid: "owner", role: "owner" });
  assert.equal(owner.truncated, false);
  assert.deepEqual(owner.customers.map((row) => [row.name, row.saved, row.jobs, row.requests]), [
    ["Old App", false, 1, 0],
    ["Saved One", true, 1, 0],
    ["Walk In", false, 1, 1],
  ]);
  assert.equal(owner.customers.find((row) => row.name === "Saved One")?.lastActivityAt, Date.UTC(2026, 11, 20));
  assert.ok(!JSON.stringify(owner).includes("private"), "notes are never read out");

  const staff = await getCustomerDirectory("biz", { uid: "staff-1", role: "staff" });
  assert.deepEqual(staff.customers.map((row) => [row.name, row.saved, row.jobs]), [["Saved One", false, 1]]);
});
