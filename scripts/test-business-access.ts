import assert from "node:assert/strict";
import test from "node:test";
import { businessAccessDenied } from "../lib/onboarding/business-status";

// The owner guard applies this to the record it already read, so it must refuse
// everything assertBusinessActive refuses.
test("a business that is not clearly active is refused", () => {
  assert.equal(businessAccessDenied({ isActive: true, status: "active" }), null);
  assert.equal(businessAccessDenied(null)?.status, 404);
  for (const data of [
    {}, { isActive: false }, { status: "active" },
    { isActive: true, disabled: true }, { isActive: true, suspended: true },
    ...["inactive", "disabled", "pending_review", "suspended"].map(status => ({ isActive: true, status })),
  ]) assert.equal(businessAccessDenied(data)?.status, 403, JSON.stringify(data));
});
