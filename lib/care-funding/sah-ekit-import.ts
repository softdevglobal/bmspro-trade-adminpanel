/**
 * Import the Support at Home Services Australia eKit v1.4 reference workbook.
 *
 * The archive is pinned to the file supplied for this implementation. Its
 * reference workbook checksum, tracker version/date, sheet headers and row
 * counts are all checked before any row is stored. These rows are reference
 * data only: importing them does not make a service eligible or create an
 * invoice/claim.
 */

import { createHash } from "node:crypto";

import JSZip from "jszip";

import { catalogueDigest, catalogueRowHash, catalogueRowId, parseCsv, type CatalogueRow } from "@/lib/care-funding/catalogue-import";
import {
  SAH_EKIT_SOURCE_PAGE,
  SAH_EKIT_V1_4_ARCHIVE_SHA256,
  SAH_EKIT_V1_4_EFFECTIVE_FROM,
  SAH_EKIT_V1_4_ROW_COUNT,
  SAH_EKIT_V1_4_SCHEMA_VERSION,
  SAH_EKIT_V1_4_SHEET_COUNTS,
  SAH_EKIT_V1_4_WORKBOOK_SHA256,
} from "@/lib/care-funding/sah-taxonomy";
import { sahRelationshipIssues, sahServicesFromRows } from "@/lib/care-funding/sah-reference";

export { SAH_EKIT_SOURCE_PAGE };

const MAX_UNCOMPRESSED_BYTES = 120 * 1024 * 1024;
const MAX_ROWS_PER_SHEET = 5000;
const REQUIRED_SHEET_HEADERS: Record<string, string[]> = {
  "Claim Validation Data": [
    "Classification", "Service Group", "Service Type", "Service", "Item Data (per Service per Item)",
    "Data Field", "Mandatory (System)", "Configurability", "Business Rule",
  ],
  "SaH Service List": [
    "Program/ Program ID", "Service Group/ Service Group ID", "Classification Type", "Classification", "Service Type",
    "Business Service Type ID", "Service", "Business Service ID", "Service Attributes", "Attribute Value", "Mandatory", "Business Rules",
  ],
  "Home Support Item List": [
    "Classification", "Service Group", "Service Type", "Service", "Business Service ID", "Item Data (per Service per Item)",
    "List Value", "Item ID", "Unit Type", "Freetext field",
  ],
  "AT-HM Item List": ["Service", "Function", "Business Function ID", "Item Description", "Business Item ID", "Freetext field", "Unit Type"],
  "Wraparound List": ["Service", "Wraparound Item ID", "Wraparound Description", "Unit Type", "Freetext field"],
  "Health Professional Type": [
    "Classification", "Service Group", "Service Type", "Service", "Business Service ID", "Health Professional Type", "Health Professional Type Code", "Freetext field",
  ],
};

type SheetData = { headers: string[]; rows: Array<{ sourceRow: number; cells: string[] }>; blankRows: number };
export type SahEkitImport = {
  sha256: string;
  workbookSha256: string;
  rows: CatalogueRow[];
  sheetHeaders: Record<string, string[]>;
  sheetCounts: Record<string, number>;
  blankLines: number;
  digest: string;
  sourceCheck: { sourceId: string; label: string; checks: string[] };
};
export type SahEkitImportResult = { ok: true; data: SahEkitImport } | { ok: false; sha256: string | null; issues: string[] };

const tag = (name: string) => `(?:[\\w.-]+:)?${name}`;

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function attr(attrs: string, name: string): string | undefined {
  return new RegExp(`(?:^|\\s)(?:[\\w.-]+:)?${name}="([^"]*)"`).exec(attrs)?.[1];
}

function decodeXml(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal: string) => String.fromCodePoint(Number(decimal)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

function textRuns(xml: string): string {
  const withoutPhonetics = xml.replace(new RegExp(`<${tag("rPh")}\\b[\\s\\S]*?</${tag("rPh")}>`, "g"), "");
  const runs = [...withoutPhonetics.matchAll(new RegExp(`<${tag("t")}\\b[^>/]*(?:/>|>([\\s\\S]*?)</${tag("t")}>)`, "g"))];
  return decodeXml(runs.map((run) => run[1] ?? "").join("")).replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

function columnIndex(reference: string): number | null {
  const letters = /^([A-Z]{1,3})\d+$/.exec(reference)?.[1];
  if (!letters) return null;
  let result = 0;
  for (const letter of letters) result = result * 26 + letter.charCodeAt(0) - 64;
  return result - 1;
}

function normalizeZipPath(path: string): string {
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

function excelDate(serial: number): string | null {
  if (!Number.isInteger(serial) || serial < 61 || serial > 2958465) return null;
  return new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000).toISOString().slice(0, 10);
}

async function workbookSheets(bytes: Uint8Array): Promise<{ names: string[]; read: (name: string, headerRowNumber?: number) => Promise<SheetData | null> }> {
  const zip = await JSZip.loadAsync(bytes);
  const read = async (path: string) => (await zip.file(path)?.async("string")) ?? null;
  const workbook = await read("xl/workbook.xml");
  const relationships = await read("xl/_rels/workbook.xml.rels");
  if (!workbook || !relationships) throw new Error("The eKit reference workbook has no workbook index.");

  const relationshipTargets = new Map<string, string>();
  for (const match of relationships.matchAll(new RegExp(`<${tag("Relationship")}\\b([^>]*?)/?>`, "g"))) {
    const id = attr(match[1], "Id");
    const target = attr(match[1], "Target");
    if (id && target) relationshipTargets.set(id, normalizeZipPath(target.startsWith("/") ? target : `xl/${target}`));
  }

  const sharedXml = (await read("xl/sharedStrings.xml")) ?? "";
  const shared = [...sharedXml.matchAll(new RegExp(`<${tag("si")}\\b[^>]*>([\\s\\S]*?)</${tag("si")}>`, "g"))]
    .map((match) => textRuns(match[1]));
  const sheets = new Map<string, string>();
  for (const match of workbook.matchAll(new RegExp(`<${tag("sheet")}\\b([^>]*?)/?>`, "g"))) {
    const name = decodeXml(attr(match[1], "name") ?? "");
    const target = relationshipTargets.get(attr(match[1], "id") ?? "");
    if (name && target) sheets.set(name, target);
  }

  async function readSheet(name: string, headerRowNumber = 1): Promise<SheetData | null> {
    const path = sheets.get(name);
    const xml = path ? await read(path) : null;
    if (!xml) return null;
    const sheetData = new RegExp(`<${tag("sheetData")}\\b[^>]*>([\\s\\S]*?)</${tag("sheetData")}>`).exec(xml)?.[1] ?? "";
    const parsed: Array<{ sourceRow: number; cells: string[] }> = [];
    let previousRow = 0;
    for (const rowMatch of sheetData.matchAll(new RegExp(`<${tag("row")}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${tag("row")}>)`, "g"))) {
      const rowValue = attr(rowMatch[1], "r");
      const sourceRow = rowValue === undefined ? previousRow + 1 : Number(rowValue);
      if (!Number.isInteger(sourceRow) || sourceRow <= previousRow) throw new Error(`Sheet "${name}" has an invalid row number.`);
      previousRow = sourceRow;
      const cells: string[] = [];
      let position = 0;
      for (const cellMatch of (rowMatch[2] ?? "").matchAll(new RegExp(`<${tag("c")}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${tag("c")}>)`, "g"))) {
        const attributes = cellMatch[1];
        const inner = cellMatch[2] ?? "";
        const reference = attr(attributes, "r");
        const index = reference === undefined ? position : columnIndex(reference);
        if (index === null || index < position) throw new Error(`Sheet "${name}" row ${sourceRow} has cells out of order.`);
        position = index + 1;
        const type = attr(attributes, "t");
        const value = new RegExp(`<${tag("v")}\\b[^>]*>([\\s\\S]*?)</${tag("v")}>`).exec(inner)?.[1];
        let cell = "";
        if (type === "inlineStr") cell = textRuns(inner);
        else if (value !== undefined && type === "s") {
          const sharedIndex = Number(value);
          if (!Number.isInteger(sharedIndex) || shared[sharedIndex] === undefined) throw new Error(`Sheet "${name}" row ${sourceRow} references missing shared text.`);
          cell = shared[sharedIndex];
        } else if (value !== undefined) cell = decodeXml(value);
        cells[index] = cell;
      }
      let width = cells.length;
      while (width > 0 && (cells[width - 1] ?? "").trim() === "") width -= 1;
      parsed.push({ sourceRow, cells: cells.slice(0, width) });
      if (parsed.length > MAX_ROWS_PER_SHEET + 10) throw new Error(`Sheet "${name}" is too large.`);
    }

    const first = parsed.findIndex((row) => row.sourceRow === headerRowNumber && row.cells.some((cell) => cell.trim() !== ""));
    if (first < 0) return null;
    const rawHeaders = parsed[first].cells;
    const columns = Array.from({ length: rawHeaders.length }, (_, index) => index).filter((index) => Boolean(rawHeaders[index]?.trim()));
    const blankHeaderColumns = Array.from({ length: rawHeaders.length }, (_, index) => index).filter((index) => !rawHeaders[index]?.trim());
    const headers = columns.map((index) => rawHeaders[index]);
    const rows: Array<{ sourceRow: number; cells: string[] }> = [];
    let blankRows = 0;
    for (const row of parsed.slice(first + 1)) {
      if (row.cells.every((cell) => cell.trim() === "")) {
        blankRows += 1;
        continue;
      }
      if (row.cells.slice(rawHeaders.length).some((cell) => cell.trim() !== "")) {
        throw new Error(`Sheet "${name}" row ${row.sourceRow} has values without a column heading.`);
      }
      const dataInBlankHeader = blankHeaderColumns.some((index) => (row.cells[index] ?? "").trim());
      if (dataInBlankHeader) throw new Error(`Sheet "${name}" row ${row.sourceRow} has data in a blank-heading column.`);
      rows.push({ sourceRow: row.sourceRow, cells: columns.map((index) => row.cells[index] ?? "") });
    }
    return { headers, rows, blankRows };
  }

  return { names: [...sheets.keys()], read: readSheet };
}

function headerIndex(headers: string[], candidate: string): number | null {
  const found = headers.indexOf(candidate);
  return found < 0 ? null : found;
}

function cellByHeader(headers: string[], cells: string[], candidates: string[]): string {
  for (const candidate of candidates) {
    const index = headerIndex(headers, candidate);
    if (index !== null && cells[index]?.trim()) return cells[index].trim();
  }
  return "";
}

function codeHeader(sheet: string): string | null {
  switch (sheet) {
    case "SaH Service List": return "Business Service ID";
    case "Home Support Item List": return "Item ID";
    case "AT-HM Item List": return "Business Item ID";
    case "Wraparound List": return "Wraparound Item ID";
    case "Health Professional Type": return "Health Professional Type Code";
    case "Claim Validation Data": return "Data Field";
    default: return null;
  }
}

function displayName(sheet: string, headers: string[], cells: string[], code: string): string {
  const candidates: Record<string, string[]> = {
    "SaH Service List": ["Service", "Service Type", "Business Service ID"],
    "Home Support Item List": ["List Value", "Service", "Item ID"],
    "AT-HM Item List": ["Item Description", "Service", "Business Item ID"],
    "Wraparound List": ["Wraparound Description", "Wraparound Item ID"],
    "Health Professional Type": ["Health Professional Type", "Health Professional Type Code"],
    "Claim Validation Data": ["Data Field", "Service", "Service Type"],
  };
  return cellByHeader(headers, cells, candidates[sheet] ?? []) || code;
}

function mapSahRow(sheet: string, sourceRow: number, line: number, headers: string[], cells: string[]): CatalogueRow {
  const codeColumn = codeHeader(sheet);
  const code = codeColumn ? cellByHeader(headers, cells, [codeColumn]) : "";
  const sourceCode = code || `${sheet}:${sourceRow}`;
  const group = cellByHeader(headers, cells, ["Service Type", "Function", "Item Data (per Service per Item)"]);
  const groupName = cellByHeader(headers, cells, ["Service", "Function", "List Value"]);
  const category = cellByHeader(headers, cells, ["Classification", "Service Group", "Program/ Program ID"]);
  return {
    id: catalogueRowId(sheet, sourceRow),
    line,
    sheet,
    sourceRow,
    code: sourceCode,
    name: displayName(sheet, headers, cells, sourceCode),
    group: group || null,
    groupName: groupName || null,
    category: category || null,
    categoryName: null,
    unit: null,
    quote: null,
    startDate: null,
    endDate: null,
    prices: { NATIONAL: null, REMOTE: null, VERY_REMOTE: null },
    flags: { nonFaceToFace: null, providerTravel: null, shortNoticeCancel: null, ndiaRequestedReport: null, irregularSil: null },
    sourceType: `SAH:${sheet}`,
    cells: [...cells],
    issues: [],
    warnings: [],
    quarantined: false,
    hash: catalogueRowHash(sheet, sourceRow, cells),
  };
}

function safeUtf8(bytes: Uint8Array, fileName: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${fileName} is not UTF-8 text.`);
  }
}

export async function importSahEkitZip(
  bytes: Uint8Array,
  expect: { expectedSha256: string; expectedRowCount: number; expectedSheetCounts: Record<string, number> | null },
): Promise<SahEkitImportResult> {
  if (!bytes.byteLength) return { ok: false, sha256: null, issues: ["The eKit archive is empty."] };
  if (bytes.byteLength > 6 * 1024 * 1024) return { ok: false, sha256: null, issues: ["The eKit archive is larger than 6 MB."] };
  const actualArchiveHash = sha256(bytes);
  if (actualArchiveHash !== expect.expectedSha256.toLowerCase()) {
    return { ok: false, sha256: actualArchiveHash, issues: ["The ZIP checksum does not match the selected archive."] };
  }
  if (actualArchiveHash !== SAH_EKIT_V1_4_ARCHIVE_SHA256) {
    return { ok: false, sha256: actualArchiveHash, issues: ["This is not the pinned Services Australia Support at Home eKit v1.4 archive."] };
  }

  try {
    const archive = await JSZip.loadAsync(bytes);
    let unpackedBytes = 0;
    archive.forEach((_, file) => {
      unpackedBytes += (file as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
    });
    if (unpackedBytes > MAX_UNCOMPRESSED_BYTES) throw new Error("The eKit archive is too large after extraction.");

    const workbookEntry = archive.file(/(^|\/)support-at-home-reference-data-v1\.4-ekit\.xlsx$/i)[0];
    if (!workbookEntry) throw new Error("The eKit v1.4 reference workbook is missing from the archive.");
    const workbookBytes = await workbookEntry.async("uint8array");
    const workbookHash = sha256(workbookBytes);
    if (workbookHash !== SAH_EKIT_V1_4_WORKBOOK_SHA256) throw new Error("The reference workbook checksum does not match eKit v1.4.");

    const workbook = await workbookSheets(workbookBytes);
    const tracker = await workbook.read("Version Tracker", 2);
    const trackerRow = tracker?.rows.find((row) => row.cells[0]?.trim() === "1.4");
    if (!trackerRow || excelDate(Number(trackerRow.cells[1])) !== SAH_EKIT_V1_4_EFFECTIVE_FROM
      || !trackerRow.cells[2]?.includes("Personal Care")) {
      throw new Error("The workbook tracker does not identify eKit v1.4 dated 1 October 2026.");
    }

    const sheetHeaders: Record<string, string[]> = {};
    const sheetCounts: Record<string, number> = {};
    const rows: CatalogueRow[] = [];
    let blankLines = 0;
    for (const [sheet, expectedCount] of Object.entries(SAH_EKIT_V1_4_SHEET_COUNTS)) {
      const data = await workbook.read(sheet);
      if (!data) throw new Error(`The eKit workbook is missing the "${sheet}" sheet.`);
      const expectedHeaders = REQUIRED_SHEET_HEADERS[sheet];
      if (JSON.stringify(data.headers) !== JSON.stringify(expectedHeaders)) {
        throw new Error(`The "${sheet}" sheet columns do not match the v1.4 reference layout: ${JSON.stringify(data.headers)}.`);
      }
      const sheetRows = data.rows.filter((row) => !(sheet === "Claim Validation Data"
        && row.cells[0]?.trim() === "Home" && row.cells.slice(1).every((cell) => cell.trim() === "")));
      if (sheetRows.length !== expectedCount) throw new Error(`The "${sheet}" sheet has ${sheetRows.length} data rows; eKit v1.4 has ${expectedCount}.`);
      sheetHeaders[sheet] = data.headers;
      sheetCounts[sheet] = sheetRows.length;
      blankLines += data.blankRows;
      for (const row of sheetRows) rows.push(mapSahRow(sheet, row.sourceRow, rows.length + 2, data.headers, row.cells));
    }
    if (rows.length !== SAH_EKIT_V1_4_ROW_COUNT || expect.expectedRowCount !== SAH_EKIT_V1_4_ROW_COUNT) {
      throw new Error(`The eKit row count must be ${SAH_EKIT_V1_4_ROW_COUNT}.`);
    }
    const relationshipIssues = sahRelationshipIssues(sheetHeaders, rows);
    if (relationshipIssues.length) throw new Error(relationshipIssues.join(" "));
    const services = sahServicesFromRows(sheetHeaders, rows);
    if (services.length !== 56) throw new Error(`The eKit service relationship table has ${services.length} coded services; expected 56.`);
    const incompleteServices = services.filter((service) =>
      !service.serviceName || !service.serviceType
      || (!service.contributionCategory && !["Equipment and Products", "Home Adjustments"].includes(service.serviceType)),
    );
    if (incompleteServices.length) {
      throw new Error(`Coded eKit services are missing reference fields: ${incompleteServices.map((service) => `${service.businessServiceId} (name ${Boolean(service.serviceName)}, type ${Boolean(service.serviceType)}, contribution category ${Boolean(service.contributionCategory)})`).join(", ")}.`);
    }
    if (!expect.expectedSheetCounts || JSON.stringify(Object.fromEntries(Object.entries(expect.expectedSheetCounts).sort()))
      !== JSON.stringify(Object.fromEntries(Object.entries(SAH_EKIT_V1_4_SHEET_COUNTS).sort()))) {
      throw new Error("The expected row counts must match the six eKit v1.4 reference sheets.");
    }

    const templateEntry = archive.file(/(^|\/)bulk-invoice-template\.csv$/i)[0];
    const sampleEntry = archive.file(/(^|\/)sample-csv-upload\.csv$/i)[0];
    if (!templateEntry || !sampleEntry) throw new Error("The eKit archive is missing its bulk invoice template or sample upload.");
    const templateRows = parseCsv(safeUtf8(await templateEntry.async("uint8array"), "bulk-invoice-template.csv"));
    const sampleRows = parseCsv(safeUtf8(await sampleEntry.async("uint8array"), "sample-csv-upload.csv"));
    if (!templateRows.length || sampleRows.length < 2 || templateRows[0].length !== 25
      || JSON.stringify(templateRows[0]) !== JSON.stringify(sampleRows[0])
      || [...templateRows, ...sampleRows].some((row) => row.length !== 25)) {
      throw new Error("The eKit invoice template and sample upload do not match their 25-column layout.");
    }

    return {
      ok: true,
      data: {
        sha256: actualArchiveHash,
        workbookSha256: workbookHash,
        rows,
        sheetHeaders,
        sheetCounts,
        blankLines,
        digest: catalogueDigest(rows),
        sourceCheck: {
          sourceId: "services-australia-sah-ekit-v1.4",
          label: "Services Australia Support at Home eKit v1.4",
          checks: [
            "Pinned eKit archive SHA-256 matched.",
            "Reference workbook SHA-256 matched.",
            "Version Tracker confirmed v1.4 effective 1 October 2026.",
            `${rows.length} rows matched across all six required reference sheets.`,
            `${services.length} coded services and all service/item relationships were checked.`,
            "The 25-column invoice template matched the supplied sample upload.",
          ],
        },
      },
    };
  } catch (error) {
    return { ok: false, sha256: actualArchiveHash, issues: [error instanceof Error ? error.message : "The eKit archive could not be read."] };
  }
}

export function verifySahEkitReadback(
  version: { schemaVersion: string; rowCount: number; digest: string; sheetCounts: Record<string, number>; sheetHeaders?: Record<string, string[]> },
  stored: CatalogueRow[],
): { ok: boolean; issues: string[] } {
  const issues: string[] = [];
  if (version.schemaVersion !== SAH_EKIT_V1_4_SCHEMA_VERSION) issues.push("The stored version uses an unsupported Support at Home layout.");
  if (stored.length !== version.rowCount || stored.length !== SAH_EKIT_V1_4_ROW_COUNT) issues.push("Stored row count does not match the imported eKit version.");
  const actualCounts: Record<string, number> = {};
  const verified: CatalogueRow[] = [];
  for (const row of stored) {
    actualCounts[row.sheet] = (actualCounts[row.sheet] ?? 0) + 1;
    const headers = version.sheetHeaders?.[row.sheet];
    if (!headers || row.cells.length !== headers.length) {
      issues.push(`${row.sheet} row ${row.sourceRow} has no matching stored header layout.`);
      continue;
    }
    const rebuilt = mapSahRow(row.sheet, row.sourceRow, row.line, headers, row.cells);
    if (JSON.stringify(rebuilt) !== JSON.stringify(row)) issues.push(`${row.sheet} row ${row.sourceRow} differs from its source-cell record.`);
    verified.push(rebuilt);
  }
  if (JSON.stringify(Object.fromEntries(Object.entries(actualCounts).sort()))
    !== JSON.stringify(Object.fromEntries(Object.entries(SAH_EKIT_V1_4_SHEET_COUNTS).sort()))) {
    issues.push("Stored rows do not match the six expected eKit sheet counts.");
  }
  if (catalogueDigest(verified) !== version.digest) issues.push("The stored eKit row digest does not match the imported digest.");
  return { ok: issues.length === 0, issues };
}
