import type { CareSchemeSummary } from "@/lib/ndis/care-schemes";
import { isNdisGroupCode, NDIS_GROUPS } from "@/lib/ndis/catalogue";

/** Business type stays separate; this is the workspace path the owner chose. */
export const NDIS_OPERATING_PATHS = ["standard", "ndis"] as const;
export type NdisOperatingPath = (typeof NDIS_OPERATING_PATHS)[number];

/** Overall position chosen at the start of NDIS setup. */
export const NDIS_REGISTRATION_STATUSES = [
  "registered",
  "applying",
  "adding",
  "unsure",
] as const;
export type NdisRegistrationStatus = (typeof NDIS_REGISTRATION_STATUSES)[number];

export const NDIS_REGISTRATION_STATUS_LABELS: Record<NdisRegistrationStatus, string> = {
  registered: "Already registered",
  applying: "Applying for registration",
  adding: "Adding services to my registration",
  unsure: "Not sure yet",
};

/** Owner's position for one group. */
export const NDIS_GROUP_HOLDINGS = ["holds", "applying", "adding", "help"] as const;
export type NdisGroupHolding = (typeof NDIS_GROUP_HOLDINGS)[number];

export const NDIS_GROUP_HOLDING_LABELS: Record<NdisGroupHolding, string> = {
  holds: "Already hold this group",
  applying: "Applying for it",
  adding: "Adding it",
  help: "Need help",
};

export function defaultHoldingFor(
  status: NdisRegistrationStatus | null,
): NdisGroupHolding {
  if (status === "registered") return "holds";
  if (status === "applying") return "applying";
  if (status === "adding") return "adding";
  return "help";
}

/**
 * Link lifecycle between this Trade business and one CarePlus workspace.
 * legacy = a CarePlus mapping that existed before NDIS setup; kept as-is.
 */
export const NDIS_LINK_STATUSES = [
  "not_linked",
  "pending_careplus",
  "linked",
  "active",
  "needs_attention",
  "paused",
  "disconnected",
  "legacy",
] as const;
export type NdisLinkStatus = (typeof NDIS_LINK_STATUSES)[number];

export const NDIS_LINK_STATUS_LABELS: Record<NdisLinkStatus, string> = {
  not_linked: "Not connected",
  pending_careplus: "Waiting for CarePlus approval",
  linked: "CarePlus linked",
  active: "Active",
  needs_attention: "Needs attention",
  paused: "Paused",
  disconnected: "Disconnected",
  legacy: "Existing CarePlus link",
};

export const NDIS_SETUP_STEPS = ["path", "services", "review", "connect", "status"] as const;
export type NdisSetupStep = (typeof NDIS_SETUP_STEPS)[number];

/** Where the NDIS path request came from. Only a verified owner can confirm it. */
export const NDIS_REQUEST_SOURCES = [
  "self_signup",
  "admin_provisioning",
  "settings",
  "ai_onboarding",
  "careplus",
] as const;
export type NdisRequestSource = (typeof NDIS_REQUEST_SOURCES)[number];

export const NDIS_SERVICES_NOTE_MAX = 280;
export const NDIS_HELP_NOTE_MAX = 500;

export type NdisGroupSelection = {
  code: string;
  holding: NdisGroupHolding;
  /** Owner attests they deliver or plan to deliver these services. */
  servicesConfirmed: boolean;
  /** What the business actually does within this group. No participant details. */
  servicesNote: string;
  selectedAt: number | null;
  confirmedAt: number | null;
  confirmedBy: string | null;
  withdrawnAt: number | null;
};

export type NdisGroupReview = {
  reviewedAt: number | null;
  reviewedBy: string | null;
  note: string;
};

export type NdisLinkState = {
  status: NdisLinkStatus;
  mode: "existing" | "new" | "legacy" | null;
  careplusProviderId: string | null;
  careplusProviderName: string | null;
  pairingRequestId: string | null;
  pairingExpiresAt: number | null;
  workspaceRequestId: string | null;
  confirmedAt: number | null;
  activatedAt: number | null;
  lastCheckedAt: number | null;
  /** Latest blocker, shown to the owner verbatim. */
  reason: string | null;
};

export type NdisEntitlement = {
  ok: boolean;
  /** Granted by platform support for the pilot. No charge is attached. */
  pilotEnabled: boolean;
  reason: string | null;
  action: "contact_support" | "review_plan" | null;
};

export type NdisSetupRecord = {
  businessId: string;
  catalogueVersion: string;
  operatingPath: NdisOperatingPath;
  pathRequest: {
    path: NdisOperatingPath;
    source: NdisRequestSource;
    requestedAt: number | null;
    requestedBy: string | null;
  } | null;
  ownerOptIn: { uid: string; email: string | null; at: number | null } | null;
  registrationStatus: NdisRegistrationStatus | null;
  selections: NdisGroupSelection[];
  helpRequested: boolean;
  helpNote: string;
  step: NdisSetupStep;
  link: NdisLinkState;
  groupReviews: Record<string, NdisGroupReview>;
  /**
   * Funding schemes as CarePlus last reported them for the linked provider.
   * null = never reported (not linked yet, or an older CarePlus).
   */
  careSchemes: CareSchemeSummary[] | null;
  revision: number;
  createdAt: number | null;
  updatedAt: number | null;
};

export const EMPTY_LINK: NdisLinkState = {
  status: "not_linked",
  mode: null,
  careplusProviderId: null,
  careplusProviderName: null,
  pairingRequestId: null,
  pairingExpiresAt: null,
  workspaceRequestId: null,
  confirmedAt: null,
  activatedAt: null,
  lastCheckedAt: null,
  reason: null,
};

/** Input shape for saving service selections (signup and setup page). */
export type NdisServicesInput = {
  registrationStatus: NdisRegistrationStatus | null;
  selections: Array<{
    code: string;
    holding: NdisGroupHolding;
    servicesConfirmed: boolean;
    servicesNote: string;
  }>;
  helpRequested: boolean;
  helpNote: string;
};

export const EMPTY_SERVICES_INPUT: NdisServicesInput = {
  registrationStatus: null,
  selections: [],
  helpRequested: false,
  helpNote: "",
};

function oneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (list as readonly string[]).includes(value);
}

function cleanNote(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * Validates service selections. Unknown fields are ignored: no participant,
 * medication or worker details are accepted here.
 */
export function parseNdisServicesInput(
  raw: unknown,
): { ok: true; value: NdisServicesInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Send your NDIS service selections." };
  }
  const input = raw as Record<string, unknown>;
  const registrationStatus =
    input.registrationStatus === null || input.registrationStatus === undefined
      ? null
      : oneOf(NDIS_REGISTRATION_STATUSES, input.registrationStatus)
        ? input.registrationStatus
        : undefined;
  if (registrationStatus === undefined) {
    return { ok: false, error: "Choose where you are with NDIS registration." };
  }
  const rawSelections = Array.isArray(input.selections) ? input.selections : [];
  if (rawSelections.length > NDIS_GROUPS.length) {
    return { ok: false, error: "Too many registration groups selected." };
  }
  const seen = new Set<string>();
  const selections: NdisServicesInput["selections"] = [];
  for (const entry of rawSelections) {
    if (!entry || typeof entry !== "object") {
      return { ok: false, error: "Choose registration groups from the list." };
    }
    const row = entry as Record<string, unknown>;
    if (!isNdisGroupCode(row.code)) {
      return { ok: false, error: "Choose registration groups from the list." };
    }
    if (seen.has(row.code)) continue;
    seen.add(row.code);
    selections.push({
      code: row.code,
      holding: oneOf(NDIS_GROUP_HOLDINGS, row.holding)
        ? row.holding
        : defaultHoldingFor(registrationStatus),
      servicesConfirmed: row.servicesConfirmed === true,
      servicesNote: cleanNote(row.servicesNote, NDIS_SERVICES_NOTE_MAX),
    });
  }
  selections.sort((a, b) => a.code.localeCompare(b.code));
  return {
    ok: true,
    value: {
      registrationStatus,
      selections,
      helpRequested: input.helpRequested === true,
      helpNote: cleanNote(input.helpNote, NDIS_HELP_NOTE_MAX),
    },
  };
}

/** True when the owner has something to resume or review. */
export function hasNdisServices(input: NdisServicesInput): boolean {
  return input.selections.length > 0 || input.helpRequested;
}

/** Pairing codes are shown as XXXXX-XXXXX and compared without the dash. */
export const PAIRING_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const PAIRING_CODE_LENGTH = 10;
export const PAIRING_TTL_MS = 15 * 60 * 1000;

export function normalizePairingCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function formatPairingCode(value: string): string {
  const code = normalizePairingCode(value);
  return code.length === PAIRING_CODE_LENGTH ? `${code.slice(0, 5)}-${code.slice(5)}` : code;
}
