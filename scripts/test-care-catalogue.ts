import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import JSZip from "jszip";

import {
  NDIS_CATALOGUE_SCHEMA_VERSION,
  catalogueGroupCounts,
  importNdisCatalogueCsv,
  parseCatalogueDate,
  parseCents,
  parseCsv,
  parseFlag,
  parseYesNo,
  verifyCatalogueReadback,
  type CatalogueImport,
  type CatalogueRow,
} from "@/lib/care-funding/catalogue-import";
import {
  closeBlocker,
  discardBlocker,
  groupCoverageNote,
  groupItemCount,
  ndisItemCoverage,
  publishBlocker,
  resolveCatalogueRow,
  resolveCatalogueVersion,
  retireBlocker,
  serviceLocalDate,
  validateBlocker,
  type CatalogueApproval,
  type CatalogueVersion,
} from "@/lib/care-funding/catalogue-versions";
import { catalogueWorkbookToCsv } from "@/lib/care-funding/catalogue-workbook";
import {
  ndisRegistrationOnDate,
  parseRateCents,
  priceNdisService,
  validateNdisClaimLines,
  type NdisClaimLine,
  type NdisClaimLineInput,
  type NdisClaimLineResult,
  type NdisPricingInput,
  type NdisPricingResult,
} from "@/lib/care-funding/pricing";
import {
  CLAIM_RULE_SETS,
  CLAIM_TYPE_CHECKS,
  claimRuleSetIssue,
  parseClaimInstant,
  type ClaimRuleSet,
  type NdisClaimEvidence,
} from "@/lib/care-funding/claim-rules";
import type { CareSchemeSummary } from "@/lib/ndis/care-schemes";
import { NDIS_CATALOGUE_2026_12_09, knownCatalogueSource } from "@/lib/care-funding/known-sources";
import { catalogueExportBlockers, externalClaimType, type ClaimTemplate } from "@/lib/care-funding/claim-templates";
import {
  INTERNAL_CLAIM_TYPES,
  INTERNAL_SERVICES,
  codeNamespaceIssue,
  externalCodeIssue,
  ndisItemGroup,
} from "@/lib/care-funding/code-types";
import { getNdisGroup } from "@/lib/ndis/catalogue";

// ---------------------------------------------------------------------------
// Fixtures: synthetic rows shaped like the official 2026-27 workbook (the
// columns of the v1.2 printout, with Source Sheet and Source Row in front).
// Prices are the R01 page 8 examples; Remote and Very Remote are made up.
// Not the real file.
// ---------------------------------------------------------------------------

const HEADERS = [
  "Source Sheet", "Source Row", "Support Item Number", "Support Item Name", "Registration Group Number",
  "Registration Group Name", "Support Category Number", "Support Category Number (PACE)", "Support Category Name",
  "Support Category Name (PACE)", "Unit", "Quote", "Start date", "End Date", "National", "Remote", "Very Remote",
  "Non-Face-to-Face Support Provision", "Provider Travel", "Short Notice Cancellations.", "NDIA Requested Reports",
  "Irregular SIL Supports", "Type",
];

/** The workbook's columns BMS does not read (kept in every row). */
const PACE_HEADERS = ["Support Category Number (PACE)", "Support Category Name (PACE)"];

type Fixture = {
  sheet?: string; row: number; code: string; name: string; group: string; unit: string; quote?: string;
  start?: string; end?: string; price?: string; remote?: string; veryRemote?: string; flags?: string[]; type?: string;
};

function line(f: Fixture): string[] {
  const price = f.price ?? "";
  const flags = f.flags ?? ["N", "N", "N", "N", "N"];
  return [
    f.sheet ?? "Current Support Items", String(f.row), f.code, f.name, f.group, "Group name", "1", "1",
    "Assistance with Daily Life", "Assistance with Daily Life",
    f.unit, f.quote ?? "No", f.start ?? "2026-07-01", f.end ?? "2027-06-30",
    price, f.remote ?? price, f.veryRemote ?? price,
    ...flags, f.type ?? "Price Limited Supports",
  ];
}

const BASE: Fixture[] = [
  { row: 2, code: "01_004_0107_1_1", name: "Assistance With Personal Domestic Activities", group: "0107", unit: "H", price: "65.73", remote: "92.02", veryRemote: "98.60", flags: ["Y", "Y", "Y", "N", "NA"] },
  { row: 3, code: "01_019_0120_1_1", name: "House or Yard Maintenance", group: "0120", unit: "H", price: "$63.42" },
  { row: 4, code: "01_020_0120_1_1", name: "House Cleaning And Other Household Activities", group: "0120", unit: "H", price: "64.59" },
  { row: 5, code: "01_021_0120_1_1", name: "Linen Service", group: "0120", unit: "E", quote: "Yes", price: "", flags: ["NA", "NA", "NA", "NA", "NA"], type: "Quotable Supports" },
  { row: 6, code: "01_606_0114_1_1", name: "Nursing Care - Registered Nurse - Weekday Daytime", group: "0114", unit: "H", price: "128.05" },
  { row: 7, code: "04_049_0104_1_1", name: "Establishment Fee For Personal Care/Participation", group: "0104", unit: "E", price: "735.80" },
  { row: 8, code: "Bereavement", name: "Bereavement", group: "", unit: "", quote: "Yes", price: "" },
  { sheet: "Legacy Support Items", row: 2, code: "01_020_0120_1_1", name: "House Cleaning (old period)", group: "0120", unit: "H", price: "62.17", start: "2025-07-01", end: "2026-06-30" },
];

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, "\"\"")}"` : value;
}

function csv(rows: string[][], headers = HEADERS): Uint8Array {
  const text = [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
  return new TextEncoder().encode(text);
}

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function importOk(fixtures: Fixture[] = BASE, extra: Partial<{ expectedRowCount: number; expectedSheetCounts: Record<string, number>; sourceWorkbookSha256: string }> = {}): CatalogueImport {
  const bytes = csv(fixtures.map(line));
  const result = importNdisCatalogueCsv(bytes, {
    expectedSha256: sha(bytes),
    expectedRowCount: extra.expectedRowCount ?? fixtures.length,
    expectedSheetCounts: extra.expectedSheetCounts ?? null,
    sourceWorkbookSha256: extra.sourceWorkbookSha256 ?? null,
  });
  assert.equal(result.ok, true, result.ok ? "" : result.issues.join(" | "));
  return result as CatalogueImport;
}

function versionFrom(result: CatalogueImport, overrides: Partial<CatalogueVersion> = {}): CatalogueVersion {
  const effectiveFrom = overrides.effectiveFrom ?? "2026-07-01";
  return {
    groupCounts: catalogueGroupCounts(result.rows, effectiveFrom),
    id: `ndis-${result.sha256.slice(0, 16)}`,
    scheme: "ndis",
    label: "NDIS support catalogue (test)",
    sourceUrl: "https://www.ndis.gov.au/providers/pricing-and-payments/pricing/what-support-catalogue",
    sourceFileName: "catalogue.csv",
    sourceSha256: result.sha256,
    sourceWorkbookSha256: null,
    sourceCheck: result.sourceCheck,
    unusedHeaders: result.unusedHeaders,
    schemaVersion: NDIS_CATALOGUE_SCHEMA_VERSION,
    importedAt: 1,
    importedBy: "admin-1",
    importedByEmail: null,
    effectiveFrom: "2026-07-01",
    effectiveTo: null,
    status: "DRAFT",
    rowCount: result.rows.length,
    sheetCounts: result.sheetCounts,
    headers: result.headers,
    digest: result.digest,
    errorRowCount: result.errorRowCount,
    quarantinedCount: result.quarantinedCount,
    warningCount: result.warningCount,
    blankLines: result.blankLines,
    expectedRowCount: result.rows.length,
    expectedSheetCounts: null,
    note: "",
    validation: null,
    approval: null,
    closed: null,
    retired: null,
    history: [],
    ...overrides,
  };
}

/** A complete finance approval for these rows (R01 page 8). */
function approve(digest: string, note = "Finance reviewed schedule", extra: Partial<CatalogueApproval> = {}): CatalogueApproval {
  return { digest, note, financeReviewer: "Finance lead", scheduleReviewed: true, schemaReviewed: true, ...extra };
}

function published(result: CatalogueImport, overrides: Partial<CatalogueVersion> = {}): CatalogueVersion {
  const stamp = { at: 2, by: "admin-1", email: null };
  return versionFrom(result, {
    status: "PUBLISHED",
    validation: { ...stamp, digest: result.digest, rowCount: result.rows.length },
    approval: { ...stamp, ...approve(result.digest) },
    ...overrides,
  });
}

// ---------------------------------------------------------------------------

describe("code types stay apart", () => {
  it("never accepts a registration group as an item code or the other way round", () => {
    assert.match(codeNamespaceIssue("ndis_group", "01_020_0120_1_1") ?? "", /NDIS support item/);
    assert.match(codeNamespaceIssue("ndis_support_item", "0120") ?? "", /NDIS registration group/);
    assert.equal(codeNamespaceIssue("ndis_group", "0120"), null);
    assert.equal(codeNamespaceIssue("ndis_support_item", "01_020_0120_1_1"), null);
    assert.equal(ndisItemGroup("01_020_0120_1_1"), "0120");
  });

  it("keeps codes as exact text with leading zeros", () => {
    assert.ok(codeNamespaceIssue("ndis_group", "120"));
    assert.ok(codeNamespaceIssue("ndis_group", " 0120"));
    assert.ok(codeNamespaceIssue("ndis_group", 120 as unknown as string));
    assert.match(codeNamespaceIssue("ndis_group", "0199") ?? "", /not in the Commission/);
  });

  it("accepts the literal Bereavement row code and award IDs only in their own namespace", () => {
    assert.equal(codeNamespaceIssue("ndis_support_item", "Bereavement"), null);
    assert.equal(codeNamespaceIssue("award", "MA000100"), null);
    assert.match(codeNamespaceIssue("award", "CARE_DOMESTIC") ?? "", /Internal service code/);
    assert.match(codeNamespaceIssue("ndis_support_item", "MA000034") ?? "", /Award/);
  });

  it("never exports internal service codes, claim types, groups or awards", () => {
    assert.ok(externalCodeIssue("internal_service", "CARE_DOMESTIC"));
    assert.ok(externalCodeIssue("claim_type", "STANDARD"));
    assert.ok(externalCodeIssue("ndis_group", "0120"));
    assert.ok(externalCodeIssue("award", "MA000100"));
    assert.ok(externalCodeIssue("ndis_support_item", "CARE_DOMESTIC"));
    assert.equal(externalCodeIssue("ndis_support_item", "01_020_0120_1_1"), null);
  });

  it("refuses NDIS and internal codes as Support at Home codes but invents no SAH shape", () => {
    assert.ok(codeNamespaceIssue("sah_code", "01_020_0120_1_1"));
    assert.ok(codeNamespaceIssue("sah_code", "CARE_DOMESTIC"));
    assert.ok(codeNamespaceIssue("sah_code", "STANDARD"));
    assert.equal(codeNamespaceIssue("sah_code", "0120"), null);
  });

  it("maps every internal service to real Commission groups only", () => {
    for (const service of INTERNAL_SERVICES) {
      assert.ok(service.ndisGroups.length > 0, service.code);
      for (const group of service.ndisGroups) assert.ok(getNdisGroup(group), `${service.code} → ${group}`);
    }
  });
});

describe("CSV and value parsing", () => {
  it("reads quotes, commas, line breaks, CRLF and a byte order mark exactly", () => {
    assert.deepEqual(parseCsv("\uFEFFa,\"b,c\",\"d\"\"e\"\r\n\"line\nbreak\",,x\n"), [["a", "b,c", "d\"e"], ["line\nbreak", "", "x"]]);
    assert.deepEqual(parseCsv("0120, 0107 \n"), [["0120", " 0107 "]]);
    assert.throws(() => parseCsv("a,\"open\n"), /never closed/);
    assert.throws(() => parseCsv("\"a\"b,c\n"), /closing quote/);
  });

  it("keeps blank, zero and $1 apart and never rounds", () => {
    assert.deepEqual(parseCents(""), { ok: true, cents: null });
    assert.deepEqual(parseCents("0"), { ok: true, cents: 0 });
    assert.deepEqual(parseCents("$1"), { ok: true, cents: 100 });
    assert.deepEqual(parseCents("64.59"), { ok: true, cents: 6459 });
    assert.deepEqual(parseCents("$1,234.5"), { ok: true, cents: 123450 });
    for (const bad of ["64.599", "-1", "abc", "1,23", "$"]) assert.equal(parseCents(bad).ok, false, bad);
  });

  it("accepts only explicit date formats, day first", () => {
    assert.deepEqual(parseCatalogueDate("2026-07-01"), { ok: true, date: "2026-07-01" });
    assert.deepEqual(parseCatalogueDate("2026-07-01 00:00:00"), { ok: true, date: "2026-07-01" });
    assert.deepEqual(parseCatalogueDate("20260701"), { ok: true, date: "2026-07-01" });
    assert.deepEqual(parseCatalogueDate("7/01/2026"), { ok: true, date: "2026-01-07" });
    assert.equal(parseCatalogueDate("31/02/2026").ok, false);
    assert.equal(parseCatalogueDate("2026/07/01").ok, false);
    assert.equal(parseCatalogueDate("2026-07-01 09:30:00").ok, false);
  });
});

describe("NDIS catalogue import", () => {
  it("imports every row with source provenance, exact cells and no fabricated prices", () => {
    const result = importOk(BASE, { expectedSheetCounts: { "Current Support Items": 7, "Legacy Support Items": 1 } });
    assert.equal(result.rows.length, 8);
    assert.equal(result.errorRowCount, 0);
    assert.equal(result.quarantinedCount, 0);
    assert.deepEqual(result.sheetCounts, { "Current Support Items": 7, "Legacy Support Items": 1 });
    const cleaning = result.rows.find((row) => row.code === "01_020_0120_1_1" && row.sheet === "Current Support Items")!;
    assert.equal(cleaning.group, "0120");
    assert.deepEqual(cleaning.prices, { NATIONAL: 6459, REMOTE: 6459, VERY_REMOTE: 6459 });
    assert.equal(cleaning.unit, "H");
    assert.equal(cleaning.id, "current-support-items-4");
    assert.deepEqual(cleaning.cells, line(BASE[2]));
    const linen = result.rows.find((row) => row.code === "01_021_0120_1_1")!;
    assert.equal(linen.quote, true);
    assert.ok(Object.values(linen.prices).every((price) => price === null), "blank price stays null, never zero");
    const personal = result.rows.find((row) => row.code === "01_004_0107_1_1")!;
    assert.deepEqual(personal.prices, { NATIONAL: 6573, REMOTE: 9202, VERY_REMOTE: 9860 });
    assert.deepEqual(personal.flags, { nonFaceToFace: "Y", providerTravel: "Y", shortNoticeCancel: "Y", ndiaRequestedReport: "N", irregularSil: "NA" });
    assert.equal(linen.flags.providerTravel, "NA", "NA stays NA, never read as N");
    const bereavement = result.rows.find((row) => row.code === "Bereavement")!;
    assert.deepEqual(bereavement.issues, []);
    assert.equal(bereavement.group, null);
    assert.equal(importOk().digest, result.digest, "same file, same digest");
  });

  it("rejects a checksum mismatch before anything is read", () => {
    const bytes = csv(BASE.map(line));
    const result = importNdisCatalogueCsv(bytes, { expectedSha256: "0".repeat(64), expectedRowCount: 8 });
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.issues[0], /Checksum mismatch/);
  });

  it("rejects a file whose row or sheet counts differ from the official counts", () => {
    const bytes = csv(BASE.map(line));
    const rows = importNdisCatalogueCsv(bytes, { expectedSha256: sha(bytes), expectedRowCount: 1017 });
    assert.match(rows.ok ? "" : rows.issues.join(" "), /8 rows, 1017 were expected/);
    const sheets = importNdisCatalogueCsv(bytes, {
      expectedSha256: sha(bytes), expectedRowCount: 8, expectedSheetCounts: { "Current Support Items": 998, "Legacy Support Items": 19 },
    });
    assert.match(sheets.ok ? "" : sheets.issues.join(" "), /Current Support Items.*998/);
  });

  it("rejects missing columns by name and non-UTF-8 files", () => {
    const headers = HEADERS.filter((header) => header !== "Provider Travel");
    const bytes = csv(BASE.map((fixture) => line(fixture).filter((_, index) => HEADERS[index] !== "Provider Travel")), headers);
    const result = importNdisCatalogueCsv(bytes, { expectedSha256: sha(bytes), expectedRowCount: 8 });
    assert.match(result.ok ? "" : result.issues.join(" "), /Missing columns: provider travel/);
    const latin = new Uint8Array([...csv([]).slice(0, 20), 0xe9, 0x0a]);
    const bad = importNdisCatalogueCsv(latin, { expectedSha256: sha(latin), expectedRowCount: 1 });
    assert.match(bad.ok ? "" : bad.issues.join(" "), /not UTF-8/);
  });

  it("flags lost leading zeros, bad units, rounded prices and unknown flags on the row", () => {
    const result = importOk([
      { row: 2, code: "01_020_0120_1_1", name: "Lost zero", group: "120", unit: "H", price: "64.59" },
      { row: 3, code: "01_019_0120_1_1", name: "Bad unit", group: "0120", unit: "HR", price: "63.42" },
      { row: 4, code: "01_606_0114_1_1", name: "Three decimals", group: "0114", unit: "H", price: "128.055" },
      { row: 5, code: "01_004_0107_1_1", name: "Wrong group", group: "0120", unit: "H", price: "65.73" },
      { row: 6, code: "04_049_0104_1_1", name: "Bad flag", group: "0104", unit: "E", price: "735.80", flags: ["Maybe", "N", "N", "N", "N"] },
      { row: 7, code: "0120", name: "Group as item", group: "0120", unit: "H", price: "1" },
    ]);
    const issues = (name: string) => result.rows.find((row) => row.name === name)!.issues.join(" ");
    assert.match(issues("Lost zero"), /lost its leading zero/);
    assert.match(issues("Bad unit"), /Unit "HR"/);
    assert.match(issues("Three decimals"), /not a price/);
    assert.match(issues("Wrong group"), /does not match the item number/);
    assert.match(issues("Bad flag"), /Non-face-to-face/);
    assert.match(issues("Group as item"), /registration group/i);
    assert.equal(result.errorRowCount, 6);
    assert.match(validateBlocker(versionFrom(result)) ?? "", /6 rows have problems/);
  });

  it("quarantines rows for the same item with overlapping dates, keeps distinct periods", () => {
    const result = importOk([
      ...BASE,
      { sheet: "Legacy Support Items", row: 3, code: "01_019_0120_1_1", name: "Overlapping copy", group: "0120", unit: "H", price: "60.00", start: "2026-01-01", end: "2026-12-31" },
    ]);
    const quarantined = result.rows.filter((row) => row.quarantined).map((row) => `${row.sheet}:${row.sourceRow}`);
    assert.deepEqual(quarantined.sort(), ["Current Support Items:3", "Legacy Support Items:3"]);
    assert.equal(result.rows.find((row) => row.sheet === "Legacy Support Items" && row.sourceRow === 2)!.quarantined, false);
    assert.match(validateBlocker(versionFrom(result, { errorRowCount: 0 })) ?? "", /quarantined/);
  });
});

describe("readback", () => {
  it("passes for the stored rows and fails when any row, cell or count changes", () => {
    const result = importOk();
    const version = versionFrom(result);
    const copy = () => result.rows.map((row) => structuredClone(row));
    assert.deepEqual(verifyCatalogueReadback(version, copy()), { ok: true });

    const changedPrice = copy();
    changedPrice[2].prices.NATIONAL = 7000;
    assert.match((verifyCatalogueReadback(version, changedPrice) as { issues: string[] }).issues.join(" "), /do not match their source cells/);

    const changedCell = copy();
    changedCell[2].cells[HEADERS.indexOf("National")] = "70.00";
    assert.match((verifyCatalogueReadback(version, changedCell) as { issues: string[] }).issues.join(" "), /digest changed/);

    const missing = copy().slice(1);
    assert.match((verifyCatalogueReadback(version, missing) as { issues: string[] }).issues.join(" "), /found 7 rows; 8 were imported/);
  });
});

describe("version states", () => {
  const result = importOk();

  it("moves DRAFT → VALIDATED → PUBLISHED only with the exact approved digest and a finance note", () => {
    assert.equal(validateBlocker(versionFrom(result)), null);
    const validated = versionFrom(result, { status: "VALIDATED", validation: { at: 2, by: "a", email: null, digest: result.digest, rowCount: 8 } });
    assert.match(publishBlocker(versionFrom(result), [], approve(result.digest, "Finance reviewed")) ?? "", /Validate/);
    assert.match(publishBlocker(validated, [], approve("x".repeat(64), "Finance reviewed")) ?? "", /different rows/);
    assert.match(publishBlocker(validated, [], approve(result.digest, "ok")) ?? "", /finance review note/);
    assert.equal(publishBlocker(validated, [], approve(result.digest, "Finance reviewed schedule")), null);
    assert.match(publishBlocker({ ...validated, digest: "changed" }, [], approve("changed", "Finance reviewed schedule")) ?? "", /changed since validation/);
  });

  it("publishes only with a named finance reviewer who confirms the schedule and the schema (R01 page 8)", () => {
    const validated = versionFrom(result, { status: "VALIDATED", validation: { at: 2, by: "a", email: null, digest: result.digest, rowCount: 8 } });
    assert.match(publishBlocker(validated, [], approve(result.digest, undefined, { financeReviewer: " " })) ?? "", /Name the finance reviewer/);
    assert.match(publishBlocker(validated, [], approve(result.digest, undefined, { scheduleReviewed: false })) ?? "", /schedule .* schema compatibility/);
    assert.match(publishBlocker(validated, [], approve(result.digest, undefined, { schemaReviewed: false })) ?? "", /schedule .* schema compatibility/);
    assert.equal(publishBlocker(validated, [], approve(result.digest)), null);
  });

  it("refuses to publish over another published version's dates", () => {
    const old = published(result, { id: "ndis-old", label: "Old", effectiveFrom: "2026-07-01", effectiveTo: null });
    const validated = versionFrom(result, {
      effectiveFrom: "2027-01-01", status: "VALIDATED", validation: { at: 2, by: "a", email: null, digest: result.digest, rowCount: 8 },
    });
    assert.match(publishBlocker(validated, [old], approve(result.digest, "Finance reviewed schedule")) ?? "", /overlap the published version "Old"/);
    const closedOld = { ...old, effectiveTo: "2026-12-31" };
    assert.equal(publishBlocker(validated, [closedOld], approve(result.digest, "Finance reviewed schedule")), null);
  });

  it("sets a published end date once, retires with a reason and never discards history", () => {
    const live = published(result);
    assert.equal(closeBlocker(live, "2026-12-31", "Jan schedule published"), null);
    assert.match(closeBlocker({ ...live, effectiveTo: "2026-12-31" }, "2027-01-31", "again") ?? "", /already has an end date/);
    assert.match(closeBlocker(live, "2026-06-30", "before start") ?? "", /before the start date/);
    assert.match(closeBlocker(versionFrom(result), "2026-12-31", "draft") ?? "", /Only a published/);
    assert.equal(retireBlocker(live, "Superseded"), null);
    assert.ok(retireBlocker(live, "no"));
    assert.ok(discardBlocker(live));
    assert.ok(discardBlocker({ ...live, status: "RETIRED" }));
    assert.equal(discardBlocker(versionFrom(result)), null);
  });
});

describe("service date picks the version (CQA07)", () => {
  const result = importOk();

  it("holds 1 January services until the final schedule is published; never carries old rates over", () => {
    const current = published(result, { id: "ndis-current", effectiveFrom: "2026-07-01", effectiveTo: null });
    const dec31 = resolveCatalogueVersion([current], "ndis", "2026-12-31");
    assert.equal(dec31.ok && dec31.version.id, "ndis-current");
    const jan1 = resolveCatalogueVersion([current], "ndis", "2027-01-01");
    assert.equal(jan1.ok, false);
    assert.equal(!jan1.ok && jan1.code, "PRICE_CATALOGUE_STALE");

    const closed = { ...current, effectiveTo: "2026-12-31" };
    assert.equal((resolveCatalogueVersion([closed], "ndis", "2027-01-01") as { code: string }).code, "PRICE_CATALOGUE_UNPUBLISHED");

    const january = published(result, { id: "ndis-jan", effectiveFrom: "2027-01-01", effectiveTo: null });
    const both = [closed, january];
    assert.equal((resolveCatalogueVersion(both, "ndis", "2026-12-31") as { version: CatalogueVersion }).version.id, "ndis-current");
    assert.equal((resolveCatalogueVersion(both, "ndis", "2027-01-01") as { version: CatalogueVersion }).version.id, "ndis-jan");
  });

  it("uses the service's local date: 12:30 am 1 January in Sydney is still 31 December UTC", () => {
    assert.equal(serviceLocalDate(new Date("2026-12-31T13:30:00Z")), "2027-01-01");
    assert.equal(serviceLocalDate(new Date("2026-12-31T12:59:00Z")), "2026-12-31");
  });

  it("holds on missing, ambiguous, retired, draft or invalid input", () => {
    assert.equal((resolveCatalogueVersion([], "ndis", "2026-12-01") as { code: string }).code, "PRICE_CATALOGUE_UNPUBLISHED");
    const a = published(result, { id: "a", effectiveTo: "2026-12-31" });
    const b = published(result, { id: "b", effectiveFrom: "2026-12-01", effectiveTo: "2026-12-31" });
    assert.equal((resolveCatalogueVersion([a, b], "ndis", "2026-12-15") as { code: string }).code, "PRICE_CATALOGUE_MISMATCH");
    assert.equal((resolveCatalogueVersion([{ ...a, status: "RETIRED" }], "ndis", "2026-12-15") as { code: string }).code, "PRICE_CATALOGUE_UNPUBLISHED");
    assert.equal((resolveCatalogueVersion([{ ...a, status: "VALIDATED" }], "ndis", "2026-12-15") as { code: string }).code, "PRICE_CATALOGUE_UNPUBLISHED");
    assert.equal((resolveCatalogueVersion([a], "ndis", "15/12/2026") as { code: string }).code, "SERVICE_DATE_INVALID");
    assert.equal((resolveCatalogueVersion([a], "sah", "2026-12-15") as { code: string }).code, "SAH_REFERENCE_UNVERIFIED");
  });

  it("finds the one row for an exact code and date; quarantined rows are never used", () => {
    const version = published(result);
    const hit = resolveCatalogueRow(version, result.rows, "01_020_0120_1_1", "2026-12-31");
    assert.equal(hit.ok && hit.row.sheet, "Current Support Items");
    const old = resolveCatalogueRow(version, result.rows, "01_020_0120_1_1", "2026-03-01");
    assert.equal(old.ok && old.row.sheet, "Legacy Support Items");
    const linen = resolveCatalogueRow(version, result.rows, "01_021_0120_1_1", "2026-12-31");
    assert.equal(linen.ok && linen.row.prices.NATIONAL, null);
    assert.equal((resolveCatalogueRow(version, result.rows, "01_999_0120_1_1", "2026-12-31") as { code: string }).code, "PRICE_CATALOGUE_UNPUBLISHED");
    const quarantined: CatalogueRow[] = result.rows.map((row) => (row.code === "01_019_0120_1_1" ? { ...row, quarantined: true } : row));
    assert.equal(resolveCatalogueRow(version, quarantined, "01_019_0120_1_1", "2026-12-31").ok, false);
  });
});

describe("claim types and the export gate", () => {
  const result = importOk();
  const template: ClaimTemplate = {
    scheme: "ndis", id: "Test template v1", effectiveFrom: "2026-07-01", effectiveTo: null,
    sourceUrl: "https://example.invalid/template", sha256: "a".repeat(64), codes: { STANDARD: "EXT-STD" },
  };

  it("has no official template yet, so every claim type is held", () => {
    const held = externalClaimType("ndis", "STANDARD", "2026-12-31");
    assert.equal(!held.ok && held.code, "CLAIM_TYPE_UNMAPPED");
  });

  it("maps only to the exact external code and never to an internal alias", () => {
    const mapped = externalClaimType("ndis", "STANDARD", "2026-12-31", [template]);
    assert.equal(mapped.ok && mapped.externalCode, "EXT-STD");
    assert.equal(externalClaimType("ndis", "PROVIDER_TRAVEL", "2026-12-31", [template]).ok, false);
    const alias = externalClaimType("ndis", "STANDARD", "2026-12-31", [{ ...template, codes: { STANDARD: "STANDARD" } }]);
    assert.match(!alias.ok ? alias.message : "", /internal BMS name/);
  });

  it("blocks live export for 1 January lines, internal codes and unmapped claim types", () => {
    const current = published(result, { effectiveTo: null });
    const rowsFor = (_version: CatalogueVersion, code: string) => result.rows.filter((row) => row.code === code);
    const blockers = catalogueExportBlockers({
      scheme: "ndis",
      versions: [current],
      rowsFor,
      lines: [
        { serviceDate: "2026-12-31", code: "01_020_0120_1_1", claimType: "STANDARD" },
        { serviceDate: "2027-01-01", code: "01_020_0120_1_1", claimType: "STANDARD" },
        { serviceDate: "2026-12-31", code: "CARE_DOMESTIC", claimType: "STANDARD" },
      ],
    });
    assert.deepEqual(blockers.map((blocker) => `${blocker.line}:${blocker.code}`), [
      "1:CLAIM_TYPE_UNMAPPED", "2:PRICE_CATALOGUE_STALE", "2:CLAIM_TYPE_UNMAPPED", "3:PRICE_CATALOGUE_MISMATCH",
    ]);
    const clear = catalogueExportBlockers({
      scheme: "ndis", versions: [current], rowsFor, templates: [template],
      lines: [{ serviceDate: "2026-12-31", code: "01_020_0120_1_1", claimType: "STANDARD" }],
    });
    assert.deepEqual(clear, []);
  });
});

describe("item coverage per registration group (R01 pages 6–7)", () => {
  it("counts clean items in force from the version start; legacy periods and problem rows are left out", () => {
    const result = importOk([
      ...BASE,
      { row: 9, code: "01_019_0120_1_1", name: "Problem row", group: "0120", unit: "HR", price: "1", start: "2027-07-01", end: "2028-06-30" },
      { sheet: "Next Period", row: 2, code: "01_004_0107_1_1", name: "Assistance With Personal Domestic Activities", group: "0107", unit: "H", price: "66.10", start: "2027-07-01", end: "2028-06-30" },
    ]);
    const counts = catalogueGroupCounts(result.rows, "2026-07-01");
    assert.deepEqual(counts, { "0104": 1, "0107": 1, "0114": 1, "0120": 3 }, "an item with two price periods counts once");
    assert.equal(Object.hasOwn(counts, "0101"), false, "0101 has no item, so it never gets a code");
  });

  it("says which groups have no item in the published catalogue, and nothing before one is published", () => {
    const result = importOk();
    assert.equal(ndisItemCoverage([versionFrom(result)], "2026-12-31"), null, "a draft never counts");
    assert.equal(groupItemCount(null, "0101"), null);
    assert.match(groupCoverageNote(null, "0101"), /not published/);

    const coverage = ndisItemCoverage([published(result, { label: "Dec catalogue" })], "2026-12-31");
    assert.equal(groupItemCount(coverage, "0120"), 3);
    assert.equal(groupItemCount(coverage, "0101"), 0);
    assert.match(groupCoverageNote(coverage, "0101"), /No item in the NDIS support catalogue \(Dec catalogue\).*separate payment process/);
    assert.match(groupCoverageNote(coverage, "0120"), /3 items/);
    assert.ok(ndisItemCoverage([published(result)], "2027-01-01"), "coverage still shows while the January prices are held");
  });

  it("readback fails when the stored item counts do not match the rows", () => {
    const result = importOk();
    const version = versionFrom(result);
    assert.deepEqual(verifyCatalogueReadback(version, result.rows), { ok: true });
    const tampered = verifyCatalogueReadback({ ...version, groupCounts: { ...version.groupCounts, "0101": 5 } }, result.rows);
    assert.match(tampered.ok ? "" : tampered.issues.join(" "), /Items per registration group changed/);
  });
});

// ---------------------------------------------------------------------------
// R01 page 8: the 9 December 2026 source (synthetic rows shaped like it)
// ---------------------------------------------------------------------------

/** 997 underscore item numbers (the 6 verified examples + fillers) and Bereavement, plus 19 legacy rows. */
function decemberSource(change: (fixtures: Fixture[]) => Fixture[] = (rows) => rows): Fixture[] {
  const examples = BASE.slice(0, 7); // the 6 verified examples and Bereavement
  const fillers: Fixture[] = Array.from({ length: 991 }, (_, index) => ({
    row: 9 + index, code: `07_${String(index + 1).padStart(3, "0")}_0106_1_1`, name: `Synthetic coordination ${index + 1}`,
    group: "0106", unit: "H", price: "100.14",
  }));
  const legacy: Fixture[] = Array.from({ length: 19 }, (_, index) => ({
    sheet: "Legacy Support Items", row: 2 + index, code: `07_${String(index + 1).padStart(3, "0")}_0106_1_1`, name: `Synthetic legacy ${index + 1}`,
    group: "0106", unit: "H", price: "98.00", start: "2025-07-01", end: "2026-06-30",
  }));
  return change([...examples, ...fillers, ...legacy]);
}

function importDecember(fixtures: Fixture[], rows: string[][] = fixtures.map(line), expectedRowCount = rows.length) {
  const bytes = csv(rows);
  return importNdisCatalogueCsv(bytes, {
    expectedSha256: sha(bytes),
    expectedRowCount,
    sourceWorkbookSha256: NDIS_CATALOGUE_2026_12_09.workbookSha256.toUpperCase(),
  });
}

describe("the 9 December 2026 source (R01 page 8)", () => {
  it("knows the source only by its workbook SHA-256", () => {
    assert.equal(knownCatalogueSource("40bba04fa929034188168811cd52c5203e0bcf7d262a96c4c973b4c74a126fc5")?.expectedRowCount, 1017);
    assert.equal(knownCatalogueSource("0".repeat(64)), null);
    assert.equal(knownCatalogueSource(null), null);
    assert.deepEqual(NDIS_CATALOGUE_2026_12_09.sheetCounts, { "Current Support Items": 998, "Legacy Support Items": 19 });
  });

  it("imports when counts, the item-number mix and every verified example match, and records what was checked", () => {
    const fixtures = decemberSource();
    assert.equal(fixtures.length, 1017);
    const result = importDecember(fixtures);
    assert.equal(result.ok, true, result.ok ? "" : result.issues.join(" | "));
    if (!result.ok) return;
    assert.deepEqual(result.sheetCounts, { "Current Support Items": 998, "Legacy Support Items": 19 });
    assert.equal(result.sourceCheck?.sourceId, "ndis-support-catalogue-2026-12-09");
    assert.match(result.sourceCheck?.checks.join(" ") ?? "", /997 underscore item numbers plus Bereavement/);
    assert.match(result.sourceCheck?.checks.join(" ") ?? "", /6 verified example rows match/);
    const bereavement = result.rows.find((row) => row.code === "Bereavement")!;
    assert.equal(bereavement.quote, true);
    assert.equal(bereavement.prices.NATIONAL, null, "blank stays no price, never $0");
  });

  it("refuses a file whose counts differ from the source, before reading rows", () => {
    const result = importDecember(decemberSource(), undefined, 1016);
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.issues.join(" "), /has 1017 rows, but 1016 were entered/);
    const short = importDecember(decemberSource((rows) => rows.slice(0, -1)));
    assert.match(short.ok ? "" : short.issues.join(" "), /has 1017 rows, but 1016 were entered/);
  });

  it("refuses when an example's National price differs; Remote and Very Remote are not part of the examples", () => {
    const fixtures = decemberSource();
    const rows = fixtures.map(line);
    const national = HEADERS.indexOf("National");
    const at = fixtures.findIndex((fixture) => fixture.code === "01_606_0114_1_1");
    rows[at][national] = "128.50";
    const result = importDecember(fixtures, rows);
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.issues.join(" "), /01_606_0114_1_1: National price is \$128\.50; the source says \$128\.05/);

    const remote = fixtures.map(line);
    remote[at][HEADERS.indexOf("Remote")] = "179.27";
    remote[at][HEADERS.indexOf("Very Remote")] = "192.08";
    const ok = importDecember(fixtures, remote);
    assert.equal(ok.ok, true, ok.ok ? "" : ok.issues.join(" | "));
  });

  it("refuses a missing literal Bereavement, a wrong unit or quote, and a missing example", () => {
    const noBereavement = importDecember(decemberSource((rows) => rows.map((row) => row.code === "Bereavement"
      ? { ...row, code: "07_999_0106_1_1", name: "Replaced", group: "0106", unit: "H", quote: "N", price: "1.00" } : row)));
    assert.match(noBereavement.ok ? "" : noBereavement.issues.join(" "), /998 underscore item numbers.*997/);
    assert.match(noBereavement.ok ? "" : noBereavement.issues.join(" "), /literal codes are none/);

    const wrongUnit = importDecember(decemberSource((rows) => rows.map((row) => row.code === "04_049_0104_1_1" ? { ...row, unit: "H" } : row)));
    assert.match(wrongUnit.ok ? "" : wrongUnit.issues.join(" "), /04_049_0104_1_1: unit is H, the source says E/);

    const priced = importDecember(decemberSource((rows) => rows.map((row) => row.code === "01_021_0120_1_1" ? { ...row, quote: "N", price: "10.00" } : row)));
    assert.match(priced.ok ? "" : priced.issues.join(" "), /01_021_0120_1_1: quote is N, the source says Y/);
    assert.match(priced.ok ? "" : priced.issues.join(" "), /01_021_0120_1_1: National price is \$10\.00/);

    const missing = importDecember(decemberSource((rows) => rows.map((row) => row.code === "01_004_0107_1_1" ? { ...row, code: "07_998_0106_1_1", group: "0106" } : row)));
    assert.match(missing.ok ? "" : missing.issues.join(" "), /01_004_0107_1_1 \(Personal domestic activities\): found 0 rows/);
  });

  it("does not apply these checks to any other workbook", () => {
    const result = importOk(BASE, { sourceWorkbookSha256: "a".repeat(64) });
    assert.equal(result.sourceCheck, null);
  });

  it("checks the source again at readback", () => {
    const result = importDecember(decemberSource());
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const version = versionFrom(result, { sourceWorkbookSha256: NDIS_CATALOGUE_2026_12_09.workbookSha256 });
    assert.deepEqual(verifyCatalogueReadback(version, result.rows), { ok: true });
    const national = HEADERS.indexOf("National");
    const tampered = result.rows.map((row) => row.code === "01_020_0120_1_1" && row.sheet === "Current Support Items"
      ? { ...row, cells: row.cells.map((cell, index) => (index === national ? "70.00" : cell)) } : row);
    const check = verifyCatalogueReadback(version, tampered);
    assert.match(check.ok ? "" : check.issues.join(" "), /01_020_0120_1_1: National price is \$70\.00/);
  });
});

describe("schema compatibility (R01 page 8)", () => {
  it("lists columns BMS does not read, and keeps their cells in every row", () => {
    const plain = importOk();
    assert.deepEqual(plain.unusedHeaders, PACE_HEADERS, "the workbook's PACE columns are kept but not read");
    assert.equal(plain.rows[0].cells[HEADERS.indexOf("Support Category Name (PACE)")], "Assistance with Daily Life");
    const headers = [...HEADERS, "Comment"];
    const bytes = csv(BASE.map((fixture) => [...line(fixture), "0107"]), headers);
    const result = importNdisCatalogueCsv(bytes, { expectedSha256: sha(bytes), expectedRowCount: BASE.length });
    assert.equal(result.ok, true, result.ok ? "" : result.issues.join(" | "));
    if (!result.ok) return;
    assert.deepEqual(result.unusedHeaders, [...PACE_HEADERS, "Comment"]);
    assert.equal(result.rows[0].cells.at(-1), "0107");
  });

  it("refuses the old per-state layout: the workbook has one National column", () => {
    const states = ["ACT", "NSW", "NT", "QLD", "SA", "TAS", "VIC", "WA"];
    const at = HEADERS.indexOf("National");
    const headers = [...HEADERS.slice(0, at), ...states, ...HEADERS.slice(at + 1)];
    const bytes = csv(BASE.map((fixture) => {
      const cells = line(fixture);
      return [...cells.slice(0, at), ...states.map(() => cells[at]), ...cells.slice(at + 1)];
    }), headers);
    const result = importNdisCatalogueCsv(bytes, { expectedSha256: sha(bytes), expectedRowCount: BASE.length });
    assert.match(result.ok ? "" : result.issues.join(" "), /Missing columns: national/);
  });

  it("reads back only versions imported with this file layout", () => {
    const result = importOk();
    const check = verifyCatalogueReadback(versionFrom(result, { schemaVersion: "ndis-support-catalogue-csv.v1" }), result.rows);
    assert.match(check.ok ? "" : check.issues.join(" "), /imported with file layout ndis-support-catalogue-csv\.v1.*import the file again/);
    assert.deepEqual(verifyCatalogueReadback(versionFrom(result), result.rows), { ok: true });
  });
});

describe("row shapes from the 2026-27 workbook (v1.2 printout)", () => {
  it("accepts item numbers with 3, 4 or 9 digit item parts and the workbook's suffixes", () => {
    for (const code of ["01_002_0107_1_1", "05_0002_0103_1_2", "03_040000111_0103_1_1", "05_061203121_0135_1_2", "01_450_0138_1_1_ADL", "01_134_0117_8_1"]) {
      assert.equal(codeNamespaceIssue("ndis_support_item", code), null, code);
    }
    assert.equal(ndisItemGroup("03_040000111_0103_1_1"), "0103");
    assert.equal(ndisItemGroup("05_0002_0103_1_2"), "0103");
    for (const bad of ["01_02_0120_1_1", "03_0400001110_0103_1_1", "01_020_120_1_1", "01_020_0120_1_1_TOOLONG"]) {
      assert.ok(codeNamespaceIssue("ndis_support_item", bad), bad);
    }
  });

  it("reads Yes / No quotes and Y / N / NA flags exactly; NA is never N", () => {
    assert.deepEqual(parseYesNo("Yes"), { ok: true, value: true });
    assert.deepEqual(parseYesNo("No"), { ok: true, value: false });
    assert.equal(parseYesNo("NA").ok, false, "a quote is never NA");
    assert.deepEqual(parseFlag("NA"), { ok: true, value: "NA" });
    assert.deepEqual(parseFlag("y"), { ok: true, value: "Y" });
    assert.deepEqual(parseFlag(""), { ok: true, value: null });
    for (const bad of ["N/A", "Yes", "Maybe", "0"]) assert.equal(parseFlag(bad).ok, false, bad);
  });

  it("imports real-shaped rows: YYYYMMDD and open-ended dates, comma prices, $1 unit rows and quotable rows", () => {
    const result = importOk([
      { row: 2, code: "03_040000111_0103_1_1", name: "Assistive product", group: "0103", unit: "E", price: "1.00", type: "Unit Price = $1", start: "20260701", end: "99991231", flags: ["N", "N", "N", "N", "NA"] },
      { row: 3, code: "01_799_0106_6_3", name: "Behaviour support", group: "0106", unit: "H", price: "193.99", remote: "271.59", veryRemote: "290.99", start: "20261001", end: "39991231", flags: ["Y", "Y", "Y", "Y", "N"], type: "Priced Supports" },
      { row: 4, code: "05_0002_0103_1_2", name: "Home modification", group: "0103", unit: "E", quote: "Yes", price: "", start: "20260703", end: "99991231", flags: ["NA", "NA", "NA", "NA", ""], type: "Quotable Supports" },
      { row: 5, code: "01_015_0107_1_1", name: "Sleepover", group: "0107", unit: "E", price: "1,234.56", start: "20260701", end: "99991231", type: "Price Limited Supports" },
    ]);
    assert.equal(result.errorRowCount, 0, result.rows.flatMap((row) => row.issues).join(" | "));
    const [unit, behaviour, quote, sleepover] = result.rows;
    assert.equal(unit.prices.NATIONAL, 100);
    assert.equal(unit.sourceType, "Unit Price = $1");
    assert.equal(unit.endDate, "9999-12-31");
    assert.equal(behaviour.endDate, "3999-12-31");
    assert.deepEqual(behaviour.prices, { NATIONAL: 19399, REMOTE: 27159, VERY_REMOTE: 29099 });
    assert.equal(quote.quote, true);
    assert.deepEqual(quote.prices, { NATIONAL: null, REMOTE: null, VERY_REMOTE: null });
    assert.equal(quote.flags.irregularSil, null, "a blank flag stays blank");
    assert.equal(sleepover.prices.NATIONAL, 123456);
  });
});

// ---------------------------------------------------------------------------
// Workbook → import CSV (scripts/ndis-catalogue-xlsx-to-csv.ts)
// ---------------------------------------------------------------------------

type XCell = { s?: string; n?: string; is?: string; style?: number; xml?: string } | null;

/** A small .xlsx shaped like the official workbook. Cells: s = shared text, n = number, is = inline text. */
async function workbookBytes(sheets: Record<string, Array<{ r: number; cells: XCell[] } | { r: number; empty: true }>>, prefix = ""): Promise<Uint8Array> {
  const shared: string[] = [];
  const sharedIndex = (text: string) => {
    const at = shared.indexOf(text);
    if (at >= 0) return at;
    shared.push(text);
    return shared.length - 1;
  };
  const esc = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const col = (index: number) => (index >= 26 ? String.fromCharCode(64 + Math.floor(index / 26)) : "") + String.fromCharCode(65 + (index % 26));
  const p = prefix ? `${prefix}:` : "";
  const zip = new JSZip();
  const names = Object.keys(sheets);
  names.forEach((name, index) => {
    const rows = sheets[name].map((row) => {
      if ("empty" in row) return `<${p}row r="${row.r}"/>`;
      const cells = row.cells.map((cell, at) => {
        if (!cell) return "";
        const ref = `${col(at)}${row.r}`;
        const style = cell.style !== undefined ? ` s="${cell.style}"` : "";
        if (cell.xml !== undefined) return `<${p}c r="${ref}"${style} t="s"><${p}v>${sharedIndex(cell.xml)}</${p}v></${p}c>`;
        if (cell.s !== undefined) return `<${p}c r="${ref}"${style} t="s"><${p}v>${sharedIndex(esc(cell.s))}</${p}v></${p}c>`;
        if (cell.is !== undefined) return `<${p}c r="${ref}"${style} t="inlineStr"><${p}is><${p}t>${esc(cell.is)}</${p}t></${p}is></${p}c>`;
        return `<${p}c r="${ref}"${style}><${p}v>${cell.n}</${p}v></${p}c>`;
      }).join("");
      return `<${p}row r="${row.r}">${cells}</${p}row>`;
    }).join("");
    zip.file(`xl/worksheets/sheet${index + 1}.xml`, `<?xml version="1.0" encoding="UTF-8"?><${p}worksheet xmlns${prefix ? `:${prefix}` : ""}="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><${p}sheetData>${rows}</${p}sheetData></${p}worksheet>`);
  });
  zip.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((name, index) => `<sheet name="${esc(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}</Relationships>`);
  // Style 0 General, 1 "0000" (zero padding), 2 built-in date 14.
  zip.file("xl/styles.xml", `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="0000"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>`);
  zip.file("xl/sharedStrings.xml", `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${shared.map((text) => (text.startsWith("<") ? `<si>${text}</si>` : `<si><t xml:space="preserve">${text}</t></si>`)).join("")}</sst>`);
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}

const WORKBOOK_HEADERS = HEADERS.slice(2);
const headerRow = { r: 1, cells: WORKBOOK_HEADERS.map((header) => ({ s: header })) };
const dayNumber = (iso: string) => (Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000;

/** One workbook row in header order. Prices, dates and the group are numbers, as Excel stores them. */
function workbookRow(r: number, f: { code: string; name?: XCell; group: XCell; unit: string; quote: string; start: XCell; end: XCell; prices: [XCell, XCell, XCell]; flags: string[]; type: string }) {
  return {
    r,
    cells: [
      { s: f.code }, f.name ?? { s: `Item ${f.code}` }, f.group, { s: "Group name" }, { n: "1" }, { n: "1" },
      { s: "Assistance with Daily Life" }, { s: "Assistance with Daily Life" }, { s: f.unit }, { s: f.quote }, f.start, f.end,
      ...f.prices, ...f.flags.map((flag) => (flag ? { is: flag } : null)), { s: f.type },
    ] as XCell[],
  };
}

describe("workbook → import CSV", () => {
  it("writes source sheet and row, restores zero-padded groups and real dates, and keeps whole cents exact", async () => {
    const bytes = await workbookBytes({
      "Current Support Items": [
        headerRow,
        workbookRow(2, {
          code: "01_004_0107_1_1",
          name: { xml: "<r><t>Assistance with </t></r><r><rPr><b/></rPr><t>Personal Domestic Activities</t></r><rPh sb=\"0\" eb=\"1\"><t>hint</t></rPh>" },
          group: { n: "107", style: 1 }, unit: "H", quote: "No", start: { n: "20261201" }, end: { n: "99991231" },
          prices: [{ n: "65.73" }, { n: "92.020000000000003" }, { n: "98.6" }], flags: ["Y", "Y", "Y", "N", "NA"], type: "Priced Supports",
        }),
        { r: 3, empty: true },
        workbookRow(4, {
          code: "01_021_0120_1_1", group: { s: "0120" }, unit: "E", quote: "Yes", start: { n: String(dayNumber("2026-07-01")), style: 2 }, end: { n: "99991231" },
          prices: [null, null, null], flags: ["NA", "NA", "NA", "NA", ""], type: "Quotable Supports",
        }),
        workbookRow(5, {
          code: "04_049_0104_1_1", group: { s: "0104" }, unit: "E", quote: "No", start: { n: "20260701" }, end: { n: "39991231" },
          prices: [{ n: "735.79999999999995" }, { n: "1030.1199999999999" }, { n: "1103.7" }], flags: ["N", "N", "N", "N", "N"], type: "Price Limited Supports",
        }),
      ],
      "Legacy Support Items": [
        headerRow,
        workbookRow(2, {
          code: "01_022_0120_1_1", group: { s: "0120" }, unit: "H", quote: "No", start: { n: "20260701" }, end: { n: "20270930" },
          prices: [{ n: "1" }, { n: "1" }, { n: "1" }], flags: ["N", "N", "N", "N", "N"], type: "Unit Price = $1",
        }),
      ],
      Notes: [{ r: 1, cells: [{ s: "Read me" }] }],
    }, "x");
    const converted = await catalogueWorkbookToCsv(bytes);
    assert.equal(converted.ok, true, converted.ok ? "" : converted.issues.join(" | "));
    if (!converted.ok) return;
    assert.deepEqual(converted.headers, WORKBOOK_HEADERS);
    assert.deepEqual(converted.sheetCounts, { "Current Support Items": 3, "Legacy Support Items": 1 });
    assert.deepEqual(converted.blankRows, { "Current Support Items": 1, "Legacy Support Items": 0 });
    assert.deepEqual(converted.skippedSheets, ["Notes"]);

    const csvBytes = new TextEncoder().encode(converted.csv);
    const result = importNdisCatalogueCsv(csvBytes, { expectedSha256: sha(csvBytes), expectedRowCount: 4 });
    assert.equal(result.ok, true, result.ok ? "" : result.issues.join(" | "));
    if (!result.ok) return;
    assert.equal(result.errorRowCount, 0, result.rows.flatMap((row) => row.issues).join(" | "));
    assert.deepEqual(result.unusedHeaders, PACE_HEADERS);
    const [personal, linen, establishment, legacy] = result.rows;
    assert.deepEqual([personal.sourceRow, linen.sourceRow, establishment.sourceRow, legacy.sourceRow], [2, 4, 5, 2], "Excel row numbers, not renumbered");
    assert.equal(personal.name, "Assistance with Personal Domestic Activities", "rich text joined, phonetic hint left out");
    assert.equal(personal.group, "0107", "zero-padded group restored from the cell format");
    assert.equal(personal.startDate, "2026-12-01");
    assert.deepEqual(personal.prices, { NATIONAL: 6573, REMOTE: 9202, VERY_REMOTE: 9860 });
    assert.deepEqual(personal.flags, { nonFaceToFace: "Y", providerTravel: "Y", shortNoticeCancel: "Y", ndiaRequestedReport: "N", irregularSil: "NA" });
    assert.equal(linen.startDate, "2026-07-01", "a date cell becomes its date");
    assert.deepEqual(linen.prices, { NATIONAL: null, REMOTE: null, VERY_REMOTE: null });
    assert.equal(linen.flags.irregularSil, null);
    assert.deepEqual(establishment.prices, { NATIONAL: 73580, REMOTE: 103012, VERY_REMOTE: 110370 });
    assert.equal(establishment.endDate, "3999-12-31");
    assert.equal(legacy.prices.NATIONAL, 100);
    assert.equal(legacy.sheet, "Legacy Support Items");
  });

  it("leaves a decimal that is not a whole cent as is, so the import refuses it instead of rounding", async () => {
    const bytes = await workbookBytes({
      "Current Support Items": [headerRow, workbookRow(2, {
        code: "01_606_0114_1_1", group: { s: "0114" }, unit: "H", quote: "No", start: { n: "20260701" }, end: { n: "99991231" },
        prices: [{ n: "128.055" }, { n: "179.27" }, { n: "192.08" }], flags: ["N", "N", "N", "N", "N"], type: "Price Limited Supports",
      })],
      "Legacy Support Items": [headerRow],
    });
    const converted = await catalogueWorkbookToCsv(bytes);
    assert.equal(converted.ok, true, converted.ok ? "" : converted.issues.join(" | "));
    if (!converted.ok) return;
    assert.match(converted.csv, /"128\.055"/);
    const csvBytes = new TextEncoder().encode(converted.csv);
    const result = importNdisCatalogueCsv(csvBytes, { expectedSha256: sha(csvBytes), expectedRowCount: 1 });
    assert.equal(result.ok, true);
    assert.match(result.ok ? result.rows[0].issues.join(" ") : "", /NATIONAL price: "128\.055" is not a price/);
  });

  it("refuses a PDF, a missing sheet, sheets with different columns and values with no header", async () => {
    const pdf = await catalogueWorkbookToCsv(new TextEncoder().encode("%PDF-1.7 printout"));
    assert.match(pdf.ok ? "" : pdf.issues.join(" "), /not an \.xlsx workbook/);

    const oneSheet = await catalogueWorkbookToCsv(await workbookBytes({ "Current Support Items": [headerRow] }));
    assert.match(oneSheet.ok ? "" : oneSheet.issues.join(" "), /no sheet named "Legacy Support Items"/);

    const otherColumns = await catalogueWorkbookToCsv(await workbookBytes({
      "Current Support Items": [headerRow],
      "Legacy Support Items": [{ r: 1, cells: WORKBOOK_HEADERS.slice(0, -1).map((header) => ({ s: header })) }],
    }));
    assert.match(otherColumns.ok ? "" : otherColumns.issues.join(" "), /different columns/);

    const extra = workbookRow(2, {
      code: "01_020_0120_1_1", group: { s: "0120" }, unit: "H", quote: "No", start: { n: "20260701" }, end: { n: "99991231" },
      prices: [{ n: "64.59" }, null, null], flags: ["N", "N", "N", "N", "N"], type: "Price Limited Supports",
    });
    extra.cells.push({ s: "stray note" });
    const stray = await catalogueWorkbookToCsv(await workbookBytes({ "Current Support Items": [headerRow, extra], "Legacy Support Items": [headerRow] }));
    assert.match(stray.ok ? "" : stray.issues.join(" "), /row 2: has a value in column 22, which has no header/);

    const title = await catalogueWorkbookToCsv(await workbookBytes({
      "Current Support Items": [{ r: 1, cells: [{ s: "NDIS Support Catalogue 2026-27" }] }, { ...headerRow, r: 2 }],
      "Legacy Support Items": [headerRow],
    }));
    assert.match(title.ok ? "" : title.issues.join(" "), /row 1\) is not the header/);
  });
});

// ---------------------------------------------------------------------------
// R01 page 9: NDIS pricing engine (C03, CQA08–CQA09)
// ---------------------------------------------------------------------------

describe("NDIS pricing engine (R01 page 9)", () => {
  const dec = importOk([
    ...BASE,
    { row: 9, code: "05_221203111_0103_1_1", name: "Low cost assistive technology", group: "0103", unit: "E", price: "1.00", type: "Unit Price = $1" },
    { row: 10, code: "01_011_0107_1_1", name: "Self-care weekday daytime (no remote price)", group: "0107", unit: "H", price: "70.00", remote: "", veryRemote: "" },
  ]);
  const version = published(dec, { id: "ndis-dec", label: "Dec catalogue" });
  const catalogue = { versions: [version], rowsFor: () => dec.rows };
  const registered = { status: "registered_for_group", reason: "Registered (test)." } as const;
  const base: NdisPricingInput = {
    serviceDate: "2026-12-15", itemCode: "01_020_0120_1_1", approvedGroup: "0120", funding: "plan_managed", region: "NATIONAL",
    claimType: "STANDARD", agreedRateCents: 6000, agreementRef: "SA-2026-001", minutes: 90, registration: registered,
  };
  const price = (over: Partial<NdisPricingInput> = {}, cat: Parameters<typeof priceNdisService>[1] = catalogue) => priceNdisService({ ...base, ...over }, cat);
  const ok = (result: NdisPricingResult) => {
    assert.equal(result.ok, true, result.ok ? "" : `${result.code}: ${result.message}`);
    return result as Extract<NdisPricingResult, { ok: true }>;
  };
  const held = (result: NdisPricingResult, code: string, pattern: RegExp) => {
    assert.equal(result.ok, false, "expected a hold");
    if (result.ok) return;
    assert.equal(result.code, code, result.message);
    assert.match(result.message, pattern);
  };

  it("prices 90 minutes at an agreed $60/h as exactly $90.00 under the $64.59 national limit (CQA09)", () => {
    const plan = ok(price());
    assert.equal(plan.amountCents, 9000);
    assert.equal(plan.capCents, 6459);
    assert.equal(plan.capApplied, true);
    assert.equal(plan.calculation, "1.5 h (90 min) × $60.00 = $90.00");
    assert.deepEqual([plan.row.sheet, plan.row.sourceRow, plan.version.id], ["Current Support Items", 4, "ndis-dec"]);
    assert.match(plan.notes.join(" "), /no GST/);
    assert.equal(ok(price({ funding: "ndia_managed" })).amountCents, 9000);
  });

  it("blocks $70/h where the limit applies, as one price exception, and never changes the agreement", () => {
    for (const funding of ["plan_managed", "ndia_managed"] as const) {
      held(price({ funding, agreedRateCents: 7000 }), "RATE_OR_UNIT_INVALID", /\$70\.00\/H is above the National price limit \$64\.59\/H.*agreement is not changed/);
    }
    assert.equal(ok(price({ agreedRateCents: 6459, minutes: 60 })).amountCents, 6459, "a rate equal to the limit is allowed");
  });

  it("self-managed uses the agreed rate; the limit is not applied automatically", () => {
    const self = ok(price({ funding: "self_managed", agreedRateCents: 7000, registration: { status: "unknown", reason: "Not known." } }));
    assert.equal(self.amountCents, 10500);
    assert.equal(self.capApplied, false);
    assert.equal(self.capCents, 6459);
    assert.match(self.notes.join(" "), /not applied automatically/);
  });

  it("uses the region's own limit and never assumes National (CQA08)", () => {
    held(price({ region: null }), "PRICING_INPUT_MISSING", /never assumes National/);
    const remote = ok(price({ itemCode: "01_004_0107_1_1", approvedGroup: "0107", region: "REMOTE", agreedRateCents: 9000, minutes: 60 }));
    assert.deepEqual([remote.capCents, remote.amountCents], [9202, 9000]);
    held(price({ itemCode: "01_004_0107_1_1", approvedGroup: "0107", region: "NATIONAL", agreedRateCents: 9000, minutes: 60 }), "RATE_OR_UNIT_INVALID", /above the National price limit \$65\.73/);
    held(price({ itemCode: "01_011_0107_1_1", approvedGroup: "0107", region: "REMOTE", agreedRateCents: 6000 }), "RATE_OR_UNIT_INVALID", /no Remote price.*never \$0.*not used/);
  });

  it("follows the quote, no price and $1 unit rules; a missing price is never zero", () => {
    held(price({ itemCode: "01_021_0120_1_1", minutes: null, quantity: "2", agreedRateCents: 4500 }), "RATE_OR_UNIT_INVALID", /quote item: give the approved quote/);
    const quote = ok(price({ itemCode: "01_021_0120_1_1", minutes: null, quantity: "2", agreedRateCents: 4500, quoteRef: "Q-77", claimType: "QUOTABLE" }));
    assert.deepEqual([quote.amountCents, quote.capCents, quote.capApplied], [9000, null, false]);
    assert.match(quote.notes.join(" "), /approved quote Q-77; the catalogue has no price limit/);
    held(price({ itemCode: "Bereavement", approvedGroup: "0120" }), "PRICING_INPUT_MISSING", /no registration group/);

    const unitOne = { itemCode: "05_221203111_0103_1_1", approvedGroup: "0103", minutes: null, agreedRateCents: 100 } as const;
    const at = ok(price({ ...unitOne, quantity: "1234.56" }));
    assert.deepEqual([at.amountCents, at.capCents, at.quantityText], [123456, 100, "1234.56 E"]);
    held(price({ ...unitOne, quantity: "10", agreedRateCents: 101 }), "RATE_OR_UNIT_INVALID", /above the National price limit \$1\.00\/E/);
    held(price({ ...unitOne, quantity: "1.234" }), "RATE_OR_UNIT_INVALID", /dollar amount/);
    held(price({ itemCode: "04_049_0104_1_1", approvedGroup: "0104", minutes: null, quantity: "1.5", agreedRateCents: 73580 }), "RATE_OR_UNIT_INVALID", /whole number of units/);
    assert.equal(ok(price({ itemCode: "04_049_0104_1_1", approvedGroup: "0104", minutes: null, quantity: "1", agreedRateCents: 73580 })).amountCents, 73580);
  });

  it("holds January services until the final schedule is published; a new January item without a source is unpublished (CQA07)", () => {
    assert.equal(ok(price({ serviceDate: "2026-12-31" })).amountCents, 9000);
    held(price({ serviceDate: "2027-01-01" }), "PRICE_CATALOGUE_STALE", /Old rates are not carried over/);
    const closed = { ...version, effectiveTo: "2026-12-31" };
    held(price({ serviceDate: "2027-01-05" }, { versions: [closed], rowsFor: () => dec.rows }), "PRICE_CATALOGUE_UNPUBLISHED", /No published NDIS catalogue covers 2027-01-05/);
    const jan = importOk([{ row: 2, code: "01_020_0120_1_1", name: "House cleaning", group: "0120", unit: "H", price: "66.10", start: "2027-01-01", end: "2027-06-30" }]);
    const january = published(jan, { id: "ndis-jan", label: "Jan catalogue", effectiveFrom: "2027-01-01" });
    const both = { versions: [closed, january], rowsFor: (item: CatalogueVersion) => (item.id === "ndis-jan" ? jan.rows : dec.rows) };
    assert.equal(ok(price({ serviceDate: "2027-01-05", agreedRateCents: 6610 }, both)).version.id, "ndis-jan");
    held(price({ serviceDate: "2027-01-05", itemCode: "01_019_0120_1_1" }, both), "PRICE_CATALOGUE_UNPUBLISHED", /01_019_0120_1_1 has no row for 2027-01-05 in "Jan catalogue"/);
  });

  it("checks the registration on the service date for NDIA-managed; plan-managed is priced with the registration noted", () => {
    held(price({ funding: "ndia_managed", registration: { status: "unknown", reason: "Not reported." } }), "SCOPE_NOT_AUTHORISED", /registered for 0120 on 2026-12-15\. Not reported\./);
    held(price({ funding: "ndia_managed", registration: { status: "not_registered_for_group", reason: "Expired." } }), "SCOPE_NOT_AUTHORISED", /Expired/);
    const plan = ok(price({ registration: { status: "not_registered_for_group", reason: "Not on the registration." } }));
    assert.equal(plan.registration, "not_registered_for_group");
    assert.equal(plan.capCents, 6459, "same limit: no blanket percentage is taken off");
    assert.match(plan.notes.join(" "), /Not on the registration/);
    held(price({ approvedGroup: "0107" }), "SCOPE_NOT_AUTHORISED", /belongs to group 0120; the participant's approved service is under 0107/);
  });

  it("reads the registration on the date from the CarePlus record, strictly", () => {
    const scheme = (over: Partial<CareSchemeSummary> = {}): CareSchemeSummary[] => [{
      scheme: "ndis", enabled: true, deactivated: false, registrationStatus: "registered", registrationId: "4-1234",
      effectiveFrom: "2026-01-01", effectiveTo: "2026-12-31", registrationChecked: true, workflowChecked: false,
      napsServiceId: "", registeredScope: ["0120"], ...over,
    }];
    assert.equal(ndisRegistrationOnDate(scheme(), "0120", "2026-12-15").status, "registered_for_group");
    assert.match(ndisRegistrationOnDate(scheme(), "0120", "2027-01-02").reason, /ended on 2026-12-31/);
    assert.match(ndisRegistrationOnDate(scheme(), "0120", "2025-12-31").reason, /starts on 2026-01-01/);
    assert.equal(ndisRegistrationOnDate(scheme(), "0107", "2026-12-15").status, "not_registered_for_group");
    assert.equal(ndisRegistrationOnDate(scheme({ registeredScope: [] }), "0120", "2026-12-15").status, "unknown");
    assert.equal(ndisRegistrationOnDate(scheme({ registrationChecked: false }), "0120", "2026-12-15").status, "unknown");
    assert.equal(ndisRegistrationOnDate(scheme({ effectiveTo: "" }), "0120", "2026-12-15").status, "unknown");
    assert.equal(ndisRegistrationOnDate(scheme({ registrationStatus: "suspended" }), "0120", "2026-12-15").status, "not_registered_for_group");
    assert.equal(ndisRegistrationOnDate(scheme({ registrationStatus: "not_required" }), "0120", "2026-12-15").status, "not_registered_for_group");
    assert.equal(ndisRegistrationOnDate(scheme({ deactivated: true }), "0120", "2026-12-15").status, "not_registered_for_group");
    assert.equal(ndisRegistrationOnDate(null, "0120", "2026-12-15").status, "unknown");
    assert.equal(ndisRegistrationOnDate([], "0120", "2026-12-15").status, "unknown");
  });

  it("checks the claim reason against the item flag; the flag is necessary, never sufficient", () => {
    const personal = { itemCode: "01_004_0107_1_1", approvedGroup: "0107", agreedRateCents: 6000 } as const;
    held(price({ ...personal, claimType: "PROVIDER_TRAVEL" }), "CLAIM_REASON_NOT_ALLOWED", /reviewed service agreement that allows it/);
    held(price({ ...personal, claimType: "PROVIDER_TRAVEL", agreement: { reviewed: true, allows: ["PROVIDER_TRAVEL"] } }), "PRICE_CATALOGUE_UNPUBLISHED", /No reviewed NDIS schedule rules cover 2026-12-15/);
    held(price({ ...personal, claimType: "NDIA_REQUESTED_REPORT" }), "CLAIM_REASON_NOT_ALLOWED", /catalogue flag is N\)/);
    held(price({ ...personal, claimType: "IRREGULAR_SIL" }), "CLAIM_REASON_NOT_ALLOWED", /catalogue flag is NA\)/);
    held(price({ claimType: "QUOTABLE" }), "CLAIM_REASON_NOT_ALLOWED", /not a quote item/);
    held(price({ claimType: "LEGACY_OTHER" }), "CLAIM_REASON_NOT_ALLOWED", /never falls back/);
  });

  it("keeps time exact: whole minutes, one unit form, and no rounding without an approved rule", () => {
    held(price({ agreedRateCents: 6459, minutes: 50 }), "RATE_OR_UNIT_INVALID", /not a whole number of cents.*rounding rule/);
    const fifty = ok(price({ minutes: 50 }));
    assert.deepEqual([fifty.amountCents, fifty.quantityText], [5000, "50/60 h (50 min)"]);
    for (const minutes of [0, 90.5, 1441, -30]) held(price({ minutes }), "RATE_OR_UNIT_INVALID", /whole number from 1 to 1440/);
    held(price({ minutes: null, quantity: "1.5" }), "RATE_OR_UNIT_INVALID", /actual minutes only/);
    held(price({ itemCode: "04_049_0104_1_1", approvedGroup: "0104", minutes: 60, agreedRateCents: 73580 }), "RATE_OR_UNIT_INVALID", /give the quantity, not minutes/);
  });

  it("holds missing inputs and catalogues that are not signed or not readable", () => {
    held(price({ agreementRef: " " }), "PRICING_INPUT_MISSING", /signed service agreement/);
    held(price({ agreedRateCents: null }), "PRICING_INPUT_MISSING", /agreed rate/);
    held(price({ agreedRateCents: 0 }), "PRICING_INPUT_MISSING", /agreed rate/);
    held(price({ funding: null }), "PRICING_INPUT_MISSING", /how the participant's NDIS plan is managed/);
    held(price({ serviceDate: "15/12/2026" }), "SERVICE_DATE_INVALID", /YYYY-MM-DD/);
    held(price({ itemCode: "0120" }), "PRICING_INPUT_MISSING", /registration group/i);
    held(price({}, { versions: [{ ...version, approval: null }], rowsFor: () => dec.rows }), "PRICE_CATALOGUE_MISMATCH", /no finance approval/);
    held(price({}, { versions: [{ ...version, schemaVersion: "ndis-support-catalogue-csv.v1" }], rowsFor: () => dec.rows }), "PRICE_CATALOGUE_MISMATCH", /does not price/);
    held(price({}, { versions: [version, { ...version, id: "ndis-copy" }], rowsFor: () => dec.rows }), "PRICE_CATALOGUE_MISMATCH", /More than one published version/);
    held(price({}, { versions: [], rowsFor: () => [] }), "PRICE_CATALOGUE_UNPUBLISHED", /No published NDIS catalogue/);
  });

  it("reads agreed rates as whole cents only", () => {
    assert.equal(parseRateCents("60"), 6000);
    assert.equal(parseRateCents("$64.59"), 6459);
    assert.equal(parseRateCents("1,234.5"), 123450);
    for (const bad of ["64.599", "-1", "", "abc", "$"]) assert.equal(parseRateCents(bad), null, bad);
  });
});

describe("claim types and specialised billing (R01 page 10)", () => {
  const p10 = importOk([
    ...BASE,
    { row: 9, code: "01_799_0107_1_1", name: "Provider travel, non-labour costs (test)", group: "0107", unit: "E", price: "1.00", flags: ["N", "Y", "N", "N", "N"], type: "Unit Price = $1" },
    { row: 10, code: "15_622_0128_1_3", name: "Therapy (test)", group: "0128", unit: "H", price: "193.99", flags: ["Y", "Y", "Y", "Y", "N"] },
    { row: 11, code: "01_801_0115_1_1", name: "Irregular SIL (test)", group: "0115", unit: "H", price: "70.00", flags: ["N", "N", "N", "N", "Y"] },
  ]);
  const version = published(p10, { id: "ndis-p10", label: "Dec catalogue" });
  /** Made-up reviewed rules for the tests. The real ones come from the official Pricing Arrangements. */
  const testRules: ClaimRuleSet = {
    scheme: "ndis",
    id: "Test schedule rules 2026-27",
    effectiveFrom: "2026-07-01",
    effectiveTo: "2026-12-31",
    sourceUrl: "https://www.ndis.gov.au/providers/pricing-and-payments/pricing/pricing-arrangements",
    sha256: "a".repeat(64),
    reviewedOn: "2026-12-20",
    reviewedBy: "Finance reviewer (test)",
    rules: {
      NON_FACE_TO_FACE: { clause: "T1", chargePercent: 100, limitPercent: 100, financeCriteria: ["Participant-specific work"] },
      PROVIDER_TRAVEL: { clause: "T2", chargePercent: 100, limitPercent: 100, financeCriteria: ["Within the travel limit for the participant's location"] },
      SHORT_NOTICE_CANCEL: { clause: "T3", chargePercent: 90, limitPercent: 100, financeCriteria: ["Notice shorter than the schedule's period", "Worker not given other work"] },
      NDIA_REQUESTED_REPORT: { clause: "T4", chargePercent: 100, limitPercent: 100, financeCriteria: ["Report requested by the NDIA"] },
      IRREGULAR_SIL: { clause: "T5", chargePercent: 100, limitPercent: 100, financeCriteria: ["Eligible exception"] },
      QUOTABLE: { clause: "T6", chargePercent: 100, limitPercent: 100, financeCriteria: ["Advance permitted for this item"] },
    },
    authorisedRules: [{ id: "AUTH-1", clause: "T7", text: "Authorised by NDIA letter (test)", itemCodes: ["01_019_0120_1_1"] }],
  };
  const withRules = { versions: [version], rowsFor: () => p10.rows, claimRules: [testRules] };
  const noRules = { versions: [version], rowsFor: () => p10.rows, claimRules: [] };
  const registered = { status: "registered_for_group", reason: "Registered (test)." } as const;
  const agreement = { reviewed: true, allows: ["NON_FACE_TO_FACE", "PROVIDER_TRAVEL", "SHORT_NOTICE_CANCEL"] } as const;
  const now = "2026-12-20T12:00+11:00";
  const window = (start: string, end: string, day = "2026-12-15") => ({ start: `${day}T${start}+11:00`, end: `${day}T${end}+11:00` });
  const delivered = (over: Partial<NonNullable<NdisClaimEvidence["delivery"]>> = {}): NdisClaimEvidence => ({
    delivery: { recordRef: "VIS-1", bookingRef: "BK-1", workerRef: "W-1", status: "delivered", window: window("09:00", "10:30"), ...over },
  });
  const claimLine = (over: Partial<NdisClaimLineInput> = {}): NdisClaimLineInput => ({
    serviceDate: "2026-12-15", itemCode: "01_020_0120_1_1", approvedGroup: "0120", funding: "plan_managed", region: "NATIONAL",
    claimType: "STANDARD", agreedRateCents: 6000, agreementRef: "SA-2026-001", minutes: 90, registration: registered,
    agreement, evidence: delivered(), lineRef: "L-1", participantRef: "P-1", ...over,
  });
  type Cat = Parameters<typeof validateNdisClaimLines>[1];
  const claim = (lines: NdisClaimLineInput[], cat: Cat = withRules, existing?: NdisClaimLine["keys"][]) => validateNdisClaimLines(lines, cat, { now, existing });
  const one = (over: Partial<NdisClaimLineInput> = {}, cat: Cat = withRules) => claim([claimLine(over)], cat)[0];
  const okLine = (result: NdisClaimLineResult) => {
    assert.equal(result.ok, true, result.ok ? "" : `${result.code}: ${result.message}`);
    return result as NdisClaimLine;
  };
  const heldLine = (result: NdisClaimLineResult, code: string, pattern: RegExp) => {
    assert.equal(result.ok, false, "expected a hold");
    if (result.ok) return;
    assert.equal(result.code, code, result.message);
    assert.match(result.message, pattern);
    assert.equal(result.route, "finance", "every claim exception goes to finance");
  };
  const personal = { itemCode: "01_004_0107_1_1", approvedGroup: "0107" } as const;
  const nonFaceToFace = (over: Partial<NonNullable<NdisClaimEvidence["nonFaceToFace"]>> = {}): NdisClaimEvidence => ({
    nonFaceToFace: { workLogRef: "WL-1", workerRef: "W-1", window: window("13:00", "14:00"), participantSpecific: true, ...over },
  });
  const travel = (over: Partial<NonNullable<NdisClaimEvidence["travel"]>> = {}): NdisClaimEvidence => ({
    travel: { travelLogRef: "TR-1", workerRef: "W-1", window: window("08:30", "09:00"), forServiceRef: "VIS-1", sharePercent: 100, ...over },
  });
  const cancellation = (over: Partial<NonNullable<NdisClaimEvidence["cancellation"]>> = {}): NdisClaimEvidence => ({
    cancellation: { bookingRef: "BK-9", scheduled: window("09:00", "10:00"), noticeAt: "2026-12-14T13:00+11:00", noShow: false, proofRef: "MSG-1", hasDeliveredRecord: false, ...over },
  });

  it("a standard claim needs the delivered record: actual time on the service date, never more minutes, never a missed visit (CQA14)", () => {
    const line = okLine(one());
    assert.deepEqual([line.amountCents, line.evidence, line.claimRule, line.lineRef], [9000, "checked", null, "L-1"]);
    assert.match(okLine(one({ minutes: 60 })).notes.join(" "), /Claims 60 of the 90 minutes/);
    heldLine(one({ minutes: 120 }), "EVIDENCE_INCOMPLETE", /120 min is more than the 1 h 30 min/);
    heldLine(one({ evidence: delivered({ status: "missed" }) }), "EVIDENCE_INCOMPLETE", /never claimed as delivered care/);
    heldLine(one({ evidence: delivered({ window: { start: "2026-12-15T09:00Z", end: "2026-12-15T10:30Z" } }) }), "EVIDENCE_INCOMPLETE", /time zone offset/);
    heldLine(one({ evidence: delivered({ window: window("09:00", "10:30", "2026-12-16") }) }), "EVIDENCE_INCOMPLETE", /starts on 2026-12-16 \(local\), not on the service date 2026-12-15/);
    heldLine(one({ serviceDate: "2026-12-20", minutes: 60, evidence: delivered({ window: window("11:30", "12:30", "2026-12-20") }) }), "EVIDENCE_INCOMPLETE", /ends in the future/);
    heldLine(one({ evidence: null }), "EVIDENCE_INCOMPLETE", /needs the delivered service record/);
    heldLine(one({ evidence: { ...delivered(), ...cancellation() } }), "EVIDENCE_INCOMPLETE", /cancellation records.*One line, one claim type/);
    heldLine(one({ agreement: { reviewed: false, allows: [] } }), "CLAIM_REASON_NOT_ALLOWED", /reviewed service agreement/);
    heldLine(one({ lineRef: " " }), "EVIDENCE_INCOMPLETE", /line reference/);
    heldLine(one({ participantRef: "" }), "EVIDENCE_INCOMPLETE", /participant reference/);
    heldLine(one({ agreedRateCents: 7000 }), "RATE_OR_UNIT_INVALID", /above the National price limit/);

    // Daylight saving starts 4 Oct 2026 at 2:00: 01:30 AEST to 03:30 AEDT is one real hour.
    const dst = { serviceDate: "2026-10-04", evidence: delivered({ window: { start: "2026-10-04T01:30+10:00", end: "2026-10-04T03:30+11:00" } }) };
    heldLine(one({ ...dst, minutes: 120 }), "EVIDENCE_INCOMPLETE", /120 min is more than the 1 h /);
    assert.equal(okLine(one({ ...dst, minutes: 60 })).amountCents, 6000);
    assert.throws(() => validateNdisClaimLines([claimLine()], withRules, { now: "2026-12-20 12:00" }), /check time/);
  });

  it("allows travel, cancellation and non-face-to-face only with the flag, a reviewed agreement, the schedule rules and valid records (CQA10)", () => {
    const nf2f = okLine(one({ ...personal, claimType: "NON_FACE_TO_FACE", minutes: 60, evidence: nonFaceToFace() }));
    assert.deepEqual([nf2f.amountCents, nf2f.claimRule?.clause, nf2f.claimRule?.ruleSetId], [6000, "T1", "Test schedule rules 2026-27"]);
    assert.match(nf2f.notes.join(" "), /finance confirms against "Test schedule rules 2026-27" \(T1\): Participant-specific work/);
    heldLine(one({ ...personal, claimType: "NON_FACE_TO_FACE", minutes: 60, evidence: nonFaceToFace({ participantSpecific: false }) }), "CLAIM_REASON_NOT_ALLOWED", /General overhead is never claimed/);
    heldLine(one({ claimType: "NON_FACE_TO_FACE", minutes: 60, evidence: nonFaceToFace() }), "CLAIM_REASON_NOT_ALLOWED", /does not allow "Non-face-to-face" \(its catalogue flag is N\)/);
    heldLine(one({ ...personal, claimType: "NON_FACE_TO_FACE", minutes: 60, evidence: nonFaceToFace(), agreement: { reviewed: true, allows: [] } }), "CLAIM_REASON_NOT_ALLOWED", /agreement does not allow "Non-face-to-face"/);
    heldLine(one({ ...personal, claimType: "NON_FACE_TO_FACE", minutes: 60, evidence: nonFaceToFace() }, noRules), "PRICE_CATALOGUE_UNPUBLISHED", /No reviewed NDIS schedule rules cover 2026-12-15/);
    const travelOnly = { ...testRules, rules: { PROVIDER_TRAVEL: testRules.rules.PROVIDER_TRAVEL } };
    heldLine(one({ ...personal, claimType: "NON_FACE_TO_FACE", minutes: 60, evidence: nonFaceToFace() }, { ...withRules, claimRules: [travelOnly] }), "CLAIM_REASON_NOT_ALLOWED", /have no rule for "Non-face-to-face"/);

    const trip = okLine(one({ ...personal, claimType: "PROVIDER_TRAVEL", minutes: 30, evidence: travel() }));
    assert.equal(trip.amountCents, 3000);
    assert.match(trip.notes.join(" "), /Staff travel pay is separate/);
    heldLine(one({ ...personal, claimType: "PROVIDER_TRAVEL", minutes: 30, evidence: travel({ sharePercent: 50 }) }), "EVIDENCE_INCOMPLETE", /50% share of the 30 min trip/);
    assert.equal(okLine(one({ ...personal, claimType: "PROVIDER_TRAVEL", minutes: 15, evidence: travel({ sharePercent: 50 }) })).amountCents, 1500);
    heldLine(one({ ...personal, claimType: "PROVIDER_TRAVEL", minutes: 30, evidence: travel({ sharePercent: 0 }) }), "EVIDENCE_INCOMPLETE", /share of the trip/);
    const costs = { itemCode: "01_799_0107_1_1", approvedGroup: "0107", claimType: "PROVIDER_TRAVEL", minutes: null, quantity: "12.50", agreedRateCents: 100 } as const;
    heldLine(one({ ...costs, evidence: travel() }), "EVIDENCE_INCOMPLETE", /receipts or the distance log/);
    assert.equal(okLine(one({ ...costs, evidence: travel({ costEvidenceRefs: ["RC-1"] }) })).amountCents, 1250);

    const cancel = okLine(one({ ...personal, claimType: "SHORT_NOTICE_CANCEL", minutes: 60, evidence: cancellation() }));
    assert.deepEqual([cancel.amountCents, cancel.rateCents, cancel.agreedRateCents], [5400, 5400, 6000]);
    assert.equal(cancel.calculation, "1 h (60 min) × $54.00 (90% of the agreed $60.00) = $54.00");
    assert.match(cancel.notes.join(" "), /Notice was given 20 h before the booked start/);
    heldLine(one({ ...personal, claimType: "SHORT_NOTICE_CANCEL", minutes: 60, evidence: cancellation({ hasDeliveredRecord: true }) }), "CLAIM_REASON_NOT_ALLOWED", /never also as a cancellation/);
    heldLine(one({ ...personal, claimType: "SHORT_NOTICE_CANCEL", minutes: 60, evidence: cancellation({ noticeAt: "2026-12-15T09:30+11:00" }) }), "EVIDENCE_INCOMPLETE", /no-show/);
    assert.match(okLine(one({ ...personal, claimType: "SHORT_NOTICE_CANCEL", minutes: 60, evidence: cancellation({ noticeAt: null, noShow: true }) })).notes.join(" "), /No-show/);
    heldLine(one({ ...personal, claimType: "SHORT_NOTICE_CANCEL", minutes: 90, evidence: cancellation() }), "EVIDENCE_INCOMPLETE", /more than the 1 h the booking shows/);
    heldLine(one({ ...personal, claimType: "SHORT_NOTICE_CANCEL", minutes: 60, agreedRateCents: 6459, evidence: cancellation() }), "RATE_OR_UNIT_INVALID", /90% of the agreed rate \$64\.59 is not a whole number of cents.*does not round/);
    heldLine(one({ ...personal, claimType: "SHORT_NOTICE_CANCEL", minutes: 60, evidence: cancellation(), agreement: { reviewed: true, allows: ["PROVIDER_TRAVEL"] } }), "CLAIM_REASON_NOT_ALLOWED", /does not allow "Short notice cancellation"/);
  });

  it("reports, irregular SIL, quotes and authorised rules need their own records", () => {
    const reportLine = (over: Partial<NonNullable<NdisClaimEvidence["report"]>> = {}) => one({
      itemCode: "15_622_0128_1_3", approvedGroup: "0128", claimType: "NDIA_REQUESTED_REPORT", agreedRateCents: 19000, minutes: 60,
      agreement: { reviewed: true, allows: [] },
      evidence: { report: { requestRef: "NDIA-REQ-1", requestedOn: "2026-12-10", reportRef: "RPT-1", workLogRef: "WL-9", workerRef: "W-2", window: window("13:00", "14:00"), ...over } },
    });
    assert.equal(okLine(reportLine()).amountCents, 19000);
    heldLine(reportLine({ requestedOn: "2026-12-16" }), "EVIDENCE_INCOMPLETE", /request date/);
    heldLine(reportLine({ reportRef: "" }), "EVIDENCE_INCOMPLETE", /the report/);

    const sil = (over: Partial<NonNullable<NdisClaimEvidence["irregularSil"]>> = {}) => one({
      itemCode: "01_801_0115_1_1", approvedGroup: "0115", claimType: "IRREGULAR_SIL", agreedRateCents: 7000, minutes: 60,
      evidence: { irregularSil: { settingRef: "SIL-1", exceptionRef: "EX-1", supportLogRef: "SL-1", workerRef: "W-3", window: window("10:00", "11:00"), ...over } },
    });
    const irregular = okLine(sil());
    assert.deepEqual([irregular.amountCents, irregular.claimRule?.financeCriteria], [7000, ["Eligible exception"]]);
    heldLine(sil({ exceptionRef: "" }), "EVIDENCE_INCOMPLETE", /exception evidence/);

    const quote = (evidence: NonNullable<NdisClaimEvidence["quote"]>, cat: Cat = withRules) => one({
      itemCode: "01_021_0120_1_1", claimType: "QUOTABLE", minutes: null, quantity: "2", agreedRateCents: 4500, quoteRef: "Q-77", evidence: { quote: evidence },
    }, cat);
    const deliveredQuote = okLine(quote({ basis: "delivered", evidenceRef: "DEL-5" }, noRules));
    assert.deepEqual([deliveredQuote.amountCents, deliveredQuote.claimRule], [9000, null], "a delivered quote item needs no schedule rule");
    heldLine(quote({ basis: "milestone", evidenceRef: "INV-2", milestoneRef: "M-1" }, noRules), "PRICE_CATALOGUE_UNPUBLISHED", /No reviewed NDIS schedule rules/);
    heldLine(quote({ basis: "milestone", evidenceRef: "INV-2" }), "EVIDENCE_INCOMPLETE", /milestone the approved quote documents/);
    assert.equal(okLine(quote({ basis: "milestone", evidenceRef: "INV-2", milestoneRef: "M-1" })).claimRule?.clause, "T6");
    heldLine(one({ claimType: "QUOTABLE", evidence: { quote: { basis: "delivered", evidenceRef: "DEL-5" } } }), "CLAIM_REASON_NOT_ALLOWED", /not a quote item/);

    const legacy = (ruleId: string, itemCode = "01_019_0120_1_1") => one({ itemCode, claimType: "LEGACY_OTHER", minutes: 60, evidence: { legacy: { ruleId, recordRef: "VIS-7" } } });
    assert.deepEqual(okLine(legacy("AUTH-1")).claimRule?.financeCriteria, ["Authorised by NDIA letter (test)"]);
    heldLine(legacy("AUTH-1", "01_020_0120_1_1"), "CLAIM_REASON_NOT_ALLOWED", /does not cover 01_020_0120_1_1/);
    heldLine(legacy("AUTH-9"), "CLAIM_REASON_NOT_ALLOWED", /no authorised rule "AUTH-9"\. BMS never falls back/);
    heldLine(legacy(""), "CLAIM_REASON_NOT_ALLOWED", /never falls back/);
  });

  it("never claims the same record, booking, trip share or worker time twice (no duplicate bundled or separate lines)", () => {
    const dup = (results: NdisClaimLineResult[], pattern: RegExp) => results.forEach((result) => heldLine(result, "DUPLICATE_CLAIM", pattern));

    dup(claim([claimLine(), claimLine({ lineRef: "L-2", evidence: delivered({ bookingRef: "BK-2", window: window("14:00", "15:30") }) })]), /same record \(record:VIS-1\)/);
    dup(claim([claimLine(), claimLine({ ...personal, lineRef: "L-2", claimType: "SHORT_NOTICE_CANCEL", minutes: 60, evidence: cancellation({ bookingRef: "BK-1" }) })]), /claimed as delivered care and as a cancellation/);
    const overlap = claimLine({ ...personal, lineRef: "L-2", claimType: "NON_FACE_TO_FACE", minutes: 60, evidence: nonFaceToFace({ window: window("10:00", "11:00") }) });
    dup(claim([claimLine(), overlap]), /same worker's time for this participant twice/);
    assert.ok(claim([claimLine(), { ...overlap, participantRef: "P-2" }]).every((result) => result.ok), "a worker on a group support is not a duplicate");
    dup(claim([claimLine(), claimLine({ lineRef: "L-1", evidence: delivered({ recordRef: "VIS-2", bookingRef: "BK-2", window: window("14:00", "15:30") }) })]), /Line L-1 appears twice/);

    const share = (lineRef: string, participantRef: string, sharePercent: number) => claimLine({
      ...personal, lineRef, participantRef, claimType: "PROVIDER_TRAVEL", minutes: Math.floor((30 * sharePercent) / 100), evidence: travel({ sharePercent }),
    });
    dup(claim([share("T-1", "P-1", 60), share("T-2", "P-2", 50)]), /shared 110% across lines/);
    assert.ok(claim([share("T-1", "P-1", 50), share("T-2", "P-2", 50)]).every((result) => result.ok), "a shared trip split 50/50");
    dup(claim([share("T-1", "P-1", 50), share("T-2", "P-1", 50)]), /claim trip TR-1 twice for the same participant/);

    const reportOnSameLog = claimLine({
      itemCode: "15_622_0128_1_3", approvedGroup: "0128", lineRef: "L-3", claimType: "NDIA_REQUESTED_REPORT", agreedRateCents: 19000, minutes: 60,
      evidence: { report: { requestRef: "REQ-1", requestedOn: "2026-12-10", reportRef: "RPT-1", workLogRef: "WL-1", workerRef: "W-2", window: window("15:00", "16:00") } },
    });
    const nf2fLine = claimLine({ ...personal, lineRef: "L-2", claimType: "NON_FACE_TO_FACE", minutes: 60, evidence: nonFaceToFace() });
    dup(claim([nf2fLine, reportOnSameLog]), /same record \(record:WL-1\)/);

    // A line already claimed counts too; only the new line is held.
    const earlier = okLine(claim([claimLine()])[0]);
    const [again] = claim([claimLine({ lineRef: "L-9" })], withRules, [earlier.keys]);
    heldLine(again, "DUPLICATE_CLAIM", /same record \(record:VIS-1\)/);
    assert.ok(claim([nf2fLine], withRules, [earlier.keys]).every((result) => result.ok), "unrelated earlier lines do not block");
  });

  it("uses only reviewed, dated schedule rules with whole percentages; old rules are not carried past 1 January 2027", () => {
    assert.equal(CLAIM_RULE_SETS.length, 0, "no schedule rules are reviewed yet");
    assert.equal(claimRuleSetIssue(testRules), null);
    assert.match(claimRuleSetIssue({ ...testRules, sha256: "x" }) ?? "", /SHA-256/);
    assert.match(claimRuleSetIssue({ ...testRules, sourceUrl: "http://example.com" }) ?? "", /https/);
    assert.match(claimRuleSetIssue({ ...testRules, reviewedBy: " " }) ?? "", /reviewed/);
    assert.match(claimRuleSetIssue({ ...testRules, rules: { PROVIDER_TRAVEL: { clause: "T2", chargePercent: 0, limitPercent: 100, financeCriteria: [] } } }) ?? "", /whole percentages/);
    assert.match(claimRuleSetIssue({ ...testRules, rules: { STANDARD: { clause: "X", chargePercent: 100, limitPercent: 100, financeCriteria: [] } } as ClaimRuleSet["rules"] }) ?? "", /cannot have a schedule rule/);
    assert.match(claimRuleSetIssue({ ...testRules, authorisedRules: [{ id: "A", clause: "T", text: "x", itemCodes: [] }] }) ?? "", /lists no item numbers/);

    const nf2f = { ...personal, claimType: "NON_FACE_TO_FACE", minutes: 60, evidence: nonFaceToFace() } as const;
    heldLine(one(nf2f, { ...withRules, claimRules: [{ ...testRules, sha256: "x" }] }), "PRICE_CATALOGUE_MISMATCH", /Schedule rules "Test schedule rules 2026-27": The document SHA-256/);
    heldLine(one(nf2f, { ...withRules, claimRules: [testRules, { ...testRules, id: "Copy" }] }), "PRICE_CATALOGUE_MISMATCH", /More than one set of reviewed schedule rules/);

    const closed = { ...version, effectiveTo: "2026-12-31" };
    const jan = importOk([{ row: 2, code: "01_004_0107_1_1", name: "Personal (Jan)", group: "0107", unit: "H", price: "66.00", start: "2027-01-01", end: "2027-06-30", flags: ["Y", "Y", "Y", "N", "NA"] }]);
    const january = published(jan, { id: "ndis-jan", label: "Jan catalogue", effectiveFrom: "2027-01-01" });
    const both = { versions: [closed, january], rowsFor: (item: CatalogueVersion) => (item.id === "ndis-jan" ? jan.rows : p10.rows) };
    const janCheck = { ...claimLine(nf2f), serviceDate: "2027-01-05", evidence: null };
    const openRules = { ...testRules, effectiveTo: null };
    const stale = priceNdisService(janCheck, { ...both, claimRules: [openRules] });
    assert.equal(stale.ok, false);
    if (!stale.ok) {
      assert.equal(stale.code, "PRICE_CATALOGUE_STALE");
      assert.match(stale.message, /from before 2027-01-01.*old rules are not carried over/);
    }
    const janRules = { ...testRules, id: "Test rules Jan 2027", effectiveFrom: "2027-01-01", effectiveTo: null };
    const fresh = priceNdisService(janCheck, { ...both, claimRules: [{ ...testRules }, janRules] });
    assert.equal(fresh.ok, true, fresh.ok ? "" : fresh.message);
    if (fresh.ok) assert.deepEqual([fresh.version.id, fresh.claimRule?.ruleSetId], ["ndis-jan", "Test rules Jan 2027"]);

    // A lower limit for a claim type: a percent of the regional limit, whole cents only.
    const halfTravel = { ...testRules, rules: { ...testRules.rules, PROVIDER_TRAVEL: { clause: "T2", chargePercent: 100, limitPercent: 50, financeCriteria: ["Travel limit"] } } };
    const remoteTrip = { ...personal, region: "REMOTE", claimType: "PROVIDER_TRAVEL", minutes: 30, evidence: travel() } as const;
    heldLine(one(remoteTrip, { ...withRules, claimRules: [halfTravel] }), "RATE_OR_UNIT_INVALID", /above the schedule limit for this claim type: 50% of the Remote price limit, \$46\.01\/H/);
    assert.match(okLine(one({ ...remoteTrip, agreedRateCents: 4600 }, { ...withRules, claimRules: [halfTravel] })).notes.join(" "), /Schedule limit for this claim type: 50% of the Remote price limit, \$46\.01\/H/);
    heldLine(one({ ...remoteTrip, region: "NATIONAL" }, { ...withRules, claimRules: [halfTravel] }), "RATE_OR_UNIT_INVALID", /50% of the National price limit \$65\.73 is not a whole number of cents/);
  });

  it("describes every claim type with the catalogue flag the page names, and reads record times strictly", () => {
    assert.deepEqual(Object.keys(CLAIM_TYPE_CHECKS).sort(), [...INTERNAL_CLAIM_TYPES].sort());
    assert.deepEqual(
      INTERNAL_CLAIM_TYPES.map((type) => CLAIM_TYPE_CHECKS[type].flag),
      [null, "nonFaceToFace", "providerTravel", "shortNoticeCancel", "ndiaRequestedReport", "irregularSil", null, null],
    );
    assert.deepEqual(INTERNAL_CLAIM_TYPES.filter((type) => CLAIM_TYPE_CHECKS[type].agreementMustAllow), ["NON_FACE_TO_FACE", "PROVIDER_TRAVEL", "SHORT_NOTICE_CANCEL"]);
    assert.deepEqual(parseClaimInstant("2026-12-15T09:00+11:00"), { localDate: "2026-12-15", ms: Date.UTC(2026, 11, 14, 22, 0) });
    for (const bad of ["2026-12-15T09:00Z", "2026-12-15T09:00", "2026-02-30T09:00+11:00", "2026-12-15 09:00+11:00", 5]) {
      assert.equal(parseClaimInstant(bad), null, String(bad));
    }
  });

  it("a price check may leave the records out, and says so; a claim never can", () => {
    const check = priceNdisService({ ...claimLine({ ...personal, claimType: "PROVIDER_TRAVEL", minutes: 30 }), evidence: null }, withRules);
    assert.equal(check.ok, true, check.ok ? "" : check.message);
    if (check.ok) {
      assert.equal(check.evidence, "not_given");
      assert.match(check.notes.join(" "), /Price check only: the records were not checked/);
    }
    heldLine(one({ ...personal, claimType: "PROVIDER_TRAVEL", minutes: 30, evidence: null }), "EVIDENCE_INCOMPLETE", /"Provider travel" needs the travel log/);
  });
});
