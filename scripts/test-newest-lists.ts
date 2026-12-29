import assert from "node:assert/strict";
import test from "node:test";
import { Timestamp } from "firebase-admin/firestore";
import { fakeFirestore } from "./fake-firestore";

// The helper loaded with --import serves this as "@/lib/firebase/admin". No credentials or live data are used.
const fake = fakeFirestore();
(globalThis as { testDb?: unknown }).testDb = fake.db;

// Saved oldest first, so a query with a limit and no ordering returns the oldest records.
async function seed(collection: string, count: number, extra: Record<string, unknown>) {
  const start = Date.now() - count * 60_000;
  for (let i = 1; i <= count; i += 1) {
    await fake.db.collection(collection).doc(`${collection}-${String(i).padStart(3, "0")}`)
      .set({ ...extra, createdAt: Timestamp.fromMillis(start + i * 60_000) });
  }
}

const newest = (collection: string, total: number, size: number) =>
  Array.from({ length: size }, (_, i) => `${collection}-${String(total - i).padStart(3, "0")}`);

test("lists return the newest records, not any records", async (t) => {
  await seed("jobs", 120, { businessId: "a" });
  await seed("invoices", 120, { businessId: "a" });
  await seed("business_notifications", 80, { businessId: "a" });
  await seed("customer_notifications", 80, { businessId: "a", customerId: "c" });

  const { listBusinessBookings } = await import("../lib/bookings/server");
  const notifications = await import("../lib/notifications/server");
  const { listCustomerNotificationsFor } = await import("../lib/callcenter/customer-notifications");

  await t.test("jobs", async () => {
    assert.deepEqual((await listBusinessBookings("a")).map((job) => job.id), newest("jobs", 120, 80));
  });
  await t.test("invoices", async () => {
    const { listBusinessInvoices } = await import("../lib/invoices/server");
    assert.deepEqual((await listBusinessInvoices("a")).map((row) => row.id), newest("invoices", 120, 80));
  });
  await t.test("owner notifications", async () => {
    const rows = await notifications.listBusinessNotifications("a");
    assert.deepEqual(rows.map((row) => row.id), newest("business_notifications", 80, 50));
  });
  await t.test("customer notifications", async () => {
    const rows = await notifications.listCustomerNotifications("c", "a");
    assert.deepEqual(rows.map((row) => row.id), newest("customer_notifications", 80, 50));
  });
  await t.test("call center notifications", async () => {
    const rows = await listCustomerNotificationsFor(["a"], { unreadOnly: false, limit: 10, sinceDays: 30 });
    assert.deepEqual(rows.map((row) => row.id), newest("customer_notifications", 80, 10));
  });
  await t.test("quotations keep both their inspection and invoice details", async () => {
    await fake.db.collection("requests").doc("r1").set({ status: "awaiting_decision" });
    await fake.db.collection("quotations").doc("q1").set({ businessId: "q", inspectionRequestId: "r1", createdAt: Timestamp.now() });
    await fake.db.collection("invoices").doc("q1").set({ businessId: "q", status: "paid", invoiceCode: "INV-1" });
    const { listBusinessQuotations } = await import("../lib/quotations/server");
    const [row] = await listBusinessQuotations("q");
    assert.deepEqual([row.inspectionRequestStatus, row.invoiceStatus, row.invoiceCode], ["awaiting_decision", "paid", "INV-1"]);
  });
});
