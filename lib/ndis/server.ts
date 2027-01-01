import { isNdisGroupCode } from "@/lib/ndis/catalogue";
import "server-only";

import { randomUUID } from "node:crypto";

import { FieldValue, type DocumentData, type Transaction } from "firebase-admin/firestore";

import { logAuditEvent } from "@/lib/audit/server";
import type { NdisItemCoverage } from "@/lib/care-funding/catalogue-versions";
import { getNdisItemCoverage } from "@/lib/care-funding/server";
import { verifyAccountIdToken } from "@/lib/auth/account-access";
import { adminDb } from "@/lib/firebase/admin";
import { CAREPLUS_INTEGRATIONS_COLLECTION } from "@/lib/integrations/careplus/constants";
import { revokeCareplusIntegrationForProvider } from "@/lib/integrations/careplus/mapping";
import { careSchemeState, parseCareSchemeSummaries } from "@/lib/ndis/care-schemes";
import {
  NDIS_CATALOGUE_VERSION,
  getNdisGroup,
} from "@/lib/ndis/catalogue";
import {
  CareplusChannelError,
  buildSessionTicket,
  careplusOnboardingRequest,
  careplusSignInUrl,
  checkCareplusReceiver,
  generatePairingCode,
  pairingCodeHash,
} from "@/lib/ndis/careplus-channel";
import {
  computeNdisStatusRows,
  ndisProgress,
  resumeStep,
  type NdisProgress,
  type NdisStatusRow,
} from "@/lib/ndis/status";
import {
  EMPTY_LINK,
  NDIS_GROUP_HOLDINGS,
  NDIS_LINK_STATUSES,
  NDIS_REGISTRATION_STATUSES,
  NDIS_REQUEST_SOURCES,
  NDIS_SETUP_STEPS,
  PAIRING_TTL_MS,
  formatPairingCode,
  hasNdisServices,
  type NdisEntitlement,
  type NdisGroupReview,
  type NdisGroupSelection,
  type NdisLinkState,
  type NdisOperatingPath,
  type NdisRequestSource,
  type NdisServicesInput,
  type NdisSetupRecord,
  type NdisSetupStep,
} from "@/lib/ndis/types";
import { isTenantSubscriptionAccessBlocked } from "@/lib/subscription-plans/access";
import { getTenantSubscriptionSnapshot } from "@/lib/subscription-plans/tenant-subscription";

export const NDIS_SETUPS_COLLECTION = "ndis_setups";
export const NDIS_PAIRING_REQUESTS_COLLECTION = "ndis_pairing_requests";
const HISTORY_LIMIT = 60;

/** Deploy dark: nothing NDIS-related shows until this is "true". */
export function isNdisSetupEnabled(): boolean {
  return process.env.NDIS_SETUP_ENABLED?.trim().toLowerCase() === "true";
}

export class NdisError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "NdisError";
  }
}

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

export type NdisActor = {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  businessId: string;
  role: "owner" | "admin" | "staff";
  isOwner: boolean;
};

/**
 * Resolves the caller from the bearer token. The business is always derived
 * server-side from the verified identity — never from the browser.
 */
export async function resolveNdisActor(req: Request): Promise<NdisActor> {
  const match = (req.headers.get("authorization") ?? "").match(/^Bearer (.+)$/);
  if (!match) throw new NdisError(401, "Please sign in to continue.");
  let decoded;
  try {
    decoded = await verifyAccountIdToken(match[1]);
  } catch {
    throw new NdisError(401, "Your session expired. Please sign in again.");
  }
  let businessId = typeof decoded.businessId === "string" ? decoded.businessId : null;
  let role = typeof decoded.role === "string" ? decoded.role : null;
  if (!businessId || !role) {
    const user = (await adminDb.collection("users").doc(decoded.uid).get()).data() ?? {};
    businessId ||= typeof user.businessId === "string" ? user.businessId : null;
    role ||= typeof user.role === "string" ? user.role : null;
  }
  if (role === "business_owner") role = "owner";
  if (!businessId || (role !== "owner" && role !== "admin" && role !== "staff")) {
    throw new NdisError(403, "Business member access required.");
  }
  const business = (await adminDb.collection("businesses").doc(businessId).get()).data();
  if (!business) throw new NdisError(404, "Business not found.");
  const isOwner = role === "owner" && business.ownerUid === decoded.uid;
  return {
    uid: decoded.uid,
    email: typeof decoded.email === "string" ? decoded.email.toLowerCase() : null,
    emailVerified: decoded.email_verified === true,
    businessId,
    role,
    isOwner,
  };
}

/** Only the verified owner of this business may set the path or pair. */
export function assertVerifiedOwner(actor: NdisActor): void {
  if (!actor.isOwner) {
    throw new NdisError(403, "Only the business owner can change NDIS setup.");
  }
  if (!actor.emailVerified || !actor.email) {
    throw new NdisError(403, "Verify your email address before changing NDIS setup.");
  }
}

// ---------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------

function millis(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value && typeof value === "object" && "toMillis" in value) {
    const fn = (value as { toMillis?: () => number }).toMillis;
    if (typeof fn === "function") return fn.call(value);
  }
  return null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function oneOf<T extends string>(list: readonly T[], value: unknown, fallback: T): T {
  return typeof value === "string" && (list as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function mapSelection(raw: unknown): NdisGroupSelection | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const code = str(row.code);
  if (!code || !getNdisGroup(code)) return null;
  return {
    code,
    holding: oneOf(NDIS_GROUP_HOLDINGS, row.holding, "help"),
    servicesConfirmed: row.servicesConfirmed === true,
    servicesNote: typeof row.servicesNote === "string" ? row.servicesNote : "",
    selectedAt: millis(row.selectedAt),
    confirmedAt: millis(row.confirmedAt),
    confirmedBy: str(row.confirmedBy),
    withdrawnAt: millis(row.withdrawnAt),
  };
}

function mapLink(raw: unknown): NdisLinkState {
  if (!raw || typeof raw !== "object") return { ...EMPTY_LINK };
  const link = raw as Record<string, unknown>;
  const mode = link.mode === "existing" || link.mode === "new" || link.mode === "legacy" ? link.mode : null;
  return {
    status: oneOf(NDIS_LINK_STATUSES, link.status, "not_linked"),
    mode,
    careplusProviderId: str(link.careplusProviderId),
    careplusProviderName: str(link.careplusProviderName),
    pairingRequestId: str(link.pairingRequestId),
    pairingExpiresAt: millis(link.pairingExpiresAt),
    workspaceRequestId: str(link.workspaceRequestId),
    confirmedAt: millis(link.confirmedAt),
    activatedAt: millis(link.activatedAt),
    lastCheckedAt: millis(link.lastCheckedAt),
    reason: str(link.reason),
  };
}

export function mapNdisSetup(businessId: string, data: DocumentData): NdisSetupRecord {
  const pathRequest =
    data.pathRequest && typeof data.pathRequest === "object"
      ? {
          path: oneOf<NdisOperatingPath>(["standard", "ndis"], data.pathRequest.path, "ndis"),
          source: oneOf(NDIS_REQUEST_SOURCES, data.pathRequest.source, "settings"),
          requestedAt: millis(data.pathRequest.requestedAt),
          requestedBy: str(data.pathRequest.requestedBy),
        }
      : null;
  const optIn =
    data.ownerOptIn && typeof data.ownerOptIn === "object" && str(data.ownerOptIn.uid)
      ? {
          uid: str(data.ownerOptIn.uid)!,
          email: str(data.ownerOptIn.email),
          at: millis(data.ownerOptIn.at),
        }
      : null;
  const reviews: Record<string, NdisGroupReview> = {};
  if (data.groupReviews && typeof data.groupReviews === "object") {
    for (const [code, value] of Object.entries(data.groupReviews as Record<string, unknown>)) {
      if (!getNdisGroup(code) || !value || typeof value !== "object") continue;
      const review = value as Record<string, unknown>;
      reviews[code] = {
        reviewedAt: millis(review.reviewedAt),
        reviewedBy: str(review.reviewedBy),
        note: typeof review.note === "string" ? review.note : "",
      };
    }
  }
  return {
    businessId,
    catalogueVersion: str(data.catalogueVersion) ?? NDIS_CATALOGUE_VERSION,
    operatingPath: data.operatingPath === "ndis" ? "ndis" : "standard",
    pathRequest,
    ownerOptIn: optIn,
    registrationStatus:
      data.registrationStatus === null || data.registrationStatus === undefined
        ? null
        : oneOf(NDIS_REGISTRATION_STATUSES, data.registrationStatus, "unsure"),
    selections: (Array.isArray(data.selections) ? data.selections : [])
      .map(mapSelection)
      .filter((row): row is NdisGroupSelection => row !== null),
    helpRequested: data.helpRequested === true,
    helpNote: typeof data.helpNote === "string" ? data.helpNote : "",
    step: oneOf(NDIS_SETUP_STEPS, data.step, "path"),
    link: mapLink(data.link),
    groupReviews: reviews,
    careSchemes: parseCareSchemeSummaries(data.careSchemes),
    revision: typeof data.revision === "number" ? data.revision : 1,
    createdAt: millis(data.createdAt),
    updatedAt: millis(data.updatedAt),
  };
}

function emptySetup(businessId: string): NdisSetupRecord {
  return {
    businessId,
    catalogueVersion: NDIS_CATALOGUE_VERSION,
    operatingPath: "standard",
    pathRequest: null,
    ownerOptIn: null,
    registrationStatus: null,
    selections: [],
    helpRequested: false,
    helpNote: "",
    step: "path",
    link: { ...EMPTY_LINK },
    groupReviews: {},
    careSchemes: null,
    revision: 0,
    createdAt: null,
    updatedAt: null,
  };
}

function setupRef(businessId: string) {
  return adminDb.collection(NDIS_SETUPS_COLLECTION).doc(businessId);
}

export async function getNdisSetup(businessId: string): Promise<NdisSetupRecord | null> {
  const snap = await setupRef(businessId).get();
  return snap.exists ? mapNdisSetup(businessId, snap.data() ?? {}) : null;
}

function historyEntry(actorUid: string | null, action: string, detail: Record<string, unknown> = {}) {
  return { at: Date.now(), actorUid, action, ...detail };
}

function selectionsToFirestore(rows: NdisGroupSelection[]) {
  return rows.map((row) => ({ ...row }));
}

/**
 * Builds the ndis_setups document written alongside a new tenant when the
 * signup path was "Set up NDIS with CarePlus". Nothing is confirmed or
 * activated: a verified owner must confirm after activation.
 */
export function buildRequestedNdisSetupDoc(input: {
  businessId: string;
  source: NdisRequestSource;
  requestedBy: string | null;
  services: NdisServicesInput | null;
}): Record<string, unknown> {
  const now = Date.now();
  const services = input.services;
  return {
    businessId: input.businessId,
    catalogueVersion: NDIS_CATALOGUE_VERSION,
    operatingPath: "standard",
    pathRequest: {
      path: "ndis",
      source: input.source,
      requestedAt: now,
      requestedBy: input.requestedBy,
    },
    ownerOptIn: null,
    registrationStatus: services?.registrationStatus ?? null,
    selections: (services?.selections ?? []).map((row) => ({
      code: row.code,
      holding: row.holding,
      // Attestation only counts once a verified owner confirms it after activation.
      servicesConfirmed: false,
      servicesNote: row.servicesNote,
      selectedAt: now,
      confirmedAt: null,
      confirmedBy: null,
      withdrawnAt: null,
    })),
    helpRequested: services?.helpRequested ?? false,
    helpNote: services?.helpNote ?? "",
    step: "path",
    link: { ...EMPTY_LINK },
    groupReviews: {},
    revision: 1,
    history: [historyEntry(input.requestedBy, `path.requested.${input.source}`)],
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
}

/**
 * The ndis_setups document for a business created from a CarePlus provider
 * registration. The owner chose NDIS in CarePlus and created this login there,
 * so the path is confirmed and the link starts as "linked" to that provider.
 * Activation still needs the usual entitlement and receiver checks.
 */
export function buildCareplusLinkedNdisSetupDoc(input: {
  businessId: string;
  ownerUid: string;
  ownerEmail: string;
  providerId: string;
  providerName: string;
  /** Groups chosen in CarePlus. Selected only; the owner confirms them in Trade. */
  services?: NdisServicesInput | null;
}): Record<string, unknown> {
  const now = Date.now();
  const services = input.services ?? null;
  const selections = (services?.selections ?? []).map((row) => ({
    code: row.code,
    holding: row.holding,
    servicesConfirmed: false,
    servicesNote: "",
    selectedAt: now,
    confirmedAt: null,
    confirmedBy: null,
    withdrawnAt: null,
  }));
  const helpRequested = services?.helpRequested ?? false;
  return {
    businessId: input.businessId,
    catalogueVersion: NDIS_CATALOGUE_VERSION,
    operatingPath: "ndis",
    pathRequest: { path: "ndis", source: "careplus", requestedAt: now, requestedBy: input.ownerUid },
    ownerOptIn: { uid: input.ownerUid, email: input.ownerEmail, at: now },
    registrationStatus: services?.registrationStatus ?? null,
    selections,
    helpRequested,
    helpNote: "",
    // With groups from CarePlus the owner resumes at "confirm your services".
    step: selections.length > 0 || helpRequested ? "services" : "status",
    link: {
      ...EMPTY_LINK,
      status: "linked",
      mode: "existing",
      careplusProviderId: input.providerId,
      careplusProviderName: input.providerName,
      confirmedAt: now,
    },
    groupReviews: {},
    revision: 1,
    history: [
      historyEntry(input.ownerUid, "careplus.account.created", {
        providerId: input.providerId,
        groupsFromCareplus: selections.map((row) => row.code),
      }),
    ],
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
}

// ---------------------------------------------------------------------------
// Entitlement
// ---------------------------------------------------------------------------

/**
 * Server-controlled entitlement. NDIS selection, pairing and activation never
 * trigger a charge; a missing entitlement only shows Contact support / Review plan.
 */
export async function getNdisEntitlement(businessId: string): Promise<NdisEntitlement> {
  const snap = await adminDb.collection("businesses").doc(businessId).get();
  const data = snap.data();
  const pilotEnabled = data?.ndisPilot?.enabled === true;
  if (!data || data.status !== "active" || data.isActive === false) {
    return { ok: false, pilotEnabled, reason: "Your business account must be active first.", action: "contact_support" };
  }
  const subscription = await getTenantSubscriptionSnapshot(businessId);
  if (subscription && isTenantSubscriptionAccessBlocked(subscription)) {
    return {
      ok: false,
      pilotEnabled,
      reason: "Your subscription needs attention before NDIS workflows can turn on. Nothing is charged automatically.",
      action: "review_plan",
    };
  }
  if (!pilotEnabled) {
    return {
      ok: false,
      pilotEnabled,
      reason: "NDIS workflows are in a limited pilot. Ask support to review your plan. Nothing is charged automatically.",
      action: "contact_support",
    };
  }
  return { ok: true, pilotEnabled, reason: null, action: null };
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export type NdisSetupView = {
  enabled: boolean;
  businessId: string;
  businessName: string | null;
  businessType: string | null;
  canEdit: boolean;
  emailVerified: boolean;
  setup: NdisSetupRecord;
  rows: NdisStatusRow[];
  progress: NdisProgress;
  resumeStep: NdisSetupStep;
  entitlement: NdisEntitlement;
  /** Items per group in the published NDIS support catalogue; null when none is published. */
  itemCoverage: NdisItemCoverage | null;
};

async function legacyMapping(businessId: string) {
  const snap = await adminDb.collection(CAREPLUS_INTEGRATIONS_COLLECTION).doc(businessId).get();
  const data = snap.data();
  if (!snap.exists || !data) return null;
  return {
    status: data.status === "revoked" ? ("revoked" as const) : ("active" as const),
    careplusProviderId: str(data.careplusProviderId),
    careplusProviderName: str(data.careplusProviderName),
    source: str(data.source),
  };
}

export async function getNdisSetupView(actor: NdisActor): Promise<NdisSetupView> {
  const [business, stored, entitlement, itemCoverage] = await Promise.all([
    adminDb.collection("businesses").doc(actor.businessId).get(),
    getNdisSetup(actor.businessId),
    getNdisEntitlement(actor.businessId),
    getNdisItemCoverage(),
  ]);
  let setup = stored ?? emptySetup(actor.businessId);
  if (setup.link.status === "not_linked") {
    // Existing mappings keep their access; show them, never relink silently.
    const legacy = await legacyMapping(actor.businessId);
    if (legacy && legacy.status === "active" && legacy.source !== "ndis_setup") {
      setup = {
        ...setup,
        link: {
          ...setup.link,
          status: "legacy",
          mode: "legacy",
          careplusProviderId: legacy.careplusProviderId,
          careplusProviderName: legacy.careplusProviderName,
        },
      };
    }
  }
  if (!actor.isOwner) {
    // Staff and admins see status only; no pairing details.
    setup = {
      ...setup,
      link: { ...setup.link, pairingRequestId: null, workspaceRequestId: null },
      selections: setup.selections.map((row) => ({ ...row, servicesNote: "", confirmedBy: null })),
      helpNote: "",
      ownerOptIn: setup.ownerOptIn ? { ...setup.ownerOptIn, email: null } : null,
    };
  }
  const data = business.data() ?? {};
  return {
    enabled: isNdisSetupEnabled(),
    businessId: actor.businessId,
    businessName: str(data.businessName),
    businessType: str(data.businessType),
    canEdit: actor.isOwner,
    emailVerified: actor.emailVerified,
    setup,
    rows: computeNdisStatusRows(setup, entitlement),
    progress: ndisProgress(setup),
    resumeStep: resumeStep(setup),
    entitlement,
    itemCoverage,
  };
}

// ---------------------------------------------------------------------------
// Owner actions
// ---------------------------------------------------------------------------

async function audit(actor: NdisActor | { uid: string; email: string | null; role: "super_admin" }, businessId: string, action: string, summary: string, metadata: Record<string, unknown> = {}) {
  await logAuditEvent({
    businessId,
    category: "integration",
    action,
    actor: {
      uid: actor.uid,
      role: "role" in actor && actor.role === "super_admin" ? "super_admin" : "owner",
      name: null,
      email: actor.email,
    },
    source: "admin_panel",
    summary,
    targetId: businessId,
    targetLabel: null,
    metadata,
  });
}

async function mutateSetup(
  businessId: string,
  mutate: (current: NdisSetupRecord, tx: Transaction, exists: boolean) => Promise<Record<string, unknown>> | Record<string, unknown>,
): Promise<NdisSetupRecord> {
  const ref = setupRef(businessId);
  await adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = snap.exists ? mapNdisSetup(businessId, snap.data() ?? {}) : emptySetup(businessId);
    const patch = await mutate(current, tx, snap.exists);
    tx.set(
      ref,
      {
        businessId,
        catalogueVersion: current.catalogueVersion,
        ...patch,
        revision: current.revision + 1,
        ...(snap.exists ? {} : { createdAt: FieldValue.serverTimestamp() }),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
  });
  const saved = await getNdisSetup(businessId);
  if (!saved) throw new NdisError(500, "NDIS setup could not be saved.");
  return saved;
}

function pushHistory(entry: Record<string, unknown>) {
  return FieldValue.arrayUnion(entry);
}

async function trimHistory(businessId: string) {
  const ref = setupRef(businessId);
  const snap = await ref.get();
  const history = snap.data()?.history;
  if (Array.isArray(history) && history.length > HISTORY_LIMIT) {
    await ref.update({ history: history.slice(-HISTORY_LIMIT) });
  }
}

function linkBusy(link: NdisLinkState): boolean {
  return ["pending_careplus", "linked", "active", "paused", "needs_attention", "legacy"].includes(link.status);
}

/** Verified owner opts in to NDIS, or returns to Standard Trade. */
export async function setNdisPath(actor: NdisActor, path: NdisOperatingPath): Promise<NdisSetupRecord> {
  assertVerifiedOwner(actor);
  const legacy = await legacyMapping(actor.businessId);
  const saved = await mutateSetup(actor.businessId, (current, tx) => {
    const businessRef = adminDb.collection("businesses").doc(actor.businessId);
    if (path === "standard") {
      if (linkBusy(current.link) && current.link.status !== "legacy") {
        throw new NdisError(409, "Disconnect CarePlus (or cancel the pairing code) before switching back to Standard Trade.");
      }
      tx.set(businessRef, { operatingPath: "standard", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return {
        operatingPath: "standard",
        // Opting out clears the opt-in; selections stay so the owner can resume.
        ownerOptIn: null,
        history: pushHistory(historyEntry(actor.uid, "path.standard")),
      };
    }
    tx.set(businessRef, { operatingPath: "ndis", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    const link =
      current.link.status === "not_linked" && legacy?.status === "active" && legacy.source !== "ndis_setup"
        ? {
            ...current.link,
            status: "legacy",
            mode: "legacy",
            careplusProviderId: legacy.careplusProviderId,
            careplusProviderName: legacy.careplusProviderName,
          }
        : current.link;
    return {
      operatingPath: "ndis",
      ownerOptIn: { uid: actor.uid, email: actor.email, at: Date.now() },
      pathRequest: current.pathRequest ?? {
        path: "ndis",
        source: "settings",
        requestedAt: Date.now(),
        requestedBy: actor.uid,
      },
      link,
      step: current.step === "path" ? "services" : current.step,
      history: pushHistory(historyEntry(actor.uid, "path.ndis.confirmed")),
    };
  });
  await trimHistory(actor.businessId);
  await audit(actor, actor.businessId, path === "ndis" ? "ndis.path.confirmed" : "ndis.path.standard",
    path === "ndis" ? "Owner confirmed NDIS setup with CarePlus." : "Owner returned to Standard Trade.");
  return saved;
}

function requireOptedIn(current: NdisSetupRecord) {
  if (current.operatingPath !== "ndis" || !current.ownerOptIn) {
    throw new NdisError(409, "Confirm NDIS setup as the business owner first.");
  }
}

/**
 * Saves the owner's service selections as a resumable draft. Removing a group
 * that was already confirmed keeps it as Withdrawn; changing a confirmed scope
 * asks for reconfirmation. Old jobs are never relabelled.
 */
export async function saveNdisServices(
  actor: NdisActor,
  input: NdisServicesInput,
  options: { step?: NdisSetupStep; expectedRevision?: number } = {},
): Promise<NdisSetupRecord> {
  assertVerifiedOwner(actor);
  const saved = await mutateSetup(actor.businessId, (current) => {
    requireOptedIn(current);
    if (options.expectedRevision && options.expectedRevision !== current.revision) {
      throw new NdisError(409, "Your NDIS setup changed in another window. Refresh and try again.");
    }
    const now = Date.now();
    const incoming = new Map(input.selections.map((row) => [row.code, row]));
    const next: NdisGroupSelection[] = [];
    for (const existing of current.selections) {
      const update = incoming.get(existing.code);
      if (!update) {
        const keep = existing.confirmedAt !== null || linkBusy(current.link);
        if (keep && !existing.withdrawnAt) next.push({ ...existing, withdrawnAt: now });
        else if (keep) next.push(existing);
        continue;
      }
      incoming.delete(existing.code);
      const scopeChanged =
        update.holding !== existing.holding || update.servicesNote !== existing.servicesNote;
      const reconfirm = scopeChanged && existing.servicesConfirmed && update.servicesConfirmed;
      const confirmed = update.servicesConfirmed;
      next.push({
        ...existing,
        holding: update.holding,
        servicesNote: update.servicesNote,
        servicesConfirmed: confirmed,
        selectedAt: existing.withdrawnAt ? now : existing.selectedAt,
        withdrawnAt: null,
        confirmedAt: confirmed ? (reconfirm || !existing.confirmedAt ? now : existing.confirmedAt) : null,
        confirmedBy: confirmed ? (reconfirm || !existing.confirmedBy ? actor.uid : existing.confirmedBy) : null,
      });
    }
    for (const row of incoming.values()) {
      next.push({
        code: row.code,
        holding: row.holding,
        servicesConfirmed: row.servicesConfirmed,
        servicesNote: row.servicesNote,
        selectedAt: now,
        confirmedAt: row.servicesConfirmed ? now : null,
        confirmedBy: row.servicesConfirmed ? actor.uid : null,
        withdrawnAt: null,
      });
    }
    next.sort((a, b) => a.code.localeCompare(b.code));
    return {
      registrationStatus: input.registrationStatus,
      selections: selectionsToFirestore(next),
      helpRequested: input.helpRequested,
      helpNote: input.helpNote,
      ...(options.step ? { step: options.step } : {}),
      history: pushHistory(historyEntry(actor.uid, "services.saved", {
        groups: next.filter((s) => !s.withdrawnAt).map((s) => s.code),
      })),
    };
  });
  await trimHistory(actor.businessId);
  await audit(actor, actor.businessId, "ndis.services.saved", "Owner saved NDIS service selections.", {
    groups: saved.selections.filter((s) => !s.withdrawnAt).map((s) => s.code),
  });
  return saved;
}

export async function saveNdisStep(actor: NdisActor, step: NdisSetupStep): Promise<NdisSetupRecord> {
  assertVerifiedOwner(actor);
  return mutateSetup(actor.businessId, (current) => {
    requireOptedIn(current);
    return { step };
  });
}

// ---------------------------------------------------------------------------
// CarePlus pairing and workspace creation
// ---------------------------------------------------------------------------

function liveConfirmedSelections(setup: NdisSetupRecord) {
  return setup.selections.filter((s) => !s.withdrawnAt && s.servicesConfirmed);
}

function scopeFor(setup: NdisSetupRecord) {
  return {
    registrationStatus: setup.registrationStatus,
    groups: liveConfirmedSelections(setup).map((s) => ({ code: s.code, holding: s.holding })),
    helpRequested: setup.helpRequested,
  };
}

function assertReadyToConnect(setup: NdisSetupRecord) {
  requireOptedIn(setup);
  if (setup.link.status === "legacy") {
    throw new NdisError(409, "This business already has a CarePlus link. Support will reconcile it before any new pairing.");
  }
  if (["linked", "active", "paused", "needs_attention"].includes(setup.link.status)) {
    throw new NdisError(409, "This business is already linked to a CarePlus workspace. Disconnect it first to pair another one.");
  }
  const unconfirmed = setup.selections.filter((s) => !s.withdrawnAt && !s.servicesConfirmed);
  if (unconfirmed.length) {
    throw new NdisError(409, "Confirm the services you deliver in each selected group before connecting CarePlus.");
  }
  if (!hasNdisServices({
    registrationStatus: setup.registrationStatus,
    selections: liveConfirmedSelections(setup),
    helpRequested: setup.helpRequested,
    helpNote: setup.helpNote,
  })) {
    throw new NdisError(409, "Choose at least one registration group, or ask for help finding your groups, before connecting CarePlus.");
  }
}

async function assertNoIncompatibleMapping(businessId: string) {
  const legacy = await legacyMapping(businessId);
  if (legacy?.status === "active" && legacy.source !== "ndis_setup") {
    throw new NdisError(409, "This business already has a CarePlus link. Support will reconcile it before any new pairing.");
  }
}

async function businessSummary(businessId: string) {
  const data = (await adminDb.collection("businesses").doc(businessId).get()).data() ?? {};
  return {
    businessName: str(data.businessName) ?? "Trade business",
    ownerName: str(data.owner?.fullName),
    abn: str(data.abn),
    phone: str(data.businessPhone),
    address: str(data.businessAddress),
    state: str(data.state),
  };
}

function channelError(error: unknown): never {
  if (error instanceof NdisError) throw error;
  if (error instanceof CareplusChannelError) throw new NdisError(error.status >= 500 ? 502 : error.status, error.message);
  throw error;
}

/** Creates a short-lived, single-use pairing code bound to this owner and business. */
export async function createPairingRequest(actor: NdisActor): Promise<{ code: string; expiresAt: number; setup: NdisSetupRecord }> {
  assertVerifiedOwner(actor);
  const current = (await getNdisSetup(actor.businessId)) ?? emptySetup(actor.businessId);
  if (current.link.status !== "pending_careplus") assertReadyToConnect(current);
  else requireOptedIn(current);
  await assertNoIncompatibleMapping(actor.businessId);

  const code = generatePairingCode();
  const requestId = randomUUID();
  const expiresAt = Date.now() + PAIRING_TTL_MS;
  const summary = await businessSummary(actor.businessId);
  const codeHash = pairingCodeHash(code);
  try {
    await careplusOnboardingRequest("POST", "/api/integrations/trade/pairing-requests", {
      body: {
        requestId,
        businessId: actor.businessId,
        businessName: summary.businessName,
        ownerName: summary.ownerName ?? "",
        ownerUid: actor.uid,
        codeHash,
        expiresAt: new Date(expiresAt).toISOString(),
        scope: scopeFor(current),
        catalogueVersion: current.catalogueVersion,
      },
    });
  } catch (error) {
    channelError(error);
  }
  await adminDb.collection(NDIS_PAIRING_REQUESTS_COLLECTION).doc(requestId).set({
    requestId,
    businessId: actor.businessId,
    ownerUid: actor.uid,
    codeHash,
    expiresAt,
    status: "pending",
    createdAt: FieldValue.serverTimestamp(),
  });
  const setup = await mutateSetup(actor.businessId, (latest) => ({
    link: {
      ...EMPTY_LINK,
      status: "pending_careplus",
      mode: "existing",
      pairingRequestId: requestId,
      pairingExpiresAt: expiresAt,
    },
    step: "connect",
    history: pushHistory(historyEntry(actor.uid, "pairing.created", {
      requestId,
      supersedes: latest.link.pairingRequestId ?? null,
    })),
  }));
  if (current.link.pairingRequestId && current.link.pairingRequestId !== requestId) {
    await adminDb.collection(NDIS_PAIRING_REQUESTS_COLLECTION).doc(current.link.pairingRequestId)
      .set({ status: "superseded", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  }
  await trimHistory(actor.businessId);
  await audit(actor, actor.businessId, "ndis.pairing.created", "Owner created a CarePlus pairing code.", { requestId });
  return { code: formatPairingCode(code), expiresAt, setup };
}

export async function cancelPairingRequest(actor: NdisActor): Promise<NdisSetupRecord> {
  assertVerifiedOwner(actor);
  const current = await getNdisSetup(actor.businessId);
  if (!current || current.link.status !== "pending_careplus" || !current.link.pairingRequestId) {
    throw new NdisError(409, "There is no pairing code waiting for CarePlus.");
  }
  const requestId = current.link.pairingRequestId;
  try {
    await careplusOnboardingRequest("POST", "/api/integrations/trade/pairing-requests/cancel", {
      body: { requestId, businessId: actor.businessId },
    });
  } catch (error) {
    // A code that CarePlus already confirmed must not be cancelled locally.
    if (error instanceof CareplusChannelError && error.code === "already_confirmed") {
      return refreshCareplusLink(actor);
    }
    if (!(error instanceof CareplusChannelError && error.status === 404)) channelError(error);
  }
  await adminDb.collection(NDIS_PAIRING_REQUESTS_COLLECTION).doc(requestId)
    .set({ status: "cancelled", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return mutateSetup(actor.businessId, () => ({
    link: { ...EMPTY_LINK },
    history: pushHistory(historyEntry(actor.uid, "pairing.cancelled", { requestId })),
  }));
}

type WorkspaceResponse = {
  providerId?: string;
  providerName?: string;
  providerStatus?: string;
  registrationGroups?: string[];
};

/**
 * "Set up a new CarePlus workspace": CarePlus creates a workspace administered
 * by this verified owner. An existing CarePlus account with the same email is
 * never merged — the owner is sent to the pairing flow instead.
 */
export async function createCareplusWorkspace(actor: NdisActor): Promise<NdisSetupRecord> {
  assertVerifiedOwner(actor);
  let current = (await getNdisSetup(actor.businessId)) ?? emptySetup(actor.businessId);
  assertReadyToConnect(current);
  await assertNoIncompatibleMapping(actor.businessId);
  if (current.link.status === "pending_careplus") {
    // One route at a time: withdraw the waiting pairing code first.
    current = await cancelPairingRequest(actor);
    if (current.link.status !== "not_linked") {
      throw new NdisError(409, "CarePlus already confirmed your pairing code. Check the connection instead.");
    }
  }
  const summary = await businessSummary(actor.businessId);
  const requestId = current.link.workspaceRequestId ?? randomUUID();
  await mutateSetup(actor.businessId, () => ({
    link: { ...current.link, workspaceRequestId: requestId },
  }));
  let result: WorkspaceResponse;
  try {
    result = await careplusOnboardingRequest<WorkspaceResponse>("POST", "/api/integrations/trade/workspaces", {
      body: {
        requestId,
        businessId: actor.businessId,
        businessName: summary.businessName,
        abn: summary.abn ?? "",
        phone: summary.phone ?? "",
        address: summary.address ?? "",
        state: summary.state ?? "",
        ownerName: summary.ownerName ?? "",
        ownerEmail: actor.email,
        ownerEmailVerified: actor.emailVerified,
        ownerUid: actor.uid,
        scope: scopeFor(current),
        helpNote: current.helpNote,
        catalogueVersion: current.catalogueVersion,
      },
    });
  } catch (error) {
    if (error instanceof CareplusChannelError && error.code === "account_exists") {
      throw new NdisError(409, "This email already has a CarePlus account. Choose “Connect an existing CarePlus workspace” and ask its administrator to confirm the code.");
    }
    if (error instanceof CareplusChannelError && error.code === "business_linked") {
      throw new NdisError(409, "CarePlus already shows a workspace for this business. Support will reconcile it; no duplicate was created.");
    }
    channelError(error);
  }
  const providerId = str(result.providerId);
  if (!providerId || !/^[\w-]{1,128}$/.test(providerId)) {
    throw new NdisError(502, "CarePlus sent an unexpected response.");
  }
  await mutateSetup(actor.businessId, () => ({
    link: {
      ...EMPTY_LINK,
      status: "linked",
      mode: "new",
      careplusProviderId: providerId,
      careplusProviderName: str(result.providerName),
      workspaceRequestId: requestId,
      confirmedAt: Date.now(),
      reason: result.providerStatus === "active" ? null : "CarePlus is reviewing the new workspace. You can keep using Trade.",
    },
    step: "status",
    history: pushHistory(historyEntry(actor.uid, "workspace.created", { providerId })),
  }));
  await trimHistory(actor.businessId);
  await audit(actor, actor.businessId, "ndis.workspace.created", "Owner set up a new CarePlus workspace.", { providerId });
  return refreshCareplusLink(actor);
}

type PairingStatusResponse = {
  status?: string;
  providerId?: string;
  providerName?: string;
};

type LinkStatusResponse = {
  linked?: boolean;
  providerId?: string;
  providerName?: string;
  providerStatus?: string;
  registrationGroups?: string[];
  careSchemes?: unknown;
  disconnected?: boolean;
};

async function syncCareplusRegistrationGroups(
  businessId: string,
  providerId: string,
  registrationGroups: string[],
  actorUid: string,
): Promise<NdisSetupRecord> {
  const setup = await getNdisSetup(businessId);
  if (!setup) throw new NdisError(404, "NDIS setup has not started for this business.");
  const codes = [...new Set(registrationGroups)].filter(isNdisGroupCode).sort();
  const currentCodes = setup.selections
    .filter((row) => !row.withdrawnAt)
    .map((row) => row.code)
    .sort();
  const confirmed = setup.selections
    .filter((row) => !row.withdrawnAt)
    .every((row) => row.servicesConfirmed);
  if (JSON.stringify(codes) === JSON.stringify(currentCodes) && confirmed) return setup;

  const now = Date.now();
  return mutateSetup(businessId, (current) => {
    if (current.link.careplusProviderId !== providerId) {
      throw new NdisError(409, "The CarePlus link changed.");
    }
    const prior = new Map(current.selections.map((row) => [row.code, row]));
    const next = current.selections.map((row) =>
      codes.includes(row.code)
        ? {
            ...row,
            servicesConfirmed: true,
            confirmedAt: row.confirmedAt ?? now,
            confirmedBy: row.confirmedBy ?? current.ownerOptIn?.uid ?? actorUid,
            withdrawnAt: null,
          }
        : { ...row, withdrawnAt: row.withdrawnAt ?? now },
    );
    for (const code of codes) {
      if (!prior.has(code)) {
        next.push({
          code,
          holding: "help",
          servicesConfirmed: true,
          servicesNote: "",
          selectedAt: now,
          confirmedAt: now,
          confirmedBy: current.ownerOptIn?.uid ?? actorUid,
          withdrawnAt: null,
        });
      }
    }
    return {
      selections: selectionsToFirestore(next),
      history: pushHistory(
        historyEntry(actorUid, "services.synced", { providerId, groups: codes }),
      ),
    };
  });
}

/** Updates an opted-in Trade setup when CarePlus confirms or repairs a link. */
export async function syncCareplusDirectoryLink(input: {
  businessId: string;
  careplusProviderId: string;
  providerName?: string;
  registrationGroups?: string[];
}): Promise<void> {
  const setup = await getNdisSetup(input.businessId);
  if (!setup) return;

  const now = Date.now();
  const saved = await mutateSetup(input.businessId, (current) => {
    if (
      current.link.status === "paused" &&
      current.link.careplusProviderId === input.careplusProviderId
    ) {
      return {};
    }
    const optedIn = current.operatingPath === "ndis" && Boolean(current.ownerOptIn);
    const sameProvider = current.link.careplusProviderId === input.careplusProviderId;
    return {
      link: {
        ...EMPTY_LINK,
        status: optedIn
          ? sameProvider && current.link.status === "active"
            ? "active"
            : "linked"
          : "legacy",
        mode: optedIn ? "existing" : "legacy",
        careplusProviderId: input.careplusProviderId,
        careplusProviderName:
          str(input.providerName) ??
          (sameProvider ? current.link.careplusProviderName : null),
        confirmedAt: sameProvider ? current.link.confirmedAt ?? now : now,
        lastCheckedAt: now,
        reason: null,
      },
      ...(optedIn ? { step: "status" } : {}),
      history: pushHistory(
        historyEntry(current.ownerOptIn?.uid ?? null, "link.directory.synced", {
          providerId: input.careplusProviderId,
        }),
      ),
    };
  });

  if (
    input.registrationGroups &&
    saved.operatingPath === "ndis" &&
    saved.ownerOptIn &&
    (saved.link.status === "linked" || saved.link.status === "active")
  ) {
    await syncCareplusRegistrationGroups(
      input.businessId,
      input.careplusProviderId,
      input.registrationGroups,
      saved.ownerOptIn.uid,
    );
  }
}

/**
 * Checks CarePlus and moves the link forward. Active needs: both organisations
 * confirmed, CarePlus shows the same verified mapping, the receiver accepts
 * this business's signed check, and the entitlement passes.
 */
export async function refreshCareplusLink(
  actor: Pick<NdisActor, "uid" | "email" | "businessId">,
): Promise<NdisSetupRecord> {
  const businessId = actor.businessId;
  let setup = await getNdisSetup(businessId);
  if (!setup) throw new NdisError(404, "NDIS setup has not started for this business.");
  const now = Date.now();

  if (setup.link.status === "pending_careplus" && setup.link.pairingRequestId) {
    const requestId = setup.link.pairingRequestId;
    let remote: PairingStatusResponse;
    try {
      remote = await careplusOnboardingRequest<PairingStatusResponse>("GET", "/api/integrations/trade/pairing-requests", {
        query: { requestId, businessId },
      });
    } catch (error) {
      if (error instanceof CareplusChannelError && error.status === 404) remote = { status: "expired" };
      else channelError(error);
    }
    if (remote.status === "confirmed" && str(remote.providerId)) {
      await adminDb.collection(NDIS_PAIRING_REQUESTS_COLLECTION).doc(requestId)
        .set({ status: "consumed", providerId: remote.providerId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      setup = await mutateSetup(businessId, () => ({
        link: {
          ...EMPTY_LINK,
          status: "linked",
          mode: "existing",
          careplusProviderId: str(remote.providerId),
          careplusProviderName: str(remote.providerName),
          confirmedAt: now,
          lastCheckedAt: now,
        },
        step: "status",
        history: pushHistory(historyEntry(actor.uid, "pairing.confirmed", { requestId, providerId: remote.providerId })),
      }));
    } else if (remote.status === "pending" && (setup.link.pairingExpiresAt ?? 0) > now) {
      return mutateSetup(businessId, () => ({ link: { ...setup!.link, lastCheckedAt: now } }));
    } else {
      const reason =
        remote.status === "declined"
          ? "The CarePlus administrator declined the pairing. Check you chose the right workspace."
          : "The pairing code expired or was cancelled. Create a new code to try again.";
      await adminDb.collection(NDIS_PAIRING_REQUESTS_COLLECTION).doc(requestId)
        .set({ status: remote.status === "declined" ? "declined" : "expired", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return mutateSetup(businessId, () => ({
        link: { ...EMPTY_LINK, reason },
        history: pushHistory(historyEntry(actor.uid, "pairing.closed", { requestId, status: remote.status ?? "unknown" })),
      }));
    }
  }

  if (setup.link.status !== "linked" && setup.link.status !== "active") return setup;
  const providerId = setup.link.careplusProviderId;
  if (!providerId) {
    return mutateSetup(businessId, () => ({
      link: { ...setup!.link, status: "needs_attention", reason: "The CarePlus workspace reference is missing.", lastCheckedAt: now },
    }));
  }

  let remote: LinkStatusResponse;
  try {
    remote = await careplusOnboardingRequest<LinkStatusResponse>("GET", "/api/integrations/trade/link-status", {
      query: { businessId },
    });
  } catch (error) {
    channelError(error);
  }
  if (!remote.linked || remote.providerId !== providerId) {
    return mutateSetup(businessId, () => ({
      link: {
        ...setup!.link,
        status: "needs_attention",
        reason: remote.disconnected
          ? "CarePlus shows this link as disconnected. Reconnect with a new pairing check."
          : "CarePlus no longer shows the same verified link. Support will reconcile it; nothing is sent meanwhile.",
        lastCheckedAt: now,
      },
      history: pushHistory(historyEntry(actor.uid, "link.mismatch")),
    }));
  }
  const providerName = str(remote.providerName) ?? setup.link.careplusProviderName;
  if (Array.isArray(remote.registrationGroups)) {
    setup = await syncCareplusRegistrationGroups(
      businessId,
      providerId,
      remote.registrationGroups,
      actor.uid,
    );
  }
  // Scheme registration is recorded and checked in CarePlus; keep the latest copy.
  const schemes = parseCareSchemeSummaries(remote.careSchemes);
  if (schemes && JSON.stringify(schemes) !== JSON.stringify(setup.careSchemes)) {
    setup = await mutateSetup(businessId, current => {
      if (current.link.careplusProviderId !== providerId) throw new NdisError(409, "The CarePlus link changed.");
      return {
        careSchemes: schemes.map((row) => ({ ...row })),
        history: pushHistory(historyEntry(actor.uid, "schemes.synced", {
          providerId,
          schemes: schemes.map((row) => `${row.scheme}:${careSchemeState(schemes, row.scheme).code}`),
        })),
      };
    });
  }

  const blocked = async (reason: string) =>
    mutateSetup(businessId, () => ({
      link: { ...setup!.link, status: setup!.link.status === "active" ? "active" : "linked", careplusProviderName: providerName, reason, lastCheckedAt: now },
    }));
  if (remote.providerStatus === "suspended") {
    return mutateSetup(businessId, () => ({
      link: { ...setup!.link, status: "needs_attention", reason: "The CarePlus workspace is suspended.", lastCheckedAt: now },
    }));
  }
  if (remote.providerStatus !== "active") {
    return blocked("Waiting for CarePlus to review and activate the workspace. You can keep using Trade.");
  }
  const receiver = await checkCareplusReceiver(businessId);
  if (!receiver.ok) return blocked(receiver.reason);
  const entitlement = await getNdisEntitlement(businessId);
  if (!entitlement.ok) return blocked(entitlement.reason ?? "NDIS workflows are not included yet.");
  if (setup.link.status === "active") {
    return mutateSetup(businessId, () => ({
      link: { ...setup!.link, careplusProviderName: providerName, reason: null, lastCheckedAt: now },
    }));
  }

  const integrations = adminDb.collection(CAREPLUS_INTEGRATIONS_COLLECTION);
  const businessName = (await businessSummary(businessId)).businessName;
  let conflict: string | null = null;
  await adminDb.runTransaction(async (tx) => {
    const ref = integrations.doc(businessId);
    const [existing, others, setupSnap] = await Promise.all([
      tx.get(ref),
      tx.get(integrations.where("careplusProviderId", "==", providerId).limit(10)),
      tx.get(setupRef(businessId)),
    ]);
    const current = mapNdisSetup(businessId, setupSnap.data() ?? {});
    if (current.link.status !== "linked" || current.link.careplusProviderId !== providerId) {
      conflict = "The link changed while checking. Refresh and try again.";
      return;
    }
    const data = existing.data();
    if (data?.status === "active" && data.careplusProviderId !== providerId) {
      conflict = "This business already has a different CarePlus mapping. Support will reconcile it.";
    } else if (others.docs.some((doc) => doc.id !== businessId && doc.data().status === "active")) {
      conflict = "That CarePlus workspace is already mapped to another Trade business. Support will reconcile it.";
    }
    if (conflict) {
      tx.set(setupRef(businessId), {
        link: { ...current.link, status: "needs_attention", reason: conflict, lastCheckedAt: now },
        updatedAt: FieldValue.serverTimestamp(),
        revision: current.revision + 1,
      }, { merge: true });
      return;
    }
    tx.set(ref, {
      businessId,
      businessName,
      careplusProviderId: providerId,
      status: "active",
      source: "ndis_setup",
      mappingRevision: typeof data?.mappingRevision === "number" ? data.mappingRevision + 1 : 1,
      verifiedBy: current.ownerOptIn?.uid ?? actor.uid,
      verifiedAt: FieldValue.serverTimestamp(),
      revokedAt: null,
      lastErrorCode: null,
      // Only work after enrolment is eligible; nothing is replayed retroactively.
      visitSyncFrom: FieldValue.serverTimestamp(),
      ...(existing.exists ? {} : { createdAt: FieldValue.serverTimestamp() }),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    tx.set(setupRef(businessId), {
      link: {
        ...current.link,
        status: "active",
        careplusProviderName: providerName,
        activatedAt: now,
        lastCheckedAt: now,
        reason: null,
      },
      step: "status",
      history: pushHistory(historyEntry(actor.uid, "link.active", { providerId })),
      updatedAt: FieldValue.serverTimestamp(),
      revision: current.revision + 1,
    }, { merge: true });
  });
  if (!conflict) {
    await trimHistory(businessId);
    await logAuditEvent({
      businessId,
      category: "integration",
      action: "ndis.link.active",
      actor: { uid: actor.uid, role: "owner", name: null, email: actor.email },
      source: "admin_panel",
      summary: "CarePlus link became active after checks passed.",
      targetId: businessId,
      targetLabel: null,
      metadata: { providerId },
    });
  }
  const latest = await getNdisSetup(businessId);
  if (!latest) throw new NdisError(500, "NDIS setup could not be read.");
  return latest;
}

/** Owner-confirmed disconnect. Receipts stay readable; reconnecting needs a new pairing. */
export async function disconnectCareplus(actor: NdisActor): Promise<NdisSetupRecord> {
  assertVerifiedOwner(actor);
  const current = await getNdisSetup(actor.businessId);
  if (!current || !["linked", "active", "paused", "needs_attention"].includes(current.link.status)) {
    throw new NdisError(409, "There is no CarePlus link to disconnect.");
  }
  if (current.link.careplusProviderId) {
    try {
      await careplusOnboardingRequest("POST", "/api/integrations/trade/disconnect", {
        body: { businessId: actor.businessId, providerId: current.link.careplusProviderId, requestId: randomUUID() },
      });
    } catch (error) {
      if (!(error instanceof CareplusChannelError && (error.status === 404 || error.code === "not_linked"))) {
        channelError(error);
      }
    }
  }
  if (current.link.careplusProviderId) {
    await revokeCareplusIntegrationForProvider(
      actor.businessId,
      current.link.careplusProviderId,
    );
  }
  const saved = await mutateSetup(actor.businessId, () => ({
    link: { ...EMPTY_LINK, status: "disconnected", reason: null },
    // Scheme details belong to that CarePlus workspace; a new link reports its own.
    careSchemes: null,
    step: "connect",
    history: pushHistory(historyEntry(actor.uid, "link.disconnected", { providerId: current.link.careplusProviderId })),
  }));
  await trimHistory(actor.businessId);
  await audit(actor, actor.businessId, "ndis.link.disconnected", "Owner disconnected CarePlus.", {
    providerId: current.link.careplusProviderId,
  });
  return saved;
}

/** Applies a signed CarePlus-side unlink to the Trade mapping and setup. */
export async function disconnectCareplusFromDirectory(
  businessId: string,
  careplusProviderId: string,
): Promise<{ revoked: boolean }> {
  const revoked = await revokeCareplusIntegrationForProvider(
    businessId,
    careplusProviderId,
  );
  if (!revoked) return { revoked: false };

  const current = await getNdisSetup(businessId);
  if (
    current?.link.careplusProviderId === careplusProviderId &&
    current.link.status !== "disconnected"
  ) {
    await mutateSetup(businessId, (latest) => {
      if (
        latest.link.careplusProviderId !== careplusProviderId ||
        latest.link.status === "disconnected"
      ) {
        return {};
      }
      return {
        link: { ...EMPTY_LINK, status: "disconnected", reason: null },
        careSchemes: null,
        step: "connect",
        history: pushHistory(
          historyEntry(null, "link.disconnected", {
            providerId: careplusProviderId,
            source: "careplus",
          }),
        ),
      };
    });
    await trimHistory(businessId);
  }
  return { revoked: true };
}

/** One-time sign-in link to the linked CarePlus workspace for this owner. */
export async function careplusSessionUrl(actor: NdisActor): Promise<string> {
  assertVerifiedOwner(actor);
  const setup = await getNdisSetup(actor.businessId);
  if (!setup || (setup.link.status !== "linked" && setup.link.status !== "active") || !setup.link.careplusProviderId) {
    throw new NdisError(409, "Connect a CarePlus workspace first.");
  }
  try {
    return careplusSignInUrl(buildSessionTicket({
      businessId: actor.businessId,
      providerId: setup.link.careplusProviderId,
      tradeUid: actor.uid,
      email: actor.email!,
    }));
  } catch (error) {
    channelError(error);
  }
}

// ---------------------------------------------------------------------------
// Platform support (super admin)
// ---------------------------------------------------------------------------

export type NdisAdminActor = { uid: string; email: string | null };

export type NdisAdminView = {
  enabled: boolean;
  setup: NdisSetupRecord | null;
  rows: NdisStatusRow[];
  entitlement: NdisEntitlement;
  history: Array<Record<string, unknown>>;
  itemCoverage: NdisItemCoverage | null;
};

export async function getNdisAdminView(businessId: string): Promise<NdisAdminView> {
  const [snap, entitlement, itemCoverage] = await Promise.all([
    setupRef(businessId).get(),
    getNdisEntitlement(businessId),
    getNdisItemCoverage(),
  ]);
  const setup = snap.exists ? mapNdisSetup(businessId, snap.data() ?? {}) : null;
  const history = Array.isArray(snap.data()?.history) ? (snap.data()!.history as Array<Record<string, unknown>>).slice(-20).reverse() : [];
  return {
    enabled: isNdisSetupEnabled(),
    setup,
    rows: setup ? computeNdisStatusRows(setup, entitlement) : [],
    entitlement,
    history,
    itemCoverage,
  };
}

/** Pilot entitlement. Never charges and never activates on the owner's behalf. */
export async function adminSetNdisPilot(admin: NdisAdminActor, businessId: string, enabled: boolean) {
  const ref = adminDb.collection("businesses").doc(businessId);
  if (!(await ref.get()).exists) throw new NdisError(404, "Tenant not found.");
  await ref.set({
    ndisPilot: { enabled, updatedBy: admin.uid, updatedAt: FieldValue.serverTimestamp() },
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  await audit({ ...admin, role: "super_admin" }, businessId, enabled ? "ndis.pilot.enabled" : "ndis.pilot.disabled",
    enabled ? "Support enabled NDIS pilot access." : "Support disabled NDIS pilot access.");
}

export async function adminReviewGroup(
  admin: NdisAdminActor,
  businessId: string,
  code: string,
  reviewed: boolean,
  note: string,
) {
  if (!getNdisGroup(code)) throw new NdisError(400, "Unknown registration group.");
  await mutateSetup(businessId, (current, _tx, exists) => {
    if (!exists) throw new NdisError(404, "This tenant has not started NDIS setup.");
    if (!current.selections.some((s) => s.code === code && !s.withdrawnAt)) {
      throw new NdisError(409, "The owner has not selected that group.");
    }
    return {
      groupReviews: {
        ...current.groupReviews,
        [code]: reviewed
          ? { reviewedAt: Date.now(), reviewedBy: admin.uid, note: note.slice(0, 500) }
          : { reviewedAt: null, reviewedBy: null, note: note.slice(0, 500) },
      },
      history: pushHistory(historyEntry(admin.uid, reviewed ? "group.reviewed" : "group.review_cleared", { code })),
    };
  });
  await trimHistory(businessId);
  await audit({ ...admin, role: "super_admin" }, businessId, "ndis.group.review",
    `${reviewed ? "Marked" : "Cleared"} scope review for ${code}.`, { code });
}

/** Pause stops sending and holds queued evidence; resume re-runs the checks. */
export async function adminSetLinkPaused(admin: NdisAdminActor, businessId: string, paused: boolean) {
  const current = await getNdisSetup(businessId);
  if (!current) throw new NdisError(404, "This tenant has not started NDIS setup.");
  const integration = adminDb.collection(CAREPLUS_INTEGRATIONS_COLLECTION).doc(businessId);
  if (paused) {
    if (current.link.status !== "active") throw new NdisError(409, "Only an active link can be paused.");
    await integration.set({ status: "revoked", revokedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    await mutateSetup(businessId, () => ({
      link: { ...current.link, status: "paused", reason: "Support paused sending. Queued evidence is held and receipts stay readable." },
      history: pushHistory(historyEntry(admin.uid, "link.paused")),
    }));
  } else {
    if (current.link.status !== "paused") throw new NdisError(409, "The link is not paused.");
    // Back to linked; the full checks run again before it becomes Active.
    await mutateSetup(businessId, () => ({
      link: { ...current.link, status: "linked", reason: "Resuming: checks will run again." },
      history: pushHistory(historyEntry(admin.uid, "link.resumed")),
    }));
    await refreshCareplusLink({ uid: admin.uid, email: admin.email, businessId });
  }
  await trimHistory(businessId);
  await audit({ ...admin, role: "super_admin" }, businessId, paused ? "ndis.link.paused" : "ndis.link.resumed",
    paused ? "Support paused the CarePlus link." : "Support resumed the CarePlus link.");
}

export function ndisErrorResponse(error: unknown): { status: number; body: { ok: false; error: string } } {
  if (error instanceof NdisError) return { status: error.status, body: { ok: false, error: error.message } };
  if (error instanceof CareplusChannelError) return { status: error.status, body: { ok: false, error: error.message } };
  console.error("[ndis] request failed:", error instanceof Error ? `${error.name}: ${error.message}` : "unknown");
  return { status: 500, body: { ok: false, error: "NDIS setup could not be updated. Try again." } };
}
