import assert from "node:assert/strict";
import { test } from "node:test";

import { claimDeadline, claimRoute, localClaimInstant, mayTransitionClaim } from "../lib/ndis/claims";

test("C04 routes each funding arrangement to the correct payer", () => {
  assert.equal(claimRoute("ndia_managed"), "ndia_portal");
  assert.equal(claimRoute("plan_managed"), "plan_manager_invoice");
  assert.equal(claimRoute("self_managed"), "participant_invoice");
  assert.equal(claimRoute("private_pay"), "private_invoice");
});

test("C04 deadlines use actual calendar dates and alert before day 90", () => {
  assert.deepEqual(claimDeadline("2026-12-01", "2027-02-24"), {
    daysSinceDelivery: 85, daysRemaining: 5, alertAt: 85, overdue: false,
  });
  assert.equal(claimDeadline("2026-12-01", "2027-03-02")?.overdue, true);
  assert.equal(claimDeadline("2026-11-30", "2027-02-24"), null);
  assert.equal(claimDeadline("2026-02-30", "2026-03-01"), null);
});

test("C04 does not turn upload or internal approval into payment", () => {
  assert.equal(mayTransitionClaim("APPROVED", "PAID"), false);
  assert.equal(mayTransitionClaim("EXPORT_PREPARED", "PAID"), false);
  assert.equal(mayTransitionClaim("SUBMITTED", "PAID"), false);
  assert.equal(mayTransitionClaim("PENDING", "PAID"), true);
  assert.equal(mayTransitionClaim("RECONCILED", "PAID"), false);
});

test("C04 keeps the actual instant and local offset across daylight saving", () => {
  const before = Date.parse("2026-10-03T15:30:00Z");
  const after = Date.parse("2026-10-03T16:30:00Z");
  assert.equal(localClaimInstant(before, "Australia/Sydney"), "2026-10-04T01:30:00+10:00");
  assert.equal(localClaimInstant(after, "Australia/Sydney"), "2026-10-04T03:30:00+11:00");
  assert.equal(localClaimInstant(before, "Invalid/Zone"), null);
});
