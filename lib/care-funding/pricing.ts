/**
 * NDIS pricing engine (upgrade R01, C03, page 9). Pure: no reads or writes,
 * and the same answer every time for the same inputs. Server side (it uses
 * the catalogue import module); pages get the option lists from the API.
 *
 * Resolves the signed catalogue version and row for the service's local
 * date, then checks the provider's registration on that date, how the plan
 * is managed, the participant's price region, the agreed rate against the
 * official price limit, the unit and quantity, and the quote and $1 rules.
 * Anything missing, ambiguous, stale or unapproved is HELD with one reason:
 * nothing is guessed, National is never assumed, a blank price is never
 * zero, and no amount is rounded unless finance has approved a rule (none
 * is approved yet, so an amount that is not whole cents is held).
 *
 * Money is whole cents. Tax is not part of this amount (R01 page 12). No
 * percentage is ever taken off a price: the catalogue row is the limit.
 * Specialised claim reasons (travel, cancellation, non-face-to-face,
 * reports, irregular SIL) need their own rules (R01 page 10); until then
 * they are held once the item's flag is checked.
 */

import {
  NDIS_CATALOGUE_SCHEMA_VERSION,
  NDIS_PRICE_REGIONS,
  type CatalogueRow,
  type NdisItemFlag,
  type NdisPriceRegion,
  type NdisUnit,
} from "@/lib/care-funding/catalogue-import";
import {
  CATALOGUE_HOLD_CODES,
  KNOWN_SCHEDULE_CHANGES,
  isCatalogueDate,
  resolveCatalogueRow,
  resolveCatalogueVersion,
  type CatalogueVersion,
  type ScheduleChange,
} from "@/lib/care-funding/catalogue-versions";
import {
  INTERNAL_CLAIM_TYPE_LABELS,
  codeNamespaceIssue,
  isInternalClaimType,
  type InternalClaimType,
} from "@/lib/care-funding/code-types";
import type { CareSchemeSummary } from "@/lib/ndis/care-schemes";

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/** How the participant's NDIS plan is managed (R01 page 11). Private pay is not NDIS funded and is not priced here. */
export const NDIS_FUNDING_ARRANGEMENTS = ["ndia_managed", "plan_managed", "self_managed"] as const;
export type NdisFundingArrangement = (typeof NDIS_FUNDING_ARRANGEMENTS)[number];
export const NDIS_FUNDING_LABELS: Record<NdisFundingArrangement, string> = {
  ndia_managed: "NDIA-managed",
  plan_managed: "Plan-managed",
  self_managed: "Self-managed",
};

/** NDIA-managed and plan-managed services are held to the official price limit. Self-managed: no universal cap. */
const CAPPED_FUNDING: ReadonlySet<NdisFundingArrangement> = new Set(["ndia_managed", "plan_managed"]);

export const NDIS_PRICE_REGION_LABELS: Record<NdisPriceRegion, string> = {
  NATIONAL: "National",
  REMOTE: "Remote",
  VERY_REMOTE: "Very Remote",
};

/** The catalogue "Type" of rows whose price limit is $1 a unit: the quantity is the dollar amount. */
export const NDIS_UNIT_PRICE_ONE_TYPE = "Unit Price = $1";

export const NDIS_UNIT_LABELS: Record<NdisUnit, string> = {
  H: "hour",
  E: "each",
  D: "day",
  WK: "week",
  MON: "month",
  YR: "year",
};

/** The provider's NDIS registration for the approved group, on the service date. */
export type NdisRegistrationOnDate = {
  status: "registered_for_group" | "not_registered_for_group" | "unknown";
  reason: string;
};

export type NdisPricingInput = {
  /** The service's local date, YYYY-MM-DD. */
  serviceDate: string;
  /** Exact catalogue item number. */
  itemCode: string;
  /** The registration group the participant's approved service sits under. */
  approvedGroup: string;
  funding: NdisFundingArrangement | null;
  /** From the participant's location (National, Remote or Very Remote). Never assumed. */
  region: NdisPriceRegion | null;
  claimType: InternalClaimType;
  /** Agreed rate per catalogue unit in whole cents, from the signed service agreement (or the approved quote). */
  agreedRateCents: number | null;
  /** Reference of the signed service agreement the rate comes from. */
  agreementRef: string | null;
  /** Reference of the approved quote. Required for quote items. */
  quoteRef?: string | null;
  /** Unit H: actual minutes delivered, a whole number. Never used for other units. */
  minutes?: number | null;
  /** Units other than H: the quantity as text. Whole units, except $1 rows where it is dollars (up to 2 decimals). */
  quantity?: string | null;
  registration: NdisRegistrationOnDate;
};

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

/** Catalogue holds plus the C16 codes the engine uses, and two for inputs and claim reasons. */
export const PRICING_HOLD_CODES = [
  ...CATALOGUE_HOLD_CODES,
  "SCOPE_NOT_AUTHORISED",
  "RATE_OR_UNIT_INVALID",
  "CLAIM_REASON_NOT_ALLOWED",
  "PRICING_INPUT_MISSING",
] as const;
export type PricingHoldCode = (typeof PRICING_HOLD_CODES)[number];

export type PricingHold = { ok: false; code: PricingHoldCode; message: string };

export type NdisPrice = {
  ok: true;
  /** The support amount in whole cents, before any tax. */
  amountCents: number;
  /** The rate used per unit: the agreed rate (or approved quote rate). Never changed by the engine. */
  rateCents: number;
  /** Official price limit for the region, or null when the row has none (quote items). */
  capCents: number | null;
  /** True when the limit was enforced (NDIA-managed and plan-managed). */
  capApplied: boolean;
  unit: NdisUnit;
  /** Hours (H) or units, as text, exactly as used. */
  quantityText: string;
  /** e.g. "1.5 h × $60.00 = $90.00". */
  calculation: string;
  funding: NdisFundingArrangement;
  region: NdisPriceRegion;
  claimType: InternalClaimType;
  registration: NdisRegistrationOnDate["status"];
  agreementRef: string;
  quoteRef: string | null;
  version: { id: string; label: string; digest: string; effectiveFrom: string; effectiveTo: string | null };
  row: { id: string; sheet: string; sourceRow: number; code: string; name: string; group: string; startDate: string; endDate: string };
  notes: string[];
};

export type NdisPricingResult = NdisPrice | PricingHold;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function centsText(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}$${Math.trunc(abs / 100).toLocaleString("en-AU")}.${String(abs % 100).padStart(2, "0")}`;
}

/** "$64.59" → 6459. Whole cents only; more than two decimals is refused, never rounded. */
export function parseRateCents(value: string): number | null {
  const match = /^\$?(\d{1,7})(?:\.(\d{1,2}))?$/.exec(value.trim().replace(/,/g, ""));
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

const hold = (code: PricingHoldCode, message: string): PricingHold => ({ ok: false, code, message });

/** Hours from whole minutes, as exact text: 90 → "1.5", 50 → "50/60". */
function hoursText(minutes: number): string {
  if ((minutes * 100) % 60 === 0) return String((minutes * 100) / 60 / 100);
  return `${minutes}/60`;
}

/** Quantity text → hundredths of a unit, or null. */
function quantityHundredths(text: string, decimals: boolean): number | null {
  const match = (decimals ? /^(\d{1,7})(?:\.(\d{1,2}))?$/ : /^(\d{1,7})$/).exec(text.trim());
  if (!match) return null;
  const value = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return value > 0 ? value : null;
}

const CLAIM_FLAGS: Partial<Record<InternalClaimType, NdisItemFlag>> = {
  NON_FACE_TO_FACE: "nonFaceToFace",
  PROVIDER_TRAVEL: "providerTravel",
  SHORT_NOTICE_CANCEL: "shortNoticeCancel",
  NDIA_REQUESTED_REPORT: "ndiaRequestedReport",
  IRREGULAR_SIL: "irregularSil",
};

// ---------------------------------------------------------------------------
// Registration on the service date
// ---------------------------------------------------------------------------

/**
 * The provider's NDIS registration for this group on the service date, from
 * the CarePlus record Trade keeps (careSchemes). Stricter than the work gate:
 * a funded price needs a granted, checked registration with its start and end
 * dates and its groups recorded. The record holds the current dates; a
 * renewal changes them for every date.
 */
export function ndisRegistrationOnDate(
  schemes: readonly CareSchemeSummary[] | null | undefined,
  group: string,
  day: string,
): NdisRegistrationOnDate {
  const unknown = (reason: string): NdisRegistrationOnDate => ({ status: "unknown", reason });
  const not = (reason: string): NdisRegistrationOnDate => ({ status: "not_registered_for_group", reason });
  if (!schemes) return unknown("CarePlus has not reported the NDIS registration.");
  const entry = schemes.find((row) => row.scheme === "ndis");
  if (!entry) return unknown("The NDIS registration is not recorded in CarePlus.");
  if (entry.deactivated || !entry.enabled) return not("NDIS is turned off in CarePlus.");
  if (entry.registrationStatus === "not_required") return not("CarePlus records the provider as not NDIS registered.");
  if (entry.registrationStatus === "applying") return not("The NDIS registration is not granted yet.");
  if (entry.registrationStatus === "suspended") return not("The NDIS registration is suspended.");
  if (entry.registrationStatus === "revoked") return not("The NDIS registration was revoked or cancelled.");
  if (!entry.registrationChecked) return unknown("The CarePlus team has not checked the NDIS registration yet.");
  if (!entry.effectiveFrom || !entry.effectiveTo) return unknown("The NDIS registration's start or end date is not recorded in CarePlus.");
  if (day < entry.effectiveFrom) return not(`The NDIS registration starts on ${entry.effectiveFrom}, after ${day}.`);
  if (day > entry.effectiveTo) return not(`The NDIS registration ended on ${entry.effectiveTo}, before ${day}.`);
  if (entry.registeredScope.length === 0) return unknown("The NDIS registration's groups are not recorded in CarePlus.");
  if (!entry.registeredScope.includes(group)) {
    return not(`${group} is not on the NDIS registration (registered groups: ${entry.registeredScope.join(", ")}).`);
  }
  return { status: "registered_for_group", reason: `Registered for ${group} on ${day} (checked in CarePlus).` };
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

/**
 * Prices one NDIS service line, or holds it with one reason. `rowsFor`
 * returns the stored rows of a version for the item code.
 */
export function priceNdisService(
  input: NdisPricingInput,
  catalogue: {
    versions: CatalogueVersion[];
    rowsFor: (version: CatalogueVersion) => CatalogueRow[];
    changes?: readonly ScheduleChange[];
  },
): NdisPricingResult {
  // 1. Inputs. Each one is required; none is filled in for the caller.
  if (!isCatalogueDate(input.serviceDate)) return hold("SERVICE_DATE_INVALID", "Use the service's local date as YYYY-MM-DD.");
  const codeIssue = codeNamespaceIssue("ndis_support_item", input.itemCode);
  if (codeIssue) return hold("PRICING_INPUT_MISSING", codeIssue);
  const groupIssue = codeNamespaceIssue("ndis_group", input.approvedGroup);
  if (groupIssue) return hold("PRICING_INPUT_MISSING", `Approved service: ${groupIssue}`);
  if (!input.funding || !(NDIS_FUNDING_ARRANGEMENTS as readonly string[]).includes(input.funding)) {
    return hold("PRICING_INPUT_MISSING", "Say how the participant's NDIS plan is managed (NDIA-managed, plan-managed or self-managed).");
  }
  if (!input.region || !(NDIS_PRICE_REGIONS as readonly string[]).includes(input.region)) {
    return hold("PRICING_INPUT_MISSING", "The participant's price region (National, Remote or Very Remote) is not set. BMS never assumes National.");
  }
  if (!isInternalClaimType(input.claimType)) return hold("PRICING_INPUT_MISSING", "Choose the claim reason.");
  const agreementRef = input.agreementRef?.trim() ?? "";
  if (agreementRef.length < 3) return hold("PRICING_INPUT_MISSING", "Give the signed service agreement the rate comes from.");
  const rate = input.agreedRateCents;
  if (typeof rate !== "number" || !Number.isSafeInteger(rate) || rate <= 0) {
    return hold("PRICING_INPUT_MISSING", "Give the agreed rate in dollars and cents (more than $0).");
  }
  const funding = input.funding;
  const region = input.region;

  // 2. The signed catalogue version and the one row for this date.
  const resolved = resolveCatalogueVersion(catalogue.versions, "ndis", input.serviceDate, catalogue.changes ?? KNOWN_SCHEDULE_CHANGES);
  if (!resolved.ok) return resolved;
  const { version } = resolved;
  if (version.schemaVersion !== NDIS_CATALOGUE_SCHEMA_VERSION) {
    return hold("PRICE_CATALOGUE_MISMATCH", `"${version.label}" uses file layout ${version.schemaVersion || "(none)"}, which BMS does not price. Import it again.`);
  }
  if (!version.approval || version.approval.digest !== version.digest) {
    return hold("PRICE_CATALOGUE_MISMATCH", `"${version.label}" has no finance approval for its exact rows.`);
  }
  const found = resolveCatalogueRow(version, catalogue.rowsFor(version), input.itemCode, input.serviceDate);
  if (!found.ok) return found;
  const row = found.row;

  // 3. The approved service and the provider's registration on the date.
  if (!row.group) {
    return hold("PRICING_INPUT_MISSING", `${row.code} has no registration group in the catalogue, so BMS cannot check it. Finance prices it by hand.`);
  }
  if (row.group !== input.approvedGroup) {
    return hold("SCOPE_NOT_AUTHORISED", `${row.code} belongs to group ${row.group}; the participant's approved service is under ${input.approvedGroup}.`);
  }
  if (funding === "ndia_managed" && input.registration.status !== "registered_for_group") {
    return hold("SCOPE_NOT_AUTHORISED", `NDIA-managed services need the provider registered for ${row.group} on ${input.serviceDate}. ${input.registration.reason}`);
  }

  // 4. Claim reason. The flag is necessary, never sufficient.
  const label = INTERNAL_CLAIM_TYPE_LABELS[input.claimType];
  if (input.claimType === "LEGACY_OTHER") {
    return hold("CLAIM_REASON_NOT_ALLOWED", `"${label}" needs an explicit authorised rule. BMS has none, and never falls back to another code.`);
  }
  if (input.claimType === "QUOTABLE" && row.quote !== true) {
    return hold("CLAIM_REASON_NOT_ALLOWED", `${row.code} is not a quote item, so it cannot be claimed as "${label}".`);
  }
  const flag = CLAIM_FLAGS[input.claimType];
  if (flag) {
    const value = row.flags[flag];
    if (value !== "Y") {
      return hold("CLAIM_REASON_NOT_ALLOWED", `${row.code} does not allow "${label}" (its catalogue flag is ${value ?? "blank"}).`);
    }
    return hold("CLAIM_REASON_NOT_ALLOWED", `${row.code} allows "${label}", but its claim rules (R01 page 10) are not in BMS yet. Price the support itself as a standard line.`);
  }

  // 5. Unit and quantity: one exact representation, never changed.
  const unit = row.unit;
  if (!unit) return hold("RATE_OR_UNIT_INVALID", `${row.code} has no unit in the catalogue.`);
  const unitPriceOne = row.sourceType === NDIS_UNIT_PRICE_ONE_TYPE;
  let quantityText: string;
  let exactAmount: number; // rate × quantity in hundredths of a cent-unit, checked for whole cents below
  let divisor: number;
  if (unit === "H") {
    if (input.quantity !== undefined && input.quantity !== null && input.quantity !== "") {
      return hold("RATE_OR_UNIT_INVALID", `${row.code} is priced by the hour: give the actual minutes only, not a quantity.`);
    }
    const minutes = input.minutes;
    if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      return hold("RATE_OR_UNIT_INVALID", "Give the actual minutes delivered as a whole number from 1 to 1440.");
    }
    quantityText = `${hoursText(minutes)} h (${minutes} min)`;
    exactAmount = rate * minutes;
    divisor = 60;
  } else {
    if (input.minutes !== undefined && input.minutes !== null) {
      return hold("RATE_OR_UNIT_INVALID", `${row.code} is priced per ${NDIS_UNIT_LABELS[unit]}: give the quantity, not minutes.`);
    }
    const hundredths = quantityHundredths(input.quantity ?? "", unitPriceOne);
    if (hundredths === null) {
      return hold("RATE_OR_UNIT_INVALID", unitPriceOne
        ? `${row.code} has a $1 unit price: give the quantity as the dollar amount (more than 0, up to 2 decimals).`
        : `${row.code} is priced per ${NDIS_UNIT_LABELS[unit]}: give a whole number of units (1 or more).`);
    }
    quantityText = `${(hundredths / 100).toFixed(hundredths % 100 === 0 ? 0 : 2)} ${unit}`;
    exactAmount = rate * hundredths;
    divisor = 100;
  }

  // 6. Rate against the official limit for the region. Blank is never zero; National is never used instead.
  const notes: string[] = [];
  const capCents = row.prices[region];
  const quoteRef = input.quoteRef?.trim() || null;
  if (row.quote === true) {
    if (!quoteRef) return hold("RATE_OR_UNIT_INVALID", `${row.code} is a quote item: give the approved quote the rate comes from.`);
    notes.push(`Quote item: the rate comes from approved quote ${quoteRef}${capCents === null ? "; the catalogue has no price limit for it" : ""}.`);
  } else if (capCents === null) {
    return hold("RATE_OR_UNIT_INVALID", `${row.code} has no ${NDIS_PRICE_REGION_LABELS[region]} price in "${version.label}". A blank price is never $0, and another region's price is not used.`);
  }
  if (unitPriceOne && capCents !== 100) {
    return hold("PRICE_CATALOGUE_MISMATCH", `${row.code} is a $1 unit price row, but its ${NDIS_PRICE_REGION_LABELS[region]} price is ${capCents === null ? "blank" : centsText(capCents)}.`);
  }
  const capApplied = CAPPED_FUNDING.has(funding) && capCents !== null;
  if (capApplied && rate > capCents!) {
    return hold("RATE_OR_UNIT_INVALID", `The agreed rate ${centsText(rate)}/${unit} is above the ${NDIS_PRICE_REGION_LABELS[region]} price limit ${centsText(capCents!)}/${unit} for ${row.code} (${NDIS_FUNDING_LABELS[funding]}). Blocked as one price exception; the agreement is not changed.`);
  }
  if (funding === "self_managed" && capCents !== null) {
    notes.push(`Self-managed: the agreed rate is used; the price limit ${centsText(capCents)}/${unit} is not applied automatically.`);
  }
  if (funding === "plan_managed") {
    notes.push(`Provider registration for ${row.group} on ${input.serviceDate}: ${input.registration.reason}`);
  }

  // 7. Amount: whole cents, or held. No rounding rule is approved yet.
  if (!Number.isSafeInteger(exactAmount)) return hold("RATE_OR_UNIT_INVALID", "The amount is too large to price.");
  if (exactAmount % divisor !== 0) {
    return hold("RATE_OR_UNIT_INVALID", `${quantityText} × ${centsText(rate)} is not a whole number of cents. Finance has not approved a rounding rule, so BMS does not round it.`);
  }
  const amountCents = exactAmount / divisor;
  notes.push("Tax is worked out separately; this amount has no GST in it.");

  return {
    ok: true,
    amountCents,
    rateCents: rate,
    capCents,
    capApplied,
    unit,
    quantityText,
    calculation: `${quantityText} × ${centsText(rate)} = ${centsText(amountCents)}`,
    funding,
    region,
    claimType: input.claimType,
    registration: input.registration.status,
    agreementRef,
    quoteRef,
    version: { id: version.id, label: version.label, digest: version.digest, effectiveFrom: version.effectiveFrom, effectiveTo: version.effectiveTo },
    row: { id: row.id, sheet: row.sheet, sourceRow: row.sourceRow, code: row.code, name: row.name, group: row.group, startDate: row.startDate!, endDate: row.endDate! },
    notes,
  };
}
