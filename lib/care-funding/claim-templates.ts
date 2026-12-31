/**
 * Claim type mapping and the live export gate (upgrade R01, C02).
 *
 * BMS internal claim types ("STANDARD", "PROVIDER_TRAVEL", ...) are meanings,
 * not payer codes. Before anything is exported, each one is mapped to the
 * exact external code in the current official template for that scheme and
 * service date. There is no official template in the code yet, so every
 * claim type is unmapped and every export is held. Add a template here only
 * from the reviewed official file, with its source and SHA-256.
 */

import {
  INTERNAL_CLAIM_TYPES,
  INTERNAL_CLAIM_TYPE_LABELS,
  externalCodeIssue,
  type CodeNamespace,
  type InternalClaimType,
} from "@/lib/care-funding/code-types";
import {
  isCatalogueDate,
  resolveCatalogueRow,
  resolveCatalogueVersion,
  type CatalogueHold,
  type CatalogueScheme,
  type CatalogueVersion,
} from "@/lib/care-funding/catalogue-versions";
import type { CatalogueRow } from "@/lib/care-funding/catalogue-import";

export type ClaimTemplate = {
  scheme: CatalogueScheme;
  /** Official template name and version, as printed on the source. */
  id: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  sourceUrl: string;
  sha256: string;
  /** Internal claim type → exact external code in this template. */
  codes: Partial<Record<InternalClaimType, string>>;
};

/** Reviewed official templates. Empty until the official files are supplied. */
export const CLAIM_TEMPLATES: readonly ClaimTemplate[] = [];

export type ClaimTypeResolution =
  | { ok: true; template: ClaimTemplate; externalCode: string }
  | CatalogueHold;

/** Exact external claim code for a service, or a hold. Never returns an internal name. */
export function externalClaimType(
  scheme: CatalogueScheme,
  claimType: InternalClaimType,
  serviceDate: string,
  templates: readonly ClaimTemplate[] = CLAIM_TEMPLATES,
): ClaimTypeResolution {
  if (!isCatalogueDate(serviceDate)) {
    return { ok: false, code: "SERVICE_DATE_INVALID", message: "Use the service's local date as YYYY-MM-DD." };
  }
  const live = templates.filter((template) =>
    template.scheme === scheme && template.effectiveFrom <= serviceDate
    && (template.effectiveTo === null || serviceDate <= template.effectiveTo));
  const label = INTERNAL_CLAIM_TYPE_LABELS[claimType];
  if (live.length === 0) {
    return { ok: false, code: "CLAIM_TYPE_UNMAPPED", message: `No official claim template covers ${serviceDate}, so "${label}" cannot be exported.` };
  }
  if (live.length > 1) {
    return { ok: false, code: "CLAIM_TYPE_UNMAPPED", message: `More than one claim template covers ${serviceDate}. Fix the template dates.` };
  }
  const template = live[0];
  const externalCode = template.codes[claimType]?.trim() ?? "";
  if (!externalCode) {
    return { ok: false, code: "CLAIM_TYPE_UNMAPPED", message: `"${label}" has no code in ${template.id}.` };
  }
  if ((INTERNAL_CLAIM_TYPES as readonly string[]).includes(externalCode) || /^CARE_/.test(externalCode)) {
    return { ok: false, code: "CLAIM_TYPE_UNMAPPED", message: `${template.id} maps "${label}" to an internal BMS name. Internal names are never exported.` };
  }
  return { ok: true, template, externalCode };
}

export type ExportLine = {
  serviceDate: string;
  /** Exact catalogue item code (NDIS) or Support at Home code. */
  code: string;
  claimType: InternalClaimType;
};

export type ExportBlocker = { line: number; code: CatalogueHold["code"]; message: string };

/**
 * Live export gate: every line needs one published, current catalogue row
 * for its service date and an official claim code. Returns every blocker;
 * an empty list means the catalogue side allows the export. Pricing, payer,
 * evidence and approval checks come on top of this (C03/C04).
 */
export function catalogueExportBlockers(input: {
  scheme: CatalogueScheme;
  lines: ExportLine[];
  versions: CatalogueVersion[];
  rowsFor: (version: CatalogueVersion, code: string) => CatalogueRow[];
  templates?: readonly ClaimTemplate[];
}): ExportBlocker[] {
  const namespace: CodeNamespace = input.scheme === "ndis" ? "ndis_support_item" : "sah_code";
  const blockers: ExportBlocker[] = [];
  input.lines.forEach((line, index) => {
    const number = index + 1;
    const codeIssue = externalCodeIssue(namespace, line.code);
    if (codeIssue) {
      blockers.push({ line: number, code: input.scheme === "sah" ? "SAH_REFERENCE_UNVERIFIED" : "PRICE_CATALOGUE_MISMATCH", message: codeIssue });
      return;
    }
    const version = resolveCatalogueVersion(input.versions, input.scheme, line.serviceDate);
    if (!version.ok) {
      blockers.push({ line: number, code: version.code, message: version.message });
    } else {
      const row = resolveCatalogueRow(version.version, input.rowsFor(version.version, line.code), line.code, line.serviceDate);
      if (!row.ok) blockers.push({ line: number, code: row.code, message: row.message });
    }
    const claim = externalClaimType(input.scheme, line.claimType, line.serviceDate, input.templates ?? CLAIM_TEMPLATES);
    if (!claim.ok) blockers.push({ line: number, code: claim.code, message: claim.message });
  });
  return blockers;
}
