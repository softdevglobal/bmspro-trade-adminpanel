import { createHmac, timingSafeEqual } from "node:crypto";

import { isNdisGroupCode, NDIS_GROUPS } from "@/lib/ndis/catalogue";
import { defaultHoldingFor, type NdisRegistrationStatus, type NdisServicesInput } from "@/lib/ndis/types";
import type { AuState, AuTimezone, BusinessStructure } from "@/lib/onboarding/types";

/**
 * CarePlus → Trade account provisioning. A CarePlus provider administrator who
 * registered a workspace asks for a BMS Pro Trade login with the same email
 * and password. CarePlus signs the request with the shared master secret.
 *
 * The domain is different from the Trade → CarePlus onboarding domain, so a
 * request signed for one direction can never be replayed in the other.
 */
export const CAREPLUS_ACCOUNTS_DOMAIN = "careplus-trade-accounts:v1";
export const CAREPLUS_ACCOUNTS_PATH = "/api/integrations/careplus/accounts";
export const CAREPLUS_ACCOUNTS_SIGNATURE_HEADER = "x-careplus-account-signature";
export const CAREPLUS_ACCOUNTS_WINDOW_MS = 5 * 60 * 1000;
export const CAREPLUS_ACCOUNTS_MAX_BODY_BYTES = 8 * 1024;
/** Trade's own minimum; CarePlus already asks for 12 or more. */
export const CAREPLUS_ACCOUNTS_MIN_PASSWORD = 8;

export function careplusAccountSignature(
  method: string,
  target: string,
  timestamp: string,
  body: string,
  master: string,
): string {
  return createHmac("sha256", master)
    .update([CAREPLUS_ACCOUNTS_DOMAIN, method.toUpperCase(), target, timestamp, body].join("\n"))
    .digest("hex");
}

export function verifyCareplusAccountSignature(input: {
  method: string;
  target: string;
  timestamp: string;
  body: string;
  signature: string;
  master: string;
  now?: number;
}): boolean {
  const now = input.now ?? Date.now();
  if (!/^\d{13}$/.test(input.timestamp)) return false;
  if (Math.abs(now - Number(input.timestamp)) > CAREPLUS_ACCOUNTS_WINDOW_MS) return false;
  if (!/^[a-f0-9]{64}$/.test(input.signature)) return false;
  const expected = careplusAccountSignature(
    input.method,
    input.target,
    input.timestamp,
    input.body,
    input.master,
  );
  const left = Buffer.from(expected, "utf8");
  const right = Buffer.from(input.signature, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

export type CareplusAccountRequest = {
  careplusUid: string;
  providerId: string;
  email: string;
  password: string;
  ownerName: string;
  businessName: string;
  abn: string;
  phone: string;
  address: string;
  state: AuState;
  businessStructure: string;
  /**
   * NDIS groups the owner picked while registering in CarePlus. Saved as
   * Selected only: the owner still confirms each one in Trade.
   */
  ndisServices: NdisServicesInput | null;
};

const AU_STATE_IDS: readonly AuState[] = ["NSW", "VIC", "QLD", "SA", "WA", "TAS", "NT", "ACT"];

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** Strict parse of the signed body. Unknown keys are refused. */
export function parseCareplusAccountRequest(
  raw: unknown,
): { ok: true; value: CareplusAccountRequest } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Invalid request." };
  }
  const allowed = new Set([
    "careplusUid", "providerId", "email", "password", "ownerName", "businessName",
    "abn", "phone", "address", "state", "businessStructure", "ndisServices",
  ]);
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    return { ok: false, error: "Unexpected fields in request." };
  }
  const careplusUid = text(body.careplusUid, 128);
  const providerId = text(body.providerId, 128);
  const email = text(body.email, 254).toLowerCase();
  const password = typeof body.password === "string" ? body.password : "";
  const state = text(body.state, 3).toUpperCase() as AuState;
  if (!/^[\w-]{6,128}$/.test(careplusUid) || !/^[\w-]{6,128}$/.test(providerId)) {
    return { ok: false, error: "Invalid CarePlus identifiers." };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: "Invalid email address." };
  }
  if (password.length < CAREPLUS_ACCOUNTS_MIN_PASSWORD || password.length > 4096) {
    return { ok: false, error: `The password must be at least ${CAREPLUS_ACCOUNTS_MIN_PASSWORD} characters.` };
  }
  const businessName = text(body.businessName, 160);
  if (businessName.length < 2) return { ok: false, error: "Missing business name." };
  if (!AU_STATE_IDS.includes(state)) return { ok: false, error: "Invalid state." };
  const ndisServices = parseCareplusNdisServices(body.ndisServices);
  if (ndisServices === undefined) return { ok: false, error: "Invalid NDIS services." };
  return {
    ok: true,
    value: {
      careplusUid,
      providerId,
      email,
      password,
      ownerName: text(body.ownerName, 120),
      businessName,
      abn: text(body.abn, 20).replace(/\s+/g, ""),
      phone: text(body.phone, 40),
      address: text(body.address, 300),
      state,
      businessStructure: text(body.businessStructure, 60),
      ndisServices,
    },
  };
}

const CAREPLUS_NDIS_STATUSES: readonly NdisRegistrationStatus[] = ["registered", "applying", "adding", "unsure"];

/**
 * The optional `ndisServices` field: `{ registrationStatus, groupCodes,
 * helpRequested }`. Returns null when absent or empty and undefined when
 * malformed. A code missing from Trade's catalogue is dropped, never a reason
 * to refuse the registration. No participant or worker details are accepted.
 */
export function parseCareplusNdisServices(raw: unknown): NdisServicesInput | null | undefined {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const input = raw as Record<string, unknown>;
  if (Object.keys(input).some((key) => !["registrationStatus", "groupCodes", "helpRequested"].includes(key))) {
    return undefined;
  }
  const status = input.registrationStatus ?? null;
  if (status !== null && !CAREPLUS_NDIS_STATUSES.includes(status as NdisRegistrationStatus)) return undefined;
  const codes = input.groupCodes ?? [];
  if (!Array.isArray(codes) || codes.length > NDIS_GROUPS.length * 2) return undefined;
  if (input.helpRequested !== undefined && typeof input.helpRequested !== "boolean") return undefined;
  const registrationStatus = status as NdisRegistrationStatus | null;
  const unique = [...new Set(codes.filter(isNdisGroupCode))].sort();
  const helpRequested = input.helpRequested === true;
  if (unique.length === 0 && !helpRequested) return null;
  return {
    registrationStatus,
    selections: unique.map((code) => ({
      code,
      holding: defaultHoldingFor(registrationStatus),
      servicesConfirmed: false,
      servicesNote: "",
    })),
    helpRequested,
    helpNote: "",
  };
}

/** CarePlus "Business structure" values → Trade's list. */
export function tradeBusinessStructure(value: string): BusinessStructure {
  const v = value.toLowerCase();
  if (v.includes("sole")) return "Sole Trader";
  if (v.includes("partner")) return "Partnership";
  if (v.includes("trust")) return "Trust";
  return "Pty Ltd";
}

const STATE_TIMEZONES: Record<AuState, AuTimezone> = {
  NSW: "Australia/Sydney",
  ACT: "Australia/Sydney",
  VIC: "Australia/Melbourne",
  QLD: "Australia/Brisbane",
  SA: "Australia/Adelaide",
  WA: "Australia/Perth",
  TAS: "Australia/Hobart",
  NT: "Australia/Darwin",
};

export function timezoneForState(state: AuState): AuTimezone {
  return STATE_TIMEZONES[state];
}

/** The last 4-digit group in a free-text Australian address, or "" when there is none. */
export function postcodeFromAddress(address: string): string {
  const matches = address.match(/\b\d{4}\b/g);
  return matches?.length ? matches[matches.length - 1] : "";
}

/** Where the owner adds a payment card; the login page returns there after sign-in. */
export const CAREPLUS_SUBSCRIPTION_PATH = "/dashboard/subscription";

/** The plan and free trial a CarePlus-created business starts on, as CarePlus shows it. */
export type CareplusTradeSubscription = {
  planName: string | null;
  priceLabel: string | null;
  trialDays: number;
  trialEndsAt: number | null;
};

function millis(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const toMillis = (value as { toMillis?: () => number } | null | undefined)?.toMillis;
  if (typeof toMillis === "function") {
    const ms = toMillis.call(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function label(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 80) : null;
}

/** Reads the plan and trial end off a Trade `businesses` document. */
export function careplusSubscriptionSummary(data: Record<string, unknown>): CareplusTradeSubscription {
  const plan = (data.plan && typeof data.plan === "object" ? data.plan : {}) as Record<string, unknown>;
  const days = typeof data.trialDays === "number" && Number.isFinite(data.trialDays) ? data.trialDays : 0;
  return {
    planName: label(plan.name),
    priceLabel: label(plan.priceLabel),
    trialDays: Math.max(0, Math.round(days)),
    trialEndsAt: millis(data.trial_end),
  };
}
