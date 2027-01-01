/** Current myplace bulk upload fields and portal download readers (C04). */
export const NDIS_BULK_CSV_VERSION = "myplace-bulk-2026-12";
export const NDIS_BULK_CSV_HEADERS = [
  "RegistrationNumber", "NDISNumber", "SupportsDeliveredFrom", "SupportsDeliveredTo",
  "SupportNumber", "ClaimReference", "Quantity", "Hours", "UnitPrice", "GSTCode",
  "AuthorisedBy", "Participant Approved", "InKind Funding Program", "ClaimType",
  "CancellationReason", "ABN of Support Provider",
] as const;

export type NdisBulkCsvLine = {
  registrationNumber: string;
  ndisNumber: string;
  serviceDate: string;
  itemCode: string;
  claimReference: string;
  minutes: number;
  unitPriceCents: number;
  gstCode: "P1" | "P2" | "P5";
  providerAbn: string;
};

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function buildNdisBulkCsv(lines: readonly NdisBulkCsvLine[]): string {
  if (lines.length < 1 || lines.length > 5000) throw new Error("NDIA bulk files must contain between 1 and 5000 claims.");
  const rows = [NDIS_BULK_CSV_HEADERS.map(csvCell).join(",")];
  for (const line of lines) {
    if (!/^\d{9,30}$/.test(line.registrationNumber)) throw new Error("Provider registration number must contain digits only.");
    if (!/^43\d{7,18}$/.test(line.ndisNumber)) throw new Error("Participant NDIS number must start with 43 and contain 9 to 20 digits.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(line.serviceDate) || !/^\d{2}_\d{3}_\d{4}_\d_\d$/.test(line.itemCode)) {
      throw new Error("The service date or NDIS support item is not in the bulk file format.");
    }
    if (!/^[A-Za-z0-9/_-]{1,50}$/.test(line.claimReference)) throw new Error("Claim reference is not accepted by the NDIA template.");
    if (!Number.isInteger(line.minutes) || line.minutes < 1 || line.minutes > 1440) throw new Error("Delivered hours must be between 1 minute and 24 hours.");
    if (!Number.isSafeInteger(line.unitPriceCents) || line.unitPriceCents < 1 || line.unitPriceCents > 9_999_999_999) throw new Error("Unit price is outside the portal format.");
    if (line.providerAbn && !/^\d{11}$/.test(line.providerAbn)) throw new Error("Provider ABN must contain 11 digits.");
    const values = [
      line.registrationNumber, line.ndisNumber, line.serviceDate, line.serviceDate,
      line.itemCode, line.claimReference, "", `${String(Math.floor(line.minutes / 60)).padStart(3, "0")}:${String(line.minutes % 60).padStart(2, "0")}`,
      (line.unitPriceCents / 100).toFixed(2), line.gstCode, "", "", "", "", "", line.providerAbn,
    ];
    rows.push(values.map(csvCell).join(","));
  }
  return `${rows.join("\r\n")}\r\n`;
}

export function parseCsv(text: string): string[][] {
  const source = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell.length === 0) quoted = true;
    else if (char === ",") { row.push(cell); cell = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      row.push(cell); cell = "";
      if (row.some((part) => part.trim())) rows.push(row);
      row = [];
    } else cell += char;
  }
  if (quoted) throw new Error("The CSV has an unclosed quoted field.");
  if (cell.length || row.length) { row.push(cell); if (row.some((part) => part.trim())) rows.push(row); }
  return rows;
}

function headerMap(header: string[]): Map<string, number> {
  const result = new Map<string, number>();
  header.forEach((value, index) => {
    const key = value.trim().toLowerCase();
    if (!key || result.has(key)) throw new Error("The CSV has a blank or duplicate column name.");
    result.set(key, index);
  });
  return result;
}

function value(row: string[], headers: Map<string, number>, name: string): string {
  const index = headers.get(name.toLowerCase());
  return index === undefined ? "" : (row[index] ?? "").trim();
}

export type NdisPortalResultRow = { paymentRequestNumber: string; claimReference: string; status: string; claimNumber: string | null };
export function parseNdisPortalResults(text: string): NdisPortalResultRow[] {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error("The portal results CSV has no claim rows.");
  const headers = headerMap(rows[0]);
  for (const required of ["payment request number", "invoice number", "status"]) {
    if (!headers.has(required)) throw new Error(`Portal results need the ${required} column.`);
  }
  return rows.slice(1).map((row) => ({
    paymentRequestNumber: value(row, headers, "payment request number"),
    claimReference: value(row, headers, "invoice number"),
    status: value(row, headers, "status").toUpperCase(),
    claimNumber: value(row, headers, "claim number") || null,
  })).filter((row) => row.paymentRequestNumber || row.claimReference || row.status).map((row) => {
    if (!/^\d{1,20}$/.test(row.paymentRequestNumber) || !row.claimReference || !row.status) throw new Error("Portal results contain a row without a payment request number, invoice number, or status.");
    return row;
  });
}

export type NdisPaymentSummaryRow = { paymentRequestNumber: string; paidOn: string; amountCents: number; bankReference: string | null };
export function parseNdisPaymentSummary(text: string): NdisPaymentSummaryRow[] {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error("The payment summary CSV has no payment rows.");
  const headers = headerMap(rows[0]);
  for (const required of ["payment request number", "paid on", "amount"]) {
    if (!headers.has(required)) throw new Error(`Payment summary needs the ${required} column.`);
  }
  const parsed = rows.slice(1).map((row) => {
    const amountRaw = value(row, headers, "amount").replace(/[,$\s]/g, "");
    const match = amountRaw.match(/^(\d{1,8})(?:\.(\d{1,2}))?$/);
    const dateRaw = value(row, headers, "paid on");
    const dateMatch = dateRaw.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/);
    const paidOn = dateMatch ? `${dateMatch[3]}-${dateMatch[2].padStart(2, "0")}-${dateMatch[1].padStart(2, "0")}` : dateRaw;
    if (!/^\d{1,20}$/.test(value(row, headers, "payment request number"))) throw new Error("A payment request number is invalid.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || !match) throw new Error("A payment date or amount is invalid.");
    const [year, month, day] = paidOn.split("-").map(Number);
    const parsedDate = new Date(Date.UTC(year, month - 1, day));
    if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== paidOn) throw new Error("A payment date or amount is invalid.");
    const amountCents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
    return { paymentRequestNumber: value(row, headers, "payment request number"), paidOn, amountCents,
      bankReference: value(row, headers, "bank payment reference") || value(row, headers, "payment reference") || null };
  }).filter((row) => row.paymentRequestNumber);
  if (!parsed.length) throw new Error("The payment summary CSV has no valid payment rows.");
  return parsed;
}
