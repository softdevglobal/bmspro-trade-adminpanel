/**
 * Care funding code types (upgrade R01, C02): a registration group is not an
 * item code, and neither is a payroll rate.
 *
 * Six separate namespaces. Each one has its own shape check, and a value from
 * one namespace is never accepted where another is expected:
 * - ndis_group: four-digit Commission registration group ("0120"). Provider
 *   registration and service scope only, never the billing item.
 * - ndis_support_item: official support catalogue item ("01_020_0120_1_1"),
 *   plus the literal row codes the official catalogue uses ("Bereavement").
 *   A code is only billable when it is a row in a published catalogue version.
 * - sah_code: Support at Home service, item, wraparound or health professional
 *   code from the official Services Australia eKit. The eKit is not available
 *   yet, so there is no shape to check: a code is only real when it is a row
 *   in a published Support at Home version. Never fabricate a surrogate.
 * - award: Fair Work modern award ID ("MA000100"). Payroll only, kept apart
 *   from invoices and claims.
 * - internal_service: BMS product codes ("CARE_DOMESTIC"). Product mapping
 *   only; never sent to a payer.
 * - claim_type: BMS internal claim meaning ("STANDARD"). Mapped to the exact
 *   external code from the current official template before any export;
 *   never exported as is.
 */

import { getNdisGroup, isNdisGroupCode } from "@/lib/ndis/catalogue";

export const CODE_NAMESPACES = [
  "ndis_group",
  "ndis_support_item",
  "sah_code",
  "award",
  "internal_service",
  "claim_type",
] as const;
export type CodeNamespace = (typeof CODE_NAMESPACES)[number];

export const CODE_NAMESPACE_LABELS: Record<CodeNamespace, string> = {
  ndis_group: "NDIS registration group",
  ndis_support_item: "NDIS support item",
  sah_code: "Support at Home code",
  award: "Award",
  internal_service: "Internal service code",
  claim_type: "Internal claim type",
};

/** Only these namespaces may ever leave BMS in a claim, invoice or export. */
export const EXTERNAL_CODE_NAMESPACES: readonly CodeNamespace[] = [
  "ndis_support_item",
  "sah_code",
];

const NDIS_GROUP_SHAPE = /^01\d{2}$/;
/**
 * Support category _ item _ registration group _ outcome _ version, optional
 * suffix. The item part is 3, 4 or 9 digits in the official 2026-27 workbook
 * (01_002_0107_1_1, 05_0002_0103_1_2, 03_040000111_0103_1_1); suffixes
 * include _ADL, _CA, _CA2, _NF, _NF2, _PT, _RR and _TH.
 */
const NDIS_ITEM_SHAPE = /^(\d{2})_(\d{3,9})_(\d{4})_(\d{1,2})_(\d{1,2})(?:_[A-Z0-9]{1,4})?$/;
const AWARD_SHAPE = /^MA\d{6}$/;
const INTERNAL_SHAPE = /^CARE_[A-Z][A-Z0-9_]{1,40}$/;
/** Longest code any namespace accepts; anything longer is a mistake. */
export const CODE_MAX_LENGTH = 64;

/**
 * Literal item codes the official NDIS support catalogue uses instead of the
 * underscore format. Source: R01 page 8 (997 underscore rows plus literal
 * Bereavement). Add one only when an official catalogue row uses it.
 */
export const NDIS_LITERAL_ITEM_CODES: readonly string[] = ["Bereavement"];

/** Awards the R01 doc names for care work. Rates come from a verified rate table, not here. */
export const KNOWN_AWARDS: Readonly<Record<string, string>> = {
  MA000100: "Social, Community, Home Care and Disability Services Industry Award (SCHADS)",
  MA000034: "Nurses Award",
};

// ---------------------------------------------------------------------------
// Internal service codes: product mapping only
// ---------------------------------------------------------------------------

export const INTERNAL_SERVICE_CODES = [
  "CARE_DOMESTIC",
  "CARE_HOME_MAINTENANCE",
  "CARE_PERSONAL",
  "CARE_NURSING",
  "CARE_TRANSPORT",
  "CARE_COMMUNITY",
] as const;
export type InternalServiceCode = (typeof INTERNAL_SERVICE_CODES)[number];

export type InternalService = {
  code: InternalServiceCode;
  label: string;
  /**
   * NDIS registration groups the product may sit under. Scope only: the item
   * code still comes from the published catalogue row for the service date.
   */
  ndisGroups: readonly string[];
};

export const INTERNAL_SERVICES: readonly InternalService[] = [
  { code: "CARE_DOMESTIC", label: "Domestic assistance", ndisGroups: ["0120"] },
  { code: "CARE_HOME_MAINTENANCE", label: "Home and yard maintenance", ndisGroups: ["0120"] },
  { code: "CARE_PERSONAL", label: "Personal care", ndisGroups: ["0107", "0104"] },
  { code: "CARE_NURSING", label: "Nursing care", ndisGroups: ["0114"] },
  { code: "CARE_TRANSPORT", label: "Transport", ndisGroups: ["0108"] },
  { code: "CARE_COMMUNITY", label: "Community and social participation", ndisGroups: ["0125", "0136"] },
];

export function getInternalService(code: string): InternalService | null {
  return INTERNAL_SERVICES.find((service) => service.code === code) ?? null;
}

// ---------------------------------------------------------------------------
// Internal claim types (R01 page 10): BMS meanings, not payer codes
// ---------------------------------------------------------------------------

export const INTERNAL_CLAIM_TYPES = [
  "STANDARD",
  "NON_FACE_TO_FACE",
  "PROVIDER_TRAVEL",
  "SHORT_NOTICE_CANCEL",
  "NDIA_REQUESTED_REPORT",
  "IRREGULAR_SIL",
  "QUOTABLE",
  "LEGACY_OTHER",
] as const;
export type InternalClaimType = (typeof INTERNAL_CLAIM_TYPES)[number];

export const INTERNAL_CLAIM_TYPE_LABELS: Record<InternalClaimType, string> = {
  STANDARD: "Standard delivered support",
  NON_FACE_TO_FACE: "Non-face-to-face",
  PROVIDER_TRAVEL: "Provider travel",
  SHORT_NOTICE_CANCEL: "Short notice cancellation",
  NDIA_REQUESTED_REPORT: "NDIA requested report",
  IRREGULAR_SIL: "Irregular SIL",
  QUOTABLE: "Quotable, assistive technology or home modification",
  LEGACY_OTHER: "Legacy or other authorised rule",
};

export function isInternalClaimType(value: unknown): value is InternalClaimType {
  return typeof value === "string" && (INTERNAL_CLAIM_TYPES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// Shape checks
// ---------------------------------------------------------------------------

/** Exact text: codes are stored as text, never trimmed into numbers. */
function plainText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (!value || value.length > CODE_MAX_LENGTH) return null;
  if (value !== value.trim()) return null;
  return value;
}

/** Registration group embedded in an underscore item code: "01_020_0120_1_1" → "0120". */
export function ndisItemGroup(code: string): string | null {
  const match = NDIS_ITEM_SHAPE.exec(code);
  return match ? match[3] : null;
}

/** Which namespaces a value could belong to by shape alone. */
export function codeShapes(value: unknown): CodeNamespace[] {
  const text = plainText(value);
  if (!text) return [];
  const shapes: CodeNamespace[] = [];
  if (NDIS_GROUP_SHAPE.test(text)) shapes.push("ndis_group");
  if (NDIS_ITEM_SHAPE.test(text) || NDIS_LITERAL_ITEM_CODES.includes(text)) shapes.push("ndis_support_item");
  if (AWARD_SHAPE.test(text)) shapes.push("award");
  if (INTERNAL_SHAPE.test(text)) shapes.push("internal_service");
  if (isInternalClaimType(text)) shapes.push("claim_type");
  return shapes;
}

/**
 * Plain reason the value cannot be used as a code of this namespace, or null
 * when its shape is right. A right shape is not proof: groups must be in the
 * Commission list, and item and Support at Home codes must be rows in a
 * published catalogue version for the service date.
 */
export function codeNamespaceIssue(namespace: CodeNamespace, value: unknown): string | null {
  const label = CODE_NAMESPACE_LABELS[namespace];
  const text = plainText(value);
  if (!text) return `${label}: enter the exact code as text, with no spaces around it.`;
  const shapes = codeShapes(text);
  const mixup = shapes.find((shape) => shape !== namespace);

  switch (namespace) {
    case "ndis_group":
      if (!NDIS_GROUP_SHAPE.test(text)) return mixupReason(label, mixup) ?? `${label}: use the four-digit group, for example 0120.`;
      return isNdisGroupCode(text) ? null : `${label}: ${text} is not in the Commission registration group list.`;
    case "ndis_support_item":
      if (shapes.includes("ndis_support_item")) return null;
      return mixupReason(label, mixup) ?? `${label}: use the exact catalogue item number, for example 01_020_0120_1_1.`;
    case "sah_code": {
      // No official shape until the eKit is imported. Still refuse codes that
      // clearly belong to another namespace (NDIS item numbers, awards and
      // internal codes), so nothing is passed off as a Support at Home code.
      // A bare four-digit value is not refused: the eKit may use those.
      const clear = shapes.find((shape) =>
        shape === "award" || shape === "internal_service" || shape === "claim_type"
        || (shape === "ndis_support_item" && NDIS_ITEM_SHAPE.test(text)));
      return mixupReason(label, clear);
    }
    case "award":
      if (AWARD_SHAPE.test(text)) return null;
      return mixupReason(label, mixup) ?? `${label}: use the Fair Work award ID, for example MA000100.`;
    case "internal_service":
      if (getInternalService(text)) return null;
      return mixupReason(label, mixup) ?? `${label}: ${text} is not a BMS internal service code.`;
    case "claim_type":
      if (isInternalClaimType(text)) return null;
      return mixupReason(label, mixup) ?? `${label}: ${text} is not a BMS internal claim type.`;
  }
}

function mixupReason(label: string, other: CodeNamespace | undefined): string | null {
  if (!other) return null;
  return `${label}: this looks like ${articleFor(CODE_NAMESPACE_LABELS[other])}, which is a different code type.`;
}

function articleFor(label: string): string {
  return /^[AEIOU]/i.test(label) ? `an ${label}` : `a ${label}`;
}

/**
 * Last check before a code is written to anything that leaves BMS. Internal
 * service codes, internal claim types, groups and awards are refused here,
 * whatever their shape.
 */
export function externalCodeIssue(namespace: CodeNamespace, value: unknown): string | null {
  if (!EXTERNAL_CODE_NAMESPACES.includes(namespace)) {
    return `${CODE_NAMESPACE_LABELS[namespace]} codes are BMS or scope codes and are never exported.`;
  }
  const issue = codeNamespaceIssue(namespace, value);
  if (issue) return issue;
  const text = value as string;
  if (INTERNAL_SHAPE.test(text) || isInternalClaimType(text)) {
    return "Internal BMS codes are never exported.";
  }
  return null;
}

/** Label for an NDIS group code, or null. Kept here so callers need one import. */
export function ndisGroupLabel(code: string): string | null {
  return getNdisGroup(code)?.label ?? null;
}
