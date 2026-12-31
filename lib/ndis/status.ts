import { restrictedNdisGroup } from "@/lib/ndis/ordinary-scope";
import { careSchemeState, careSchemeToday, ndisGroupScopeIssue } from "@/lib/ndis/care-schemes";
import { getNdisGroup, type NdisCatalogueGroup } from "@/lib/ndis/catalogue";
import {
  NDIS_LINK_STATUS_LABELS,
  type NdisEntitlement,
  type NdisGroupSelection,
  type NdisLinkState,
  type NdisSetupRecord,
  type NdisSetupStep,
} from "@/lib/ndis/types";

/**
 * Turns a saved setup into the rows of "Review what turns on". Every row that is
 * not usable says why, who can act and what happens next — never an
 * unexplained disabled button. Pure: safe on client and server.
 */

export type NdisRowState =
  | "selected"
  | "setup_incomplete"
  | "pending_review"
  | "ready"
  | "active"
  | "hold"
  | "paused"
  | "withdrawn"
  | "locked"
  | "available"
  | "connected"
  | "waiting";

export type NdisRowTone = "success" | "warning" | "neutral" | "danger" | "info";

export type NdisStatusRow = {
  key: string;
  label: string;
  state: NdisRowState;
  stateLabel: string;
  reason: string;
  whoCanAct: string;
  nextStep: string;
  tone: NdisRowTone;
  code?: string;
  /** 0127 owner-facing disposition. */
  disposition?: string;
};

export const PLAN_MANAGEMENT_DISPOSITIONS = {
  add:
    "Individual review required. Under current Commission guidance, additions generally will not be approved without extenuating circumstances.",
  existing: "Existing 0127 scope. Confirm registration and re-registration details.",
  unclear: "Confirm existing scope.",
} as const;

export function planManagementDisposition(selection: Pick<NdisGroupSelection, "holding">): string {
  if (selection.holding === "holds") return PLAN_MANAGEMENT_DISPOSITIONS.existing;
  if (selection.holding === "help") return PLAN_MANAGEMENT_DISPOSITIONS.unclear;
  return PLAN_MANAGEMENT_DISPOSITIONS.add;
}

const OWNER = "You (business owner)";
const CAREPLUS_ADMIN = "Your CarePlus administrator";
const SUPPORT = "BMS Pro support";

function linkReady(link: NdisLinkState): boolean {
  return link.status === "linked" || link.status === "active";
}

function formatTime(ms: number | null): string {
  if (!ms) return "";
  return new Date(ms).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" });
}

export function linkStatusRow(link: NdisLinkState): NdisStatusRow {
  const base = { key: "link", label: "CarePlus link", stateLabel: NDIS_LINK_STATUS_LABELS[link.status] };
  switch (link.status) {
    case "active":
      return { ...base, state: "connected", stateLabel: "Connected", tone: "success",
        reason: `Linked to ${link.careplusProviderName || "your CarePlus workspace"}. Both organisations confirmed and checks passed.`,
        whoCanAct: OWNER, nextStep: "View workspace" };
    case "linked":
      return { ...base, state: "waiting", tone: "info",
        reason: link.reason || "Both organisations confirmed the link. Activation checks are still running.",
        whoCanAct: link.reason?.includes("plan") || link.reason?.includes("support") ? SUPPORT : CAREPLUS_ADMIN,
        nextStep: "Check connection" };
    case "pending_careplus":
      return { ...base, state: "waiting", tone: "warning",
        reason: link.pairingExpiresAt
          ? `A CarePlus administrator for the target workspace must confirm the pairing code before ${formatTime(link.pairingExpiresAt)}.`
          : "A CarePlus administrator for the target workspace must confirm the pairing code.",
        whoCanAct: CAREPLUS_ADMIN, nextStep: "Check status after they confirm" };
    case "needs_attention":
      return { ...base, state: "hold", tone: "danger",
        reason: link.reason || "The link no longer matches on both sides. Nothing is sent until it is reconciled.",
        whoCanAct: SUPPORT, nextStep: "Contact support" };
    case "paused":
      return { ...base, state: "paused", tone: "warning",
        reason: link.reason || "Sending is paused. Queued evidence is held and receipts stay readable. Ordinary Trade jobs keep working.",
        whoCanAct: SUPPORT, nextStep: "Contact support" };
    case "disconnected":
      return { ...base, state: "setup_incomplete", tone: "neutral",
        reason: "This workspace was disconnected. Reconnecting needs your confirmation and a new pairing check.",
        whoCanAct: OWNER, nextStep: "Connect CarePlus" };
    case "legacy":
      return { ...base, state: "waiting", tone: "info",
        reason: "Your existing CarePlus link and record capture stay as they are while migration is validated. Nothing is relinked automatically.",
        whoCanAct: SUPPORT, nextStep: "No action needed" };
    case "not_linked":
    default:
      return { ...base, state: "setup_incomplete", tone: "neutral",
        reason: "Connect an existing CarePlus workspace or set up a new one. A matching email or ABN alone never connects accounts.",
        whoCanAct: OWNER, nextStep: "Connect CarePlus" };
  }
}

function groupLabel(group: NdisCatalogueGroup): string {
  return `${group.code} ${group.label}`;
}

type StatusSetup = Pick<NdisSetupRecord, "ownerOptIn" | "link" | "groupReviews"> &
  Partial<Pick<NdisSetupRecord, "careSchemes">>;

/**
 * The NDIS registration as CarePlus reports it. Only shown once CarePlus has
 * reported schemes; a stopped registration holds every NDIS group.
 */
export function ndisRegistrationRow(
  setup: Partial<Pick<NdisSetupRecord, "careSchemes">>,
  day: string = careSchemeToday(),
): NdisStatusRow | null {
  if (!setup.careSchemes) return null;
  const state = careSchemeState(setup.careSchemes, "ndis", day);
  const base = { key: "scheme:ndis", label: "NDIS registration", stateLabel: state.label, reason: state.reason };
  if (state.stopped) {
    return { ...base, state: "hold", tone: "danger", whoCanAct: CAREPLUS_ADMIN,
      nextStep: "Update the registration in CarePlus" };
  }
  if (state.ready) {
    return { ...base, state: "connected", tone: "success", whoCanAct: CAREPLUS_ADMIN, nextStep: "No action needed" };
  }
  if (state.code === "not_recorded") {
    return { ...base, state: "setup_incomplete", tone: "warning", whoCanAct: CAREPLUS_ADMIN,
      nextStep: "Record it in CarePlus" };
  }
  return { ...base, state: "waiting", tone: "info",
    whoCanAct: state.code === "applying" ? CAREPLUS_ADMIN : "The CarePlus team",
    nextStep: state.code === "applying" ? "Update it in CarePlus when granted" : "We will contact you" };
}

export function groupStatusRow(
  setup: StatusSetup,
  selection: NdisGroupSelection,
  entitlement: NdisEntitlement,
  day: string = careSchemeToday(),
): NdisStatusRow | null {
  const group = getNdisGroup(selection.code);
  if (!group) return null;
  const base = { key: `group:${group.code}`, code: group.code, label: groupLabel(group) };
  const disposition =
    group.releaseState === "individual_review" ? planManagementDisposition(selection) : undefined;

  if (selection.withdrawnAt) {
    return { ...base, state: "withdrawn", stateLabel: "Withdrawn", tone: "neutral",
      reason: "Removed from your services. Earlier records stay as they were.",
      whoCanAct: OWNER, nextStep: "Add it again if you deliver it", disposition };
  }
  if (!setup.ownerOptIn) {
    return { ...base, state: "selected", stateLabel: "Selected", tone: "neutral",
      reason: "Saved. A verified owner must confirm the NDIS setup before anything else happens.",
      whoCanAct: OWNER, nextStep: "Confirm NDIS setup", disposition };
  }
  if (!selection.servicesConfirmed) {
    return { ...base, state: "setup_incomplete", stateLabel: "Setup incomplete", tone: "warning",
      reason: "Confirm the services you actually deliver within this group.",
      whoCanAct: OWNER, nextStep: "Confirm services", disposition };
  }
  if (setup.link.status === "paused") {
    return { ...base, state: "paused", stateLabel: "Paused", tone: "warning",
      reason: "The CarePlus connection is paused. Nothing is sent and the evidence pack is never marked complete.",
      whoCanAct: SUPPORT, nextStep: "Contact support", disposition };
  }
  if (setup.link.status === "needs_attention") {
    return { ...base, state: "hold", stateLabel: "Hold", tone: "danger",
      reason: "The CarePlus link needs reconciliation before this group can continue.",
      whoCanAct: SUPPORT, nextStep: "Contact support", disposition };
  }
  const registration = careSchemeState(setup.careSchemes, "ndis", day);
  if (registration.stopped) {
    return { ...base, state: "hold", stateLabel: `Registration ${registration.label.toLowerCase()}`, tone: "danger",
      reason: `${registration.reason} Ordinary Trade jobs keep working.`,
      whoCanAct: CAREPLUS_ADMIN, nextStep: "Update the registration in CarePlus", disposition };
  }
  const scopeIssue = ndisGroupScopeIssue(setup.careSchemes, group.code);
  if (scopeIssue) {
    return { ...base, state: "hold", stateLabel: "Not on registration", tone: "danger",
      reason: `${scopeIssue} Only verified registered services can turn on. Ordinary Trade jobs keep working.`,
      whoCanAct: CAREPLUS_ADMIN, nextStep: "Update the registration in CarePlus", disposition };
  }

  switch (group.releaseState) {
    case "individual_review":
      return { ...base, state: "hold", stateLabel: "Individual review", tone: "warning",
        reason: disposition!, whoCanAct: SUPPORT, nextStep: "We will contact you", disposition };
    case "specialised_review":
      return { ...base, state: "pending_review", stateLabel: "Specialised review", tone: "info",
        reason: `Needs product, compliance and where relevant clinical review before Trade capture. ${group.boundary}`,
        whoCanAct: SUPPORT, nextStep: "View what's missing" };
    case "gated":
      return { ...base, state: "pending_review", stateLabel: "Separate SIL gate", tone: "info",
        reason: "SIL needs its own review of support plans, shift handover and backup staffing before it can turn on.",
        whoCanAct: SUPPORT, nextStep: "View what's missing" };
    case "planned":
      if (restrictedNdisGroup(group.code)) return { ...base, state: "pending_review", stateLabel: "Separate review", tone: "info",
        reason: "This service requires its own specialist controls before operational activation.", whoCanAct: SUPPORT, nextStep: "View what's missing" };
    case "pilot":
    default:
      break;
  }

  if (!linkReady(setup.link)) {
    const waiting = setup.link.status === "pending_careplus";
    return { ...base, state: "setup_incomplete", stateLabel: "Setup incomplete", tone: "warning",
      reason: waiting ? "Waiting for CarePlus to confirm the link." : "Connect CarePlus to continue.",
      whoCanAct: waiting ? CAREPLUS_ADMIN : OWNER,
      nextStep: waiting ? "Check status" : "Connect CarePlus" };
  }
  const review = setup.groupReviews[group.code];
  if (group.releaseState !== "planned" && !review?.reviewedAt) {
    return { ...base, state: "pending_review", stateLabel: "Pending review", tone: "info",
      reason: "Scope review for this group is not complete yet.",
      whoCanAct: SUPPORT, nextStep: "We will contact you" };
  }
  if (!entitlement.ok) {
    return { ...base, state: "ready", stateLabel: "Ready", tone: "info",
      reason: entitlement.reason || "Your plan does not include NDIS workflows yet. Nothing is charged automatically.",
      whoCanAct: SUPPORT,
      nextStep: entitlement.action === "review_plan" ? "Review plan" : "Contact support" };
  }
  if (setup.link.status !== "active") {
    return { ...base, state: "ready", stateLabel: "Ready", tone: "info",
      reason: setup.link.reason || "Reviewed. Turns on when the CarePlus link is active.",
      whoCanAct: CAREPLUS_ADMIN, nextStep: "Check connection" };
  }
  return { ...base, state: "active", stateLabel: "Active", tone: "success",
    reason: "Approved tools for this scope are available to allowed users, for visits explicitly scoped to this group only. Ordinary jobs stay ordinary.",
    whoCanAct: OWNER, nextStep: "Set up visit checklist" };
}

export const MEDICATION_ROW: NdisStatusRow = {
  key: "medication",
  label: "Medication management",
  state: "locked",
  stateLabel: "Locked",
  tone: "neutral",
  reason:
    "Never turned on by a group selection. Needs a separate clinical and access review in CarePlus. Trade cannot enter or change a medication chart and never shows medication details.",
  whoCanAct: "Your CarePlus administrator and clinical reviewer",
  nextStep: "Request separate CarePlus review",
};

export const ORDINARY_WORK_ROW: NdisStatusRow = {
  key: "ordinary",
  label: "Ordinary Trade work",
  state: "available",
  stateLabel: "Available",
  tone: "success",
  reason: "Quotes, invoices, normal jobs, pricing and reporting are unchanged, including in this workspace.",
  whoCanAct: OWNER,
  nextStep: "Open Jobs",
};

export function computeNdisStatusRows(
  setup: StatusSetup & Pick<NdisSetupRecord, "selections">,
  entitlement: NdisEntitlement,
  day: string = careSchemeToday(),
): NdisStatusRow[] {
  const rows: NdisStatusRow[] = [linkStatusRow(setup.link)];
  const registration = ndisRegistrationRow(setup, day);
  if (registration) rows.push(registration);
  for (const selection of setup.selections) {
    const row = groupStatusRow(setup, selection, entitlement, day);
    if (row) rows.push(row);
  }
  rows.push(MEDICATION_ROW, ORDINARY_WORK_ROW);
  return rows;
}

export type NdisProgress = {
  pathConfirmed: boolean;
  servicesSaved: boolean;
  servicesConfirmed: boolean;
  connected: boolean;
  active: boolean;
  percent: number;
};

export function ndisProgress(
  setup: Pick<NdisSetupRecord, "ownerOptIn" | "selections" | "helpRequested" | "link">,
): NdisProgress {
  const live = setup.selections.filter((s) => !s.withdrawnAt);
  const pathConfirmed = Boolean(setup.ownerOptIn);
  const servicesSaved = live.length > 0 || setup.helpRequested;
  const servicesConfirmed = live.length > 0 && live.every((s) => s.servicesConfirmed);
  const connected = linkReady(setup.link) || setup.link.status === "legacy";
  const active = setup.link.status === "active";
  const done = [pathConfirmed, servicesSaved, servicesConfirmed, connected, active].filter(Boolean).length;
  return { pathConfirmed, servicesSaved, servicesConfirmed, connected, active, percent: Math.round((done / 5) * 100) };
}

/** First step that still needs the owner, for "resume where you left off". */
export function resumeStep(
  setup: Pick<NdisSetupRecord, "ownerOptIn" | "selections" | "helpRequested" | "link" | "step">,
): NdisSetupStep {
  const progress = ndisProgress(setup);
  if (!progress.pathConfirmed) return "path";
  if (!progress.servicesSaved) return "services";
  if (!progress.servicesConfirmed && !setup.helpRequested) return "services";
  if (!progress.connected && setup.link.status !== "pending_careplus") {
    return setup.step === "connect" ? "connect" : "review";
  }
  return progress.connected ? "status" : "connect";
}

/**
 * The owner's three-way view of their NDIS services:
 * - selected: saved, waiting on the owner (confirm services, connect CarePlus).
 * - awaitingReview: waiting on someone else (scope or individual review,
 *   activation checks, a paused link). Each row keeps its exact state label.
 * - active: approved tools on, for explicitly scoped visits only.
 * Withdrawn groups are counted separately and never shown as current.
 */
export type NdisServiceSummary = {
  selected: NdisStatusRow[];
  awaitingReview: NdisStatusRow[];
  active: NdisStatusRow[];
  withdrawn: number;
};

const SELECTED_STATES: readonly NdisRowState[] = ["selected", "setup_incomplete"];

export function summariseNdisServices(rows: readonly NdisStatusRow[]): NdisServiceSummary {
  const summary: NdisServiceSummary = { selected: [], awaitingReview: [], active: [], withdrawn: 0 };
  for (const row of rows) {
    if (!row.key.startsWith("group:")) continue;
    if (row.state === "withdrawn") summary.withdrawn += 1;
    else if (row.state === "active") summary.active.push(row);
    else if (SELECTED_STATES.includes(row.state)) summary.selected.push(row);
    // Pending review, hold, ready, paused, and any future state.
    else summary.awaitingReview.push(row);
  }
  return summary;
}
