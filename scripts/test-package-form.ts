import assert from "node:assert/strict";
import test from "node:test";
import { EMPTY_PACKAGE_FORM, packageBodyFromForm, packageFormFromPlan, validatePackageForm } from "../components/package-build-modal";
import type { SubscriptionPlan } from "../lib/subscription-plans/types";

test("a super admin can configure any AI package price, minutes and software link", () => {
  const form = { ...EMPTY_PACKAGE_FORM, offerType: "ai_agent" as const, name: "Custom Agent", price: "479", aiMinutes: "4321", includedSoftwarePlanId: "custom-software", description: "Custom AI bundle" };
  assert.equal(validatePackageForm(form), null);
  const body = packageBodyFromForm(form);
  assert.equal(body.price, 479);
  assert.equal(body.priceLabel, "AU$479/month");
  assert.equal(body.aiMinutes, 4321);
  assert.equal(body.includedSoftwarePlanId, "custom-software");
  assert.match(validatePackageForm({ ...form, includedSoftwarePlanId: "" }) ?? "", /Select the software/);
  assert.match(validatePackageForm({ ...form, price: "" }) ?? "", /valid package price/);
  assert.match(validatePackageForm({ ...form, aiMinutes: "" }) ?? "", /included AI minutes/);
  assert.match(validatePackageForm({ ...form, aiMinutes: "0.5" }) ?? "", /whole number/);
  assert.equal(validatePackageForm({ ...form, aiMinutes: "0" }), null);
});

test("software package saves cannot accidentally retain AI minutes or a nested bundle", () => {
  const body = packageBodyFromForm({ ...EMPTY_PACKAGE_FORM, name: "Software", price: "79", aiMinutes: "4321", includedSoftwarePlanId: "other", description: "Software features" });
  assert.equal(body.offerType, "software_only");
  assert.equal(body.aiMinutes, null);
  assert.equal(body.includedSoftwarePlanId, null);
});

test("editing a package price updates generated display labels instead of retaining the old amount", () => {
  const source = { id: "ai", name: "AI", price: 399, priceLabel: "AU$399/month", billingCycle: "monthly", staff: 5, trialDays: 0, features: [], active: true, hidden: false, popular: false, color: "blue", aiMinutes: 3000, offerType: "ai_agent", description: "AI package", includedSoftwarePlanId: "software" } as unknown as SubscriptionPlan;
  const form = packageFormFromPlan(source);
  assert.equal(form.priceLabel, "");
  assert.equal(packageBodyFromForm({ ...form, price: "479" }).priceLabel, "AU$479/month");
  assert.equal(packageFormFromPlan({ ...source, priceLabel: "Custom label" }).priceLabel, "Custom label");
});
