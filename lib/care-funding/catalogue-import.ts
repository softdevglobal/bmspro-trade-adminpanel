/**
 * Official NDIS support catalogue import (upgrade R01, C02 and page 8).
 *
 * Reads the CSV that carries every catalogue record with its source sheet and
 * row. Nothing is guessed: codes stay exact text (leading zeros kept), a blank
 * price is "no price" and never zero, prices are whole cents with no rounding,
 * and every original cell is kept beside the normalised values. A file whose
 * SHA-256, row count or sheet counts differ from what the importer was told is
 * refused before anything is stored.
 *
 * Row problems do not stop the import: the rows are stored with their issues
 * so the team can see them, and a version with any row issue or quarantined
 * row can never be validated or published.
 */

import { createHash } from "node:crypto";

import { NDIS_LITERAL_ITEM_CODES, codeNamespaceIssue, ndisItemGroup } from "@/lib/care-funding/code-types";
import {
  knownCatalogueSource,
  knownSourceCheckSummary,
  knownSourceExpectationIssues,
  knownSourceRowIssues,
} from "@/lib/care-funding/known-sources";

/** Parser and field layout version. Stored on each catalogue version. */
/**
 * v2 matches the official 2026-27 workbook: one National price column plus
 * Remote and Very Remote, and Y / N / NA in the flag columns.
 */
export const NDIS_CATALOGUE_SCHEMA_VERSION = "ndis-support-catalogue-csv.v2";
export const CATALOGUE_FILE_MAX_BYTES = 6 * 1024 * 1024;
export const CATALOGUE_ROW_MAX = 5000;

export const NDIS_UNITS = ["H", "E", "YR", "WK", "D", "MON"] as const;
export type NdisUnit = (typeof NDIS_UNITS)[number];

/** The official workbook's price columns: National, Remote and Very Remote. */
export const NDIS_PRICE_REGIONS = ["NATIONAL", "REMOTE", "VERY_REMOTE"] as const;
export type NdisPriceRegion = (typeof NDIS_PRICE_REGIONS)[number];

export const NDIS_ITEM_FLAGS = [
  "nonFaceToFace",
  "providerTravel",
  "shortNoticeCancel",
  "ndiaRequestedReport",
  "irregularSil",
] as const;
export type NdisItemFlag = (typeof NDIS_ITEM_FLAGS)[number];

/** A flag cell as the workbook states it: Y, N or NA (not applicable). Blank is null. */
export const NDIS_FLAG_VALUES = ["Y", "N", "NA"] as const;
export type NdisFlagValue = (typeof NDIS_FLAG_VALUES)[number];

export const NDIS_ITEM_FLAG_LABELS: Record<NdisItemFlag, string> = {
  nonFaceToFace: "Non-face-to-face",
  providerTravel: "Provider travel",
  shortNoticeCancel: "Short notice cancellation",
  ndiaRequestedReport: "NDIA requested report",
  irregularSil: "Irregular SIL",
};

/** One stored catalogue row: exact source cells plus normalised values. */
export type CatalogueRow = {
  /** Firestore document id, from the source sheet and row. */
  id: string;
  /** Record number in the file (header is line 1). Readback re-parses in this order. */
  line: number;
  sheet: string;
  sourceRow: number;
  code: string;
  name: string;
  group: string | null;
  groupName: string | null;
  category: string | null;
  categoryName: string | null;
  unit: NdisUnit | null;
  quote: boolean | null;
  startDate: string | null;
  endDate: string | null;
  /** Whole cents; null means the source cell was blank (no price), never zero. */
  prices: Record<NdisPriceRegion, number | null>;
  /** Y, N or NA exactly as the workbook states; null means the cell was blank (not stated). NA is never read as N. */
  flags: Record<NdisItemFlag, NdisFlagValue | null>;
  sourceType: string | null;
  /** Every original cell, in header order, exactly as read. */
  cells: string[];
  /** Blocking problems. Any issue keeps the version out of validation. */
  issues: string[];
  /** Notes worth a look that do not block. */
  warnings: string[];
  /** Conflicts with another row for the same item and dates. */
  quarantined: boolean;
  /** SHA-256 of the sheet, row and exact cells. */
  hash: string;
};

export type ImportExpectations = {
  /** SHA-256 of the exact file, from the official source pack. */
  expectedSha256: string;
  /** Total item rows expected, e.g. 1017. */
  expectedRowCount: number;
  /** Optional rows per source sheet, e.g. { "Current Support Items": 998 }. */
  expectedSheetCounts?: Record<string, number> | null;
  /**
   * SHA-256 of the original workbook the CSV came from. When it is a known
   * source (R01 page 8), the CSV is checked against what the pack says about it.
   */
  sourceWorkbookSha256?: string | null;
};

/** What was checked against a known official source at import. */
export type CatalogueSourceCheck = { sourceId: string; label: string; checks: string[] };

export type CatalogueImport = {
  sha256: string;
  headers: string[];
  rows: CatalogueRow[];
  sheetCounts: Record<string, number>;
  blankLines: number;
  errorRowCount: number;
  quarantinedCount: number;
  warningCount: number;
  /** SHA-256 over every row hash in id order. Changes if any cell changes. */
  digest: string;
  /** Headers BMS does not read. Their cells are still kept in every row; finance reviews them for schema compatibility. */
  unusedHeaders: string[];
  /** Set when the workbook is a known official source and every check passed. */
  sourceCheck: CatalogueSourceCheck | null;
};

export type CatalogueImportResult =
  | ({ ok: true } & CatalogueImport)
  | { ok: false; issues: string[]; sha256: string | null };

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/**
 * RFC 4180 CSV: quoted cells, doubled quotes, commas and line breaks inside
 * quotes, CRLF or LF. Cells are returned exactly; nothing is trimmed.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let closed = false;
  let started = false;
  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  const endCell = () => {
    row.push(cell);
    cell = "";
    closed = false;
    started = false;
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
  };

  for (; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char !== "\"") cell += char;
      else if (text[index + 1] === "\"") {
        cell += "\"";
        index += 1;
      } else {
        quoted = false;
        closed = true;
      }
      continue;
    }
    if (char === ",") endCell();
    else if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      endRow();
    } else if (closed) {
      throw new Error("Text follows a closing quote in a cell.");
    } else if (char === "\"") {
      if (started) throw new Error("A quote appears in the middle of a cell.");
      quoted = true;
      started = true;
    } else {
      cell += char;
      started = true;
    }
  }
  if (quoted) throw new Error("A quoted cell is never closed.");
  if (started || row.length > 0) endRow();
  return rows;
}

// ---------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------

type Field =
  | "sheet" | "sourceRow" | "code" | "name" | "group" | "groupName"
  | "category" | "categoryName" | "unit" | "quote" | "startDate" | "endDate" | "sourceType"
  | NdisItemFlag | `price:${NdisPriceRegion}`;

/** Accepted header names, compared lower-case with spaces and full stops tidied. */
const COLUMN_ALIASES: Record<Field, readonly string[]> = {
  sheet: ["source sheet", "sheet", "source_sheet", "sheet name"],
  sourceRow: ["source row", "row", "source_row", "excel row", "source row number"],
  code: ["support item number", "support item", "item number", "item code", "support item code"],
  name: ["support item name", "item name"],
  group: ["registration group number", "registration group", "registration group code"],
  groupName: ["registration group name"],
  category: ["support category number", "support category"],
  categoryName: ["support category name"],
  unit: ["unit", "unit of measure"],
  quote: ["quote", "quotable"],
  startDate: ["start date"],
  endDate: ["end date"],
  sourceType: ["type", "source type", "support item type"],
  nonFaceToFace: ["non-face-to-face support provision", "non face to face support provision", "non-face-to-face"],
  providerTravel: ["provider travel"],
  shortNoticeCancel: ["short notice cancellations", "short notice cancellation"],
  ndiaRequestedReport: ["ndia requested reports", "ndia requested report"],
  irregularSil: ["irregular sil supports", "irregular sil support"],
  "price:NATIONAL": ["national"],
  "price:REMOTE": ["remote"],
  "price:VERY_REMOTE": ["very remote"],
};

const REQUIRED_FIELDS: readonly Field[] = [
  "sheet", "sourceRow", "code", "name", "group", "unit", "quote", "startDate", "endDate",
  ...NDIS_ITEM_FLAGS,
  ...NDIS_PRICE_REGIONS.map((region) => `price:${region}` as const),
];

function tidyHeader(header: string): string {
  return header.replace(/^\uFEFF/, "").trim().toLowerCase().replace(/\s+/g, " ").replace(/\.+$/, "").trim();
}

/** Maps each field to its column, or lists the problems. */
export function mapCatalogueColumns(headers: string[]):
  | { ok: true; columns: Partial<Record<Field, number>> }
  | { ok: false; issues: string[] } {
  const tidy = headers.map(tidyHeader);
  const columns: Partial<Record<Field, number>> = {};
  const issues: string[] = [];
  const seen = new Map<string, number>();
  tidy.forEach((name, index) => {
    if (!name) issues.push(`Column ${index + 1} has no header.`);
    else if (seen.has(name)) issues.push(`Header "${headers[index]}" appears twice.`);
    else seen.set(name, index);
  });
  for (const field of Object.keys(COLUMN_ALIASES) as Field[]) {
    const matches = COLUMN_ALIASES[field].filter((alias) => seen.has(alias));
    if (matches.length > 1) issues.push(`More than one column could be ${field}: ${matches.join(", ")}.`);
    if (matches.length >= 1) columns[field] = seen.get(matches[0]);
  }
  const missing = REQUIRED_FIELDS.filter((field) => columns[field] === undefined);
  if (missing.length) {
    issues.push(`Missing columns: ${missing.map(fieldLabel).join(", ")}.`);
  }
  return issues.length ? { ok: false, issues } : { ok: true, columns };
}

function fieldLabel(field: Field): string {
  return COLUMN_ALIASES[field][0];
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** Blank stays null. "$1,234.56" → 123456. More than two decimals is refused, never rounded. */
export function parseCents(value: string): { ok: true; cents: number | null } | { ok: false; reason: string } {
  const text = value.trim();
  if (!text) return { ok: true, cents: null };
  const match = /^\$?((?:\d{1,3}(?:,\d{3})+)|\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return { ok: false, reason: `"${value}" is not a price in dollars and cents.` };
  const dollars = Number(match[1].replace(/,/g, ""));
  const cents = Number((match[2] ?? "").padEnd(2, "0"));
  const total = dollars * 100 + cents;
  if (!Number.isSafeInteger(total)) return { ok: false, reason: `"${value}" is too large.` };
  return { ok: true, cents: total };
}

/** Quote column: Y / Yes / N / No / blank. Anything else is refused. */
export function parseYesNo(value: string): { ok: true; value: boolean | null } | { ok: false; reason: string } {
  const text = value.trim().toUpperCase();
  if (!text) return { ok: true, value: null };
  if (text === "Y" || text === "YES") return { ok: true, value: true };
  if (text === "N" || text === "NO") return { ok: true, value: false };
  return { ok: false, reason: `"${value}" is not Y, N or blank.` };
}

/** Flag columns: Y, N, NA (not applicable) or blank. Anything else is refused. */
export function parseFlag(value: string): { ok: true; value: NdisFlagValue | null } | { ok: false; reason: string } {
  const text = value.trim().toUpperCase();
  if (!text) return { ok: true, value: null };
  if ((NDIS_FLAG_VALUES as readonly string[]).includes(text)) return { ok: true, value: text as NdisFlagValue };
  return { ok: false, reason: `"${value}" is not Y, N, NA or blank.` };
}

/**
 * Explicit date formats only: 2026-07-01, 2026-07-01 00:00:00, 20260701,
 * 1/07/2026 (day first, Australian). Returns YYYY-MM-DD.
 */
export function parseCatalogueDate(value: string): { ok: true; date: string | null } | { ok: false; reason: string } {
  const text = value.trim();
  if (!text) return { ok: true, date: null };
  let year: number, month: number, day: number;
  let match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]00:00(?::00)?)?$/.exec(text);
  if (match) [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{4})(\d{2})(\d{2})$/.exec(text))) [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text))) [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else return { ok: false, reason: `"${value}" is not an accepted date format.` };
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return { ok: false, reason: `"${value}" is not a real date.` };
  }
  return { ok: true, date: `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}` };
}

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "sheet";
}

export function catalogueRowId(sheet: string, sourceRow: number): string {
  return `${slug(sheet)}-${sourceRow}`;
}

export function catalogueRowHash(sheet: string, sourceRow: number, cells: string[]): string {
  return sha256(JSON.stringify([sheet, sourceRow, cells]));
}

export function catalogueDigest(rows: Array<Pick<CatalogueRow, "id" | "hash">>): string {
  const ordered = [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return sha256(ordered.map((row) => `${row.id}:${row.hash}`).join("\n"));
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/**
 * Turns source cells into catalogue rows with their issues. Pure and
 * repeatable: validation runs it again on the stored cells and compares.
 */
export function normaliseCatalogueRows(headers: string[], records: Array<{ line: number; cells: string[] }>):
  | { ok: true; rows: CatalogueRow[]; blankLines: number }
  | { ok: false; issues: string[] } {
  const mapped = mapCatalogueColumns(headers);
  if (!mapped.ok) return mapped;
  const { columns } = mapped;
  const rows: CatalogueRow[] = [];
  let blankLines = 0;

  records.forEach(({ line, cells }) => {
    if (cells.every((cell) => cell.trim() === "")) {
      blankLines += 1;
      return;
    }
    const issues: string[] = [];
    const warnings: string[] = [];
    if (cells.length !== headers.length) {
      issues.push(`Has ${cells.length} cells but the header has ${headers.length}: the row may be cut short.`);
    }
    const cell = (field: Field): string => {
      const at = columns[field];
      return at === undefined ? "" : cells[at] ?? "";
    };
    const optional = (field: Field): string | null => cell(field).trim() || null;

    const sheet = cell("sheet").trim();
    if (!sheet) issues.push("Source sheet is blank.");
    const rowText = cell("sourceRow").trim();
    const sourceRow = /^\d{1,7}$/.test(rowText) ? Number(rowText) : NaN;
    if (!Number.isInteger(sourceRow) || sourceRow < 1) issues.push(`Source row "${rowText}" is not a row number.`);
    const safeRow = Number.isInteger(sourceRow) && sourceRow > 0 ? sourceRow : 1_000_000 + line;
    const safeSheet = sheet || "no-sheet";

    const rawCode = cell("code");
    const code = rawCode.trim();
    if (code !== rawCode) warnings.push("Item number has spaces around it; they were ignored.");
    const codeIssue = codeNamespaceIssue("ndis_support_item", code);
    if (codeIssue) issues.push(codeIssue);

    const name = cell("name").trim();
    if (!name) issues.push("Item name is blank.");

    const literal = NDIS_LITERAL_ITEM_CODES.includes(code);
    const groupText = cell("group").trim();
    let group: string | null = null;
    const embedded = ndisItemGroup(code);
    if (groupText) {
      if (/^\d{1,3}$/.test(groupText) && embedded && groupText.padStart(4, "0") === embedded) {
        issues.push(`Registration group lost its leading zero (${groupText}, expected ${embedded}).`);
      } else if (codeNamespaceIssue("ndis_group", groupText)) {
        issues.push(`Registration group "${groupText}" is not a Commission group code.`);
      } else if (embedded && groupText !== embedded) {
        issues.push(`Registration group ${groupText} does not match the item number (${embedded}).`);
      } else {
        group = groupText;
      }
    } else if (!literal) {
      issues.push("Registration group is blank.");
    }

    const unitText = cell("unit").trim().toUpperCase();
    let unit: NdisUnit | null = null;
    if (unitText) {
      if ((NDIS_UNITS as readonly string[]).includes(unitText)) unit = unitText as NdisUnit;
      else issues.push(`Unit "${cell("unit")}" is not one of ${NDIS_UNITS.join(", ")}.`);
    } else if (!literal) {
      issues.push("Unit is blank.");
    }

    const quoteParsed = parseYesNo(cell("quote"));
    const quote = quoteParsed.ok ? quoteParsed.value : null;
    if (!quoteParsed.ok) issues.push(`Quote: ${quoteParsed.reason}`);

    const start = parseCatalogueDate(cell("startDate"));
    const end = parseCatalogueDate(cell("endDate"));
    const startDate = start.ok ? start.date : null;
    const endDate = end.ok ? end.date : null;
    if (!start.ok) issues.push(`Start date: ${start.reason}`);
    else if (!startDate) issues.push("Start date is blank.");
    if (!end.ok) issues.push(`End date: ${end.reason}`);
    else if (!endDate) issues.push("End date is blank.");
    if (startDate && endDate && endDate < startDate) issues.push("End date is before the start date.");

    const prices = {} as Record<NdisPriceRegion, number | null>;
    for (const region of NDIS_PRICE_REGIONS) {
      const parsed = parseCents(cell(`price:${region}`));
      if (parsed.ok) prices[region] = parsed.cents;
      else {
        prices[region] = null;
        issues.push(`${region} price: ${parsed.reason}`);
      }
    }
    const flags = {} as Record<NdisItemFlag, NdisFlagValue | null>;
    for (const flag of NDIS_ITEM_FLAGS) {
      const parsed = parseFlag(cell(flag));
      flags[flag] = parsed.ok ? parsed.value : null;
      if (!parsed.ok) issues.push(`${NDIS_ITEM_FLAG_LABELS[flag]}: ${parsed.reason}`);
    }
    if (quote === false && NDIS_PRICE_REGIONS.every((region) => prices[region] === null)) {
      warnings.push("Not a quote item and has no National, Remote or Very Remote price.");
    }

    rows.push({
      id: catalogueRowId(safeSheet, safeRow),
      line,
      sheet: safeSheet,
      sourceRow: safeRow,
      code,
      name,
      group,
      groupName: optional("groupName"),
      category: optional("category"),
      categoryName: optional("categoryName"),
      unit,
      quote,
      startDate,
      endDate,
      prices,
      flags,
      sourceType: optional("sourceType"),
      cells: [...cells],
      issues,
      warnings,
      quarantined: false,
      hash: catalogueRowHash(safeSheet, safeRow, cells),
    });
  });

  // The same source sheet and row twice means the file is not a clean export.
  const byId = new Map<string, CatalogueRow>();
  for (const row of rows) {
    const first = byId.get(row.id);
    if (first) {
      row.issues.push(`Same source sheet and row as another record (${row.sheet} row ${row.sourceRow}).`);
      row.id = `${row.id}-dup-${row.hash.slice(0, 8)}`;
    } else {
      byId.set(row.id, row);
    }
  }

  // Quarantine: two rows for the same item whose dates overlap. Neither is
  // used until the source is corrected.
  const byCode = new Map<string, CatalogueRow[]>();
  for (const row of rows) {
    if (!row.code || !row.startDate || !row.endDate) continue;
    byCode.set(row.code, [...(byCode.get(row.code) ?? []), row]);
  }
  for (const group of byCode.values()) {
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const a = group[i];
        const b = group[j];
        if (a.startDate! <= b.endDate! && b.startDate! <= a.endDate!) {
          for (const [row, other] of [[a, b], [b, a]] as const) {
            row.quarantined = true;
            row.issues.push(`Dates overlap ${other.sheet} row ${other.sourceRow} for the same item.`);
          }
        }
      }
    }
  }
  return { ok: true, rows, blankLines };
}

// ---------------------------------------------------------------------------
// File
// ---------------------------------------------------------------------------

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Reads, checks and normalises one catalogue CSV file. */
export function importNdisCatalogueCsv(bytes: Uint8Array, expect: ImportExpectations): CatalogueImportResult {
  if (bytes.byteLength === 0) return { ok: false, issues: ["The file is empty."], sha256: null };
  if (bytes.byteLength > CATALOGUE_FILE_MAX_BYTES) {
    return { ok: false, issues: [`The file is larger than ${CATALOGUE_FILE_MAX_BYTES / 1024 / 1024} MB.`], sha256: null };
  }
  const actual = sha256(bytes);
  const expected = expect.expectedSha256.trim().toLowerCase();
  if (!SHA256_HEX.test(expected)) {
    return { ok: false, issues: ["Enter the file's SHA-256 from the official source pack (64 letters and digits)."], sha256: actual };
  }
  if (actual !== expected) {
    return {
      ok: false,
      issues: [`Checksum mismatch: this file's SHA-256 starts ${actual.slice(0, 12)}, the expected one starts ${expected.slice(0, 12)}. Use the original file.`],
      sha256: actual,
    };
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, issues: ["The file is not UTF-8 text. Export the CSV as UTF-8."], sha256: actual };
  }
  let records: string[][];
  try {
    records = parseCsv(text);
  } catch (error) {
    return { ok: false, issues: [`The CSV could not be read: ${(error as Error).message}`], sha256: actual };
  }
  if (records.length < 2) return { ok: false, issues: ["The file has no rows under the header."], sha256: actual };
  if (records.length - 1 > CATALOGUE_ROW_MAX) {
    return { ok: false, issues: [`The file has more than ${CATALOGUE_ROW_MAX} rows.`], sha256: actual };
  }
  const known = knownCatalogueSource(expect.sourceWorkbookSha256);
  if (known) {
    const expectationIssues = knownSourceExpectationIssues(known, expect);
    if (expectationIssues.length) return { ok: false, issues: expectationIssues, sha256: actual };
  }
  const [headers, ...body] = records;
  const normalised = normaliseCatalogueRows(headers, body.map((cells, index) => ({ line: index + 2, cells })));
  if (!normalised.ok) return { ok: false, issues: normalised.issues, sha256: actual };
  const { rows, blankLines } = normalised;

  const issues: string[] = [];
  if (rows.length !== expect.expectedRowCount) {
    issues.push(`Row count mismatch: the file has ${rows.length} rows, ${expect.expectedRowCount} were expected.`);
  }
  const sheetCounts: Record<string, number> = {};
  for (const row of rows) sheetCounts[row.sheet] = (sheetCounts[row.sheet] ?? 0) + 1;
  const expectedSheets = expect.expectedSheetCounts ?? known?.sheetCounts ?? null;
  if (expectedSheets) {
    const names = new Set([...Object.keys(expectedSheets), ...Object.keys(sheetCounts)]);
    for (const name of names) {
      const want = expectedSheets[name] ?? 0;
      const have = sheetCounts[name] ?? 0;
      if (want !== have) issues.push(`Sheet "${name}": the file has ${have} rows, ${want} were expected.`);
    }
  }
  if (known) issues.push(...knownSourceRowIssues(known, rows));
  if (issues.length) return { ok: false, issues, sha256: actual };

  const mapped = mapCatalogueColumns(headers);
  const used = new Set(mapped.ok ? Object.values(mapped.columns) : []);

  return {
    ok: true,
    sha256: actual,
    headers: [...headers],
    rows,
    sheetCounts,
    blankLines,
    errorRowCount: rows.filter((row) => row.issues.length > 0).length,
    quarantinedCount: rows.filter((row) => row.quarantined).length,
    warningCount: rows.reduce((total, row) => total + row.warnings.length, 0),
    digest: catalogueDigest(rows),
    unusedHeaders: headers.filter((_, index) => !used.has(index)),
    sourceCheck: known ? { sourceId: known.id, label: known.label, checks: knownSourceCheckSummary(known) } : null,
  };
}

/**
 * Distinct support items per registration group that are still in force when
 * the version starts: clean rows only, and rows that ended before the
 * version's start (legacy periods) are left out. An item with more than one
 * price period counts once. A group missing here has no item in this
 * catalogue, so it has no item code (R01: never generate one).
 */
export function catalogueGroupCounts(rows: CatalogueRow[], effectiveFrom: string): Record<string, number> {
  const codes = new Map<string, Set<string>>();
  for (const row of rows) {
    if (!row.group || row.issues.length || row.quarantined || !row.endDate || row.endDate < effectiveFrom) continue;
    const seen = codes.get(row.group) ?? new Set<string>();
    seen.add(row.code);
    codes.set(row.group, seen);
  }
  return Object.fromEntries([...codes].map(([group, seen]) => [group, seen.size]));
}

// ---------------------------------------------------------------------------
// Readback
// ---------------------------------------------------------------------------

/** The normalised fields a stored row must still match after readback. */
function normalisedSnapshot(row: CatalogueRow) {
  return JSON.stringify([
    row.id, row.line, row.sheet, row.sourceRow, row.code, row.name, row.group, row.groupName,
    row.category, row.categoryName, row.unit, row.quote, row.startDate, row.endDate,
    NDIS_PRICE_REGIONS.map((region) => row.prices[region]),
    NDIS_ITEM_FLAGS.map((flag) => row.flags[flag]),
    row.sourceType, row.cells, row.issues, row.quarantined, row.hash,
  ]);
}

/**
 * Validation readback: runs the parser again on the stored cells and checks
 * every stored row, the count, the sheet counts and the digest. Any
 * difference means the stored rows are not what was imported.
 */
export function verifyCatalogueReadback(
  version: {
    headers: string[];
    rowCount: number;
    digest: string;
    sheetCounts: Record<string, number>;
    effectiveFrom?: string;
    groupCounts?: Record<string, number>;
    sourceWorkbookSha256?: string | null;
    /** Layout the version was imported with. Another layout cannot be read back safely. */
    schemaVersion?: string;
  },
  stored: CatalogueRow[],
): { ok: true } | { ok: false; issues: string[] } {
  if (version.schemaVersion !== undefined && version.schemaVersion !== NDIS_CATALOGUE_SCHEMA_VERSION) {
    return {
      ok: false,
      issues: [`This version was imported with file layout ${version.schemaVersion || "(none)"}; BMS now reads ${NDIS_CATALOGUE_SCHEMA_VERSION}. Discard it and import the file again.`],
    };
  }
  const issues: string[] = [];
  if (stored.length !== version.rowCount) {
    issues.push(`Readback found ${stored.length} rows; ${version.rowCount} were imported.`);
  }
  const ordered = [...stored].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // Re-parse in file order so duplicate and overlap handling match the import.
  const fileOrder = [...stored].sort((a, b) => a.line - b.line);
  const again = normaliseCatalogueRows(version.headers, fileOrder.map((row) => ({ line: row.line, cells: row.cells })));
  if (!again.ok) return { ok: false, issues: [...issues, ...again.issues] };
  const expected = new Map(again.rows.map((row) => [row.id, normalisedSnapshot(row)]));
  let mismatched = 0;
  for (const row of ordered) {
    if (expected.get(row.id) !== normalisedSnapshot(row)) mismatched += 1;
  }
  if (mismatched) issues.push(`${mismatched} stored rows do not match their source cells.`);
  const sheetCounts: Record<string, number> = {};
  for (const row of stored) sheetCounts[row.sheet] = (sheetCounts[row.sheet] ?? 0) + 1;
  if (JSON.stringify(sortKeys(sheetCounts)) !== JSON.stringify(sortKeys(version.sheetCounts))) {
    issues.push("Rows per sheet changed since the import.");
  }
  if (version.groupCounts && version.effectiveFrom !== undefined
    && JSON.stringify(sortKeys(catalogueGroupCounts(again.rows, version.effectiveFrom))) !== JSON.stringify(sortKeys(version.groupCounts))) {
    issues.push("Items per registration group changed since the import.");
  }
  // A known official source is checked again on the rows as stored now.
  const known = knownCatalogueSource(version.sourceWorkbookSha256);
  if (known) issues.push(...knownSourceRowIssues(known, again.rows));
  // Digest from the cells as stored now, not from the stored hashes.
  if (catalogueDigest(again.rows) !== version.digest) issues.push("The rows' digest changed since the import.");
  return issues.length ? { ok: false, issues } : { ok: true };
}

function sortKeys(record: Record<string, number>): Array<[string, number]> {
  return Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}
