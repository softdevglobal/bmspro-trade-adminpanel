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
 * percentage is ever taken off a price: the catalogue row is the limit,
 * unless the reviewed schedule rules for a claim type say otherwise.
 * Claim types (R01 page 10) are checked in claim-rules.ts: the item flag,
 * the reviewed agreement, the schedule rules and the records.
 *
 * priceNdisService is a price check: it may leave the records out (and says
 * so). Claims use validateNdisClaimLines, which needs every record, the
 * reviewed agreement and a stable line reference, and refuses duplicates.
 */

import {
  NDIS_CATALOGUE_SCHEMA_VERSION,
  NDIS_PRICE_REGIONS,
  type CatalogueRow,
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
  CLAIM_EXCEPTION_ROUTE,
  CLAIM_HOLD_CODES,
  CLAIM_RULE_SETS,
  claimEvidenceCheck,
  claimLineConflicts,
  claimReasonGate,
  parseClaimInstant,
  type AppliedClaimRule,
  type ClaimAgreementTerms,
  type ClaimEvidenceKeys,
  type ClaimLineKeys,
  type ClaimRuleSet,
  type NdisClaimEvidence,
} from "@/lib/care-funding/claim-rules";
import {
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
  /** What the reviewed service agreement allows (R01 page 10). */
  agreement?: ClaimAgreementTerms | null;
  /** The records behind the line, as opaque references. Optional for a price check; required for a claim. */
  evidence?: NdisClaimEvidence | null;
};

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

/** Catalogue holds, the C16 codes the engine uses, one for inputs, and the claim type codes. */
export const PRICING_HOLD_CODES = [
  ...CATALOGUE_HOLD_CODES,
  "SCOPE_NOT_AUTHORISED",
  "RATE_OR_UNIT_INVALID",
  "PRICING_INPUT_MISSING",
  ...CLAIM_HOLD_CODES,
] as const;
export type PricingHoldCode = (typeof PRICING_HOLD_CODES)[number];

export type PricingHold = { ok: false; code: PricingHoldCode; message: string };

export type NdisPrice = {
  ok: true;
  /** The support amount in whole cents, before any tax. */
  amountCents: number;
  /** The rate charged per unit: the agreed rate, or the schedule rule's percent of it for a specialised claim type. */
  rateCents: number;
  /** The agreed rate (or approved quote rate) per unit. Never changed by the engine. */
  agreedRateCents: number;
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
  /** The reviewed schedule rule the claim type was checked against; finance confirms its criteria before approval. */
  claimRule: AppliedClaimRule | null;
  /** Whether the line's records were checked. A price check may leave them out; a claim line never does. */
  evidence: "checked" | "not_given";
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

export type PricingCatalogue = {
  versions: CatalogueVersion[];
  /** The stored rows of a version for the item code. */
  rowsFor: (version: CatalogueVersion) => CatalogueRow[];
  changes?: readonly ScheduleChange[];
  /** Reviewed schedule rules for claim types. Defaults to CLAIM_RULE_SETS (none yet). */
  claimRules?: readonly ClaimRuleSet[];
};

type LineMode = { required: boolean; nowMs: number | null };
type PricedLine = { result: NdisPricingResult; keys: ClaimEvidenceKeys | null };

/**
 * Price check for one NDIS service line, or a hold with one reason. Records
 * may be left out (the result says so). Not a claim: claims go through
 * validateNdisClaimLines.
 */
export function priceNdisService(input: NdisPricingInput, catalogue: PricingCatalogue): NdisPricingResult {
  return priceLine(input, catalogue, { required: false, nowMs: null }).result;
}

function priceLine(input: NdisPricingInput, catalogue: PricingCatalogue, mode: LineMode): PricedLine {
  const held = (result: PricingHold): PricedLine => ({ result, keys: null });

  // 1. Inputs. Each one is required; none is filled in for the caller.
  if (!isCatalogueDate(input.serviceDate)) return held(hold("SERVICE_DATE_INVALID", "Use the service's local date as YYYY-MM-DD."));
  const codeIssue = codeNamespaceIssue("ndis_support_item", input.itemCode);
  if (codeIssue) return held(hold("PRICING_INPUT_MISSING", codeIssue));
  const groupIssue = codeNamespaceIssue("ndis_group", input.approvedGroup);
  if (groupIssue) return held(hold("PRICING_INPUT_MISSING", `Approved service: ${groupIssue}`));
  if (!input.funding || !(NDIS_FUNDING_ARRANGEMENTS as readonly string[]).includes(input.funding)) {
    return held(hold("PRICING_INPUT_MISSING", "Say how the participant's NDIS plan is managed (NDIA-managed, plan-managed or self-managed)."));
  }
  if (!input.region || !(NDIS_PRICE_REGIONS as readonly string[]).includes(input.region)) {
    return held(hold("PRICING_INPUT_MISSING", "The participant's price region (National, Remote or Very Remote) is not set. BMS never assumes National."));
  }
  if (!isInternalClaimType(input.claimType)) return held(hold("PRICING_INPUT_MISSING", "Choose the claim reason."));
  const agreementRef = input.agreementRef?.trim() ?? "";
  if (agreementRef.length < 3) return held(hold("PRICING_INPUT_MISSING", "Give the signed service agreement the rate comes from."));
  const agreed = input.agreedRateCents;
  if (typeof agreed !== "number" || !Number.isSafeInteger(agreed) || agreed <= 0) {
    return held(hold("PRICING_INPUT_MISSING", "Give the agreed rate in dollars and cents (more than $0)."));
  }
  const funding = input.funding;
  const region = input.region;
  const changes = catalogue.changes ?? KNOWN_SCHEDULE_CHANGES;

  // 2. The signed catalogue version and the one row for this date.
  const resolved = resolveCatalogueVersion(catalogue.versions, "ndis", input.serviceDate, changes);
  if (!resolved.ok) return held(resolved);
  const { version } = resolved;
  if (version.schemaVersion !== NDIS_CATALOGUE_SCHEMA_VERSION) {
    return held(hold("PRICE_CATALOGUE_MISMATCH", `"${version.label}" uses file layout ${version.schemaVersion || "(none)"}, which BMS does not price. Import it again.`));
  }
  if (!version.approval || version.approval.digest !== version.digest) {
    return held(hold("PRICE_CATALOGUE_MISMATCH", `"${version.label}" has no finance approval for its exact rows.`));
  }
  const found = resolveCatalogueRow(version, catalogue.rowsFor(version), input.itemCode, input.serviceDate);
  if (!found.ok) return held(found);
  const row = found.row;

  // 3. The approved service and the provider's registration on the date.
  if (!row.group) {
    return held(hold("PRICING_INPUT_MISSING", `${row.code} has no registration group in the catalogue, so BMS cannot check it. Finance prices it by hand.`));
  }
  if (row.group !== input.approvedGroup) {
    return held(hold("SCOPE_NOT_AUTHORISED", `${row.code} belongs to group ${row.group}; the participant's approved service is under ${input.approvedGroup}.`));
  }
  if (funding === "ndia_managed" && input.registration.status !== "registered_for_group") {
    return held(hold("SCOPE_NOT_AUTHORISED", `NDIA-managed services need the provider registered for ${row.group} on ${input.serviceDate}. ${input.registration.reason}`));
  }

  // 4. Claim type (R01 page 10): flag (necessary, never sufficient), agreement and the reviewed schedule rules.
  const gate = claimReasonGate({
    claimType: input.claimType,
    row,
    serviceDate: input.serviceDate,
    agreement: input.agreement,
    evidence: input.evidence,
    ruleSets: catalogue.claimRules ?? CLAIM_RULE_SETS,
    changes,
  });
  if (!gate.ok) return held(gate);
  const rule = gate.rule;
  const notes: string[] = [...gate.notes];

  // 5. Unit and quantity: one exact representation, never changed.
  const unit = row.unit;
  if (!unit) return held(hold("RATE_OR_UNIT_INVALID", `${row.code} has no unit in the catalogue.`));
  const unitPriceOne = row.sourceType === NDIS_UNIT_PRICE_ONE_TYPE;
  let quantityText: string;
  let units: number; // minutes (H) or hundredths of a unit
  let divisor: number;
  if (unit === "H") {
    if (input.quantity !== undefined && input.quantity !== null && input.quantity !== "") {
      return held(hold("RATE_OR_UNIT_INVALID", `${row.code} is priced by the hour: give the actual minutes only, not a quantity.`));
    }
    const minutes = input.minutes;
    if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      return held(hold("RATE_OR_UNIT_INVALID", "Give the actual minutes delivered as a whole number from 1 to 1440."));
    }
    quantityText = `${hoursText(minutes)} h (${minutes} min)`;
    units = minutes;
    divisor = 60;
  } else {
    if (input.minutes !== undefined && input.minutes !== null) {
      return held(hold("RATE_OR_UNIT_INVALID", `${row.code} is priced per ${NDIS_UNIT_LABELS[unit]}: give the quantity, not minutes.`));
    }
    const hundredths = quantityHundredths(input.quantity ?? "", unitPriceOne);
    if (hundredths === null) {
      return held(hold("RATE_OR_UNIT_INVALID", unitPriceOne
        ? `${row.code} has a $1 unit price: give the quantity as the dollar amount (more than 0, up to 2 decimals).`
        : `${row.code} is priced per ${NDIS_UNIT_LABELS[unit]}: give a whole number of units (1 or more).`));
    }
    quantityText = `${(hundredths / 100).toFixed(hundredths % 100 === 0 ? 0 : 2)} ${unit}`;
    units = hundredths;
    divisor = 100;
  }

  // 5b. The records behind the line. Required for a claim; a price check is told when they are missing.
  const records = claimEvidenceCheck({
    claimType: input.claimType,
    serviceDate: input.serviceDate,
    unit,
    minutes: unit === "H" ? units : null,
    evidence: input.evidence,
    required: mode.required,
    nowMs: mode.nowMs,
  });
  if (!records.ok) return held(records);
  notes.push(...records.notes);

  // 6. Rate against the official limit for the region. Blank is never zero; National is never used instead.
  const capCents = row.prices[region];
  const regionLabel = NDIS_PRICE_REGION_LABELS[region];
  const quoteRef = input.quoteRef?.trim() || null;
  if (row.quote === true) {
    if (!quoteRef) return held(hold("RATE_OR_UNIT_INVALID", `${row.code} is a quote item: give the approved quote the rate comes from.`));
    notes.push(`Quote item: the rate comes from approved quote ${quoteRef}${capCents === null ? "; the catalogue has no price limit for it" : ""}.`);
  } else if (capCents === null) {
    return held(hold("RATE_OR_UNIT_INVALID", `${row.code} has no ${regionLabel} price in "${version.label}". A blank price is never $0, and another region's price is not used.`));
  }
  if (unitPriceOne && capCents !== 100) {
    return held(hold("PRICE_CATALOGUE_MISMATCH", `${row.code} is a $1 unit price row, but its ${regionLabel} price is ${capCents === null ? "blank" : centsText(capCents)}.`));
  }
  const capApplied = CAPPED_FUNDING.has(funding) && capCents !== null;
  if (capApplied && agreed > capCents!) {
    return held(hold("RATE_OR_UNIT_INVALID", `The agreed rate ${centsText(agreed)}/${unit} is above the ${regionLabel} price limit ${centsText(capCents!)}/${unit} for ${row.code} (${NDIS_FUNDING_LABELS[funding]}). Blocked as one price exception; the agreement is not changed.`));
  }
  // A schedule rule may charge part of the agreed rate, or set a lower limit. Whole cents only; never rounded.
  const chargePercent = rule?.chargePercent ?? 100;
  if ((agreed * chargePercent) % 100 !== 0) {
    return held(hold("RATE_OR_UNIT_INVALID", `${chargePercent}% of the agreed rate ${centsText(agreed)} is not a whole number of cents. Finance has not approved a rounding rule, so BMS does not round it.`));
  }
  const rate = (agreed * chargePercent) / 100;
  const limitPercent = rule?.limitPercent ?? 100;
  if (capApplied && limitPercent !== 100) {
    if ((capCents! * limitPercent) % 100 !== 0) {
      return held(hold("RATE_OR_UNIT_INVALID", `${limitPercent}% of the ${regionLabel} price limit ${centsText(capCents!)} is not a whole number of cents. Finance has not approved a rounding rule, so BMS does not round it.`));
    }
    const limit = (capCents! * limitPercent) / 100;
    if (rate > limit) {
      return held(hold("RATE_OR_UNIT_INVALID", `The charged rate ${centsText(rate)}/${unit} is above the schedule limit for this claim type: ${limitPercent}% of the ${regionLabel} price limit, ${centsText(limit)}/${unit}. Blocked as one price exception; the agreement is not changed.`));
    }
    notes.push(`Schedule limit for this claim type: ${limitPercent}% of the ${regionLabel} price limit, ${centsText(limit)}/${unit}.`);
  }
  if (funding === "self_managed" && capCents !== null) {
    notes.push(`Self-managed: the agreed rate is used; the price limit ${centsText(capCents)}/${unit} is not applied automatically.`);
  }
  if (funding === "plan_managed") {
    notes.push(`Provider registration for ${row.group} on ${input.serviceDate}: ${input.registration.reason}`);
  }

  // 7. Amount: whole cents, or held. No rounding rule is approved yet.
  const exactAmount = rate * units;
  if (!Number.isSafeInteger(exactAmount)) return held(hold("RATE_OR_UNIT_INVALID", "The amount is too large to price."));
  if (exactAmount % divisor !== 0) {
    return held(hold("RATE_OR_UNIT_INVALID", `${quantityText} × ${centsText(rate)} is not a whole number of cents. Finance has not approved a rounding rule, so BMS does not round it.`));
  }
  const amountCents = exactAmount / divisor;
  if (rule) {
    notes.push(`Before approval, finance confirms against "${rule.ruleSetId}" (${rule.clause}): ${rule.financeCriteria.join("; ")}.`);
  }
  notes.push("Tax is worked out separately; this amount has no GST in it.");
  const rateText = chargePercent === 100 ? centsText(rate) : `${centsText(rate)} (${chargePercent}% of the agreed ${centsText(agreed)})`;

  return {
    keys: records.keys,
    result: {
      ok: true,
      amountCents,
      rateCents: rate,
      agreedRateCents: agreed,
      capCents,
      capApplied,
      unit,
      quantityText,
      calculation: `${quantityText} × ${rateText} = ${centsText(amountCents)}`,
      funding,
      region,
      claimType: input.claimType,
      registration: input.registration.status,
      agreementRef,
      quoteRef,
      version: { id: version.id, label: version.label, digest: version.digest, effectiveFrom: version.effectiveFrom, effectiveTo: version.effectiveTo },
      row: { id: row.id, sheet: row.sheet, sourceRow: row.sourceRow, code: row.code, name: row.name, group: row.group, startDate: row.startDate!, endDate: row.endDate! },
      claimRule: rule,
      evidence: records.checked ? "checked" : "not_given",
      notes,
    },
  };
}

// ---------------------------------------------------------------------------
// Claim lines (R01 page 10): every record, the reviewed agreement, no duplicates
// ---------------------------------------------------------------------------

export type NdisClaimLineInput = NdisPricingInput & {
  /** Stable, unique reference of this claim line. */
  lineRef: string;
  /** Opaque participant reference (never a name or NDIS number). */
  participantRef: string;
};

export type NdisClaimLine = NdisPrice & { lineRef: string; participantRef: string; keys: ClaimLineKeys };
/** A held claim line. Every claim exception goes to the authorised finance operator. */
export type NdisClaimHold = PricingHold & { lineRef: string; route: typeof CLAIM_EXCEPTION_ROUTE };
export type NdisClaimLineResult = NdisClaimLine | NdisClaimHold;

const lineText = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/**
 * Checks claim lines: each one priced with every record checked, the
 * reviewed agreement and a stable line reference, then no line may claim
 * what another line (or a line already claimed, `existing`) claims. Pass
 * in `existing` only other lines, never the lines being checked again. `now`
 * is the check time as local time with its offset; nothing later is claimed.
 * Results come back in the order given.
 */
export function validateNdisClaimLines(
  lines: readonly NdisClaimLineInput[],
  catalogue: PricingCatalogue,
  context: { now: string; existing?: readonly ClaimLineKeys[] },
): NdisClaimLineResult[] {
  const now = parseClaimInstant(context.now);
  if (!now) throw new TypeError("validateNdisClaimLines needs the check time as local time with its offset.");

  const results: NdisClaimLineResult[] = lines.map((line) => {
    const lineRef = lineText(line.lineRef);
    const participantRef = lineText(line.participantRef);
    const routed = (result: PricingHold): NdisClaimHold => ({ ...result, lineRef, route: CLAIM_EXCEPTION_ROUTE });
    if (!lineRef || lineRef.length > 200) return routed(hold("EVIDENCE_INCOMPLETE", "Every claim line needs its own stable line reference."));
    if (!participantRef || participantRef.length > 200) return routed(hold("EVIDENCE_INCOMPLETE", "Give the participant reference for the claim line."));
    if (line.agreement?.reviewed !== true) {
      return routed(hold("CLAIM_REASON_NOT_ALLOWED", "A claim needs the reviewed service agreement. This agreement has not been reviewed."));
    }
    const priced = priceLine(line, catalogue, { required: true, nowMs: now.ms });
    if (!priced.result.ok) return routed(priced.result);
    if (!priced.keys) return routed(hold("EVIDENCE_INCOMPLETE", "The line's records were not checked."));
    return {
      ...priced.result,
      lineRef,
      participantRef,
      keys: { ...priced.keys, lineRef, participantRef, claimType: line.claimType, itemCode: line.itemCode, serviceDate: line.serviceDate },
    };
  });

  const conflicts = claimLineConflicts(
    results.filter((result): result is NdisClaimLine => result.ok).map((result) => result.keys),
    context.existing ?? [],
  );
  if (conflicts.length === 0) return results;
  return results.map((result) => {
    if (!result.ok) return result;
    const conflict = conflicts.find((item) => item.lineRefs.includes(result.lineRef));
    return conflict ? { ok: false, code: conflict.code, message: conflict.message, lineRef: result.lineRef, route: CLAIM_EXCEPTION_ROUTE } : result;
  });
}
