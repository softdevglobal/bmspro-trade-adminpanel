/**
 * Catalogue version control (upgrade R01, C02).
 *
 * A version is one official source file: NDIS support catalogue or, once the
 * eKit is available, Support at Home reference data. It moves
 * DRAFT → VALIDATED → PUBLISHED → RETIRED. Rows never change after import;
 * the only later change to a published version is closing its end date once
 * (when the next schedule takes over) or retiring it.
 *
 * The service's local date picks the version. When a known schedule change
 * starts (NDIS 1 January 2027), services on or after that date are held until
 * a version starting on or after it is published: the old rates are never
 * carried over automatically.
 */

import type { CatalogueRow, CatalogueSourceCheck } from "@/lib/care-funding/catalogue-import";

export const CATALOGUE_SCHEMES = ["ndis", "sah"] as const;
export type CatalogueScheme = (typeof CATALOGUE_SCHEMES)[number];
export const CATALOGUE_SCHEME_LABELS: Record<CatalogueScheme, string> = {
  ndis: "NDIS support catalogue",
  sah: "Support at Home reference",
};

export const CATALOGUE_STATES = ["DRAFT", "VALIDATED", "PUBLISHED", "RETIRED"] as const;
export type CatalogueState = (typeof CATALOGUE_STATES)[number];
export const CATALOGUE_STATE_LABELS: Record<CatalogueState, string> = {
  DRAFT: "Draft",
  VALIDATED: "Validated",
  PUBLISHED: "Published",
  RETIRED: "Retired",
};

/** Reason codes from the R01 C16 proposal, plus two for dates and claim types. */
export const CATALOGUE_HOLD_CODES = [
  "PRICE_CATALOGUE_UNPUBLISHED",
  "PRICE_CATALOGUE_STALE",
  "PRICE_CATALOGUE_MISMATCH",
  "SAH_REFERENCE_UNVERIFIED",
  "SERVICE_DATE_INVALID",
  "CLAIM_TYPE_UNMAPPED",
] as const;
export type CatalogueHoldCode = (typeof CATALOGUE_HOLD_CODES)[number];

export type CatalogueActorStamp = { at: number; by: string; email: string | null };

export type CatalogueVersion = {
  id: string;
  scheme: CatalogueScheme;
  label: string;
  sourceUrl: string;
  sourceFileName: string;
  /** SHA-256 of the exact file imported. */
  sourceSha256: string;
  /** SHA-256 of the original workbook the CSV came from (required for new NDIS imports). */
  sourceWorkbookSha256: string | null;
  /** Set when the workbook is a known official source and its checks passed at import (R01 page 8). */
  sourceCheck: CatalogueSourceCheck | null;
  schemaVersion: string;
  importedAt: number;
  importedBy: string;
  importedByEmail: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  status: CatalogueState;
  rowCount: number;
  sheetCounts: Record<string, number>;
  headers: string[];
  /** Per-sheet source headers for multi-sheet Support at Home eKit rows. */
  sheetHeaders?: Record<string, string[]>;
  /** Headers BMS does not read; their cells are kept in every row. Part of the schema review. */
  unusedHeaders: string[];
  digest: string;
  errorRowCount: number;
  quarantinedCount: number;
  warningCount: number;
  blankLines: number;
  /** NDIS: item rows in force per registration group (see catalogueGroupCounts). */
  groupCounts: Record<string, number>;
  expectedRowCount: number;
  expectedSheetCounts: Record<string, number> | null;
  note: string;
  validation: (CatalogueActorStamp & { digest: string; rowCount: number }) | null;
  approval: (CatalogueActorStamp & CatalogueApproval) | null;
  closed: (CatalogueActorStamp & { reason: string }) | null;
  retired: (CatalogueActorStamp & { reason: string }) | null;
  /** What happened to the version, oldest first. */
  history: Array<CatalogueActorStamp & { action: string; note: string }>;
};

/**
 * Finance sign-off for publishing (R01 page 8): the named finance reviewer
 * confirms the schedule (dates and prices) and the schema compatibility
 * (columns, units, flags) for these exact rows.
 */
export type CatalogueApproval = {
  digest: string;
  note: string;
  financeReviewer: string;
  scheduleReviewed: boolean;
  schemaReviewed: boolean;
};

/**
 * Known official schedule changes. A service on or after `from` needs a
 * published version that starts on or after `from`.
 */
export type ScheduleChange = { scheme: CatalogueScheme; from: string; label: string; sourceUrl: string };
export const KNOWN_SCHEDULE_CHANGES: readonly ScheduleChange[] = [
  {
    scheme: "ndis",
    from: "2027-01-01",
    label: "NDIS pricing changes from 1 January 2027",
    sourceUrl: "https://www.ndis.gov.au/news/ndis-pricing-changes-1-january-2027-frequently-asked-questions",
  },
];

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function isCatalogueDate(value: unknown): value is string {
  if (typeof value !== "string" || !DAY.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Local calendar date of a service in its time zone (default Sydney). */
export function serviceLocalDate(at: Date, timeZone = "Australia/Sydney"): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

function covers(version: Pick<CatalogueVersion, "effectiveFrom" | "effectiveTo">, day: string): boolean {
  return version.effectiveFrom <= day && (version.effectiveTo === null || day <= version.effectiveTo);
}

export function rangesOverlap(
  a: Pick<CatalogueVersion, "effectiveFrom" | "effectiveTo">,
  b: Pick<CatalogueVersion, "effectiveFrom" | "effectiveTo">,
): boolean {
  return a.effectiveFrom <= (b.effectiveTo ?? "9999-12-31") && b.effectiveFrom <= (a.effectiveTo ?? "9999-12-31");
}

// ---------------------------------------------------------------------------
// State changes
// ---------------------------------------------------------------------------

/** Why the version cannot be validated, or null. Readback runs on top of this. */
export function validateBlocker(version: CatalogueVersion): string | null {
  if (version.status !== "DRAFT") return `Only a draft can be validated; this one is ${CATALOGUE_STATE_LABELS[version.status].toLowerCase()}.`;
  if (version.errorRowCount > 0) return `${version.errorRowCount} rows have problems. Fix the source file and import it again.`;
  if (version.quarantinedCount > 0) return `${version.quarantinedCount} rows are quarantined for overlapping dates.`;
  if (version.rowCount !== version.expectedRowCount) return "The row count does not match the expected count.";
  return null;
}

/** Why the version cannot be published, or null. */
export function publishBlocker(
  version: CatalogueVersion,
  others: CatalogueVersion[],
  approval: CatalogueApproval,
): string | null {
  if (version.status !== "VALIDATED") return "Validate the version before publishing it.";
  if (!version.validation || version.validation.digest !== version.digest) {
    return "The rows changed since validation. Validate again.";
  }
  if (approval.digest !== version.digest) {
    return "The approval is for different rows than this version holds. Reload and approve the exact version.";
  }
  if (approval.financeReviewer.trim().length < 3) return "Name the finance reviewer.";
  if (!approval.scheduleReviewed || !approval.schemaReviewed) {
    return "Finance must confirm they reviewed the schedule (dates and prices) and the schema compatibility before publishing.";
  }
  if (approval.note.trim().length < 10) return "Write the finance review note (at least 10 characters).";
  const clash = others.find((other) =>
    other.id !== version.id && other.scheme === version.scheme && other.status === "PUBLISHED" && rangesOverlap(other, version));
  if (clash) {
    return `Dates overlap the published version "${clash.label}" (${clash.effectiveFrom} to ${clash.effectiveTo ?? "open"}). Set its end date first.`;
  }
  return null;
}

/** Why the published version's end date cannot be set, or null. */
export function closeBlocker(version: CatalogueVersion, effectiveTo: string, reason: string): string | null {
  if (version.status !== "PUBLISHED") return "Only a published version gets an end date.";
  if (version.effectiveTo !== null) return "This version already has an end date. Published dates are not changed again.";
  if (!isCatalogueDate(effectiveTo)) return "Choose a real end date.";
  if (effectiveTo < version.effectiveFrom) return "The end date is before the start date.";
  if (reason.trim().length < 5) return "Say why the version ends (at least 5 characters).";
  return null;
}

export function retireBlocker(version: CatalogueVersion, reason: string): string | null {
  if (version.status !== "PUBLISHED") return "Only a published version can be retired.";
  if (reason.trim().length < 5) return "Say why the version is retired (at least 5 characters).";
  return null;
}

/** Drafts and validated versions were never used, so they can be discarded. */
export function discardBlocker(version: CatalogueVersion): string | null {
  if (version.status === "PUBLISHED" || version.status === "RETIRED") {
    return "Published and retired versions are kept for history and cannot be discarded.";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Service date lookups
// ---------------------------------------------------------------------------

export type CatalogueHold = { ok: false; code: CatalogueHoldCode; message: string };
export type VersionResolution = { ok: true; version: CatalogueVersion } | CatalogueHold;
export type RowResolution = { ok: true; version: CatalogueVersion; row: CatalogueRow } | CatalogueHold;

/** The one published version that applies to a service on this local date. */
export function resolveCatalogueVersion(
  versions: CatalogueVersion[],
  scheme: CatalogueScheme,
  serviceDate: string,
  changes: readonly ScheduleChange[] = KNOWN_SCHEDULE_CHANGES,
): VersionResolution {
  if (!isCatalogueDate(serviceDate)) {
    return { ok: false, code: "SERVICE_DATE_INVALID", message: "Use the service's local date as YYYY-MM-DD." };
  }
  const live = versions.filter((version) => version.scheme === scheme && version.status === "PUBLISHED" && covers(version, serviceDate));
  if (live.length === 0) {
    return scheme === "sah"
      ? { ok: false, code: "SAH_REFERENCE_UNVERIFIED", message: `No published Support at Home reference covers ${serviceDate}. Import the official eKit first.` }
      : { ok: false, code: "PRICE_CATALOGUE_UNPUBLISHED", message: `No published NDIS catalogue covers ${serviceDate}.` };
  }
  if (live.length > 1) {
    return { ok: false, code: "PRICE_CATALOGUE_MISMATCH", message: `More than one published version covers ${serviceDate}. Fix the dates before using either.` };
  }
  const version = live[0];
  const change = changes.find((item) => item.scheme === scheme && item.from <= serviceDate && version.effectiveFrom < item.from);
  if (change) {
    return {
      ok: false,
      code: "PRICE_CATALOGUE_STALE",
      message: `${change.label}: services from ${change.from} wait for the final schedule to be published and validated. Old rates are not carried over.`,
    };
  }
  return { ok: true, version };
}

/** The one row for this exact item code on this local date, inside a resolved version. */
export function resolveCatalogueRow(
  version: CatalogueVersion,
  rows: CatalogueRow[],
  code: string,
  serviceDate: string,
): RowResolution {
  const matches = rows.filter((row) =>
    row.code === code && !row.quarantined && row.issues.length === 0
    && row.startDate !== null && row.endDate !== null
    && row.startDate <= serviceDate && serviceDate <= row.endDate);
  if (matches.length === 0) {
    return {
      ok: false,
      code: version.scheme === "sah" ? "SAH_REFERENCE_UNVERIFIED" : "PRICE_CATALOGUE_UNPUBLISHED",
      message: `${code} has no row for ${serviceDate} in "${version.label}".`,
    };
  }
  if (matches.length > 1) {
    return { ok: false, code: "PRICE_CATALOGUE_MISMATCH", message: `${code} has more than one row for ${serviceDate} in "${version.label}".` };
  }
  return { ok: true, version, row: matches[0] };
}

// ---------------------------------------------------------------------------
// Item coverage per registration group (R01 pages 6–7)
// ---------------------------------------------------------------------------

export type NdisItemCoverage = {
  versionId: string;
  label: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  /** Items per group code. A group that is missing has no item in the catalogue. */
  counts: Record<string, number>;
};

/**
 * Which published NDIS catalogue tells us each group's item coverage today.
 * Uses the version in force on the day even when a newer schedule is due,
 * because coverage is information, not a price: prices still go through
 * resolveCatalogueVersion. Null when nothing (or more than one) is published.
 */
export function ndisItemCoverage(versions: CatalogueVersion[], day: string): NdisItemCoverage | null {
  const resolved = resolveCatalogueVersion(versions, "ndis", day, []);
  if (!resolved.ok) return null;
  const { version } = resolved;
  return {
    versionId: version.id,
    label: version.label,
    effectiveFrom: version.effectiveFrom,
    effectiveTo: version.effectiveTo,
    counts: { ...version.groupCounts },
  };
}

/** Items for one group: null when no catalogue is published, else the count (0 = none). */
export function groupItemCount(coverage: NdisItemCoverage | null | undefined, code: string): number | null {
  if (!coverage) return null;
  return coverage.counts[code] ?? 0;
}

/** Plain line about one group's items in the published catalogue. */
export function groupCoverageNote(coverage: NdisItemCoverage | null | undefined, code: string): string {
  const count = groupItemCount(coverage, code);
  if (count === null) return "NDIS support catalogue not published in BMS yet.";
  if (count === 0) {
    return `No item in the NDIS support catalogue (${coverage!.label}). Claims for this group use a separate payment process; no item code is made up.`;
  }
  return `${count} ${count === 1 ? "item" : "items"} in the NDIS support catalogue (${coverage!.label}).`;
}

/** Rebuilds coverage from the public catalogue answer (/api/ndis/catalogue), for signup. */
export function coverageFromCataloguePayload(data: unknown): NdisItemCoverage | null {
  if (!data || typeof data !== "object") return null;
  const payload = data as { itemCatalogue?: unknown; groups?: unknown };
  const catalogue = payload.itemCatalogue as { label?: unknown; effectiveFrom?: unknown; effectiveTo?: unknown } | null | undefined;
  if (!catalogue || typeof catalogue.label !== "string" || typeof catalogue.effectiveFrom !== "string") return null;
  const counts: Record<string, number> = {};
  for (const group of Array.isArray(payload.groups) ? payload.groups : []) {
    const row = group as { code?: unknown; catalogueItems?: unknown };
    if (typeof row.code === "string" && typeof row.catalogueItems === "number" && row.catalogueItems > 0) {
      counts[row.code] = row.catalogueItems;
    }
  }
  return {
    versionId: "",
    label: catalogue.label,
    effectiveFrom: catalogue.effectiveFrom,
    effectiveTo: typeof catalogue.effectiveTo === "string" ? catalogue.effectiveTo : null,
    counts,
  };
}
