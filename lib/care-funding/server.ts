import "server-only";

import { FieldPath, FieldValue, type DocumentData } from "firebase-admin/firestore";
import { z } from "zod";

import { logAuditEvent } from "@/lib/audit/server";
import {
  CATALOGUE_FILE_MAX_BYTES,
  CATALOGUE_ROW_MAX,
  NDIS_CATALOGUE_SCHEMA_VERSION,
  NDIS_FLAG_VALUES,
  NDIS_ITEM_FLAGS,
  NDIS_ITEM_FLAG_LABELS,
  NDIS_PRICE_REGIONS,
  NDIS_UNITS,
  catalogueGroupCounts,
  importNdisCatalogueCsv,
  verifyCatalogueReadback,
  type CatalogueRow,
  type CatalogueSourceCheck,
  type NdisFlagValue,
  type NdisItemFlag,
  type NdisPriceRegion,
  type NdisUnit,
} from "@/lib/care-funding/catalogue-import";
import {
  CATALOGUE_SCHEMES,
  CATALOGUE_STATES,
  KNOWN_SCHEDULE_CHANGES,
  closeBlocker,
  discardBlocker,
  isCatalogueDate,
  ndisItemCoverage,
  publishBlocker,
  resolveCatalogueRow,
  resolveCatalogueVersion,
  retireBlocker,
  serviceLocalDate,
  validateBlocker,
  type CatalogueActorStamp,
  type CatalogueApproval,
  type CatalogueHoldCode,
  type CatalogueScheme,
  type CatalogueState,
  type CatalogueVersion,
  type NdisItemCoverage,
} from "@/lib/care-funding/catalogue-versions";
import {
  CLAIM_EXCEPTION_ROUTE_LABEL,
  CLAIM_RULE_SETS,
  CLAIM_TYPE_CHECKS,
} from "@/lib/care-funding/claim-rules";
import { CLAIM_TEMPLATES } from "@/lib/care-funding/claim-templates";
import {
  CODE_NAMESPACES,
  CODE_NAMESPACE_LABELS,
  EXTERNAL_CODE_NAMESPACES,
  INTERNAL_CLAIM_TYPES,
  INTERNAL_CLAIM_TYPE_LABELS,
  INTERNAL_SERVICES,
  KNOWN_AWARDS,
  codeNamespaceIssue,
} from "@/lib/care-funding/code-types";
import {
  importSahEkitZip,
  verifySahEkitReadback,
} from "@/lib/care-funding/sah-ekit-import";
import { sahServicesFromRows } from "@/lib/care-funding/sah-reference";
import {
  SAH_EKIT_SOURCE_PAGE,
  SAH_EKIT_V1_4_EFFECTIVE_FROM,
  SAH_EKIT_V1_4_SCHEMA_VERSION,
} from "@/lib/care-funding/sah-taxonomy";
import {
  NDIS_FUNDING_ARRANGEMENTS,
  NDIS_FUNDING_LABELS,
  NDIS_PRICE_REGION_LABELS,
  parseRateCents,
  priceNdisService,
  type NdisPricingResult,
  type NdisRegistrationOnDate,
} from "@/lib/care-funding/pricing";
import { adminDb } from "@/lib/firebase/admin";

/**
 * Care funding catalogue store (upgrade R01, C02). National source data, not
 * tenant data: only platform super admins import, check and publish, and only
 * through the server. Rows are written once at import and never updated.
 */
export const CARE_CATALOGUE_VERSIONS_COLLECTION = "care_catalogue_versions";
const ROWS_SUBCOLLECTION = "rows";
const BATCH_SIZE = 400;

export type CareFundingAdmin = { uid: string; email: string | null };

export class CareFundingError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: CatalogueHoldCode | null = null,
    readonly issues: string[] = [],
  ) {
    super(message);
    this.name = "CareFundingError";
  }
}

function versionsRef() {
  return adminDb.collection(CARE_CATALOGUE_VERSIONS_COLLECTION);
}

// ---------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------

const text = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const textOrNull = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

function counts(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, v]) => typeof v === "number")) as Record<string, number>;
}

function stamp(value: unknown): CatalogueActorStamp | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  if (typeof data.at !== "number" || typeof data.by !== "string") return null;
  return { at: data.at, by: data.by, email: textOrNull(data.email) };
}

function sourceCheck(value: unknown): CatalogueSourceCheck | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  if (typeof data.sourceId !== "string" || typeof data.label !== "string") return null;
  return {
    sourceId: data.sourceId,
    label: data.label,
    checks: Array.isArray(data.checks) ? data.checks.filter((line): line is string => typeof line === "string") : [],
  };
}

export function mapCatalogueVersion(id: string, data: DocumentData): CatalogueVersion {
  const scheme = (CATALOGUE_SCHEMES as readonly string[]).includes(data.scheme) ? (data.scheme as CatalogueScheme) : "ndis";
  const status = (CATALOGUE_STATES as readonly string[]).includes(data.status) ? (data.status as CatalogueState) : "DRAFT";
  const validation = stamp(data.validation);
  const approval = stamp(data.approval);
  const closed = stamp(data.closed);
  const retired = stamp(data.retired);
  return {
    id,
    scheme,
    label: text(data.label, id),
    sourceUrl: text(data.sourceUrl),
    sourceFileName: text(data.sourceFileName),
    sourceSha256: text(data.sourceSha256),
    sourceWorkbookSha256: textOrNull(data.sourceWorkbookSha256),
    sourceCheck: sourceCheck(data.sourceCheck),
    schemaVersion: text(data.schemaVersion),
    importedAt: count(data.importedAt),
    importedBy: text(data.importedBy),
    importedByEmail: textOrNull(data.importedByEmail),
    effectiveFrom: text(data.effectiveFrom),
    effectiveTo: textOrNull(data.effectiveTo),
    status,
    rowCount: count(data.rowCount),
    sheetCounts: counts(data.sheetCounts),
    headers: Array.isArray(data.headers) ? data.headers.map((header: unknown) => text(header)) : [],
    sheetHeaders: data.sheetHeaders && typeof data.sheetHeaders === "object"
      ? Object.fromEntries(Object.entries(data.sheetHeaders as Record<string, unknown>).flatMap(([sheet, headers]) =>
        Array.isArray(headers) ? [[sheet, headers.map((header) => text(header))]] : []))
      : undefined,
    unusedHeaders: Array.isArray(data.unusedHeaders) ? data.unusedHeaders.map((header: unknown) => text(header)) : [],
    digest: text(data.digest),
    errorRowCount: count(data.errorRowCount),
    quarantinedCount: count(data.quarantinedCount),
    warningCount: count(data.warningCount),
    blankLines: count(data.blankLines),
    groupCounts: counts(data.groupCounts),
    expectedRowCount: count(data.expectedRowCount),
    expectedSheetCounts: data.expectedSheetCounts ? counts(data.expectedSheetCounts) : null,
    note: text(data.note),
    validation: validation ? { ...validation, digest: text(data.validation.digest), rowCount: count(data.validation.rowCount) } : null,
    approval: approval
      ? {
        ...approval,
        digest: text(data.approval.digest),
        note: text(data.approval.note),
        financeReviewer: text(data.approval.financeReviewer),
        scheduleReviewed: data.approval.scheduleReviewed === true,
        schemaReviewed: data.approval.schemaReviewed === true,
      }
      : null,
    closed: closed ? { ...closed, reason: text(data.closed.reason) } : null,
    retired: retired ? { ...retired, reason: text(data.retired.reason) } : null,
    history: Array.isArray(data.history)
      ? data.history.flatMap((entry: unknown) => {
        const base = stamp(entry);
        if (!base) return [];
        const item = entry as Record<string, unknown>;
        return [{ ...base, action: text(item.action), note: text(item.note) }];
      }).slice(-50)
      : [],
  };
}

function mapRow(id: string, data: DocumentData): CatalogueRow {
  const prices = {} as Record<NdisPriceRegion, number | null>;
  for (const region of NDIS_PRICE_REGIONS) {
    const value = data.prices?.[region];
    prices[region] = typeof value === "number" ? value : null;
  }
  const flags = {} as Record<NdisItemFlag, NdisFlagValue | null>;
  for (const flag of NDIS_ITEM_FLAGS) {
    const value = data.flags?.[flag];
    flags[flag] = (NDIS_FLAG_VALUES as readonly unknown[]).includes(value) ? (value as NdisFlagValue) : null;
  }
  const strings = (value: unknown) => (Array.isArray(value) ? value.map((item) => text(item)) : []);
  return {
    id,
    line: count(data.line),
    sheet: text(data.sheet),
    sourceRow: count(data.sourceRow),
    code: text(data.code),
    name: text(data.name),
    group: textOrNull(data.group),
    groupName: textOrNull(data.groupName),
    category: textOrNull(data.category),
    categoryName: textOrNull(data.categoryName),
    unit: (NDIS_UNITS as readonly string[]).includes(data.unit) ? (data.unit as NdisUnit) : null,
    quote: typeof data.quote === "boolean" ? data.quote : null,
    startDate: textOrNull(data.startDate),
    endDate: textOrNull(data.endDate),
    prices,
    flags,
    sourceType: textOrNull(data.sourceType),
    cells: strings(data.cells),
    issues: strings(data.issues),
    warnings: strings(data.warnings),
    quarantined: data.quarantined === true,
    hash: text(data.hash),
  };
}

function rowDoc(row: CatalogueRow): Record<string, unknown> {
  const { id: _id, ...rest } = row;
  void _id;
  return rest;
}

function historyEntry(admin: CareFundingAdmin, action: string, note = "") {
  return { at: Date.now(), by: admin.uid, email: admin.email, action, note };
}

async function audit(admin: CareFundingAdmin, version: Pick<CatalogueVersion, "id" | "label">, action: string, summary: string, metadata: Record<string, unknown> = {}) {
  await logAuditEvent({
    businessId: null,
    category: "integration",
    action,
    actor: { uid: admin.uid, role: "super_admin", name: null, email: admin.email },
    source: "admin_panel",
    summary,
    targetId: version.id,
    targetLabel: version.label,
    metadata,
  });
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function listCatalogueVersions(): Promise<CatalogueVersion[]> {
  const snap = await versionsRef().get();
  return snap.docs
    .map((doc) => mapCatalogueVersion(doc.id, doc.data()))
    .sort((a, b) => b.importedAt - a.importedAt);
}

async function getVersion(id: string): Promise<CatalogueVersion> {
  const snap = await versionsRef().doc(id).get();
  if (!snap.exists) throw new CareFundingError(404, "Catalogue version not found.");
  return mapCatalogueVersion(snap.id, snap.data() ?? {});
}

async function readAllRows(id: string): Promise<CatalogueRow[]> {
  const snap = await versionsRef().doc(id).collection(ROWS_SUBCOLLECTION).get();
  return snap.docs.map((doc) => mapRow(doc.id, doc.data()));
}

const ROW_PAGE_MAX = 100;

/** One page of rows, in id order, or the rows whose item number starts with `query`. */
export async function listCatalogueRows(id: string, options: { cursor?: string | null; limit?: number; query?: string | null }) {
  const version = await getVersion(id);
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 50), 1), ROW_PAGE_MAX);
  const rows = versionsRef().doc(id).collection(ROWS_SUBCOLLECTION);
  const query = options.query?.trim() ?? "";
  if (query) {
    const snap = await rows.where("code", ">=", query).where("code", "<", `${query}\uf8ff`).orderBy("code").limit(limit).get();
    return { version, rows: snap.docs.map((doc) => mapRow(doc.id, doc.data())), nextCursor: null };
  }
  let page = rows.orderBy(FieldPath.documentId()).limit(limit);
  if (options.cursor) page = page.startAfter(options.cursor);
  const snap = await page.get();
  const mapped = snap.docs.map((doc) => mapRow(doc.id, doc.data()));
  return { version, rows: mapped, nextCursor: mapped.length === limit ? mapped[mapped.length - 1].id : null };
}

/** Which published version and row apply to a service on this local date. */
export async function resolveCatalogueServiceDate(input: { scheme: CatalogueScheme; serviceDate: string; code?: string | null }) {
  const versions = await listCatalogueVersions();
  const resolved = resolveCatalogueVersion(versions, input.scheme, input.serviceDate);
  if (!resolved.ok) return resolved;
  const code = input.code?.trim();
  if (!code) return { ok: true as const, version: resolved.version, row: null };
  const namespace = input.scheme === "ndis" ? "ndis_support_item" : "sah_code";
  const issue = codeNamespaceIssue(namespace, code);
  if (issue) return { ok: false as const, code: "PRICE_CATALOGUE_MISMATCH" as const, message: issue };
  const snap = await versionsRef().doc(resolved.version.id).collection(ROWS_SUBCOLLECTION).where("code", "==", code).get();
  const row = resolveCatalogueRow(resolved.version, snap.docs.map((doc) => mapRow(doc.id, doc.data())), code, input.serviceDate);
  if (!row.ok) return row;
  return { ok: true as const, version: row.version, row: row.row };
}

/** Public reference-data subset for a linked CarePlus provider. No participant or provider records are returned. */
export async function publishedSahServiceCatalogue(serviceDate: string) {
  const resolution = resolveCatalogueVersion(await listCatalogueVersions(), "sah", serviceDate, []);
  if (!resolution.ok) return { available: false as const, hold: resolution, catalogue: null, services: [] };
  const version = resolution.version;
  const rows = await readAllRows(version.id);
  const services = sahServicesFromRows(version.sheetHeaders ?? {}, rows);
  if (!services.length) {
    return {
      available: false as const,
      hold: { code: "SAH_REFERENCE_UNVERIFIED" as const, message: "The published Support at Home reference has no coded services." },
      catalogue: null,
      services: [],
    };
  }
  return {
    available: true as const,
    hold: null,
    catalogue: {
      versionId: version.id,
      label: version.label,
      effectiveFrom: version.effectiveFrom,
      effectiveTo: version.effectiveTo,
      schemaVersion: version.schemaVersion,
    },
    services,
  };
}

/**
 * Item coverage per NDIS registration group from the catalogue in force
 * today (Sydney). Null when none is published. Never throws: coverage is
 * information only, so a read failure must not break signup or setup.
 */
export async function getNdisItemCoverage(day = serviceLocalDate(new Date())): Promise<NdisItemCoverage | null> {
  try {
    return ndisItemCoverage(await listCatalogueVersions(), day);
  } catch (error) {
    console.error("[care-catalogue] coverage read failed:", error instanceof Error ? error.name : "unknown");
    return null;
  }
}

const PRICE_CHECK_REGISTRATION: Record<NdisRegistrationOnDate["status"], string> = {
  registered_for_group: "Chosen in the price check: registered for this group on that date.",
  not_registered_for_group: "Chosen in the price check: not registered for this group on that date.",
  unknown: "Chosen in the price check: registration not known.",
};

const priceCheckSchema = z.object({
  serviceDate: z.string().trim().max(10),
  itemCode: z.string().trim().max(64),
  approvedGroup: z.string().trim().max(4),
  funding: z.enum(NDIS_FUNDING_ARRANGEMENTS).nullable(),
  region: z.enum(NDIS_PRICE_REGIONS).nullable(),
  claimType: z.enum(INTERNAL_CLAIM_TYPES),
  agreedRate: z.string().max(20),
  agreementRef: z.string().max(120),
  quoteRef: z.string().max(120).nullable().optional(),
  minutes: z.number().finite().nullable().optional(),
  quantity: z.string().max(20).nullable().optional(),
  registration: z.enum(["registered_for_group", "not_registered_for_group", "unknown"]),
  /** Ticked when the reviewed service agreement allows the chosen claim type (R01 page 10). */
  agreementAllowsClaimType: z.boolean().optional(),
});

/**
 * Price check for the admin page (R01 page 9): runs the pricing engine on the
 * published catalogue with the details given. Reads only; nothing is saved,
 * claimed or sent. The registration and the agreement are chosen by hand
 * here; real claims read the registration from the provider's CarePlus
 * record (ndisRegistrationOnDate) and need every record (R01 page 10).
 */
export async function priceCatalogueService(body: unknown): Promise<NdisPricingResult> {
  const parsed = priceCheckSchema.safeParse(body);
  if (!parsed.success) {
    throw new CareFundingError(400, "Check the price check details.", null, parsed.error.issues.map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`));
  }
  const input = parsed.data;
  const versions = await listCatalogueVersions();
  const resolved = resolveCatalogueVersion(versions, "ndis", input.serviceDate);
  let rows: CatalogueRow[] = [];
  if (resolved.ok && !codeNamespaceIssue("ndis_support_item", input.itemCode)) {
    const snap = await versionsRef().doc(resolved.version.id).collection(ROWS_SUBCOLLECTION).where("code", "==", input.itemCode).get();
    rows = snap.docs.map((doc) => mapRow(doc.id, doc.data()));
  }
  return priceNdisService({
    serviceDate: input.serviceDate,
    itemCode: input.itemCode,
    approvedGroup: input.approvedGroup,
    funding: input.funding,
    region: input.region,
    claimType: input.claimType,
    agreedRateCents: parseRateCents(input.agreedRate),
    agreementRef: input.agreementRef,
    quoteRef: input.quoteRef ?? null,
    minutes: input.minutes ?? null,
    quantity: input.quantity?.trim() || null,
    registration: { status: input.registration, reason: PRICE_CHECK_REGISTRATION[input.registration] },
    agreement: { reviewed: input.agreementAllowsClaimType === true, allows: input.agreementAllowsClaimType === true ? [input.claimType] : [] },
  }, { versions, rowsFor: (version) => (resolved.ok && version.id === resolved.version.id ? rows : []) });
}

/** Everything the admin page shows beside the versions: fixed reference data. */
export function catalogueReference() {
  return {
    knownChanges: KNOWN_SCHEDULE_CHANGES,
    claimTemplateCount: CLAIM_TEMPLATES.length,
    namespaces: CODE_NAMESPACES.map((namespace) => ({
      namespace,
      label: CODE_NAMESPACE_LABELS[namespace],
      exported: EXTERNAL_CODE_NAMESPACES.includes(namespace),
    })),
    internalServices: INTERNAL_SERVICES,
    claimTypes: INTERNAL_CLAIM_TYPES.map((value) => ({ value, label: INTERNAL_CLAIM_TYPE_LABELS[value] })),
    claimTypeChecks: INTERNAL_CLAIM_TYPES.map((value) => {
      const check = CLAIM_TYPE_CHECKS[value];
      return {
        value,
        label: INTERNAL_CLAIM_TYPE_LABELS[value],
        check: check.check,
        flag: check.flag ? NDIS_ITEM_FLAG_LABELS[check.flag] : null,
        quoteItem: check.quoteItem,
        agreementMustAllow: check.agreementMustAllow,
        scheduleRule: check.scheduleRule,
        evidence: check.evidence,
      };
    }),
    claimRuleSets: CLAIM_RULE_SETS.map((set) => ({
      id: set.id,
      effectiveFrom: set.effectiveFrom,
      effectiveTo: set.effectiveTo,
      sourceUrl: set.sourceUrl,
      reviewedOn: set.reviewedOn,
      claimTypes: Object.keys(set.rules),
      authorisedRules: set.authorisedRules.length,
    })),
    claimExceptionRoute: CLAIM_EXCEPTION_ROUTE_LABEL,
    fundingArrangements: NDIS_FUNDING_ARRANGEMENTS.map((value) => ({ value, label: NDIS_FUNDING_LABELS[value] })),
    priceRegions: NDIS_PRICE_REGIONS.map((value) => ({ value, label: NDIS_PRICE_REGION_LABELS[value] })),
    awards: Object.entries(KNOWN_AWARDS).map(([code, label]) => ({ code, label })),
    limits: { fileBytes: CATALOGUE_FILE_MAX_BYTES, rows: CATALOGUE_ROW_MAX },
  };
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

const SHA = z.string().trim().regex(/^[0-9a-fA-F]{64}$/, "Use the 64-character SHA-256.").transform((value) => value.toLowerCase());
const DATE = z.string().refine(isCatalogueDate, "Use a real date (YYYY-MM-DD).");

export const catalogueImportSchema = z.object({
  scheme: z.enum(CATALOGUE_SCHEMES),
  label: z.string().trim().min(3).max(120),
  sourceUrl: z.string().trim().max(500).url().refine((value) => value.startsWith("https://"), "Use the official https source link."),
  sourceFileName: z.string().trim().min(1).max(200),
  fileBase64: z.string().min(4).max(Math.ceil(CATALOGUE_FILE_MAX_BYTES / 3) * 4 + 4).regex(/^[A-Za-z0-9+/]+={0,2}$/, "The file could not be read."),
  expectedSha256: SHA,
  sourceWorkbookSha256: SHA.nullable().optional(),
  effectiveFrom: DATE,
  effectiveTo: DATE.nullable().optional(),
  expectedRowCount: z.number().int().min(1).max(CATALOGUE_ROW_MAX),
  expectedSheetCounts: z.record(z.string().trim().min(1).max(120), z.number().int().min(0).max(CATALOGUE_ROW_MAX)).nullable().optional(),
  note: z.string().trim().max(1000).optional(),
}).strict().refine((value) => !value.effectiveTo || value.effectiveTo >= value.effectiveFrom, {
  message: "The end date is before the start date.",
  path: ["effectiveTo"],
}).refine((value) => value.scheme !== "ndis" || Boolean(value.sourceWorkbookSha256), {
  message: "Enter the SHA-256 of the original Excel workbook the CSV came from.",
  path: ["sourceWorkbookSha256"],
});

export async function importCatalogueVersion(admin: CareFundingAdmin, body: unknown): Promise<CatalogueVersion> {
  const parsed = catalogueImportSchema.safeParse(body);
  if (!parsed.success) {
    throw new CareFundingError(400, "Check the import details.", null, parsed.error.issues.map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`));
  }
  const input = parsed.data;
  const bytes = new Uint8Array(Buffer.from(input.fileBase64, "base64"));
  let rows: CatalogueRow[];
  let sha256: string;
  let sourceWorkbookSha256: string | null;
  let schemaVersion: string;
  let sheetCounts: Record<string, number>;
  let headers: string[];
  let sheetHeaders: Record<string, string[]> | undefined;
  let unusedHeaders: string[];
  let sourceCheck: CatalogueSourceCheck | null;
  let blankLines: number;
  let digest: string;
  let errorRowCount: number;
  let quarantinedCount: number;
  let warningCount: number;
  if (input.scheme === "sah") {
    if (input.sourceUrl !== SAH_EKIT_SOURCE_PAGE) throw new CareFundingError(400, "Use the Services Australia Support at Home eKit source page.");
    if (input.effectiveFrom !== SAH_EKIT_V1_4_EFFECTIVE_FROM) {
      throw new CareFundingError(400, `The eKit v1.4 effective date is ${SAH_EKIT_V1_4_EFFECTIVE_FROM}.`);
    }
    const result = await importSahEkitZip(bytes, {
      expectedSha256: input.expectedSha256,
      expectedRowCount: input.expectedRowCount,
      expectedSheetCounts: input.expectedSheetCounts ?? null,
    });
    if (!result.ok) throw new CareFundingError(400, "The Support at Home eKit was not imported.", "SAH_REFERENCE_UNVERIFIED", result.issues);
    if (input.sourceWorkbookSha256 && input.sourceWorkbookSha256 !== result.data.workbookSha256) {
      throw new CareFundingError(400, "The reference workbook SHA-256 does not match the eKit v1.4 workbook.");
    }
    rows = result.data.rows;
    sha256 = result.data.sha256;
    sourceWorkbookSha256 = result.data.workbookSha256;
    schemaVersion = SAH_EKIT_V1_4_SCHEMA_VERSION;
    sheetCounts = result.data.sheetCounts;
    sheetHeaders = result.data.sheetHeaders;
    headers = result.data.sheetHeaders["SaH Service List"] ?? [];
    unusedHeaders = [];
    sourceCheck = result.data.sourceCheck;
    blankLines = result.data.blankLines;
    digest = result.data.digest;
    errorRowCount = 0;
    quarantinedCount = 0;
    warningCount = 0;
  } else {
    const result = importNdisCatalogueCsv(bytes, {
      expectedSha256: input.expectedSha256,
      expectedRowCount: input.expectedRowCount,
      expectedSheetCounts: input.expectedSheetCounts ?? null,
      sourceWorkbookSha256: input.sourceWorkbookSha256 ?? null,
    });
    if (!result.ok) throw new CareFundingError(400, "The file was not imported.", null, result.issues);
    rows = result.rows;
    sha256 = result.sha256;
    sourceWorkbookSha256 = input.sourceWorkbookSha256 ?? null;
    schemaVersion = NDIS_CATALOGUE_SCHEMA_VERSION;
    sheetCounts = result.sheetCounts;
    headers = result.headers;
    unusedHeaders = result.unusedHeaders;
    sourceCheck = result.sourceCheck;
    blankLines = result.blankLines;
    digest = result.digest;
    errorRowCount = result.errorRowCount;
    quarantinedCount = result.quarantinedCount;
    warningCount = result.warningCount;
  }

  const id = `${input.scheme}-${sha256.slice(0, 16)}`;
  const ref = versionsRef().doc(id);
  const existing = await ref.get();
  if (existing.exists) {
    const version = mapCatalogueVersion(id, existing.data() ?? {});
    throw new CareFundingError(409, `This exact file is already imported as "${version.label}" (${version.status.toLowerCase()}).`);
  }

  // Rows first, version last: a version only appears once all its rows exist.
  for (let start = 0; start < rows.length; start += BATCH_SIZE) {
    const batch = adminDb.batch();
    for (const row of rows.slice(start, start + BATCH_SIZE)) {
      batch.set(ref.collection(ROWS_SUBCOLLECTION).doc(row.id), rowDoc(row));
    }
    await batch.commit();
  }
  const now = Date.now();
  const doc = {
    scheme: input.scheme,
    label: input.label,
    sourceUrl: input.sourceUrl,
    sourceFileName: input.sourceFileName,
    sourceSha256: sha256,
    sourceWorkbookSha256,
    schemaVersion,
    importedAt: now,
    importedBy: admin.uid,
    importedByEmail: admin.email,
    effectiveFrom: input.effectiveFrom,
    effectiveTo: input.effectiveTo ?? null,
    status: "DRAFT" as const,
    rowCount: rows.length,
    sheetCounts,
    headers,
    ...(sheetHeaders ? { sheetHeaders } : {}),
    unusedHeaders,
    sourceCheck,
    digest,
    errorRowCount,
    quarantinedCount,
    warningCount,
    blankLines,
    groupCounts: input.scheme === "ndis" ? catalogueGroupCounts(rows, input.effectiveFrom) : {},
    expectedRowCount: input.expectedRowCount,
    expectedSheetCounts: input.expectedSheetCounts ?? null,
    note: input.note ?? "",
    validation: null,
    approval: null,
    closed: null,
    retired: null,
    history: [historyEntry(admin, "imported", input.note ?? "")],
  };
  try {
    await ref.create(doc);
  } catch {
    throw new CareFundingError(409, "This exact file was imported at the same moment by someone else. Reload the page.");
  }
  const version = mapCatalogueVersion(id, doc);
  await audit(admin, version, "care_catalogue.imported",
    `Care catalogue imported: ${version.label} (${version.rowCount} rows, ${version.errorRowCount} with problems)`,
    { scheme: version.scheme, rowCount: version.rowCount, sha256: version.sourceSha256.slice(0, 12) });
  return version;
}

// ---------------------------------------------------------------------------
// State changes
// ---------------------------------------------------------------------------

export async function validateCatalogueVersion(admin: CareFundingAdmin, id: string): Promise<CatalogueVersion> {
  const version = await getVersion(id);
  const blocker = validateBlocker(version);
  if (blocker) throw new CareFundingError(409, blocker);
  const storedRows = await readAllRows(id);
  const readback = version.scheme === "sah"
    ? verifySahEkitReadback(version, storedRows)
    : verifyCatalogueReadback(version, storedRows);
  if (!readback.ok) throw new CareFundingError(409, "Readback failed. Discard this version and import the file again.", "PRICE_CATALOGUE_MISMATCH", readback.issues);

  const ref = versionsRef().doc(id);
  await adminDb.runTransaction(async (tx) => {
    const current = mapCatalogueVersion(id, (await tx.get(ref)).data() ?? {});
    if (current.status !== "DRAFT" || current.digest !== version.digest) {
      throw new CareFundingError(409, "The version changed while it was being checked. Reload and try again.");
    }
    tx.update(ref, {
      status: "VALIDATED",
      validation: { at: Date.now(), by: admin.uid, email: admin.email, digest: version.digest, rowCount: version.rowCount },
      history: FieldValue.arrayUnion(historyEntry(admin, "validated")),
    });
  });
  const saved = await getVersion(id);
  await audit(admin, saved, "care_catalogue.validated", `Care catalogue validated: ${saved.label}`, { digest: saved.digest.slice(0, 12) });
  return saved;
}

export async function publishCatalogueVersion(admin: CareFundingAdmin, id: string, approval: CatalogueApproval): Promise<CatalogueVersion> {
  const version = await getVersion(id);
  // Readback again: the approval is for the exact rows stored right now.
  const storedRows = await readAllRows(id);
  const readback = version.scheme === "sah"
    ? verifySahEkitReadback(version, storedRows)
    : verifyCatalogueReadback(version, storedRows);
  if (!readback.ok) throw new CareFundingError(409, "Readback failed. The version cannot be published.", "PRICE_CATALOGUE_MISMATCH", readback.issues);

  const ref = versionsRef().doc(id);
  await adminDb.runTransaction(async (tx) => {
    const current = mapCatalogueVersion(id, (await tx.get(ref)).data() ?? {});
    const sameScheme = await tx.get(versionsRef().where("scheme", "==", current.scheme));
    const others = sameScheme.docs.map((doc) => mapCatalogueVersion(doc.id, doc.data()));
    const blocker = publishBlocker(current, others, approval);
    if (blocker) throw new CareFundingError(409, blocker);
    tx.update(ref, {
      status: "PUBLISHED",
      approval: {
        at: Date.now(), by: admin.uid, email: admin.email, digest: current.digest, note: approval.note.trim(),
        financeReviewer: approval.financeReviewer.trim(), scheduleReviewed: true, schemaReviewed: true,
      },
      history: FieldValue.arrayUnion(historyEntry(admin, "published", `Finance reviewer ${approval.financeReviewer.trim()}: ${approval.note.trim()}`)),
    });
  });
  const saved = await getVersion(id);
  await audit(admin, saved, "care_catalogue.published", `Care catalogue published: ${saved.label}`, {
    effectiveFrom: saved.effectiveFrom, effectiveTo: saved.effectiveTo, digest: saved.digest.slice(0, 12),
  });
  return saved;
}

export async function closeCatalogueVersion(admin: CareFundingAdmin, id: string, input: { effectiveTo: string; reason: string }): Promise<CatalogueVersion> {
  const ref = versionsRef().doc(id);
  await adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new CareFundingError(404, "Catalogue version not found.");
    const current = mapCatalogueVersion(id, snap.data() ?? {});
    const blocker = closeBlocker(current, input.effectiveTo, input.reason);
    if (blocker) throw new CareFundingError(409, blocker);
    tx.update(ref, {
      effectiveTo: input.effectiveTo,
      closed: { at: Date.now(), by: admin.uid, email: admin.email, reason: input.reason.trim() },
      history: FieldValue.arrayUnion(historyEntry(admin, `end date set to ${input.effectiveTo}`, input.reason.trim())),
    });
  });
  const saved = await getVersion(id);
  await audit(admin, saved, "care_catalogue.closed", `Care catalogue end date set: ${saved.label} ends ${input.effectiveTo}`);
  return saved;
}

export async function retireCatalogueVersion(admin: CareFundingAdmin, id: string, reason: string): Promise<CatalogueVersion> {
  const ref = versionsRef().doc(id);
  await adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new CareFundingError(404, "Catalogue version not found.");
    const current = mapCatalogueVersion(id, snap.data() ?? {});
    const blocker = retireBlocker(current, reason);
    if (blocker) throw new CareFundingError(409, blocker);
    tx.update(ref, {
      status: "RETIRED",
      retired: { at: Date.now(), by: admin.uid, email: admin.email, reason: reason.trim() },
      history: FieldValue.arrayUnion(historyEntry(admin, "retired", reason.trim())),
    });
  });
  const saved = await getVersion(id);
  await audit(admin, saved, "care_catalogue.retired", `Care catalogue retired: ${saved.label}`);
  return saved;
}

export async function discardCatalogueVersion(admin: CareFundingAdmin, id: string): Promise<void> {
  const ref = versionsRef().doc(id);
  let version: CatalogueVersion | null = null;
  await adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new CareFundingError(404, "Catalogue version not found.");
    version = mapCatalogueVersion(id, snap.data() ?? {});
    const blocker = discardBlocker(version);
    if (blocker) throw new CareFundingError(409, blocker);
    tx.delete(ref);
  });
  // The version is gone first, so nothing can use these rows while they are removed.
  const rows = await ref.collection(ROWS_SUBCOLLECTION).listDocuments();
  for (let start = 0; start < rows.length; start += BATCH_SIZE) {
    const batch = adminDb.batch();
    for (const row of rows.slice(start, start + BATCH_SIZE)) batch.delete(row);
    await batch.commit();
  }
  const discarded = version as CatalogueVersion | null;
  if (discarded) await audit(admin, discarded, "care_catalogue.discarded", `Care catalogue draft discarded: ${discarded.label}`);
}

export function careFundingErrorResponse(error: unknown): { status: number; body: { ok: false; error: string; code?: string; issues?: string[] } } {
  if (error instanceof CareFundingError) {
    return {
      status: error.status,
      body: { ok: false, error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.issues.length ? { issues: error.issues.slice(0, 50) } : {}) },
    };
  }
  console.error("[care-catalogue] request failed:", error instanceof Error ? `${error.name}: ${error.message}` : "unknown");
  return { status: 500, body: { ok: false, error: "The catalogue could not be updated. Try again." } };
}
