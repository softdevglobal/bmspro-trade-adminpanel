/**
 * Turns the official NDIS support catalogue workbook (.xlsx) into the CSV the
 * catalogue import reads (R01 page 8): a "Source Sheet" and "Source Row"
 * column in front of the workbook's own columns, one line per item row.
 *
 * Exact, not tidy. A cell is written as Excel shows it, and only these
 * display rules are applied:
 * - a whole number with a zero-padding format ("0000") gets its zeros back,
 *   so a group stored as 107 shows as 0107;
 * - a day number on a date-formatted cell becomes YYYY-MM-DD;
 * - a decimal within a millionth of a whole cent is written in dollars and
 *   cents (735.79999999999995 → 735.80); any other decimal is left as is,
 *   so the import refuses it rather than rounding it.
 * Text keeps its spaces and line breaks. Nothing else changes, so the import
 * still checks every cell itself.
 */

import JSZip from "jszip";

export const CATALOGUE_WORKBOOK_SHEETS = ["Current Support Items", "Legacy Support Items"] as const;

const MAX_WORKBOOK_BYTES = 30 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 120 * 1024 * 1024;
const MAX_ROWS_PER_SHEET = 5000;
/** The header row must name this column (compared lower-case). */
const HEADER_MARKER = "support item number";

export type CatalogueWorkbookCsv =
  | {
    ok: true;
    csv: string;
    /** The workbook's own headers (without Source Sheet and Source Row). */
    headers: string[];
    /** Item rows written per sheet. */
    sheetCounts: Record<string, number>;
    /** Empty rows skipped per sheet. */
    blankRows: Record<string, number>;
    /** Sheets in the workbook that were not read. */
    skippedSheets: string[];
  }
  | { ok: false; issues: string[] };

// ---------------------------------------------------------------------------
// XML helpers (tags may carry a namespace prefix such as x:row)
// ---------------------------------------------------------------------------

const tag = (name: string) => `(?:[\\w.-]+:)?${name}`;

function attr(attrs: string, name: string): string | undefined {
  return new RegExp(`(?:^|\\s)(?:[\\w.-]+:)?${name}="([^"]*)"`).exec(attrs)?.[1];
}

function decodeXml(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Excel's own escape for characters XML cannot hold: _x000D_ → carriage return, _x005F_ → "_". */
function decodeExcelEscapes(text: string): string {
  return text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/** All text runs of a shared or inline string, without phonetic hints. */
function stringText(xml: string): string {
  const withoutPhonetic = xml.replace(new RegExp(`<${tag("rPh")}\\b[\\s\\S]*?</${tag("rPh")}>`, "g"), "");
  const runs = [...withoutPhonetic.matchAll(new RegExp(`<${tag("t")}\\b[^>/]*(?:/>|>([\\s\\S]*?)</${tag("t")}>)`, "g"))];
  return decodeExcelEscapes(decodeXml(runs.map((run) => run[1] ?? "").join("")));
}

function columnIndex(ref: string): number | null {
  const letters = /^([A-Z]{1,3})\d+$/.exec(ref)?.[1];
  if (!letters) return null;
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

// ---------------------------------------------------------------------------
// Number display
// ---------------------------------------------------------------------------

const BUILT_IN_DATE_FORMATS = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

type NumberFormat = { kind: "date" } | { kind: "zeros"; width: number } | { kind: "plain" };

function readNumberFormats(stylesXml: string): (style: number) => NumberFormat {
  const custom = new Map<number, string>();
  for (const match of stylesXml.matchAll(new RegExp(`<${tag("numFmt")}\\b([^>]*?)/?>`, "g"))) {
    custom.set(Number(attr(match[1], "numFmtId")), decodeXml(attr(match[1], "formatCode") ?? ""));
  }
  const cellXfs = new RegExp(`<${tag("cellXfs")}\\b[^>]*>([\\s\\S]*?)</${tag("cellXfs")}>`).exec(stylesXml)?.[1] ?? "";
  const formatIds = [...cellXfs.matchAll(new RegExp(`<${tag("xf")}\\b([^>]*?)/?>`, "g"))].map((match) => Number(attr(match[1], "numFmtId") ?? 0));
  return (style) => {
    const id = formatIds[style];
    if (id === undefined) return { kind: "plain" };
    if (BUILT_IN_DATE_FORMATS.has(id)) return { kind: "date" };
    const code = custom.get(id);
    if (!code) return { kind: "plain" };
    if (/^0+$/.test(code)) return { kind: "zeros", width: code.length };
    const bare = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
    return /[dy]/i.test(bare) ? { kind: "date" } : { kind: "plain" };
  };
}

/** Excel day number → YYYY-MM-DD, or null when it is not a whole day in range. */
function excelDay(value: number, date1904: boolean): string | null {
  if (!Number.isInteger(value) || value < (date1904 ? 0 : 61) || value > 2958465) return null;
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  return new Date(epoch + value * 86_400_000).toISOString().slice(0, 10);
}

function numberText(raw: string, format: NumberFormat, date1904: boolean): string {
  const text = raw.trim();
  if (!/^-?\d+(?:\.\d+)?(?:E[+-]?\d+)?$/i.test(text)) return raw;
  const value = Number(text);
  if (!Number.isFinite(value)) return raw;
  if (format.kind === "date") return excelDay(value, date1904) ?? raw;
  if (Number.isSafeInteger(value)) {
    const whole = String(value);
    return format.kind === "zeros" && value >= 0 ? whole.padStart(format.width, "0") : whole;
  }
  const cents = Math.round(value * 100);
  if (!Number.isSafeInteger(cents) || Math.abs(value * 100 - cents) > 1e-6) return raw;
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// Workbook
// ---------------------------------------------------------------------------

function csvLine(cells: string[]): string {
  return cells.map((cell) => `"${cell.replace(/"/g, "\"\"")}"`).join(",");
}

/** Reads the named sheets of the catalogue workbook into the import CSV. */
export async function catalogueWorkbookToCsv(
  bytes: Uint8Array,
  sheetNames: readonly string[] = CATALOGUE_WORKBOOK_SHEETS,
): Promise<CatalogueWorkbookCsv> {
  if (bytes.byteLength === 0) return { ok: false, issues: ["The workbook is empty."] };
  if (bytes.byteLength > MAX_WORKBOOK_BYTES) return { ok: false, issues: ["The workbook is larger than 30 MB."] };
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    return { ok: false, issues: ["This is not an .xlsx workbook. Use the original Excel file, not a PDF or an .xls."] };
  }
  let unpacked = 0;
  zip.forEach((_, file) => {
    unpacked += (file as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
  });
  if (unpacked > MAX_UNCOMPRESSED_BYTES) return { ok: false, issues: ["The workbook is too large once unpacked."] };

  const read = async (path: string) => (await zip.file(path)?.async("string")) ?? null;
  const workbook = await read("xl/workbook.xml");
  if (!workbook) return { ok: false, issues: ["This is not an Excel workbook (no xl/workbook.xml)."] };
  const date1904 = /<(?:[\w.-]+:)?workbookPr\b[^>]*\bdate1904="(?:1|true)"/.test(workbook);

  const rels = (await read("xl/_rels/workbook.xml.rels")) ?? "";
  const targets = new Map<string, string>();
  for (const match of rels.matchAll(new RegExp(`<${tag("Relationship")}\\b([^>]*?)/?>`, "g"))) {
    const id = attr(match[1], "Id");
    const target = attr(match[1], "Target");
    if (id && target) targets.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`);
  }
  const formatFor = readNumberFormats((await read("xl/styles.xml")) ?? "");
  const sharedXml = (await read("xl/sharedStrings.xml")) ?? "";
  const shared = [...sharedXml.matchAll(new RegExp(`<${tag("si")}\\b[^>]*>([\\s\\S]*?)</${tag("si")}>`, "g"))].map((match) => stringText(match[1]));

  const sheets = new Map<string, string | undefined>();
  for (const match of workbook.matchAll(new RegExp(`<${tag("sheet")}\\b([^>]*?)/?>`, "g"))) {
    sheets.set(decodeXml(attr(match[1], "name") ?? ""), targets.get(attr(match[1], "id") ?? ""));
  }

  const issues: string[] = [];
  const missing = sheetNames.filter((name) => !sheets.has(name));
  if (missing.length) {
    return { ok: false, issues: [`The workbook has no sheet named ${missing.map((name) => `"${name}"`).join(", ")}. Its sheets are: ${[...sheets.keys()].map((name) => `"${name}"`).join(", ")}.`] };
  }

  let headers: string[] | null = null;
  const lines: string[] = [];
  const sheetCounts: Record<string, number> = {};
  const blankRows: Record<string, number> = {};

  for (const sheetName of sheetNames) {
    const path = sheets.get(sheetName);
    const xml = path ? await read(path) : null;
    if (!xml) {
      issues.push(`Sheet "${sheetName}" could not be read from the workbook.`);
      continue;
    }
    if (xml.includes("<![CDATA[")) {
      issues.push(`Sheet "${sheetName}" uses a form this reader does not support (CDATA). Save the workbook again in Excel.`);
      continue;
    }
    const sheetData = new RegExp(`<${tag("sheetData")}\\b[^>]*>([\\s\\S]*?)</${tag("sheetData")}>`).exec(xml)?.[1] ?? "";
    let sheetHeaders: string[] | null = null;
    let lastRow = 0;
    sheetCounts[sheetName] = 0;
    blankRows[sheetName] = 0;

    for (const rowMatch of sheetData.matchAll(new RegExp(`<${tag("row")}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${tag("row")}>)`, "g"))) {
      const rowText = attr(rowMatch[1], "r");
      const rowNumber = rowText === undefined ? lastRow + 1 : Number(rowText);
      if (!Number.isInteger(rowNumber) || rowNumber <= lastRow) {
        issues.push(`Sheet "${sheetName}": row number ${rowText ?? "(none)"} is out of order.`);
        break;
      }
      lastRow = rowNumber;
      const cells: string[] = [];
      let position = 0;
      for (const cellMatch of (rowMatch[2] ?? "").matchAll(new RegExp(`<${tag("c")}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${tag("c")}>)`, "g"))) {
        const cellAttrs = cellMatch[1];
        const inner = cellMatch[2] ?? "";
        const ref = attr(cellAttrs, "r");
        const index = ref === undefined ? position : columnIndex(ref);
        if (index === null || index < position) {
          issues.push(`Sheet "${sheetName}" row ${rowNumber}: cell reference ${ref} is not in order.`);
          continue;
        }
        position = index + 1;
        const type = attr(cellAttrs, "t");
        const v = new RegExp(`<${tag("v")}\\b[^>]*>([\\s\\S]*?)</${tag("v")}>`).exec(inner)?.[1];
        let value: string;
        if (type === "inlineStr") value = stringText(inner);
        else if (v === undefined) value = "";
        else if (type === "s") {
          const at = Number(v);
          if (!Number.isInteger(at) || shared[at] === undefined) {
            issues.push(`Sheet "${sheetName}" row ${rowNumber}: shared text ${v} is missing from the workbook.`);
            value = "";
          } else value = shared[at];
        } else if (type === "str" || type === "e") value = decodeExcelEscapes(decodeXml(v));
        else if (type === "b") value = v === "1" ? "TRUE" : "FALSE";
        else if (type === "d") value = /^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.0+)?Z?)?$/.exec(v)?.[1] ?? decodeXml(v);
        else value = numberText(decodeXml(v), formatFor(Number(attr(cellAttrs, "s") ?? 0)), date1904);
        cells[index] = value;
      }
      const row = Array.from(cells, (cell) => cell ?? "");
      if (row.every((cell) => cell.trim() === "")) {
        if (sheetHeaders) blankRows[sheetName] += 1;
        continue;
      }
      if (!sheetHeaders) {
        let width = row.length;
        while (width > 0 && row[width - 1].trim() === "") width -= 1;
        sheetHeaders = row.slice(0, width);
        if (!sheetHeaders.some((header) => header.trim().toLowerCase() === HEADER_MARKER)) {
          issues.push(`Sheet "${sheetName}": the first row with text (row ${rowNumber}) is not the header; it has no "Support Item Number" column.`);
          break;
        }
        continue;
      }
      const beyond = row.slice(sheetHeaders.length).findIndex((cell) => cell.trim() !== "");
      if (beyond >= 0) {
        issues.push(`Sheet "${sheetName}" row ${rowNumber}: has a value in column ${sheetHeaders.length + beyond + 1}, which has no header.`);
        continue;
      }
      if (sheetCounts[sheetName] >= MAX_ROWS_PER_SHEET) {
        issues.push(`Sheet "${sheetName}" has more than ${MAX_ROWS_PER_SHEET} rows.`);
        break;
      }
      const padded = Array.from({ length: sheetHeaders.length }, (_, index) => row[index] ?? "");
      lines.push(csvLine([sheetName, String(rowNumber), ...padded]));
      sheetCounts[sheetName] += 1;
    }
    if (!sheetHeaders) {
      issues.push(`Sheet "${sheetName}" has no rows.`);
      continue;
    }
    if (!headers) headers = sheetHeaders;
    else if (JSON.stringify(headers) !== JSON.stringify(sheetHeaders)) {
      issues.push(`Sheet "${sheetName}" has different columns from "${sheetNames[0]}". Both sheets must have the same headers in the same order.`);
    }
  }
  if (!headers) issues.push("No sheet had a header row.");
  if (issues.length || !headers) return { ok: false, issues };

  return {
    ok: true,
    csv: [csvLine(["Source Sheet", "Source Row", ...headers]), ...lines].join("\r\n") + "\r\n",
    headers,
    sheetCounts,
    blankRows,
    skippedSheets: [...sheets.keys()].filter((name) => !sheetNames.includes(name)),
  };
}
