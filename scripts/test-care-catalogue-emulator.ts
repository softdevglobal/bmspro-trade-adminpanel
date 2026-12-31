// Runs the catalogue store against the local Firestore emulator only:
// npm run test:care-catalogue-emulator
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { before, describe, it } from "node:test";

import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "Refusing to run without the Firestore emulator.");
const db = getFirestore(getApps()[0] ?? initializeApp({ projectId: "demo-bms-security-test" }));
(globalThis as { testDb?: unknown }).testDb = db;

type Server = typeof import("@/lib/care-funding/server");
let server: Server;
before(async () => {
  server = await import("@/lib/care-funding/server");
});

const ADMIN = { uid: "platform-admin-1", email: null };
const FINANCE = { financeReviewer: "Finance lead", scheduleReviewed: true, schemaReviewed: true };
const DECEMBER_WORKBOOK = "40bba04fa929034188168811cd52c5203e0bcf7d262a96c4c973b4c74a126fc5";
/** The 2026-27 workbook's columns BMS reads, plus one it keeps but does not read. */
const HEADERS = [
  "Source Sheet", "Source Row", "Support Item Number", "Support Item Name", "Registration Group Number",
  "Support Category Number (PACE)", "Unit", "Quote", "Start date", "End Date", "National", "Remote", "Very Remote",
  "Non-Face-to-Face Support Provision", "Provider Travel", "Short Notice Cancellations.", "NDIA Requested Reports", "Irregular SIL Supports",
];

function row(sheet: string, sourceRow: number, code: string, name: string, group: string, unit: string, price: string, start = "2026-07-01", end = "2027-06-30") {
  return [sheet, String(sourceRow), code, name, group, "1", unit, price ? "No" : "Yes", start, end, ...Array(3).fill(price), "N", "N", "N", "N", "NA"];
}

function file(rows: string[][]) {
  const text = [HEADERS, ...rows].map((cells) => cells.map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, "\"\"")}"` : cell)).join(",")).join("\n") + "\n";
  const bytes = Buffer.from(text, "utf8");
  return { fileBase64: bytes.toString("base64"), expectedSha256: createHash("sha256").update(bytes).digest("hex") };
}

const DEC_ROWS = [
  row("Current Support Items", 2, "01_020_0120_1_1", "House Cleaning", "0120", "H", "64.59"),
  row("Current Support Items", 3, "01_019_0120_1_1", "House or Yard Maintenance", "0120", "H", "63.42"),
  row("Current Support Items", 4, "01_021_0120_1_1", "Linen Service", "0120", "E", ""),
  row("Current Support Items", 5, "01_606_0114_1_1", "Registered Nurse Weekday", "0114", "H", "128.05"),
  row("Legacy Support Items", 2, "01_020_0120_1_1", "House Cleaning (old)", "0120", "H", "62.17", "2025-07-01", "2026-06-30"),
];
const JAN_ROWS = [
  row("Current Support Items", 2, "01_020_0120_1_1", "House Cleaning", "0120", "H", "66.10", "2027-01-01", "2027-06-30"),
  row("Current Support Items", 3, "01_019_0120_1_1", "House or Yard Maintenance", "0120", "H", "64.90", "2027-01-01", "2027-06-30"),
];

function importBody(rows: string[][], overrides: Record<string, unknown> = {}) {
  return {
    scheme: "ndis",
    label: "NDIS catalogue test",
    sourceUrl: "https://www.ndis.gov.au/providers/pricing-and-payments/pricing/what-support-catalogue",
    sourceFileName: "catalogue.csv",
    effectiveFrom: "2026-07-01",
    effectiveTo: null,
    expectedRowCount: rows.length,
    sourceWorkbookSha256: "a".repeat(64),
    ...file(rows),
    ...overrides,
  };
}

async function refused(promise: Promise<unknown>, status: number, pattern: RegExp) {
  await assert.rejects(promise, (error: unknown) => {
    const e = error as { status?: number; message?: string; issues?: string[] };
    assert.equal(e.status, status, `${e.message} ${(e.issues ?? []).join(" | ")}`);
    assert.match(`${e.message} ${(e.issues ?? []).join(" ")}`, pattern);
    return true;
  });
}

describe("care catalogue store on the Firestore emulator", () => {
  let dec = "";
  let jan = "";

  it("imports a draft with every row, and refuses the same file twice", async () => {
    const version = await server.importCatalogueVersion(ADMIN, importBody(DEC_ROWS, { label: "December catalogue", expectedSheetCounts: { "Current Support Items": 4, "Legacy Support Items": 1 } }));
    dec = version.id;
    assert.equal(version.status, "DRAFT");
    assert.equal(version.rowCount, 5);
    assert.equal((await db.collection("care_catalogue_versions").doc(dec).collection("rows").get()).size, 5);
    await refused(server.importCatalogueVersion(ADMIN, importBody(DEC_ROWS)), 409, /already imported/);
  });

  it("refuses checksum mismatches, a missing workbook SHA-256 and Support at Home imports before storing anything", async () => {
    const before = (await db.collection("care_catalogue_versions").get()).size;
    await refused(server.importCatalogueVersion(ADMIN, importBody(JAN_ROWS, { sourceWorkbookSha256: null })), 400, /original Excel workbook/);
    await refused(server.importCatalogueVersion(ADMIN, importBody(JAN_ROWS, { expectedSha256: "f".repeat(64) })), 400, /Checksum mismatch/);
    await refused(server.importCatalogueVersion(ADMIN, importBody(JAN_ROWS, { scheme: "sah" })), 409, /eKit/);
    assert.equal((await db.collection("care_catalogue_versions").get()).size, before);
  });

  it("pages rows in order and finds them by item number prefix", async () => {
    const first = await server.listCatalogueRows(dec, { limit: 3 });
    assert.equal(first.rows.length, 3);
    assert.ok(first.nextCursor);
    const second = await server.listCatalogueRows(dec, { limit: 3, cursor: first.nextCursor });
    assert.equal(second.rows.length, 2);
    assert.equal(second.nextCursor, null);
    const found = await server.listCatalogueRows(dec, { query: "01_020" });
    assert.deepEqual(found.rows.map((item) => item.sheet).sort(), ["Current Support Items", "Legacy Support Items"]);
  });

  it("holds lookups until published, then validates with readback and publishes the exact digest", async () => {
    assert.equal((await server.resolveCatalogueServiceDate({ scheme: "ndis", serviceDate: "2026-12-31" }) as { code: string }).code, "PRICE_CATALOGUE_UNPUBLISHED");
    const validated = await server.validateCatalogueVersion(ADMIN, dec);
    assert.equal(validated.status, "VALIDATED");
    await refused(server.publishCatalogueVersion(ADMIN, dec, { digest: "0".repeat(64), note: "Finance reviewed schedule", ...FINANCE }), 409, /different rows/);
    await refused(server.publishCatalogueVersion(ADMIN, dec, { digest: validated.digest, note: "Finance reviewed schedule", ...FINANCE, schemaReviewed: false }), 409, /schema compatibility/);
    await refused(server.publishCatalogueVersion(ADMIN, dec, { digest: validated.digest, note: "Finance reviewed schedule", ...FINANCE, financeReviewer: "" }), 409, /Name the finance reviewer/);
    const live = await server.publishCatalogueVersion(ADMIN, dec, { digest: validated.digest, note: "Finance reviewed schedule", ...FINANCE });
    assert.equal(live.status, "PUBLISHED");
    assert.equal(live.history.map((entry) => entry.action).join(","), "imported,validated,published");
    assert.deepEqual(
      [live.approval?.financeReviewer, live.approval?.scheduleReviewed, live.approval?.schemaReviewed],
      ["Finance lead", true, true],
      "the finance sign-off is stored with the approval",
    );
    await refused(server.publishCatalogueVersion(ADMIN, dec, { digest: validated.digest, note: "Finance reviewed schedule", ...FINANCE }), 409, /Validate the version/);
  });

  it("uses the published row for 31 December and holds 1 January until the new schedule is published", async () => {
    const dec31 = await server.resolveCatalogueServiceDate({ scheme: "ndis", serviceDate: "2026-12-31", code: "01_020_0120_1_1" });
    assert.ok(dec31.ok && dec31.row);
    assert.equal(dec31.ok && dec31.row?.prices.NATIONAL, 6459);
    const linen = await server.resolveCatalogueServiceDate({ scheme: "ndis", serviceDate: "2026-12-31", code: "01_021_0120_1_1" });
    assert.equal(linen.ok && linen.row?.prices.NATIONAL, null);
    const jan1 = await server.resolveCatalogueServiceDate({ scheme: "ndis", serviceDate: "2027-01-01", code: "01_020_0120_1_1" });
    assert.equal(!jan1.ok && jan1.code, "PRICE_CATALOGUE_STALE");
    const group = await server.resolveCatalogueServiceDate({ scheme: "ndis", serviceDate: "2026-12-31", code: "0120" });
    assert.equal(!group.ok && group.code, "PRICE_CATALOGUE_MISMATCH");
  });

  it("prices a service through the admin price check on the published catalogue, and holds what it must (R01 page 9)", async () => {
    const check = {
      serviceDate: "2026-12-31", itemCode: "01_020_0120_1_1", approvedGroup: "0120", funding: "plan_managed", region: "NATIONAL",
      claimType: "STANDARD", agreedRate: "$60.00", agreementRef: "SA-TEST-1", minutes: 90, registration: "registered_for_group",
    };
    const priced = await server.priceCatalogueService(check);
    assert.equal(priced.ok && priced.amountCents, 9000);
    assert.equal(priced.ok && priced.capCents, 6459);
    assert.equal(priced.ok && priced.version.id, dec);
    const capped = await server.priceCatalogueService({ ...check, agreedRate: "70" });
    assert.equal(!capped.ok && capped.code, "RATE_OR_UNIT_INVALID");
    const january = await server.priceCatalogueService({ ...check, serviceDate: "2027-01-01" });
    assert.equal(!january.ok && january.code, "PRICE_CATALOGUE_STALE");
    const ndia = await server.priceCatalogueService({ ...check, funding: "ndia_managed", registration: "unknown" });
    assert.equal(!ndia.ok && ndia.code, "SCOPE_NOT_AUTHORISED");
    const linen = await server.priceCatalogueService({ ...check, itemCode: "01_021_0120_1_1", minutes: null, quantity: "1" });
    assert.match(!linen.ok ? linen.message : "", /approved quote/);
    await refused(server.priceCatalogueService({ ...check, funding: "private" }), 400, /price check details/);
  });

  it("holds specialised claim types in the price check until the flag, the agreement and reviewed schedule rules allow them (R01 page 10)", async () => {
    const check = {
      serviceDate: "2026-12-31", itemCode: "01_020_0120_1_1", approvedGroup: "0120", funding: "plan_managed", region: "NATIONAL",
      claimType: "STANDARD", agreedRate: "60", agreementRef: "SA-TEST-1", minutes: 60, registration: "registered_for_group",
    };
    const standard = await server.priceCatalogueService(check);
    assert.equal(standard.ok && standard.evidence, "not_given", "a price check is never a claim");
    const travel = await server.priceCatalogueService({ ...check, claimType: "PROVIDER_TRAVEL", agreementAllowsClaimType: true });
    assert.equal(!travel.ok && travel.code, "CLAIM_REASON_NOT_ALLOWED");
    assert.match(!travel.ok ? travel.message : "", /catalogue flag is N/);
    const legacy = await server.priceCatalogueService({ ...check, claimType: "LEGACY_OTHER" });
    assert.match(!legacy.ok ? legacy.message : "", /never falls back/);
    await refused(server.priceCatalogueService({ ...check, agreementAllowsClaimType: "yes" }), 400, /price check details/);

    const reference = server.catalogueReference();
    assert.equal(reference.claimTypeChecks.length, 8);
    assert.deepEqual(reference.claimRuleSets, [], "no schedule rules are reviewed yet");
    assert.equal(reference.claimExceptionRoute, "Authorised finance operator");
    assert.equal(reference.claimTypeChecks.find((item) => item.value === "PROVIDER_TRAVEL")?.flag, "Provider travel");
  });

  it("publishes the January schedule only after December gets its end date", async () => {
    const draft = await server.importCatalogueVersion(ADMIN, importBody(JAN_ROWS, { label: "January catalogue", effectiveFrom: "2027-01-01" }));
    jan = draft.id;
    const validated = await server.validateCatalogueVersion(ADMIN, jan);
    await refused(server.publishCatalogueVersion(ADMIN, jan, { digest: validated.digest, note: "Finance reviewed January", ...FINANCE }), 409, /overlap the published version "December catalogue"/);
    await server.closeCatalogueVersion(ADMIN, dec, { effectiveTo: "2026-12-31", reason: "January schedule published" });
    await refused(server.closeCatalogueVersion(ADMIN, dec, { effectiveTo: "2027-01-31", reason: "second change" }), 409, /already has an end date/);
    await server.publishCatalogueVersion(ADMIN, jan, { digest: validated.digest, note: "Finance reviewed January", ...FINANCE });
    const dec31 = await server.resolveCatalogueServiceDate({ scheme: "ndis", serviceDate: "2026-12-31", code: "01_020_0120_1_1" });
    const jan1 = await server.resolveCatalogueServiceDate({ scheme: "ndis", serviceDate: "2027-01-01", code: "01_020_0120_1_1" });
    assert.equal(dec31.ok && dec31.version.id, dec);
    assert.equal(jan1.ok && jan1.version.id, jan);
    assert.equal(jan1.ok && jan1.row?.prices.NATIONAL, 6610);
  });

  it("keeps published history: no discard, retire with a reason", async () => {
    await refused(server.discardCatalogueVersion(ADMIN, dec), 409, /kept for history/);
    const retired = await server.retireCatalogueVersion(ADMIN, dec, "Replaced by the January schedule");
    assert.equal(retired.status, "RETIRED");
    assert.equal((await server.resolveCatalogueServiceDate({ scheme: "ndis", serviceDate: "2026-12-31" }) as { code: string }).code, "PRICE_CATALOGUE_UNPUBLISHED");
  });

  it("blocks validation for row problems and for stored rows changed after import; discard removes rows", async () => {
    const bad = await server.importCatalogueVersion(ADMIN, importBody([
      row("Current Support Items", 2, "01_020_0120_1_1", "Lost zero", "120", "H", "64.59", "2027-07-01", "2028-06-30"),
    ], { label: "Bad file", effectiveFrom: "2027-07-01" }));
    assert.equal(bad.errorRowCount, 1);
    await refused(server.validateCatalogueVersion(ADMIN, bad.id), 409, /rows have problems/);

    const clean = await server.importCatalogueVersion(ADMIN, importBody([
      row("Current Support Items", 2, "01_019_0120_1_1", "House or Yard Maintenance", "0120", "H", "63.42", "2027-07-01", "2028-06-30"),
    ], { label: "Tampered file", effectiveFrom: "2027-07-01" }));
    const rowRef = db.collection("care_catalogue_versions").doc(clean.id).collection("rows").doc("current-support-items-2");
    await rowRef.update({ "prices.NATIONAL": 99999 });
    await refused(server.validateCatalogueVersion(ADMIN, clean.id), 409, /Readback failed.*do not match/);

    await server.discardCatalogueVersion(ADMIN, clean.id);
    assert.equal((await db.collection("care_catalogue_versions").doc(clean.id).get()).exists, false);
    assert.equal((await db.collection("care_catalogue_versions").doc(clean.id).collection("rows").get()).size, 0);
  });

  it("imports and reads back a full-size file: 998 current + 19 legacy rows (CQA05 counts)", async () => {
    const rows = [
      ...Array.from({ length: 998 }, (_, index) =>
        row("Current Support Items", index + 2, `01_${String(index + 1).padStart(3, "0")}_0120_1_1`, `Synthetic item ${index + 1}`, "0120", "H", "64.59", "2028-07-01", "2029-06-30")),
      ...Array.from({ length: 19 }, (_, index) =>
        row("Legacy Support Items", index + 2, `01_${String(index + 1).padStart(3, "0")}_0120_1_1`, `Synthetic legacy ${index + 1}`, "0120", "H", "60.00", "2027-07-01", "2028-06-30")),
    ];
    const version = await server.importCatalogueVersion(ADMIN, importBody(rows, {
      label: "Full-size synthetic", effectiveFrom: "2028-07-01", expectedRowCount: 1017,
      expectedSheetCounts: { "Current Support Items": 998, "Legacy Support Items": 19 },
    }));
    assert.equal(version.rowCount, 1017);
    assert.equal(version.errorRowCount, 0);
    assert.equal((await db.collection("care_catalogue_versions").doc(version.id).collection("rows").get()).size, 1017);
    assert.equal((await server.validateCatalogueVersion(ADMIN, version.id)).status, "VALIDATED");
    await server.discardCatalogueVersion(ADMIN, version.id);
    assert.equal((await db.collection("care_catalogue_versions").doc(version.id).collection("rows").get()).size, 0);
  });

  it("imports a file shaped like the 9 December 2026 source, records the checks, and keeps them through validation (R01 page 8)", async () => {
    const start = "2029-07-01";
    const end = "2030-06-30";
    const current = [
      row("Current Support Items", 2, "01_004_0107_1_1", "Assistance With Personal Domestic Activities", "0107", "H", "65.73", start, end),
      row("Current Support Items", 3, "01_019_0120_1_1", "House or Yard Maintenance", "0120", "H", "63.42", start, end),
      row("Current Support Items", 4, "01_020_0120_1_1", "House Cleaning And Other Household Activities", "0120", "H", "64.59", start, end),
      row("Current Support Items", 5, "01_021_0120_1_1", "Linen Service", "0120", "E", "", start, end),
      row("Current Support Items", 6, "01_606_0114_1_1", "Nursing Care - Registered Nurse - Weekday Daytime", "0114", "H", "128.05", start, end),
      row("Current Support Items", 7, "04_049_0104_1_1", "Establishment Fee For Personal Care/Participation", "0104", "E", "735.80", start, end),
      row("Current Support Items", 8, "Bereavement", "Bereavement", "", "", "", start, end),
      ...Array.from({ length: 991 }, (_, index) =>
        row("Current Support Items", 9 + index, `07_${String(index + 1).padStart(3, "0")}_0106_1_1`, `Synthetic ${index + 1}`, "0106", "H", "100.14", start, end)),
    ];
    const legacy = Array.from({ length: 19 }, (_, index) =>
      row("Legacy Support Items", 2 + index, `07_${String(index + 1).padStart(3, "0")}_0106_1_1`, `Synthetic legacy ${index + 1}`, "0106", "H", "98.00", "2028-07-01", "2029-06-30"));
    const version = await server.importCatalogueVersion(ADMIN, importBody([...current, ...legacy], {
      label: "December-shaped synthetic", effectiveFrom: start, expectedRowCount: 1017, sourceWorkbookSha256: DECEMBER_WORKBOOK,
    }));
    assert.equal(version.rowCount, 1017);
    assert.equal(version.sourceCheck?.sourceId, "ndis-support-catalogue-2026-12-09");
    assert.deepEqual(version.unusedHeaders, ["Support Category Number (PACE)"]);
    const stored = (await server.listCatalogueVersions()).find((item) => item.id === version.id)!;
    assert.equal(stored.sourceCheck?.checks.length, 4);
    assert.equal((await server.validateCatalogueVersion(ADMIN, version.id)).status, "VALIDATED");
    await server.discardCatalogueVersion(ADMIN, version.id);

    // The same rows without Bereavement are refused for that workbook, and nothing is stored.
    const before = (await db.collection("care_catalogue_versions").get()).size;
    const swapped = current.map((cells) => (cells[2] === "Bereavement" ? row("Current Support Items", 8, "07_999_0106_1_1", "Swapped", "0106", "H", "1.00", start, end) : cells));
    await refused(server.importCatalogueVersion(ADMIN, importBody([...swapped, ...legacy], {
      label: "December-shaped, no Bereavement", effectiveFrom: start, expectedRowCount: 1017, sourceWorkbookSha256: DECEMBER_WORKBOOK,
    })), 400, /literal codes are none/);
    assert.equal((await db.collection("care_catalogue_versions").get()).size, before);
  });

  it("writes a platform audit entry for each change", async () => {
    const snap = await db.collection("audit_logs").where("category", "==", "integration").get();
    const actions = snap.docs.map((doc) => doc.data().action as string).filter((action) => action.startsWith("care_catalogue."));
    for (const action of ["imported", "validated", "published", "closed", "retired", "discarded"]) {
      assert.ok(actions.includes(`care_catalogue.${action}`), action);
    }
    assert.ok(snap.docs.every((doc) => doc.data().businessId === null || !String(doc.data().action).startsWith("care_catalogue.")));
  });
});
