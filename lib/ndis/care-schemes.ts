/**
 * Funding schemes (NDIS, Support at Home, private pay) as CarePlus reports them
 * for the linked provider. CarePlus is where the registration is recorded and
 * checked; Trade keeps a copy from each link check and works out today's state
 * itself, so an expiry date stops that scheme's care work on the day even
 * between checks. Ordinary Trade work never depends on any of this.
 * Pure: safe on client and server.
 */

import { isNdisGroupCode } from "@/lib/ndis/catalogue";

export const CARE_SCHEMES = ["ndis", "sah", "private"] as const;
export type CareScheme = (typeof CARE_SCHEMES)[number];

export const CARE_SCHEME_LABELS: Record<CareScheme, string> = {
  ndis: "NDIS",
  sah: "Support at Home",
  private: "Private pay",
};

export const CARE_SCHEME_REGISTRATION_STATUSES = [
  "registered",
  "applying",
  "suspended",
  "revoked",
  "not_required",
] as const;
export type CareSchemeRegistrationStatus = (typeof CARE_SCHEME_REGISTRATION_STATUSES)[number];

export type CareSchemeSummary = {
  scheme: CareScheme;
  enabled: boolean;
  deactivated: boolean;
  registrationStatus: CareSchemeRegistrationStatus;
  registrationId: string;
  effectiveFrom: string;
  effectiveTo: string;
  registrationChecked: boolean;
  workflowChecked: boolean;
  napsServiceId: string;
  /**
   * NDIS only: the registration group codes on the certificate, as recorded
   * in CarePlus. Empty means not recorded (or an older CarePlus), which never
   * holds a group.
   */
  registeredScope: string[];
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function text(value: unknown, max: number, pattern?: RegExp): string {
  if (typeof value !== "string") return "";
  const clean = value.trim().slice(0, max);
  return pattern && !pattern.test(clean) ? "" : clean;
}

/**
 * Reads the summaries CarePlus sent. Anything malformed is dropped. Returns
 * null when CarePlus sent no scheme list at all (an older CarePlus), so the
 * caller can tell "not reported" from "reported as empty".
 */
export function parseCareSchemeSummaries(raw: unknown): CareSchemeSummary[] | null {
  if (!Array.isArray(raw)) return null;
  const found = new Map<CareScheme, CareSchemeSummary>();
  for (const entry of raw.slice(0, CARE_SCHEMES.length * 2)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const scheme = row.scheme;
    if (typeof scheme !== "string" || !(CARE_SCHEMES as readonly string[]).includes(scheme)) continue;
    if (found.has(scheme as CareScheme)) continue;
    const status = row.registrationStatus;
    if (typeof status !== "string" || !(CARE_SCHEME_REGISTRATION_STATUSES as readonly string[]).includes(status)) continue;
    found.set(scheme as CareScheme, {
      scheme: scheme as CareScheme,
      enabled: row.enabled === true,
      deactivated: row.deactivated === true,
      registrationStatus: status as CareSchemeRegistrationStatus,
      registrationId: text(row.registrationId, 80),
      effectiveFrom: text(row.effectiveFrom, 10, DAY),
      effectiveTo: text(row.effectiveTo, 10, DAY),
      registrationChecked: row.registrationChecked === true,
      workflowChecked: row.workflowChecked === true,
      napsServiceId: text(row.napsServiceId, 40),
      registeredScope: scheme === "ndis" && Array.isArray(row.registeredScope)
        ? [...new Set(row.registeredScope.filter(isNdisGroupCode))].sort()
        : [],
    });
  }
  return CARE_SCHEMES.flatMap((scheme) => (found.has(scheme) ? [found.get(scheme)!] : []));
}

/** Today's date in Sydney as YYYY-MM-DD, matching how CarePlus dates registrations. */
export function careSchemeToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Sydney",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export type CareSchemeStateCode =
  | "not_reported"
  | "not_recorded"
  | "off"
  | "deactivated"
  | "applying"
  | "suspended"
  | "revoked"
  | "not_started"
  | "expired"
  | "unchecked"
  | "workflow_unchecked"
  | "ready";

export type CareSchemeState = {
  code: CareSchemeStateCode;
  label: string;
  reason: string;
  /** This scheme's care work stops. Other schemes and ordinary jobs carry on. */
  stopped: boolean;
  ready: boolean;
};

function formatDay(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  return Number.isNaN(date.getTime())
    ? day
    : date.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/**
 * Same rules as CarePlus. Not reported or not recorded never stops work:
 * providers set up before schemes existed keep their current access.
 */
export function careSchemeState(
  schemes: readonly CareSchemeSummary[] | null | undefined,
  scheme: CareScheme,
  day: string = careSchemeToday(),
): CareSchemeState {
  const name = CARE_SCHEME_LABELS[scheme];
  const state = (code: CareSchemeStateCode, label: string, reason: string, stopped = false, ready = false) => ({
    code, label, reason, stopped, ready,
  });
  if (!schemes) return state("not_reported", "Not reported", `CarePlus has not reported ${name} registration details yet.`);
  const entry = schemes.find((row) => row.scheme === scheme);
  if (!entry) return state("not_recorded", "Not recorded", `${name} registration details are not recorded in CarePlus yet.`);
  if (entry.deactivated) return state("deactivated", "Turned off", `${name} was turned off in CarePlus. Earlier records are kept.`, true);
  if (!entry.enabled) return state("off", "Off", `${name} is not turned on in CarePlus.`, true);
  if (scheme === "private") {
    return entry.workflowChecked
      ? state("ready", "Ready", "Private pay is on.", false, true)
      : state("workflow_unchecked", "Workflow not checked", "The CarePlus team has not confirmed the private pay workflow yet.");
  }
  if (entry.registrationStatus === "suspended") {
    return state("suspended", "Suspended", `The ${name} registration is suspended, so ${name} care work is stopped.`, true);
  }
  if (entry.registrationStatus === "revoked") {
    return state("revoked", "Revoked", `The ${name} registration was revoked or cancelled, so ${name} care work is stopped.`, true);
  }
  if (entry.registrationStatus === "applying") {
    return state("applying", "Applying", `The ${name} registration is not granted yet.`);
  }
  if (entry.effectiveFrom && entry.effectiveFrom > day) {
    return state("not_started", "Not started", `The ${name} registration starts on ${formatDay(entry.effectiveFrom)}. ${name} care work starts then.`, true);
  }
  if (entry.effectiveTo && entry.effectiveTo < day) {
    return state("expired", "Expired", `The ${name} registration ended on ${formatDay(entry.effectiveTo)}. ${name} care work is stopped until it is renewed in CarePlus.`, true);
  }
  if (!entry.registrationChecked) {
    return state("unchecked", "Registration not checked", `The CarePlus team has not checked the ${name} registration yet.`);
  }
  if (!entry.workflowChecked) {
    return state("workflow_unchecked", "Workflow not checked", `The CarePlus team has not confirmed the ${name} workflow for your services yet.`);
  }
  return state("ready", "Ready", `${name} registration and workflow are checked.`, false, true);
}

/**
 * Why an NDIS group is held because it is not on the registration, or null.
 * Only applies when CarePlus reports a granted (registered) NDIS registration
 * with its groups recorded: not reported, not recorded or an empty group list
 * never holds anything.
 */
export function ndisGroupScopeIssue(
  schemes: readonly CareSchemeSummary[] | null | undefined,
  code: string,
): string | null {
  const entry = schemes?.find((row) => row.scheme === "ndis");
  if (!entry || entry.registrationStatus !== "registered" || entry.registeredScope.length === 0) return null;
  if (entry.registeredScope.includes(code)) return null;
  return `${code} is not on the NDIS registration recorded in CarePlus (registered groups: ${entry.registeredScope.join(", ")}).`;
}
