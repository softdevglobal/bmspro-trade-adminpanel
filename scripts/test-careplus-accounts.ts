import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";

import {
  CAREPLUS_ACCOUNTS_DOMAIN,
  CAREPLUS_ACCOUNTS_PATH,
  careplusAccountSignature,
  careplusSubscriptionSummary,
  parseCareplusAccountRequest,
  postcodeFromAddress,
  timezoneForState,
  tradeBusinessStructure,
  verifyCareplusAccountSignature,
  parseCareplusNdisServices,
} from "@/lib/integrations/careplus/accounts";
import { onboardingSignature } from "@/lib/ndis/careplus-channel";
import { loginReturnPath } from "@/lib/auth/return-path";

const master = "m".repeat(48);
const body = JSON.stringify({ a: 1 });

describe("CarePlus account request signature", () => {
  it("matches the CarePlus signer byte for byte", () => {
    const ts = "1765700000000";
    const expected = createHmac("sha256", master)
      .update([CAREPLUS_ACCOUNTS_DOMAIN, "POST", CAREPLUS_ACCOUNTS_PATH, ts, body].join("\n"))
      .digest("hex");
    assert.equal(careplusAccountSignature("post", CAREPLUS_ACCOUNTS_PATH, ts, body, master), expected);
    assert.equal(CAREPLUS_ACCOUNTS_DOMAIN, "careplus-trade-accounts:v1");
  });

  it("accepts a fresh signature and refuses stale, altered or cross-direction ones", () => {
    const now = Date.now();
    const ts = String(now);
    const signature = careplusAccountSignature("POST", CAREPLUS_ACCOUNTS_PATH, ts, body, master);
    const base = { method: "POST", target: CAREPLUS_ACCOUNTS_PATH, timestamp: ts, body, signature, master, now };
    assert.equal(verifyCareplusAccountSignature(base), true);
    assert.equal(verifyCareplusAccountSignature({ ...base, body: body + " " }), false);
    assert.equal(verifyCareplusAccountSignature({ ...base, now: now + 6 * 60 * 1000 }), false);
    assert.equal(verifyCareplusAccountSignature({ ...base, master: "x".repeat(48) }), false);
    // A Trade → CarePlus onboarding signature never passes as a CarePlus → Trade one.
    const other = onboardingSignature("POST", CAREPLUS_ACCOUNTS_PATH, ts, body, master);
    assert.equal(verifyCareplusAccountSignature({ ...base, signature: other }), false);
  });
});

describe("CarePlus account request body", () => {
  const valid = {
    careplusUid: "wlOLhXBASQS9ldfD4temKRjNUY53",
    providerId: "722ad1a2-c4b0-4186-b63b-30c8575f6f51",
    email: "Owner@Example.test",
    password: "a-long-password",
    ownerName: "Sam Taylor",
    businessName: "DMPK",
    abn: "51 824 753 556",
    phone: "0400 000 000",
    address: "1 Main St, Parramatta NSW 2150",
    state: "nsw",
    businessStructure: "Sole trader",
  };

  it("parses and normalises a valid request", () => {
    const parsed = parseCareplusAccountRequest(valid);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.value.email, "owner@example.test");
    assert.equal(parsed.value.state, "NSW");
    assert.equal(parsed.value.abn, "51824753556");
  });

  it("refuses unknown fields, short passwords and bad states", () => {
    assert.equal(parseCareplusAccountRequest({ ...valid, role: "owner" }).ok, false);
    assert.equal(parseCareplusAccountRequest({ ...valid, password: "short" }).ok, false);
    assert.equal(parseCareplusAccountRequest({ ...valid, state: "XX" }).ok, false);
    assert.equal(parseCareplusAccountRequest({ ...valid, email: "nope" }).ok, false);
    assert.equal(parseCareplusAccountRequest(null).ok, false);
  });

  it("carries the NDIS groups chosen in CarePlus as unconfirmed selections", () => {
    const parsed = parseCareplusAccountRequest({
      ...valid,
      ndisServices: { registrationStatus: "registered", groupCodes: ["0120", "0107", "0120"], helpRequested: false },
    });
    assert.ok(parsed.ok);
    if (!parsed.ok) return;
    const services = parsed.value.ndisServices;
    assert.equal(services?.registrationStatus, "registered");
    assert.deepEqual(services?.selections.map((row) => row.code), ["0107", "0120"]);
    assert.ok(services?.selections.every((row) => row.holding === "holds" && !row.servicesConfirmed));
    // Older CarePlus builds send no field at all.
    const without = parseCareplusAccountRequest(valid);
    assert.ok(without.ok && without.value.ndisServices === null);
  });

  it("drops unknown group codes and refuses malformed NDIS services", () => {
    assert.deepEqual(
      parseCareplusNdisServices({ groupCodes: ["0120", "9999", 120] })?.selections.map((row) => row.code),
      ["0120"],
    );
    assert.equal(parseCareplusNdisServices({ groupCodes: ["9999"] }), null);
    assert.equal(parseCareplusNdisServices({ groupCodes: [], helpRequested: true })?.helpRequested, true);
    assert.equal(parseCareplusNdisServices({ groupCodes: [] , helpRequested: true })?.selections.length, 0);
    assert.equal(parseCareplusNdisServices({ groupCodes: "0120" }), undefined);
    assert.equal(parseCareplusNdisServices({ registrationStatus: "approved", groupCodes: [] }), undefined);
    assert.equal(parseCareplusNdisServices({ groupCodes: [], participant: "x" }), undefined);
    assert.equal(parseCareplusAccountRequest({ ...valid, ndisServices: [] }).ok, false);
  });
});

describe("CarePlus → Trade business fields", () => {
  it("maps structures, timezones and postcodes", () => {
    assert.equal(tradeBusinessStructure("Sole trader"), "Sole Trader");
    assert.equal(tradeBusinessStructure("Partnership"), "Partnership");
    assert.equal(tradeBusinessStructure("Trust"), "Trust");
    assert.equal(tradeBusinessStructure("Company"), "Pty Ltd");
    assert.equal(timezoneForState("WA"), "Australia/Perth");
    assert.equal(timezoneForState("ACT"), "Australia/Sydney");
    assert.equal(postcodeFromAddress("Unit 4, 12 King St, Newtown NSW 2042"), "2042");
    assert.equal(postcodeFromAddress("50/D, Sjfkfkrf, SHNjws"), "");
  });
});

describe("Plan and trial sent back to CarePlus", () => {
  it("reads the plan and a Firestore trial end", () => {
    const trialEnd = 1_768_000_000_000;
    const summary = careplusSubscriptionSummary({
      plan: { name: "Starter", priceLabel: "AU$29/month", period: "28-day" },
      trialDays: 28,
      trial_end: { toMillis: () => trialEnd },
      stripeCustomerId: "cus_secret",
    });
    assert.deepEqual(summary, { planName: "Starter", priceLabel: "AU$29/month", trialDays: 28, trialEndsAt: trialEnd });
  });

  it("returns empty values for a business with no plan or trial", () => {
    assert.deepEqual(careplusSubscriptionSummary({}), {
      planName: null,
      priceLabel: null,
      trialDays: 0,
      trialEndsAt: null,
    });
  });
});

describe("Login return path", () => {
  it("returns to dashboard pages only", () => {
    assert.equal(loginReturnPath("?next=/dashboard/subscription"), "/dashboard/subscription");
    assert.equal(loginReturnPath("?next=%2Fdashboard%2Fsubscription"), "/dashboard/subscription");
    assert.equal(loginReturnPath("?next=/dashboard"), "/dashboard");
    assert.equal(loginReturnPath(""), null);
    assert.equal(loginReturnPath("?next=https://evil.example/dashboard"), null);
    assert.equal(loginReturnPath("?next=//evil.example/dashboard"), null);
    assert.equal(loginReturnPath("?next=/dashboard/../admin"), null);
    assert.equal(loginReturnPath("?next=/dashboard%5C..%5Cx"), null);
    assert.equal(loginReturnPath("?next=/dashboardx"), null);
  });
});
