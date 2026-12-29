import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Timestamp } from "firebase-admin/firestore";
import { fakeFirestore } from "./fake-firestore";
import { computeAppDashboardFigures, isIsoDay } from "../lib/dashboard/app-figures";

// The helper loaded with --import serves this as "@/lib/firebase/admin". No credentials or live data are used.
const fake = fakeFirestore();
(globalThis as { testDb?: unknown }).testDb = fake.db;

// The same records and answer as the app's test/app_dashboard_figures_test.dart (a copy of this file).
const fixture = JSON.parse(readFileSync(new URL("./fixtures/app-dashboard-figures.json", import.meta.url), "utf8"));

test("the server's figures match the app's for the same records", () => {
  assert.deepEqual(computeAppDashboardFigures(fixture), fixture.expected);
});

test("today must be a real calendar day", () => {
  for (const ok of ["2026-12-29", "2028-02-29"]) assert.equal(isIsoDay(ok), true, ok);
  for (const bad of ["2026-02-30", "2026-12-29T00:00", "29/12/2026", "", null]) assert.equal(isIsoDay(bad), false, String(bad));
});

test("the seven-day chart ends on the phone's day, across a month and year end", () => {
  const { revenueByDay } = computeAppDashboardFigures({ invoices: [], jobs: [], staffCount: 0, today: "2027-01-02" });
  assert.deepEqual(revenueByDay.map((day) => day.date), ["2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
});

test("only this business's sent invoices and completed jobs are read, and only the fields used", async () => {
  await fake.db.collection("invoices").doc("i1").set({ businessId: "biz", status: "sent", finalPriceAud: 100, invoiceDate: "2026-12-29", serviceTitle: "Fix", lineItems: [{ name: "secret" }], createdAt: Timestamp.now() });
  await fake.db.collection("invoices").doc("i2").set({ businessId: "biz", status: "paid", finalPriceAud: 900 });
  await fake.db.collection("invoices").doc("i3").set({ businessId: "other", status: "sent", finalPriceAud: 700 });
  await fake.db.collection("jobs").doc("j1").set({ businessId: "biz", status: "completed", assignedTo: { uid: "s1", name: "Sam" }, quotation: { finalPriceAud: 50 } });
  await fake.db.collection("jobs").doc("j2").set({ businessId: "other", status: "completed" });
  await fake.db.collection("users").doc("u1").set({ businessId: "biz", role: "staff" });
  await fake.db.collection("users").doc("u2").set({ businessId: "biz", role: "owner" });
  await fake.db.collection("users").doc("u3").set({ businessId: "biz", role: "customer" });

  const { getAppDashboardFigures } = await import("../lib/dashboard/app-figures.server");
  const figures = await getAppDashboardFigures("biz", "2026-12-29");
  assert.equal(figures.totalRevenue, 100);
  assert.equal(figures.completedJobs, 1);
  // Two team members (owner + staff) at 40 jobs each.
  assert.equal(figures.staffUtilization, 1 / 80);
  assert.deepEqual(figures.topPerformers, [{ id: "s1", name: "Sam", revenue: 50, services: 1 }]);
});
