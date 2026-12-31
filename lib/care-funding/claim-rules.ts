/**
 * Claim types and specialised billing (upgrade R01, C03, page 10). Pure: no
 * reads or writes, and the same answer every time for the same inputs.
 *
 * The BMS claim types are meanings, not payer codes; claim-templates.ts maps
 * each one to the exact official code before anything is exported. Every
 * claim type has its own business check:
 *   - the item's catalogue flag, where there is one: necessary, never enough;
 *   - the reviewed service agreement, where the claim needs the
 *     participant's agreement (non-face-to-face, travel, cancellations);
 *   - the records that prove it, as opaque references only (no clinical
 *     detail), with real local times and offsets, never more time than the
 *     record shows and never a future time;
 *   - the current schedule's rules for the service date: a reviewed rule set
 *     taken from the official Pricing Arrangements. None is reviewed yet, so
 *     these claims are held. No schedule number is assumed in this file;
 *   - no two lines claim the same record, booking, trip share or worker time.
 * Every claim exception goes to the provider's authorised finance operator.
 */

import type { CatalogueRow, NdisItemFlag, NdisUnit } from "@/lib/care-funding/catalogue-import";
import {
  KNOWN_SCHEDULE_CHANGES,
  isCatalogueDate,
  type ScheduleChange,
} from "@/lib/care-funding/catalogue-versions";
import {
  INTERNAL_CLAIM_TYPES,
  INTERNAL_CLAIM_TYPE_LABELS,
  type InternalClaimType,
} from "@/lib/care-funding/code-types";

// ---------------------------------------------------------------------------
// Holds and the exception route
// ---------------------------------------------------------------------------

/** New reason codes for claim checks (R01 page 29 names). */
export const CLAIM_HOLD_CODES = ["CLAIM_REASON_NOT_ALLOWED", "EVIDENCE_INCOMPLETE", "DUPLICATE_CLAIM"] as const;
export type ClaimHoldCode =
  | (typeof CLAIM_HOLD_CODES)[number]
  | "RATE_OR_UNIT_INVALID"
  | "PRICE_CATALOGUE_UNPUBLISHED"
  | "PRICE_CATALOGUE_STALE"
  | "PRICE_CATALOGUE_MISMATCH";
export type ClaimHold = { ok: false; code: ClaimHoldCode; message: string };

const hold = (code: ClaimHoldCode, message: string): ClaimHold => ({ ok: false, code, message });

/** Who works every claim exception (R01 page 10). */
export const CLAIM_EXCEPTION_ROUTE = "finance" as const;
export const CLAIM_EXCEPTION_ROUTE_LABEL = "Authorised finance operator";

// ---------------------------------------------------------------------------
// The check for each claim type (R01 page 10 table)
// ---------------------------------------------------------------------------

/** When a claim type needs the current schedule's reviewed rules. */
export type ScheduleRuleNeed = "none" | "always" | "advance_or_milestone" | "authorised_rule";

export type ClaimTypeCheck = {
  claimType: InternalClaimType;
  /** The business check, in plain words. */
  check: string;
  /** Catalogue flag that must be Y. */
  flag: NdisItemFlag | null;
  /** Only quote items can be claimed this way. */
  quoteItem: boolean;
  /** The reviewed service agreement must allow this claim type. */
  agreementMustAllow: boolean;
  scheduleRule: ScheduleRuleNeed;
  /** Records a claim line needs. */
  evidence: string[];
};

export const CLAIM_TYPE_CHECKS: Record<InternalClaimType, ClaimTypeCheck> = {
  STANDARD: {
    claimType: "STANDARD",
    check: "Actual delivered support, approved item, units, time and agreement.",
    flag: null,
    quoteItem: false,
    agreementMustAllow: false,
    scheduleRule: "none",
    evidence: ["the delivered service record (booking, worker, actual start and end)"],
  },
  NON_FACE_TO_FACE: {
    claimType: "NON_FACE_TO_FACE",
    check: "Item flag permits, actual participant-benefiting work, agreement; never general overhead.",
    flag: "nonFaceToFace",
    quoteItem: false,
    agreementMustAllow: true,
    scheduleRule: "always",
    evidence: ["the work log for participant-specific work (worker, actual start and end)", "confirmation it is not general overhead"],
  },
  PROVIDER_TRAVEL: {
    claimType: "PROVIDER_TRAVEL",
    check: "Item flag, the schedule's travel criteria, actual times and allowable costs, agreement and apportionment. Staff travel pay is separate.",
    flag: "providerTravel",
    quoteItem: false,
    agreementMustAllow: true,
    scheduleRule: "always",
    evidence: [
      "the travel log (worker, actual start and end)",
      "the delivered service it was for",
      "this participant's share of the trip",
      "receipts or a distance log for non-labour costs",
    ],
  },
  SHORT_NOTICE_CANCEL: {
    claimType: "SHORT_NOTICE_CANCEL",
    check: "Item flag and the schedule's criteria, including notice and circumstances; actual cancellation proof; never claimed as delivered care.",
    flag: "shortNoticeCancel",
    quoteItem: false,
    agreementMustAllow: true,
    scheduleRule: "always",
    evidence: ["the cancelled booking (scheduled start and end)", "when notice was given, or a no-show", "proof of the cancellation", "no delivered record for the booking"],
  },
  NDIA_REQUESTED_REPORT: {
    claimType: "NDIA_REQUESTED_REPORT",
    check: "Eligible item and an actual report the NDIA requested, with evidence and time.",
    flag: "ndiaRequestedReport",
    quoteItem: false,
    agreementMustAllow: false,
    scheduleRule: "always",
    evidence: ["the NDIA's request and its date", "the report", "the work log for the report time"],
  },
  IRREGULAR_SIL: {
    claimType: "IRREGULAR_SIL",
    check: "Item flag, the participant's own setting and a genuine eligible exception; its own service scope.",
    flag: "irregularSil",
    quoteItem: false,
    agreementMustAllow: false,
    scheduleRule: "always",
    evidence: ["the participant's SIL setting record", "evidence of the eligible exception", "the support time log (worker, actual start and end)"],
  },
  QUOTABLE: {
    claimType: "QUOTABLE",
    check: "Approved quote, then delivery or receipt, or an advance or milestone the quote documents and the schedule permits; item conditions.",
    flag: null,
    quoteItem: true,
    agreementMustAllow: false,
    scheduleRule: "advance_or_milestone",
    evidence: ["the approved quote", "the delivery record or receipt, or the milestone documented in the quote"],
  },
  LEGACY_OTHER: {
    claimType: "LEGACY_OTHER",
    check: "An explicit authorised rule in the reviewed schedule rules; never a fallback code. A legacy item is a standard line, priced from the catalogue version that covers its date.",
    flag: null,
    quoteItem: false,
    agreementMustAllow: false,
    scheduleRule: "authorised_rule",
    evidence: ["the authorised rule", "the record the claim rests on"],
  },
};

// ---------------------------------------------------------------------------
// Reviewed schedule rules (from the official Pricing Arrangements)
// ---------------------------------------------------------------------------

export type ScheduleRuledClaimType = Exclude<InternalClaimType, "STANDARD" | "LEGACY_OTHER">;

export type ClaimScheduleRule = {
  /** Section of the official document, as printed. */
  clause: string;
  /** The line is charged at this percent of the agreed rate (100 = the full agreed rate). Whole number 1–100. */
  chargePercent: number;
  /** This claim type's price limit as a percent of the item's regional limit (100 = the same limit). Whole number 1–100. */
  limitPercent: number;
  /** Schedule conditions BMS cannot read from records. Finance confirms each one on the line before approval. */
  financeCriteria: string[];
};

/** A claim the schedule or the NDIA authorises outside the usual claim types. */
export type AuthorisedClaimRule = { id: string; clause: string; text: string; itemCodes: string[] };

export type ClaimRuleSet = {
  scheme: "ndis";
  /** Official document title and version, as printed. */
  id: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  sourceUrl: string;
  sha256: string;
  reviewedOn: string;
  /** Finance reviewer who checked these rules against the document. */
  reviewedBy: string;
  rules: Partial<Record<ScheduleRuledClaimType, ClaimScheduleRule>>;
  authorisedRules: AuthorisedClaimRule[];
};

/**
 * Reviewed schedule rules. Empty until finance reviews the current official
 * Pricing Arrangements (the 1 January 2027 schedule is not final yet). Add an
 * entry only from the reviewed document, with its source and SHA-256.
 */
export const CLAIM_RULE_SETS: readonly ClaimRuleSet[] = [];

const percentOk = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 100;
const textOk = (value: unknown) => typeof value === "string" && value.trim().length > 0;

/** Plain reason a rule set entry cannot be used, or null. */
export function claimRuleSetIssue(set: ClaimRuleSet): string | null {
  if (set.scheme !== "ndis") return "Only NDIS schedule rules are supported.";
  if (!textOk(set.id)) return "The document title and version are missing.";
  if (!isCatalogueDate(set.effectiveFrom)) return "The start date is not a real date.";
  if (set.effectiveTo !== null && (!isCatalogueDate(set.effectiveTo) || set.effectiveTo < set.effectiveFrom)) return "The end date is not a real date after the start.";
  if (typeof set.sourceUrl !== "string" || !/^https:\/\/\S+$/.test(set.sourceUrl)) return "The source link must be an https address.";
  if (typeof set.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(set.sha256)) return "The document SHA-256 must be 64 lowercase hex characters.";
  if (!isCatalogueDate(set.reviewedOn) || !textOk(set.reviewedBy)) return "Who reviewed it, and when, is missing.";
  for (const [type, rule] of Object.entries(set.rules)) {
    if (!rule) continue;
    if (!(INTERNAL_CLAIM_TYPES as readonly string[]).includes(type) || type === "STANDARD" || type === "LEGACY_OTHER") return `"${type}" cannot have a schedule rule.`;
    if (!textOk(rule.clause)) return `The rule for ${type} has no clause.`;
    if (!percentOk(rule.chargePercent) || !percentOk(rule.limitPercent)) return `The rule for ${type} needs whole percentages from 1 to 100.`;
    if (!Array.isArray(rule.financeCriteria) || !rule.financeCriteria.every(textOk)) return `The rule for ${type} has a blank finance check.`;
  }
  const ids = new Set<string>();
  for (const rule of set.authorisedRules) {
    if (!textOk(rule.id) || !textOk(rule.clause) || !textOk(rule.text)) return "An authorised rule is missing its id, clause or text.";
    if (ids.has(rule.id)) return `Authorised rule ${rule.id} is listed twice.`;
    ids.add(rule.id);
    if (!Array.isArray(rule.itemCodes) || rule.itemCodes.length === 0 || !rule.itemCodes.every(textOk)) return `Authorised rule ${rule.id} lists no item numbers.`;
  }
  return null;
}

export type ClaimRuleSetResolution = { ok: true; set: ClaimRuleSet } | ClaimHold;

/** The one reviewed rule set for this local service date, or a hold. */
export function resolveClaimRuleSet(
  sets: readonly ClaimRuleSet[],
  serviceDate: string,
  changes: readonly ScheduleChange[] = KNOWN_SCHEDULE_CHANGES,
): ClaimRuleSetResolution {
  const live = sets.filter((set) => set.scheme === "ndis" && set.effectiveFrom <= serviceDate
    && (set.effectiveTo === null || serviceDate <= set.effectiveTo));
  if (live.length === 0) {
    return hold("PRICE_CATALOGUE_UNPUBLISHED", `No reviewed NDIS schedule rules cover ${serviceDate}. Finance adds them from the current official Pricing Arrangements first.`);
  }
  if (live.length > 1) {
    return hold("PRICE_CATALOGUE_MISMATCH", `More than one set of reviewed schedule rules covers ${serviceDate}. Fix their dates.`);
  }
  const set = live[0];
  const issue = claimRuleSetIssue(set);
  if (issue) return hold("PRICE_CATALOGUE_MISMATCH", `Schedule rules "${set.id}": ${issue}`);
  const change = changes.find((item) => item.scheme === "ndis" && item.from <= serviceDate && set.effectiveFrom < item.from);
  if (change) {
    return hold("PRICE_CATALOGUE_STALE", `${change.label}: the schedule rules in "${set.id}" are from before ${change.from}. Claims from then wait for the reviewed final schedule; old rules are not carried over.`);
  }
  return { ok: true, set };
}

/** The rule a line was checked against. Finance confirms `financeCriteria` before approval. */
export type AppliedClaimRule = {
  ruleSetId: string;
  sourceUrl: string;
  clause: string;
  chargePercent: number;
  limitPercent: number;
  financeCriteria: string[];
};

// ---------------------------------------------------------------------------
// Evidence: opaque references only, never clinical detail
// ---------------------------------------------------------------------------

/** Actual time from a record: ISO 8601 local time with its offset, e.g. "2026-12-15T09:00+11:00". */
export type ClaimWindow = { start: string; end: string };

export type NdisClaimEvidence = {
  delivery?: { recordRef: string; bookingRef: string; workerRef: string; status: string; window: ClaimWindow };
  nonFaceToFace?: { workLogRef: string; workerRef: string; window: ClaimWindow; participantSpecific: boolean };
  travel?: {
    travelLogRef: string;
    workerRef: string;
    window: ClaimWindow;
    /** The delivered service the trip was for. */
    forServiceRef: string;
    /** This participant's share of the trip, whole percent 1–100. */
    sharePercent: number;
    /** Receipts or the distance log, for non-labour cost lines. */
    costEvidenceRefs?: string[];
  };
  cancellation?: {
    bookingRef: string;
    scheduled: ClaimWindow;
    /** When the participant gave notice; null for a no-show. */
    noticeAt: string | null;
    noShow: boolean;
    proofRef: string;
    hasDeliveredRecord: boolean;
  };
  report?: { requestRef: string; requestedOn: string; reportRef: string; workLogRef: string; workerRef: string; window: ClaimWindow };
  irregularSil?: { settingRef: string; exceptionRef: string; supportLogRef: string; workerRef: string; window: ClaimWindow };
  quote?: { basis: "delivered" | "receipt" | "advance" | "milestone"; evidenceRef: string; milestoneRef?: string | null };
  legacy?: { ruleId: string; recordRef: string };
};

type EvidenceSlot = keyof NdisClaimEvidence;

const EVIDENCE_SLOT: Record<InternalClaimType, EvidenceSlot> = {
  STANDARD: "delivery",
  NON_FACE_TO_FACE: "nonFaceToFace",
  PROVIDER_TRAVEL: "travel",
  SHORT_NOTICE_CANCEL: "cancellation",
  NDIA_REQUESTED_REPORT: "report",
  IRREGULAR_SIL: "irregularSil",
  QUOTABLE: "quote",
  LEGACY_OTHER: "legacy",
};

const SLOT_LABELS: Record<EvidenceSlot, string> = {
  delivery: "delivered service",
  nonFaceToFace: "non-face-to-face work",
  travel: "travel",
  cancellation: "cancellation",
  report: "report",
  irregularSil: "irregular SIL",
  quote: "quote",
  legacy: "authorised rule",
};

const QUOTE_BASES = ["delivered", "receipt", "advance", "milestone"] as const;

const INSTANT = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?([+-](?:0\d|1[0-4]):[0-5]\d)$/;

/** "2026-12-15T09:00+11:00" → its local date and instant. A time without its offset (or with Z) is refused. */
export function parseClaimInstant(value: unknown): { localDate: string; ms: number } | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const match = INSTANT.exec(text);
  if (!match || !isCatalogueDate(match[1])) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? { localDate: match[1], ms } : null;
}

const ref = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const refOk = (value: unknown): boolean => {
  const text = ref(value);
  return text.length > 0 && text.length <= 200;
};

type CheckedWindow = { ok: true; startMs: number; endMs: number; minutes: number };

function checkWindow(window: ClaimWindow | undefined, what: string, serviceDate: string, nowMs: number | null): CheckedWindow | ClaimHold {
  const start = parseClaimInstant(window?.start);
  const end = parseClaimInstant(window?.end);
  if (!start || !end) return hold("EVIDENCE_INCOMPLETE", `${what}: give the start and end as local time with the time zone offset, for example 2026-12-15T09:00+11:00.`);
  if (end.ms <= start.ms) return hold("EVIDENCE_INCOMPLETE", `${what}: the end is not after the start.`);
  const minutes = Math.floor((end.ms - start.ms) / 60_000);
  if (minutes > 1440) return hold("EVIDENCE_INCOMPLETE", `${what} is longer than 24 hours. One line covers one day.`);
  if (start.localDate !== serviceDate) return hold("EVIDENCE_INCOMPLETE", `${what} starts on ${start.localDate} (local), not on the service date ${serviceDate}.`);
  if (nowMs !== null && end.ms > nowMs) return hold("EVIDENCE_INCOMPLETE", `${what} ends in the future. Only actual time is claimed.`);
  return { ok: true, startMs: start.ms, endMs: end.ms, minutes };
}

function minutesText(minutes: number): string {
  const hours = Math.trunc(minutes / 60);
  const rest = minutes % 60;
  return hours === 0 ? `${rest} min` : rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** What the duplicate check needs from a line's records. */
export type ClaimEvidenceKeys = {
  /** Every record the line uses up. One record backs one line. */
  refs: string[];
  bookingRef: string | null;
  bookingUse: "delivered" | "cancelled" | null;
  workerRef: string | null;
  /** Actual worked time; null for cancellations and quote lines. */
  window: { startMs: number; endMs: number } | null;
  trip: { ref: string; kind: "time" | "costs"; sharePercent: number } | null;
};

export type ClaimEvidenceResult =
  | { ok: true; checked: true; notes: string[]; keys: ClaimEvidenceKeys }
  | { ok: true; checked: false; notes: string[]; keys: null }
  | ClaimHold;

/**
 * Checks the records for one line. `minutes` is the claimed time for hourly
 * items (null for other units). `required` is true for claim lines; a price
 * check may leave the records out and is told so.
 */
export function claimEvidenceCheck(input: {
  claimType: InternalClaimType;
  serviceDate: string;
  unit: NdisUnit;
  minutes: number | null;
  evidence: NdisClaimEvidence | null | undefined;
  required: boolean;
  nowMs: number | null;
}): ClaimEvidenceResult {
  const { claimType, serviceDate, unit, nowMs } = input;
  const label = INTERNAL_CLAIM_TYPE_LABELS[claimType];
  const check = CLAIM_TYPE_CHECKS[claimType];
  const slot = EVIDENCE_SLOT[claimType];
  const evidence = input.evidence ?? {};
  const others = (Object.keys(evidence) as EvidenceSlot[]).filter((key) => key !== slot && evidence[key] !== undefined && evidence[key] !== null);
  if (others.length > 0) {
    return hold("EVIDENCE_INCOMPLETE", `This line has ${others.map((key) => SLOT_LABELS[key]).join(" and ")} records, but it is claimed as "${label}". One line, one claim type.`);
  }
  if (!evidence[slot]) {
    if (input.required) return hold("EVIDENCE_INCOMPLETE", `"${label}" needs ${check.evidence.join("; ")}.`);
    return { ok: true, checked: false, notes: [`Price check only: the records were not checked. A "${label}" claim needs ${check.evidence.join("; ")}.`], keys: null };
  }

  const notes: string[] = [];
  /** Hourly items: never more minutes than the record shows. */
  const within = (actual: number, what: string): ClaimHold | null => {
    if (unit !== "H" || input.minutes === null) return null;
    if (input.minutes > actual) {
      return hold("EVIDENCE_INCOMPLETE", `${input.minutes} min is more than the ${minutesText(actual)} the ${what} shows. BMS never claims more time than the record.`);
    }
    if (input.minutes < actual) notes.push(`Claims ${input.minutes} of the ${actual} minutes the ${what} shows.`);
    return null;
  };
  const done = (keys: ClaimEvidenceKeys): ClaimEvidenceResult => ({ ok: true, checked: true, notes, keys });

  switch (claimType) {
    case "STANDARD": {
      const record = evidence.delivery!;
      if (![record.recordRef, record.bookingRef, record.workerRef].every(refOk)) return hold("EVIDENCE_INCOMPLETE", "The delivered service record needs its record, booking and worker references.");
      if (record.status !== "delivered") {
        return hold("EVIDENCE_INCOMPLETE", `The service record is "${ref(record.status) || "blank"}", not delivered. A missed or cancelled visit is never claimed as delivered care.`);
      }
      const window = checkWindow(record.window, "The delivered service", serviceDate, nowMs);
      if (!window.ok) return window;
      const over = within(window.minutes, "delivered service record");
      if (over) return over;
      return done({ refs: [`record:${ref(record.recordRef)}`], bookingRef: ref(record.bookingRef), bookingUse: "delivered", workerRef: ref(record.workerRef), window: { startMs: window.startMs, endMs: window.endMs }, trip: null });
    }
    case "NON_FACE_TO_FACE": {
      const record = evidence.nonFaceToFace!;
      if (![record.workLogRef, record.workerRef].every(refOk)) return hold("EVIDENCE_INCOMPLETE", "Non-face-to-face work needs its work log and worker references.");
      if (record.participantSpecific !== true) {
        return hold("CLAIM_REASON_NOT_ALLOWED", "Only work done for this participant is claimed as non-face-to-face. General overhead is never claimed.");
      }
      const window = checkWindow(record.window, "The non-face-to-face work", serviceDate, nowMs);
      if (!window.ok) return window;
      const over = within(window.minutes, "work log");
      if (over) return over;
      return done({ refs: [`record:${ref(record.workLogRef)}`], bookingRef: null, bookingUse: null, workerRef: ref(record.workerRef), window: { startMs: window.startMs, endMs: window.endMs }, trip: null });
    }
    case "PROVIDER_TRAVEL": {
      const record = evidence.travel!;
      if (![record.travelLogRef, record.workerRef, record.forServiceRef].every(refOk)) {
        return hold("EVIDENCE_INCOMPLETE", "Travel needs the travel log, the worker and the delivered service it was for.");
      }
      if (!percentOk(record.sharePercent)) return hold("EVIDENCE_INCOMPLETE", "Give this participant's share of the trip as a whole percent from 1 to 100.");
      const window = checkWindow(record.window, "The trip", serviceDate, nowMs);
      if (!window.ok) return window;
      const kind = unit === "H" ? "time" : "costs";
      if (kind === "time") {
        if (input.minutes !== null && input.minutes * 100 > window.minutes * record.sharePercent) {
          return hold("EVIDENCE_INCOMPLETE", `${input.minutes} min is more than this participant's ${record.sharePercent}% share of the ${minutesText(window.minutes)} trip. Travel time is never claimed beyond the actual trip and its share.`);
        }
      } else {
        const receipts = Array.isArray(record.costEvidenceRefs) ? record.costEvidenceRefs : [];
        if (receipts.length === 0 || !receipts.every(refOk)) return hold("EVIDENCE_INCOMPLETE", "Non-labour travel costs need the receipts or the distance log.");
      }
      notes.push(`Trip ${ref(record.travelLogRef)} for service ${ref(record.forServiceRef)}: ${minutesText(window.minutes)}, ${record.sharePercent}% for this participant.`);
      notes.push("Staff travel pay is separate (payroll); this line does not pay the worker.");
      return done({
        refs: [],
        bookingRef: null,
        bookingUse: null,
        workerRef: ref(record.workerRef),
        window: kind === "time" ? { startMs: window.startMs, endMs: window.endMs } : null,
        trip: { ref: ref(record.travelLogRef), kind, sharePercent: record.sharePercent },
      });
    }
    case "SHORT_NOTICE_CANCEL": {
      const record = evidence.cancellation!;
      if (![record.bookingRef, record.proofRef].every(refOk)) return hold("EVIDENCE_INCOMPLETE", "A cancellation needs the booking and the proof of the cancellation.");
      if (record.hasDeliveredRecord !== false) {
        return hold("CLAIM_REASON_NOT_ALLOWED", `Booking ${ref(record.bookingRef)} has a delivered record. It is claimed as delivered care, never also as a cancellation.`);
      }
      const scheduled = checkWindow(record.scheduled, "The cancelled booking", serviceDate, null);
      if (!scheduled.ok) return scheduled;
      if (nowMs !== null && scheduled.startMs > nowMs) return hold("EVIDENCE_INCOMPLETE", "The booking has not started yet. A cancellation is claimed after the booked time.");
      if (record.noShow === true) {
        if (record.noticeAt !== null && record.noticeAt !== undefined && record.noticeAt !== "") {
          return hold("EVIDENCE_INCOMPLETE", "Record either a no-show or when notice was given, not both.");
        }
        notes.push("No-show: no notice was given.");
      } else {
        const notice = parseClaimInstant(record.noticeAt);
        if (!notice) return hold("EVIDENCE_INCOMPLETE", "Give when notice was given (local time with the offset), or record a no-show.");
        if (notice.ms >= scheduled.startMs) return hold("EVIDENCE_INCOMPLETE", "Notice given at or after the booked start is a no-show. Record it as one.");
        notes.push(`Notice was given ${minutesText(Math.floor((scheduled.startMs - notice.ms) / 60_000))} before the booked start.`);
      }
      const over = within(scheduled.minutes, "booking");
      if (over) return over;
      return done({ refs: [`cancel:${ref(record.bookingRef)}`], bookingRef: ref(record.bookingRef), bookingUse: "cancelled", workerRef: null, window: null, trip: null });
    }
    case "NDIA_REQUESTED_REPORT": {
      const record = evidence.report!;
      if (![record.requestRef, record.reportRef, record.workLogRef, record.workerRef].every(refOk)) {
        return hold("EVIDENCE_INCOMPLETE", "A requested report needs the NDIA's request, the report, the work log and the worker.");
      }
      if (!isCatalogueDate(record.requestedOn) || record.requestedOn > serviceDate) {
        return hold("EVIDENCE_INCOMPLETE", "The NDIA's request date must be a real date on or before the report work.");
      }
      const window = checkWindow(record.window, "The report work", serviceDate, nowMs);
      if (!window.ok) return window;
      const over = within(window.minutes, "work log");
      if (over) return over;
      return done({ refs: [`report:${ref(record.reportRef)}`, `record:${ref(record.workLogRef)}`], bookingRef: null, bookingUse: null, workerRef: ref(record.workerRef), window: { startMs: window.startMs, endMs: window.endMs }, trip: null });
    }
    case "IRREGULAR_SIL": {
      const record = evidence.irregularSil!;
      if (![record.settingRef, record.exceptionRef, record.supportLogRef, record.workerRef].every(refOk)) {
        return hold("EVIDENCE_INCOMPLETE", "Irregular SIL needs the participant's setting, the exception evidence, the support log and the worker.");
      }
      const window = checkWindow(record.window, "The irregular SIL support", serviceDate, nowMs);
      if (!window.ok) return window;
      const over = within(window.minutes, "support log");
      if (over) return over;
      return done({ refs: [`record:${ref(record.supportLogRef)}`], bookingRef: null, bookingUse: null, workerRef: ref(record.workerRef), window: { startMs: window.startMs, endMs: window.endMs }, trip: null });
    }
    case "QUOTABLE": {
      const record = evidence.quote!;
      if (!(QUOTE_BASES as readonly string[]).includes(record.basis) || !refOk(record.evidenceRef)) {
        return hold("EVIDENCE_INCOMPLETE", "A quote line needs the delivery record or receipt, or the advance or milestone, with its reference.");
      }
      const staged = record.basis === "advance" || record.basis === "milestone";
      if (staged && !refOk(record.milestoneRef)) return hold("EVIDENCE_INCOMPLETE", `An ${record.basis} needs the milestone the approved quote documents.`);
      return done({
        refs: [`record:${ref(record.evidenceRef)}`, ...(staged ? [`milestone:${ref(record.milestoneRef)}`] : [])],
        bookingRef: null,
        bookingUse: null,
        workerRef: null,
        window: null,
        trip: null,
      });
    }
    case "LEGACY_OTHER": {
      const record = evidence.legacy!;
      if (!refOk(record.recordRef)) return hold("EVIDENCE_INCOMPLETE", "An authorised-rule line needs the record the claim rests on.");
      return done({ refs: [`record:${ref(record.recordRef)}`], bookingRef: null, bookingUse: null, workerRef: null, window: null, trip: null });
    }
  }
}

// ---------------------------------------------------------------------------
// The claim type gate (flag, agreement, schedule rules)
// ---------------------------------------------------------------------------

/** What the reviewed service agreement allows beyond standard support. */
export type ClaimAgreementTerms = { reviewed: boolean; allows: readonly InternalClaimType[] };

export type ClaimGate = { ok: true; rule: AppliedClaimRule | null; notes: string[] };

/**
 * Whether this claim type can be used for this row on this date: the flag,
 * the quote rule, the agreement and the reviewed schedule rules. Records are
 * checked separately (claimEvidenceCheck).
 */
export function claimReasonGate(input: {
  claimType: InternalClaimType;
  row: Pick<CatalogueRow, "code" | "quote" | "flags">;
  serviceDate: string;
  agreement: ClaimAgreementTerms | null | undefined;
  evidence: NdisClaimEvidence | null | undefined;
  ruleSets: readonly ClaimRuleSet[];
  changes?: readonly ScheduleChange[];
}): ClaimGate | ClaimHold {
  const { claimType, row } = input;
  const check = CLAIM_TYPE_CHECKS[claimType];
  const label = INTERNAL_CLAIM_TYPE_LABELS[claimType];

  if (check.quoteItem && row.quote !== true) {
    return hold("CLAIM_REASON_NOT_ALLOWED", `${row.code} is not a quote item, so it cannot be claimed as "${label}".`);
  }
  if (check.flag) {
    const value = row.flags[check.flag];
    if (value !== "Y") return hold("CLAIM_REASON_NOT_ALLOWED", `${row.code} does not allow "${label}" (its catalogue flag is ${value ?? "blank"}).`);
  }
  if (check.agreementMustAllow) {
    if (input.agreement?.reviewed !== true) {
      return hold("CLAIM_REASON_NOT_ALLOWED", `"${label}" needs a reviewed service agreement that allows it. This agreement has not been reviewed for it.`);
    }
    if (!input.agreement.allows.includes(claimType)) {
      return hold("CLAIM_REASON_NOT_ALLOWED", `The reviewed service agreement does not allow "${label}".`);
    }
  }

  const ruleId = claimType === "LEGACY_OTHER" ? ref(input.evidence?.legacy?.ruleId) : "";
  if (claimType === "LEGACY_OTHER" && !ruleId) {
    return hold("CLAIM_REASON_NOT_ALLOWED", `"${label}" needs an explicit authorised rule. BMS never falls back to another code.`);
  }
  const basis = input.evidence?.quote?.basis;
  const needsRule = check.scheduleRule === "always" || check.scheduleRule === "authorised_rule"
    || (check.scheduleRule === "advance_or_milestone" && (basis === "advance" || basis === "milestone"));
  if (!needsRule) return { ok: true, rule: null, notes: [] };

  const resolved = resolveClaimRuleSet(input.ruleSets, input.serviceDate, input.changes ?? KNOWN_SCHEDULE_CHANGES);
  if (!resolved.ok) return { ...resolved, message: `"${label}": ${resolved.message}` };
  const { set } = resolved;

  if (claimType === "LEGACY_OTHER") {
    const rule = set.authorisedRules.find((item) => item.id === ruleId);
    if (!rule) return hold("CLAIM_REASON_NOT_ALLOWED", `"${set.id}" has no authorised rule "${ruleId}". BMS never falls back to another code.`);
    if (!rule.itemCodes.includes(row.code)) return hold("CLAIM_REASON_NOT_ALLOWED", `Authorised rule ${rule.id} does not cover ${row.code}.`);
    return {
      ok: true,
      rule: { ruleSetId: set.id, sourceUrl: set.sourceUrl, clause: rule.clause, chargePercent: 100, limitPercent: 100, financeCriteria: [rule.text] },
      notes: [`Authorised rule ${rule.id} (${set.id}, ${rule.clause}).`],
    };
  }
  const rule = set.rules[claimType as ScheduleRuledClaimType];
  if (!rule) return hold("CLAIM_REASON_NOT_ALLOWED", `The reviewed schedule rules ("${set.id}") have no rule for "${label}", so it is not claimed.`);
  return {
    ok: true,
    rule: {
      ruleSetId: set.id,
      sourceUrl: set.sourceUrl,
      clause: rule.clause,
      chargePercent: rule.chargePercent,
      limitPercent: rule.limitPercent,
      financeCriteria: [...rule.financeCriteria],
    },
    notes: [`Schedule rule: "${set.id}", ${rule.clause}.`],
  };
}

// ---------------------------------------------------------------------------
// No duplicate, bundled or separate lines
// ---------------------------------------------------------------------------

export type ClaimLineKeys = ClaimEvidenceKeys & {
  lineRef: string;
  participantRef: string;
  claimType: InternalClaimType;
  itemCode: string;
  serviceDate: string;
};

export type ClaimConflict = { code: "DUPLICATE_CLAIM"; lineRefs: string[]; message: string };

/**
 * Conflicts among new lines, and between new lines and lines already
 * claimed (`existing`). Conflicts only among existing lines are not reported.
 * Two workers on the same participant, or one worker on a group support, are
 * not conflicts: only the same worker's time for the same participant is.
 */
export function claimLineConflicts(lines: readonly ClaimLineKeys[], existing: readonly ClaimLineKeys[] = []): ClaimConflict[] {
  const all = [...existing.map((line) => ({ line, fresh: false })), ...lines.map((line) => ({ line, fresh: true }))];
  const conflicts: ClaimConflict[] = [];
  const add = (lineRefs: string[], message: string) => conflicts.push({ code: "DUPLICATE_CLAIM", lineRefs, message });

  for (let i = 0; i < all.length; i += 1) {
    for (let j = i + 1; j < all.length; j += 1) {
      if (!all[i].fresh && !all[j].fresh) continue;
      const a = all[i].line;
      const b = all[j].line;
      const pair = [a.lineRef, b.lineRef];
      if (a.lineRef === b.lineRef) {
        add(pair, `Line ${a.lineRef} appears twice.`);
        continue;
      }
      const shared = a.refs.find((item) => b.refs.includes(item));
      if (shared) {
        add(pair, `Lines ${a.lineRef} and ${b.lineRef} use the same record (${shared}). One record backs one line.`);
        continue;
      }
      if (a.bookingRef && a.bookingRef === b.bookingRef && a.bookingUse !== b.bookingUse) {
        add(pair, `Booking ${a.bookingRef} is claimed as delivered care and as a cancellation.`);
        continue;
      }
      if (a.trip && b.trip && a.trip.ref === b.trip.ref && a.trip.kind === b.trip.kind && a.participantRef === b.participantRef) {
        add(pair, `Lines ${a.lineRef} and ${b.lineRef} claim trip ${a.trip.ref} twice for the same participant.`);
        continue;
      }
      if (a.participantRef === b.participantRef && a.workerRef && a.workerRef === b.workerRef && a.window && b.window
        && a.window.startMs < b.window.endMs && b.window.startMs < a.window.endMs) {
        add(pair, `Lines ${a.lineRef} and ${b.lineRef} claim the same worker's time for this participant twice (the times overlap).`);
      }
    }
  }

  const trips = new Map<string, { total: number; lineRefs: string[]; fresh: boolean }>();
  for (const { line, fresh } of all) {
    if (!line.trip) continue;
    const key = `${line.trip.kind}:${line.trip.ref}`;
    const entry = trips.get(key) ?? { total: 0, lineRefs: [], fresh: false };
    entry.total += line.trip.sharePercent;
    entry.lineRefs.push(line.lineRef);
    entry.fresh ||= fresh;
    trips.set(key, entry);
  }
  for (const [key, entry] of trips) {
    if (entry.fresh && entry.total > 100) {
      add(entry.lineRefs, `Trip ${key.slice(key.indexOf(":") + 1)} is shared ${entry.total}% across lines. The shares cannot add up to more than 100%.`);
    }
  }
  return conflicts;
}
