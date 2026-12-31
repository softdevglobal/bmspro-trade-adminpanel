import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import {
  NDIS_CATALOGUE_SCHEMA_VERSION,
  catalogueGroupCounts,
  importNdisCatalogueCsv,
  parseCatalogueDate,
  parseCents,
  parseCsv,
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
  type CatalogueVersion,
} from "@/lib/care-funding/catalogue-versions";
import { catalogueExportBlockers, externalClaimType, type ClaimTemplate } from "@/lib/care-funding/claim-templates";
import {
  INTERNAL_SERVICES,
  codeNamespaceIssue,
  externalCodeIssue,
  ndisItemGroup,
} from "@/lib/care-funding/code-types";
import { getNdisGroup } from "@/lib/ndis/catalogue";

// ---------------------------------------------------------------------------
// Fixtures: synthetic rows shaped like the official catalogue CSV (R01 page 8
// examples). Not the real file.
// ---------------------------------------------------------------------------

const HEADERS = [
  "Source Sheet", "Source Row", "Support Item Number", "Support Item Name", "Registration Group Number",
  "Registration Group Name", "Support Category Number", "Support Category Name", "Unit", "Quote", "Start date", "End Date",
  "ACT", "NSW", "NT", "QLD", "SA", "TAS", "VIC", "WA", "Remote", "Very Remote",
  "Non-Face-to-Face Support Provision", "Provider Travel", "Short Notice Cancellations.", "NDIA Requested Reports",
  "Irregular SIL Supports", "Type",
];

type Fixture = {
  sheet?: string; row: number; code: string; name: string; group: string; unit: string; quote?: string;
  start?: string; end?: string; price?: string; flags?: string[]; type?: string;
};

function line(f: Fixture): string[] {
  const price = f.price ?? "";
  const flags = f.flags ?? ["N", "N", "N", "N", "N"];
  return [
    f.sheet ?? "Current Support Items", String(f.row), f.code, f.name, f.group, "Group name", "01", "Daily activities",
    f.unit, f.quote ?? "N", f.start ?? "2026-07-01", f.end ?? "2027-06-30",
    price, price, price, price, price, price, price, price, price, price,
    ...flags, f.type ?? "Price Limited Supports",
  ];
}

const BASE: Fixture[] = [
  { row: 2, code: "01_004_0107_1_1", name: "Assistance With Personal Domestic Activities", group: "0107", unit: "H", price: "65.73", flags: ["Y", "Y", "Y", "N", "N"] },
  { row: 3, code: "01_019_0120_1_1", name: "House or Yard Maintenance", group: "0120", unit: "H", price: "$63.42" },
  { row: 4, code: "01_020_0120_1_1", name: "House Cleaning And Other Household Activities", group: "0120", unit: "H", price: "64.59" },
  { row: 5, code: "01_021_0120_1_1", name: "Linen Service", group: "0120", unit: "E", quote: "Y", price: "", type: "Quotable Supports" },
  { row: 6, code: "01_606_0114_1_1", name: "Nursing Care - Registered Nurse - Weekday Daytime", group: "0114", unit: "H", price: "128.05" },
  { row: 7, code: "04_049_0104_1_1", name: "Establishment Fee For Personal Care/Participation", group: "0104", unit: "E", price: "735.80" },
  { row: 8, code: "Bereavement", name: "Bereavement", group: "", unit: "", quote: "Y", price: "" },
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

function importOk(fixtures: Fixture[] = BASE, extra: Partial<{ expectedRowCount: number; expectedSheetCounts: Record<string, number> }> = {}): CatalogueImport {
  const bytes = csv(fixtures.map(line));
  const result = importNdisCatalogueCsv(bytes, {
    expectedSha256: sha(bytes),
    expectedRowCount: extra.expectedRowCount ?? fixtures.length,
    expectedSheetCounts: extra.expectedSheetCounts ?? null,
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

function published(result: CatalogueImport, overrides: Partial<CatalogueVersion> = {}): CatalogueVersion {
  const stamp = { at: 2, by: "admin-1", email: null };
  return versionFrom(result, {
    status: "PUBLISHED",
    validation: { ...stamp, digest: result.digest, rowCount: result.rows.length },
    approval: { ...stamp, digest: result.digest, note: "Finance reviewed schedule" },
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
    assert.equal(cleaning.prices.NSW, 6459);
    assert.equal(cleaning.unit, "H");
    assert.equal(cleaning.id, "current-support-items-4");
    assert.deepEqual(cleaning.cells, line(BASE[2]));
    const linen = result.rows.find((row) => row.code === "01_021_0120_1_1")!;
    assert.equal(linen.quote, true);
    assert.ok(Object.values(linen.prices).every((price) => price === null), "blank price stays null, never zero");
    const personal = result.rows.find((row) => row.code === "01_004_0107_1_1")!;
    assert.deepEqual(personal.flags, { nonFaceToFace: true, providerTravel: true, shortNoticeCancel: true, ndiaRequestedReport: false, irregularSil: false });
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
    changedPrice[2].prices.NSW = 7000;
    assert.match((verifyCatalogueReadback(version, changedPrice) as { issues: string[] }).issues.join(" "), /do not match their source cells/);

    const changedCell = copy();
    changedCell[2].cells[13] = "70.00";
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
    assert.match(publishBlocker(versionFrom(result), [], { digest: result.digest, note: "Finance reviewed" }) ?? "", /Validate/);
    assert.match(publishBlocker(validated, [], { digest: "x".repeat(64), note: "Finance reviewed" }) ?? "", /different rows/);
    assert.match(publishBlocker(validated, [], { digest: result.digest, note: "ok" }) ?? "", /finance review note/);
    assert.equal(publishBlocker(validated, [], { digest: result.digest, note: "Finance reviewed schedule" }), null);
    assert.match(publishBlocker({ ...validated, digest: "changed" }, [], { digest: "changed", note: "Finance reviewed schedule" }) ?? "", /changed since validation/);
  });

  it("refuses to publish over another published version's dates", () => {
    const old = published(result, { id: "ndis-old", label: "Old", effectiveFrom: "2026-07-01", effectiveTo: null });
    const validated = versionFrom(result, {
      effectiveFrom: "2027-01-01", status: "VALIDATED", validation: { at: 2, by: "a", email: null, digest: result.digest, rowCount: 8 },
    });
    assert.match(publishBlocker(validated, [old], { digest: result.digest, note: "Finance reviewed schedule" }) ?? "", /overlap the published version "Old"/);
    const closedOld = { ...old, effectiveTo: "2026-12-31" };
    assert.equal(publishBlocker(validated, [closedOld], { digest: result.digest, note: "Finance reviewed schedule" }), null);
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
    assert.equal(linen.ok && linen.row.prices.NSW, null);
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
