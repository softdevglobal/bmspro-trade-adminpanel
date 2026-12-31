import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { describe, it } from "node:test";

import {
  getNdisGroup,
  NDIS_GROUPS,
  searchNdisGroups,
} from "@/lib/ndis/catalogue";
import {
  buildSessionTicket,
  careplusOnboardingRequest,
  careplusSignInUrl,
  checkCareplusReceiver,
  generatePairingCode,
  onboardingSignature,
  pairingCodeHash,
} from "@/lib/ndis/careplus-channel";
import {
  clearSignupDraft,
  mergeSignupDraft,
  readSignupDraft,
  saveSignupDraft,
  SIGNUP_DRAFT_KEY,
  SIGNUP_DRAFT_TTL_MS,
} from "@/lib/onboarding/signup-draft";
import {
  computeNdisStatusRows,
  groupStatusRow,
  linkStatusRow,
  ndisProgress,
  PLAN_MANAGEMENT_DISPOSITIONS,
  resumeStep,
  summariseNdisServices,
} from "@/lib/ndis/status";
import { mapBookingDoc } from "@/lib/bookings/map-booking-doc";
import { ndisCataloguePayload } from "@/lib/ndis/catalogue-payload";
import {
  decideNdisScopeChange,
  isNdisVisit,
  ndisScopeLabel,
  ndisScopeOptions,
  parseNdisVisitScope,
  recheckNdisVisitScope,
  type NdisVisitScope,
} from "@/lib/ndis/visit-scope";
import {
  EMPTY_LINK,
  formatPairingCode,
  NDIS_GROUP_HOLDINGS,
  NDIS_HELP_NOTE_MAX,
  NDIS_REGISTRATION_STATUSES,
  NDIS_SERVICES_NOTE_MAX,
  normalizePairingCode,
  PAIRING_CODE_ALPHABET,
  parseNdisServicesInput,
  type NdisEntitlement,
  type NdisGroupSelection,
  type NdisSetupRecord,
} from "@/lib/ndis/types";
import { validateWorkspaceStep } from "@/lib/onboarding/types";
import {
  careSchemeState,
  careSchemeToday,
  parseCareSchemeSummaries,
  type CareSchemeSummary,
} from "@/lib/ndis/care-schemes";

const MASTER = "test-master-secret-0123456789abcdef0123456789";
process.env.BMS_CAREPLUS_MASTER_SECRET = MASTER;
process.env.BMS_CAREPLUS_ORIGIN = "https://careplus.example.test";

const ENTITLED: NdisEntitlement = { ok: true, pilotEnabled: true, reason: null, action: null };
const NOT_ENTITLED: NdisEntitlement = {
  ok: false,
  pilotEnabled: false,
  reason: "NDIS pilot access has not been turned on for this business.",
  action: "contact_support",
};

function selection(code: string, overrides: Partial<NdisGroupSelection> = {}): NdisGroupSelection {
  return {
    code,
    holding: "holds",
    servicesConfirmed: true,
    servicesNote: "",
    selectedAt: 1,
    confirmedAt: 1,
    confirmedBy: "owner",
    withdrawnAt: null,
    ...overrides,
  };
}

function setup(overrides: Partial<NdisSetupRecord> = {}): NdisSetupRecord {
  return {
    businessId: "biz-1",
    catalogueVersion: "test",
    operatingPath: "ndis",
    pathRequest: null,
    ownerOptIn: { uid: "owner", email: null, at: 1 },
    registrationStatus: "registered",
    selections: [],
    helpRequested: false,
    helpNote: "",
    step: "services",
    link: { ...EMPTY_LINK },
    groupReviews: {},
    careSchemes: null,
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe("NDIS catalogue", () => {
  it("lists all 38 registration groups 0101–0138 once, in order", () => {
    assert.equal(NDIS_GROUPS.length, 38);
    const codes = NDIS_GROUPS.map((group) => group.code);
    const expected = Array.from({ length: 38 }, (_, i) => `01${String(i + 1).padStart(2, "0")}`);
    assert.deepEqual(codes, expected);
    for (const group of NDIS_GROUPS) {
      assert.ok(group.label.trim(), `${group.code} has a label`);
      assert.ok(group.module.trim(), `${group.code} has a module`);
      assert.ok(group.boundary.trim(), `${group.code} has a boundary`);
    }
  });

  it("only releases 0120 as the pilot; 0127 is individual review; 0138 is gated", () => {
    const pilots = NDIS_GROUPS.filter((group) => group.releaseState === "pilot").map((g) => g.code);
    assert.deepEqual(pilots, ["0120"]);
    assert.equal(getNdisGroup("0127")?.releaseState, "individual_review");
    assert.equal(getNdisGroup("0138")?.releaseState, "gated");
    for (const code of ["0104", "0110", "0114", "0118", "0128", "0131", "0132", "0137"]) {
      assert.equal(getNdisGroup(code)?.releaseState, "specialised_review", code);
    }
  });

  it("searches by code and by words", () => {
    assert.equal(searchNdisGroups("0120")[0]?.code, "0120");
    assert.ok(searchNdisGroups("plan management").some((group) => group.code === "0127"));
    assert.equal(searchNdisGroups("").length, 38);
  });
});

describe("Public catalogue for the mobile app", () => {
  it("keeps the fields signup already reads", () => {
    const off = ndisCataloguePayload(false);
    assert.equal(off.ok, true);
    assert.equal(off.enabled, false);
    assert.equal(off.groupCount, 38);
    assert.ok(off.catalogueVersion);
    assert.ok(off.sourceUrl.startsWith("https://"));
    assert.equal(ndisCataloguePayload(true).enabled, true);
  });

  it("lists every group, in order, with the picker's wording", () => {
    const payload = ndisCataloguePayload(true);
    assert.deepEqual(
      payload.groups.map((group) => group.code),
      NDIS_GROUPS.map((group) => group.code),
    );
    for (const group of payload.groups) {
      const source = getNdisGroup(group.code)!;
      assert.equal(group.label, source.label);
      assert.equal(group.example, source.example);
      assert.equal(group.boundary, source.boundary);
      assert.ok(group.releaseStateLabel, `${group.code} has a release label`);
    }
    assert.equal(payload.groups.find((group) => group.code === "0120")?.releaseStateLabel, "Pilot workflow");
  });

  it("gives every group its workflow to validate (R01 pages 6–7)", () => {
    for (const group of NDIS_GROUPS) assert.ok(group.validateWorkflow.length > 5, `${group.code} has a workflow to validate`);
    assert.equal(getNdisGroup("0114")?.validateWorkflow, "Nursing plan, RN/EN scope, signed chart");
    assert.equal(getNdisGroup("0137")?.validateWorkflow, "Separate registration/security gate");
    assert.equal(getNdisGroup("0127")?.releaseState, "individual_review", "plan management stays individual review, never on by default");
    const payload = ndisCataloguePayload(true);
    assert.equal(payload.groups.find((group) => group.code === "0108")?.validateWorkflow, "Journey and eligible units");
  });

  it("sends item coverage per group: unknown before a catalogue is published, zero means no item code", () => {
    const none = ndisCataloguePayload(true);
    assert.equal(none.itemCatalogue, null);
    assert.equal(none.groups[0].catalogueItems, null);
    assert.match(none.groups[0].coverageNote, /not published/);

    const payload = ndisCataloguePayload(true, {
      versionId: "ndis-0123456789abcdef", label: "NDIS support catalogue v1.2", effectiveFrom: "2026-07-01", effectiveTo: null,
      counts: { "0107": 12, "0120": 4 },
    });
    assert.deepEqual(payload.itemCatalogue, { label: "NDIS support catalogue v1.2", effectiveFrom: "2026-07-01", effectiveTo: null });
    const byCode = new Map(payload.groups.map((group) => [group.code, group]));
    assert.equal(byCode.get("0120")?.catalogueItems, 4);
    assert.equal(byCode.get("0101")?.catalogueItems, 0);
    assert.match(byCode.get("0101")?.coverageNote ?? "", /No item in the NDIS support catalogue.*separate payment process/);
    assert.match(byCode.get("0137")?.coverageNote ?? "", /no item code is made up/);
  });

  it("carries the choices, 0127 wording and note limits the app validates against", () => {
    const payload = ndisCataloguePayload(true);
    assert.deepEqual(payload.registrationStatuses.map((row) => row.value), [...NDIS_REGISTRATION_STATUSES]);
    assert.deepEqual(payload.holdings.map((row) => row.value), [...NDIS_GROUP_HOLDINGS]);
    for (const row of [...payload.registrationStatuses, ...payload.holdings]) {
      assert.ok(row.label.trim(), `${row.value} has a label`);
    }
    assert.deepEqual(payload.planManagementDispositions, PLAN_MANAGEMENT_DISPOSITIONS);
    assert.deepEqual(payload.limits, { servicesNote: NDIS_SERVICES_NOTE_MAX, helpNote: NDIS_HELP_NOTE_MAX });
  });

  it("is Commission data only and survives JSON unchanged", () => {
    const payload = ndisCataloguePayload(true);
    const json = JSON.stringify(payload);
    assert.deepEqual(JSON.parse(json), payload);
    for (const key of ["businessId", "ownerUid", "email", "selections", "link"]) {
      assert.ok(!json.includes(`"${key}"`), `no ${key} in the public catalogue`);
    }
  });
});

describe("service input", () => {
  it("accepts known groups, dedupes, sorts and drops unknown fields", () => {
    const parsed = parseNdisServicesInput({
      registrationStatus: "registered",
      selections: [
        { code: "0127", holding: "holds", servicesConfirmed: true, participantName: "x" },
        { code: "0120", servicesNote: "  Fortnightly   gardening  " },
        { code: "0120" },
      ],
      helpRequested: true,
      helpNote: "Not sure about 0102",
      medication: "should be ignored",
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.deepEqual(parsed.value.selections.map((row) => row.code), ["0120", "0127"]);
    assert.equal(parsed.value.selections[0].holding, "holds");
    assert.equal(parsed.value.selections[0].servicesNote, "Fortnightly gardening");
    assert.equal(parsed.value.selections[0].servicesConfirmed, false);
    assert.equal("participantName" in parsed.value.selections[1], false);
    assert.equal("medication" in parsed.value, false);
  });

  it("rejects unknown codes and registration states", () => {
    assert.equal(parseNdisServicesInput({ registrationStatus: "registered", selections: [{ code: "0199" }] }).ok, false);
    assert.equal(parseNdisServicesInput({ registrationStatus: "maybe", selections: [] }).ok, false);
    assert.equal(parseNdisServicesInput(null).ok, false);
  });

  it("keeps the business type separate from the workspace path at signup", () => {
    assert.deepEqual(validateWorkspaceStep({}), { ok: true, path: "standard", ndisSetup: null });
    const ndis = validateWorkspaceStep({
      workspacePath: "ndis",
      ndisSetup: { registrationStatus: "applying", selections: [{ code: "0120" }] } as never,
    });
    assert.equal(ndis.ok, true);
    if (ndis.ok) {
      assert.equal(ndis.path, "ndis");
      assert.equal(ndis.ndisSetup?.selections[0].holding, "applying");
    }
    assert.equal(validateWorkspaceStep({ workspacePath: "care" as never }).ok, false);
  });
});

describe("review rows", () => {
  it("never activates without a verified owner opt-in", () => {
    const row = groupStatusRow(setup({ ownerOptIn: null }), selection("0120"), ENTITLED);
    assert.equal(row?.state, "selected");
    assert.equal(row?.nextStep, "Confirm NDIS setup");
  });

  it("asks for service confirmation before anything else", () => {
    const row = groupStatusRow(setup(), selection("0120", { servicesConfirmed: false }), ENTITLED);
    assert.equal(row?.state, "setup_incomplete");
    assert.equal(row?.whoCanAct, "You (business owner)");
  });

  it("gives 0127 the R04 disposition for each holding", () => {
    const add = groupStatusRow(setup(), selection("0127", { holding: "adding" }), ENTITLED);
    const existing = groupStatusRow(setup(), selection("0127", { holding: "holds" }), ENTITLED);
    const unclear = groupStatusRow(setup(), selection("0127", { holding: "help" }), ENTITLED);
    assert.equal(add?.disposition, PLAN_MANAGEMENT_DISPOSITIONS.add);
    assert.equal(existing?.disposition, PLAN_MANAGEMENT_DISPOSITIONS.existing);
    assert.equal(unclear?.disposition, PLAN_MANAGEMENT_DISPOSITIONS.unclear);
    assert.equal(add?.state, "hold");
  });

  it("keeps the pilot group pending until the link, review and entitlement are all in place", () => {
    const base = setup({ selections: [selection("0120")] });
    assert.equal(groupStatusRow(base, selection("0120"), ENTITLED)?.nextStep, "Connect CarePlus");

    const linked = setup({ link: { ...EMPTY_LINK, status: "linked" } });
    assert.equal(groupStatusRow(linked, selection("0120"), ENTITLED)?.state, "pending_review");

    const reviewed = setup({
      link: { ...EMPTY_LINK, status: "linked" },
      groupReviews: { "0120": { reviewedAt: 1, reviewedBy: "support", note: "" } },
    });
    const noPlan = groupStatusRow(reviewed, selection("0120"), NOT_ENTITLED);
    assert.equal(noPlan?.state, "ready");
    assert.equal(noPlan?.nextStep, "Contact support");
    assert.equal(groupStatusRow(reviewed, selection("0120"), ENTITLED)?.state, "ready");

    const active = { ...reviewed, link: { ...EMPTY_LINK, status: "active" as const } };
    assert.equal(groupStatusRow(active, selection("0120"), ENTITLED)?.state, "active");
  });

  it("holds every group while the link is paused", () => {
    const paused = setup({ link: { ...EMPTY_LINK, status: "paused" } });
    assert.equal(groupStatusRow(paused, selection("0120"), ENTITLED)?.state, "paused");
  });

  it("always shows medication as locked and ordinary work as available", () => {
    const rows = computeNdisStatusRows(setup({ selections: [selection("0120"), selection("0104")] }), ENTITLED);
    assert.equal(rows[0].key, "link");
    const medication = rows.find((row) => row.key === "medication");
    assert.equal(medication?.stateLabel, "Locked");
    assert.equal(rows.find((row) => row.key === "ordinary")?.stateLabel, "Available");
    for (const row of rows) {
      assert.ok(row.reason.trim(), `${row.key} explains why`);
      assert.ok(row.whoCanAct.trim(), `${row.key} says who can act`);
      assert.ok(row.nextStep.trim(), `${row.key} says what happens next`);
    }
  });

  it("explains every link state", () => {
    for (const status of ["not_linked", "pending_careplus", "linked", "active", "needs_attention", "paused", "disconnected", "legacy"] as const) {
      const row = linkStatusRow({ ...EMPTY_LINK, status });
      assert.ok(row.reason.trim(), status);
    }
  });

  it("resumes at the first unfinished step", () => {
    assert.equal(resumeStep(setup({ ownerOptIn: null })), "path");
    assert.equal(resumeStep(setup()), "services");
    assert.equal(resumeStep(setup({ selections: [selection("0120", { servicesConfirmed: false })] })), "services");
    assert.equal(resumeStep(setup({ selections: [selection("0120")] })), "review");
    assert.equal(resumeStep(setup({ selections: [selection("0120")], step: "connect" })), "connect");
    assert.equal(resumeStep(setup({ selections: [selection("0120")], link: { ...EMPTY_LINK, status: "pending_careplus" } })), "connect");
    assert.equal(resumeStep(setup({ selections: [selection("0120")], link: { ...EMPTY_LINK, status: "active" } })), "status");
    assert.equal(ndisProgress(setup({ selections: [selection("0120")], link: { ...EMPTY_LINK, status: "active" } })).percent, 100);
  });
});

describe("pairing codes", () => {
  it("are ten unambiguous characters and hash after normalising", () => {
    const code = generatePairingCode();
    assert.equal(code.length, 10);
    for (const char of code) assert.ok(PAIRING_CODE_ALPHABET.includes(char));
    const display = formatPairingCode(code);
    assert.match(display, /^[A-Z0-9]{5}-[A-Z0-9]{5}$/);
    assert.equal(normalizePairingCode(` ${display.toLowerCase()} `), code);
    assert.equal(pairingCodeHash(display.toLowerCase()), pairingCodeHash(code));
    assert.equal(
      pairingCodeHash(code),
      createHash("sha256").update(`careplus-trade-pairing:v1:${code}`).digest("hex"),
    );
  });
});

describe("signed CarePlus channel", () => {
  it("signs method, path, query, timestamp and body under its own domain", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const fakeFetch = (async (url: URL | string, init?: RequestInit) => {
      seen = { url: String(url), init: init ?? {} };
      return new Response(JSON.stringify({ ok: true, status: "pending" }), { status: 200 });
    }) as typeof fetch;
    const result = await careplusOnboardingRequest(
      "POST",
      "/api/integrations/trade/pairing-requests",
      { body: { requestId: "r1" } },
      fakeFetch,
    );
    assert.equal(result.status, "pending");
    assert.ok(seen);
    const { url, init } = seen as { url: string; init: RequestInit };
    assert.equal(url, "https://careplus.example.test/api/integrations/trade/pairing-requests");
    const headers = init.headers as Record<string, string>;
    const timestamp = headers["x-bms-timestamp"];
    assert.match(timestamp, /^\d{13}$/);
    const expected = createHmac("sha256", MASTER)
      .update(["careplus-trade-onboarding:v1", "POST", "/api/integrations/trade/pairing-requests", timestamp, '{"requestId":"r1"}'].join("\n"))
      .digest("hex");
    assert.equal(headers["x-trade-onboarding-signature"], expected);
    assert.equal(init.redirect, "error");
    assert.equal(
      onboardingSignature("GET", "/x?a=1", timestamp, "", MASTER),
      createHmac("sha256", MASTER).update(["careplus-trade-onboarding:v1", "GET", "/x?a=1", timestamp, ""].join("\n")).digest("hex"),
    );
  });

  it("passes CarePlus error codes through", async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ error: "That email already has a CarePlus account.", code: "account_exists" }), { status: 409 })) as typeof fetch;
    await assert.rejects(
      careplusOnboardingRequest("POST", "/api/integrations/trade/workspaces", { body: {} }, fakeFetch),
      (error: unknown) => (error as { code?: string; status?: number }).code === "account_exists" && (error as { status?: number }).status === 409,
    );
  });

  it("reports a 409 handshake as waiting for CarePlus", async () => {
    const fakeFetch = (async () => new Response("{}", { status: 409 })) as typeof fetch;
    const result = await checkCareplusReceiver("biz-1", fakeFetch);
    assert.deepEqual(result, { ok: false, reason: "Waiting for CarePlus to activate the linked workspace." });
  });

  it("builds a two-minute single-audience session ticket in the URL fragment", () => {
    const now = 1_800_000_000_000;
    const ticket = buildSessionTicket({ businessId: "biz-1", providerId: "prov-1", tradeUid: "u1", email: "Owner@Example.com " }, now);
    const [encoded, signature] = ticket.split(".");
    assert.equal(
      signature,
      createHmac("sha256", MASTER).update(`careplus-trade-session:v1\n${encoded}`).digest("hex"),
    );
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    assert.equal(payload.aud, "careplus");
    assert.equal(payload.email, "owner@example.com");
    assert.equal(payload.exp - payload.iat, 120_000);
    const url = new URL(careplusSignInUrl(ticket));
    assert.equal(url.pathname, "/trade-signin");
    assert.equal(url.search, "");
    assert.equal(url.hash, `#ticket=${ticket}`);
  });
});

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

describe("Signup draft: leave and resume (QA02)", () => {
  const initial = {
    businessName: "",
    password: "",
    confirmPassword: "",
    workspacePath: "standard",
    serviceAreas: [""],
    logoUrl: null as string | null,
    registeredForGst: false,
    ndisSetup: {
      registrationStatus: null as string | null,
      selections: [] as Array<{ code: string; holding: string; servicesConfirmed: boolean; servicesNote: string }>,
      helpRequested: false,
      helpNote: "",
    },
  };
  const form = {
    ...initial,
    businessName: "Harbour Home Support",
    password: "Secret-pass-1",
    confirmPassword: "Secret-pass-1",
    workspacePath: "ndis",
    ndisSetup: {
      registrationStatus: "applying",
      selections: [
        { code: "0120", holding: "applying", servicesConfirmed: false, servicesNote: "" },
        { code: "0107", holding: "help", servicesConfirmed: false, servicesNote: "" },
      ],
      helpRequested: false,
      helpNote: "",
    },
  };

  it("keeps the NDIS path, groups and step, and never the password", () => {
    const storage = memoryStorage();
    const now = Date.UTC(2026, 11, 14);
    assert.equal(saveSignupDraft(storage, form, "ndis", now), true);
    const raw = storage.items.get(SIGNUP_DRAFT_KEY) ?? "";
    assert.ok(!raw.includes("Secret-pass-1"));
    assert.ok(!raw.includes("password"));
    const saved = readSignupDraft(storage, now + 60_000);
    assert.ok(saved);
    assert.equal(saved.stepKey, "ndis");
    const restored = mergeSignupDraft(initial, saved.form);
    assert.equal(restored.workspacePath, "ndis");
    assert.equal(restored.businessName, "Harbour Home Support");
    assert.equal(restored.password, "");
    assert.deepEqual(
      restored.ndisSetup.selections.map((row) => row.code),
      ["0120", "0107"],
    );
  });

  it("expires after a week and can be cleared", () => {
    const storage = memoryStorage();
    const now = Date.UTC(2026, 11, 14);
    saveSignupDraft(storage, form, "ndis", now);
    assert.equal(readSignupDraft(storage, now + SIGNUP_DRAFT_TTL_MS + 1), null);
    assert.equal(storage.items.has(SIGNUP_DRAFT_KEY), false);
    saveSignupDraft(storage, form, "ndis", now);
    clearSignupDraft(storage);
    assert.equal(readSignupDraft(storage, now), null);
  });

  it("ignores unreadable drafts and keeps defaults for malformed fields", () => {
    const storage = memoryStorage();
    storage.setItem(SIGNUP_DRAFT_KEY, "{not json");
    assert.equal(readSignupDraft(storage), null);
    const restored = mergeSignupDraft(
      initial,
      {
        businessName: 42,
        password: "leaked",
        serviceAreas: [1, 2],
        logoUrl: "https://example.com/logo.png",
        registeredForGst: true,
        unknownField: "x",
        ndisSetup: { selections: [{ code: "9999" }] },
      },
      { ndisSetup: (value) => (value && typeof value === "object" && "registrationStatus" in value ? value : undefined) },
    );
    assert.equal(restored.businessName, "");
    assert.equal(restored.password, "");
    assert.deepEqual(restored.serviceAreas, [""]);
    assert.equal(restored.logoUrl, "https://example.com/logo.png");
    assert.equal(restored.registeredForGst, true);
    assert.equal("unknownField" in restored, false);
    assert.deepEqual(restored.ndisSetup, initial.ndisSetup);
  });

  it("does not throw when the browser refuses storage", () => {
    const refusing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    assert.equal(saveSignupDraft(refusing, form, "ndis"), false);
    assert.equal(readSignupDraft(refusing), null);
    clearSignupDraft(refusing);
  });
});

describe("Selected, awaiting review or active", () => {
  it("groups the Harbour Home Support example into the three buckets", () => {
    // Linked and entitled; 0120 reviewed so it is active, 0107 still in review,
    // 0127 added (individual review), 0118 not yet confirmed, 0101 withdrawn.
    const record = setup({
      link: { ...EMPTY_LINK, status: "active" },
      groupReviews: { "0120": { reviewedAt: 1, reviewedBy: "support", note: "" } },
      selections: [
        selection("0101", { withdrawnAt: 2 }),
        selection("0107"),
        selection("0118", { servicesConfirmed: false }),
        selection("0120"),
        selection("0127", { holding: "adding" }),
      ],
    });
    const summary = summariseNdisServices(computeNdisStatusRows(record, ENTITLED));
    assert.deepEqual(summary.active.map((row) => row.code), ["0120"]);
    assert.deepEqual(summary.awaitingReview.map((row) => row.code), ["0107", "0127"]);
    assert.deepEqual(summary.selected.map((row) => row.code), ["0118"]);
    assert.equal(summary.withdrawn, 1);
    // Link, medication and ordinary work are features, not services.
    const codes = [...summary.selected, ...summary.awaitingReview, ...summary.active].map((row) => row.key);
    assert.ok(codes.every((key) => key.startsWith("group:")));
  });

  it("never shows a service as active before the owner confirms NDIS", () => {
    const record = setup({ ownerOptIn: null, selections: [selection("0120")] });
    const summary = summariseNdisServices(computeNdisStatusRows(record, ENTITLED));
    assert.deepEqual(summary.selected.map((row) => row.code), ["0120"]);
    assert.equal(summary.active.length, 0);
  });

  it("puts a paused or reviewed-but-not-entitled service in awaiting review", () => {
    const paused = setup({ link: { ...EMPTY_LINK, status: "paused" }, selections: [selection("0120")] });
    assert.equal(summariseNdisServices(computeNdisStatusRows(paused, ENTITLED)).awaitingReview[0]?.stateLabel, "Paused");
    const ready = setup({
      link: { ...EMPTY_LINK, status: "linked" },
      groupReviews: { "0120": { reviewedAt: 1, reviewedBy: "support", note: "" } },
      selections: [selection("0120")],
    });
    const summary = summariseNdisServices(computeNdisStatusRows(ready, NOT_ENTITLED));
    assert.equal(summary.awaitingReview[0]?.stateLabel, "Ready");
    assert.equal(summary.active.length, 0);
  });
});

describe("Per-visit NDIS scope (scheduler marks a 0120 visit)", () => {
  // Harbour Home Support: 0120 active, 0107 still in scope review.
  const activeRows = computeNdisStatusRows(
    setup({
      link: { ...EMPTY_LINK, status: "active" },
      groupReviews: { "0120": { reviewedAt: 1, reviewedBy: "support", note: "" } },
      selections: [selection("0107"), selection("0120")],
    }),
    ENTITLED,
  );
  const pausedRows = computeNdisStatusRows(
    setup({
      link: { ...EMPTY_LINK, status: "paused" },
      groupReviews: { "0120": { reviewedAt: 1, reviewedBy: "support", note: "" } },
      selections: [selection("0120")],
    }),
    ENTITLED,
  );
  const owner = { uid: "owner-1", name: "Ava Owner", role: "owner" };
  const base = { actor: owner, visitStatus: "scheduled", current: null, rows: activeRows, now: 1000 };

  function scoped(overrides: Partial<NdisVisitScope> = {}): NdisVisitScope {
    return {
      serviceScope: "ndis",
      groupCode: "0120",
      scopeVersion: 1,
      status: "scoped",
      reason: null,
      setBy: { uid: "owner-1", name: "Ava Owner", role: "owner" },
      setAt: 1000,
      checkedAt: 1000,
      checkedOn: "scheduler",
      ...overrides,
    };
  }

  it("leaves ordinary jobs as Standard Trade, including old and malformed records", () => {
    const ordinary = mapBookingDoc("job-1", { businessId: "biz", status: "scheduled" });
    assert.equal(ordinary.ndisScope, null);
    assert.equal(isNdisVisit(ordinary.ndisScope), false);
    assert.equal(ndisScopeLabel(ordinary.ndisScope), "Standard Trade");
    // No responsible scheduler, unknown group or a forged status never reads as NDIS work.
    assert.equal(isNdisVisit(parseNdisVisitScope({ serviceScope: "ndis", groupCode: "0120" })), false);
    assert.equal(isNdisVisit(parseNdisVisitScope({ ...scoped(), groupCode: "9999" })), false);
    assert.equal(parseNdisVisitScope({ ...scoped(), status: "approved" })?.status, "pending_review");
    const stored = mapBookingDoc("job-2", { businessId: "biz", status: "scheduled", ndisScope: scoped() });
    assert.equal(ndisScopeLabel(stored.ndisScope), "NDIS · 0120 Household tasks");
  });

  it("offers only Active groups to the scheduler", () => {
    assert.deepEqual(ndisScopeOptions(activeRows).map((option) => option.code), ["0120"]);
    assert.deepEqual(ndisScopeOptions(pausedRows), []);
  });

  it("lets an owner or admin mark one visit as 0120 work and records who and which version", () => {
    const decision = decideNdisScopeChange({ ...base, groupCode: "0120" });
    assert.ok(decision.ok && decision.changed);
    assert.equal(decision.scope.serviceScope, "ndis");
    assert.equal(decision.scope.groupCode, "0120");
    assert.equal(decision.scope.status, "scoped");
    assert.equal(decision.scope.scopeVersion, 1);
    assert.deepEqual(decision.scope.setBy, { uid: "owner-1", name: "Ava Owner", role: "owner" });
    const admin = decideNdisScopeChange({ ...base, actor: { uid: "a", name: null, role: "admin" }, groupCode: "0120" });
    assert.ok(admin.ok);
  });

  it("refuses staff, groups that are not active, and visits that have started", () => {
    const staff = decideNdisScopeChange({ ...base, actor: { uid: "s", name: null, role: "staff" }, groupCode: "0120" });
    assert.ok(!staff.ok && staff.status === 403);
    const inReview = decideNdisScopeChange({ ...base, groupCode: "0107" });
    assert.ok(!inReview.ok && inReview.status === 409);
    assert.match(inReview.error, /0107 .* not active .*Separate review/);
    const notChosen = decideNdisScopeChange({ ...base, groupCode: "0138" });
    assert.ok(!notChosen.ok && /not one of your NDIS services/.test(notChosen.error));
    const paused = decideNdisScopeChange({ ...base, rows: pausedRows, groupCode: "0120" });
    assert.ok(!paused.ok);
    for (const visitStatus of ["ongoing", "completed", "missed", "cancelled"]) {
      const frozen = decideNdisScopeChange({ ...base, visitStatus, current: scoped(), groupCode: null });
      assert.ok(!frozen.ok && /frozen/.test(frozen.error), visitStatus);
    }
  });

  it("can always return an editable visit to Standard Trade, keeping the version history going", () => {
    const back = decideNdisScopeChange({ ...base, rows: pausedRows, current: scoped({ scopeVersion: 3 }), groupCode: null });
    assert.ok(back.ok && back.changed);
    assert.equal(back.scope.serviceScope, "standard");
    assert.equal(back.scope.groupCode, null);
    assert.equal(back.scope.scopeVersion, 4);
    const noop = decideNdisScopeChange({ ...base, groupCode: null });
    assert.ok(noop.ok && !noop.changed);
    const same = decideNdisScopeChange({ ...base, current: scoped(), groupCode: "0120" });
    assert.ok(same.ok && !same.changed);
  });

  it("freezes the scope once evidence is submitted, allowing only the same service again", () => {
    const current = scoped({ status: "pending_review", reason: "Check this visit." });
    const other = decideNdisScopeChange({ ...base, current, groupCode: "0107", evidenceLocked: true });
    assert.ok(!other.ok && other.status === 409 && /Evidence has been submitted/.test(other.error));
    const standard = decideNdisScopeChange({ ...base, current, groupCode: null, evidenceLocked: true });
    assert.ok(!standard.ok && standard.status === 409);
    const same = decideNdisScopeChange({ ...base, current, groupCode: "0120", evidenceLocked: true });
    assert.ok(same.ok && same.changed && same.scope.status === "scoped");
    // Without evidence the same visit can still go back to Standard Trade.
    assert.ok(decideNdisScopeChange({ ...base, current, groupCode: null }).ok);
  });

  it("checks the scope again after a reschedule or reassignment", () => {
    const still = recheckNdisVisitScope(scoped(), activeRows, "reschedule", 2000);
    assert.equal(still.changed, false);
    assert.equal(still.scope.status, "scoped");
    assert.equal(still.scope.checkedAt, 2000);
    assert.equal(still.scope.checkedOn, "reschedule");

    const lapsed = recheckNdisVisitScope(scoped(), pausedRows, "assignment", 3000);
    assert.equal(lapsed.changed, true);
    assert.equal(lapsed.scope.status, "pending_review");
    assert.equal(lapsed.scope.serviceScope, "ndis");
    assert.equal(lapsed.scope.scopeVersion, 2);
    assert.match(lapsed.scope.reason ?? "", /reassigned.*0120 .*Paused/);

    // Pending review stays pending until a scheduler confirms it again.
    const later = recheckNdisVisitScope(lapsed.scope, activeRows, "reschedule", 4000);
    assert.equal(later.scope.status, "pending_review");
    const confirmed = decideNdisScopeChange({ ...base, current: lapsed.scope, groupCode: "0120" });
    assert.ok(confirmed.ok && confirmed.changed);
    assert.equal(confirmed.scope.status, "scoped");
    assert.equal(confirmed.scope.scopeVersion, 3);
  });

  it("leaves ordinary visits alone when rechecked", () => {
    const standard = parseNdisVisitScope({ serviceScope: "standard", scopeVersion: 2 })!;
    const result = recheckNdisVisitScope(standard, pausedRows, "assignment", 5000);
    assert.equal(result.changed, false);
    assert.equal(result.scope, standard);
  });
});

describe("NDIS registration from CarePlus schemes", () => {
  const DAY = "2027-03-15";
  function ndis(overrides: Partial<CareSchemeSummary> = {}): CareSchemeSummary {
    return {
      scheme: "ndis",
      enabled: true,
      deactivated: false,
      registrationStatus: "registered",
      registrationId: "4050012345",
      effectiveFrom: "2026-01-01",
      effectiveTo: "2027-12-31",
      registrationChecked: true,
      workflowChecked: true,
      napsServiceId: "",
      registeredScope: [],
      ...overrides,
    };
  }
  const activeSetup = (careSchemes: CareSchemeSummary[] | null) =>
    setup({
      link: { ...EMPTY_LINK, status: "active" },
      groupReviews: { "0120": { reviewedAt: 1, reviewedBy: "support", note: "" } },
      selections: [selection("0120")],
      careSchemes,
    });

  it("reads only well-formed scheme summaries and keeps 'not reported' apart from empty", () => {
    assert.equal(parseCareSchemeSummaries(undefined), null);
    assert.deepEqual(parseCareSchemeSummaries([]), []);
    const parsed = parseCareSchemeSummaries([
      { scheme: "ndis", registrationStatus: "registered", enabled: true, effectiveTo: "31/12/2027", contact: "x@y.z" },
      { scheme: "ndis", registrationStatus: "suspended" },
      { scheme: "medicare", registrationStatus: "registered" },
      { scheme: "sah", registrationStatus: "weird" },
      "nope",
    ]);
    assert.equal(parsed?.length, 1);
    assert.equal(parsed?.[0].effectiveTo, "", "a bad date is dropped, not guessed");
    assert.equal("contact" in (parsed?.[0] ?? {}), false);
  });

  it("works out expiry from the dates on the day, without waiting for a link check", () => {
    assert.equal(careSchemeState([ndis({ effectiveTo: DAY })], "ndis", DAY).code, "ready", "the last day still counts");
    const expired = careSchemeState([ndis({ effectiveTo: "2027-03-14" })], "ndis", DAY);
    assert.equal(expired.code, "expired");
    assert.equal(expired.stopped, true);
    assert.equal(careSchemeState([ndis({ effectiveFrom: "2027-04-01" })], "ndis", DAY).code, "not_started");
    assert.equal(careSchemeState([ndis({ registrationStatus: "suspended" })], "ndis", DAY).stopped, true);
    assert.equal(careSchemeState([ndis({ deactivated: true })], "ndis", DAY).code, "deactivated");
    assert.equal(careSchemeState([ndis({ registrationChecked: false })], "ndis", DAY).stopped, false);
    assert.equal(careSchemeState(null, "ndis", DAY).stopped, false, "an older CarePlus never stops work");
    assert.equal(careSchemeState([], "ndis", DAY).stopped, false, "providers set up before schemes keep working");
    assert.match(careSchemeToday(new Date("2027-03-14T14:30:00Z")), /^2027-03-15$/, "Sydney date, not UTC");
  });

  it("holds NDIS groups when the registration expires, while ordinary work stays available", () => {
    const current = computeNdisStatusRows(activeSetup([ndis()]), ENTITLED, DAY);
    assert.equal(current.find((row) => row.key === "group:0120")?.state, "active");
    assert.equal(current.find((row) => row.key === "scheme:ndis")?.stateLabel, "Ready");
    assert.equal(ndisScopeOptions(current).length, 1);

    const rows = computeNdisStatusRows(activeSetup([ndis({ effectiveTo: "2027-03-01" })]), ENTITLED, DAY);
    const group = rows.find((row) => row.key === "group:0120");
    assert.equal(group?.state, "hold");
    assert.equal(group?.stateLabel, "Registration expired");
    assert.match(group?.reason ?? "", /Ordinary Trade jobs keep working/);
    assert.equal(rows.find((row) => row.key === "scheme:ndis")?.tone, "danger");
    assert.deepEqual(ndisScopeOptions(rows), [], "no visit can be scoped to NDIS");
    assert.equal(rows.find((row) => row.key === "ordinary")?.state, "available");

    // A visit already scoped to 0120 is moved to pending review on its next check.
    const lapsed = recheckNdisVisitScope(
      {
        serviceScope: "ndis", groupCode: "0120", scopeVersion: 1, status: "scoped", reason: null,
        setBy: { uid: "owner-1", name: "Ava Owner", role: "owner" }, setAt: 1000, checkedAt: 1000, checkedOn: "scheduler",
      },
      rows,
      "reschedule",
      9000,
    );
    assert.equal(lapsed.changed, true);
    assert.equal(lapsed.scope.status, "pending_review");
  });

  it("reads only real group codes from the NDIS registered scope", () => {
    const parsed = parseCareSchemeSummaries([
      { scheme: "ndis", registrationStatus: "registered", registeredScope: ["0120", "120", "Household tasks", "0120", "0199", "0107"] },
      { scheme: "sah", registrationStatus: "registered", registeredScope: ["0120"] },
    ]);
    assert.deepEqual(parsed?.find((row) => row.scheme === "ndis")?.registeredScope, ["0107", "0120"]);
    assert.deepEqual(parsed?.find((row) => row.scheme === "sah")?.registeredScope, []);
    assert.deepEqual(parseCareSchemeSummaries([{ scheme: "ndis", registrationStatus: "registered" }])?.[0].registeredScope, []);
  });

  it("holds a group that is not on the registration; no recorded groups never holds", () => {
    const onCertificate = computeNdisStatusRows(activeSetup([ndis({ registeredScope: ["0107", "0120"] })]), ENTITLED, DAY);
    assert.equal(onCertificate.find((row) => row.key === "group:0120")?.state, "active");

    const rows = computeNdisStatusRows(activeSetup([ndis({ registeredScope: ["0107"] })]), ENTITLED, DAY);
    const group = rows.find((row) => row.key === "group:0120");
    assert.equal(group?.state, "hold");
    assert.equal(group?.stateLabel, "Not on registration");
    assert.match(group?.reason ?? "", /registered groups: 0107/);
    assert.match(group?.reason ?? "", /Ordinary Trade jobs keep working/);
    assert.deepEqual(ndisScopeOptions(rows), [], "no visit can be scoped to a group off the certificate");
    assert.equal(rows.find((row) => row.key === "ordinary")?.state, "available");

    assert.equal(computeNdisStatusRows(activeSetup([ndis({ registeredScope: [] })]), ENTITLED, DAY)
      .find((row) => row.key === "group:0120")?.state, "active", "groups not recorded yet never hold");
    assert.equal(computeNdisStatusRows(activeSetup([ndis({ registrationStatus: "applying", registeredScope: ["0107"] })]), ENTITLED, DAY)
      .find((row) => row.key === "group:0120")?.state, "active", "only a granted registration's groups are compared");
    assert.equal(computeNdisStatusRows(activeSetup(null), ENTITLED, DAY)
      .find((row) => row.key === "group:0120")?.state, "active", "an older CarePlus never holds");
  });

  it("only shows the registration row once CarePlus has reported schemes", () => {
    assert.equal(computeNdisStatusRows(activeSetup(null), ENTITLED, DAY).some((row) => row.key === "scheme:ndis"), false);
    const missing = computeNdisStatusRows(activeSetup([]), ENTITLED, DAY);
    assert.equal(missing.find((row) => row.key === "scheme:ndis")?.nextStep, "Record it in CarePlus");
    assert.equal(missing.find((row) => row.key === "group:0120")?.state, "active");
    const summary = summariseNdisServices(missing);
    assert.equal(summary.active.length, 1, "the registration row is not counted as a service");
  });
});
