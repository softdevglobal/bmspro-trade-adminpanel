/**
 * Official catalogue sources the upgrade pack describes (R01 page 8), so an
 * import that claims to come from one is checked against what the pack says
 * about it. Pure: safe on client and server.
 *
 * A source is recognised only by the SHA-256 of its original workbook. When an
 * import names that workbook, the CSV must have exactly the pack's sheets and
 * row counts, the pack's mix of item numbers and literal codes, and the pack's
 * verified example rows with the same unit, quote setting and National price
 * (the workbook's "National" column; Remote and Very Remote are not checked).
 * Anything different refuses the import before a row is stored.
 */

import { NDIS_LITERAL_ITEM_CODES, ndisItemGroup } from "@/lib/care-funding/code-types";

export type KnownSourceExample = {
  code: string;
  description: string;
  unit: string;
  quote: boolean;
  /** Whole cents in the National column; null = no price (blank), never zero. */
  nationalCents: number | null;
};

export type KnownCatalogueSource = {
  id: string;
  scheme: "ndis";
  label: string;
  /** Date the official source was published. */
  publishedOn: string;
  sourceUrl: string;
  /** SHA-256 of the original Excel workbook, lower case. */
  workbookSha256: string;
  expectedRowCount: number;
  sheetCounts: Record<string, number>;
  /** The sheet whose rows are all underscore item numbers except the literal codes. */
  mixSheet: string;
  underscoreRows: number;
  literalCodes: readonly string[];
  /** Verified example rows, all on `mixSheet`. */
  examples: readonly KnownSourceExample[];
};

export const NDIS_CATALOGUE_2026_12_09: KnownCatalogueSource = {
  id: "ndis-support-catalogue-2026-12-09",
  scheme: "ndis",
  label: "NDIS support catalogue v1.2 (published 9 December 2026)",
  publishedOn: "2026-12-09",
  sourceUrl: "https://www.ndis.gov.au/providers/pricing-and-payments/pricing/what-support-catalogue",
  workbookSha256: "40bba04fa929034188168811cd52c5203e0bcf7d262a96c4c973b4c74a126fc5",
  expectedRowCount: 1017,
  sheetCounts: { "Current Support Items": 998, "Legacy Support Items": 19 },
  mixSheet: "Current Support Items",
  underscoreRows: 997,
  literalCodes: ["Bereavement"],
  examples: [
    { code: "01_004_0107_1_1", description: "Personal domestic activities", unit: "H", quote: false, nationalCents: 6573 },
    { code: "01_019_0120_1_1", description: "House / yard maintenance", unit: "H", quote: false, nationalCents: 6342 },
    { code: "01_020_0120_1_1", description: "House cleaning / tasks", unit: "H", quote: false, nationalCents: 6459 },
    { code: "01_021_0120_1_1", description: "Linen service", unit: "E", quote: true, nationalCents: null },
    { code: "01_606_0114_1_1", description: "RN weekday daytime", unit: "H", quote: false, nationalCents: 12805 },
    { code: "04_049_0104_1_1", description: "Establishment fee personal care/participation", unit: "E", quote: false, nationalCents: 73580 },
  ],
};

export const KNOWN_CATALOGUE_SOURCES: readonly KnownCatalogueSource[] = [NDIS_CATALOGUE_2026_12_09];

/** The known source with this workbook SHA-256, or null. */
export function knownCatalogueSource(workbookSha256: string | null | undefined): KnownCatalogueSource | null {
  const value = workbookSha256?.trim().toLowerCase() ?? "";
  return KNOWN_CATALOGUE_SOURCES.find((source) => source.workbookSha256 === value) ?? null;
}

/** What the checks need from each stored row. */
export type KnownSourceRow = {
  sheet: string;
  code: string;
  unit: string | null;
  quote: boolean | null;
  prices: { NATIONAL: number | null };
};

function money(cents: number | null): string {
  return cents === null ? "no price" : `$${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

/** Problems with the import's expectations against the known source (before reading rows). */
export function knownSourceExpectationIssues(
  source: KnownCatalogueSource,
  expect: { expectedRowCount: number; expectedSheetCounts?: Record<string, number> | null },
): string[] {
  const issues: string[] = [];
  if (expect.expectedRowCount !== source.expectedRowCount) {
    issues.push(`The ${source.label} has ${source.expectedRowCount} rows, but ${expect.expectedRowCount} were entered.`);
  }
  if (expect.expectedSheetCounts) {
    const names = new Set([...Object.keys(source.sheetCounts), ...Object.keys(expect.expectedSheetCounts)]);
    for (const name of names) {
      const known = source.sheetCounts[name] ?? 0;
      const entered = expect.expectedSheetCounts[name] ?? 0;
      if (known !== entered) issues.push(`Sheet "${name}": the ${source.label} has ${known} rows, but ${entered} were entered.`);
    }
  }
  return issues;
}

/**
 * Problems with the rows against the known source: the item-number mix on the
 * mix sheet and every verified example. Empty when everything matches.
 */
export function knownSourceRowIssues(source: KnownCatalogueSource, rows: readonly KnownSourceRow[]): string[] {
  const issues: string[] = [];
  const onSheet = rows.filter((row) => row.sheet === source.mixSheet);
  const underscore = onSheet.filter((row) => ndisItemGroup(row.code) !== null).length;
  const literal = onSheet.filter((row) => NDIS_LITERAL_ITEM_CODES.includes(row.code)).map((row) => row.code).sort();
  const other = onSheet.length - underscore - literal.length;
  if (underscore !== source.underscoreRows) {
    issues.push(`"${source.mixSheet}" has ${underscore} underscore item numbers; the ${source.label} has ${source.underscoreRows}.`);
  }
  const wantLiteral = [...source.literalCodes].sort();
  if (literal.join("|") !== wantLiteral.join("|")) {
    issues.push(`"${source.mixSheet}" literal codes are ${literal.join(", ") || "none"}; the ${source.label} has ${wantLiteral.join(", ")} once each.`);
  }
  if (other > 0) issues.push(`"${source.mixSheet}" has ${other} rows that are neither an item number nor a known literal code.`);

  for (const example of source.examples) {
    const found = onSheet.filter((row) => row.code === example.code);
    if (found.length !== 1) {
      issues.push(`Verified example ${example.code} (${example.description}): found ${found.length} rows on "${source.mixSheet}", expected 1.`);
      continue;
    }
    const row = found[0];
    if (row.unit !== example.unit) {
      issues.push(`Verified example ${example.code}: unit is ${row.unit ?? "blank"}, the source says ${example.unit}.`);
    }
    if (row.quote !== example.quote) {
      issues.push(`Verified example ${example.code}: quote is ${row.quote === null ? "blank" : row.quote ? "Y" : "N"}, the source says ${example.quote ? "Y" : "N"}.`);
    }
    if (row.prices.NATIONAL !== example.nationalCents) {
      issues.push(`Verified example ${example.code}: National price is ${money(row.prices.NATIONAL)}; the source says ${money(example.nationalCents)}.`);
    }
  }
  return issues;
}

/** Plain lines saying what was checked, stored with the version. */
export function knownSourceCheckSummary(source: KnownCatalogueSource): string[] {
  return [
    `Original workbook SHA-256 matches the ${source.label}.`,
    `Rows per sheet match: ${Object.entries(source.sheetCounts).map(([sheet, rows]) => `${sheet} ${rows}`).join(", ")} (total ${source.expectedRowCount}).`,
    `"${source.mixSheet}" has ${source.underscoreRows} underscore item numbers plus ${source.literalCodes.join(", ")}.`,
    `${source.examples.length} verified example rows match exactly (unit, quote and national price).`,
  ];
}
