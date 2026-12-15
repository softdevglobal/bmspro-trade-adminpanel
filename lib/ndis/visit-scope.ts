import { getNdisGroup } from "@/lib/ndis/catalogue";
import type { NdisStatusRow } from "@/lib/ndis/status";

/**
 * Per-visit NDIS scope (R04 §09). A visit is Standard Trade unless an
 * authorised scheduler explicitly picks an active NDIS group for that one
 * visit. Nothing here is inferred from the customer, the service, the series
 * or the business type. Pure: safe on client and server.
 */

export const NDIS_VISIT_SCOPE_FIELD = "ndisScope";

export type NdisVisitServiceScope = "standard" | "ndis";

/**
 * scoped: an authorised scheduler chose this group and it was active.
 * pending_review: chosen once, but a later check failed (group no longer
 * active). Not entitled to transfer until a scheduler confirms it again.
 */
export type NdisVisitScopeStatus = "standard" | "scoped" | "pending_review";

/** What triggered the latest check of the scope. */
export type NdisVisitScopeCheck = "scheduler" | "assignment" | "reschedule";

export type NdisVisitScopeActor = {
  uid: string;
  name: string | null;
  role: "owner" | "admin";
};

export type NdisVisitScope = {
  serviceScope: NdisVisitServiceScope;
  groupCode: string | null;
  /** Goes up by one every time the scope or its status changes. */
  scopeVersion: number;
  status: NdisVisitScopeStatus;
  /** Why the scope needs review. Null when it does not. */
  reason: string | null;
  /** The scheduler responsible for the current scope. */
  setBy: NdisVisitScopeActor | null;
  setAt: number | null;
  checkedAt: number | null;
  checkedOn: NdisVisitScopeCheck | null;
};

export type NdisScopeOption = { code: string; label: string };

/** Visit statuses where the scope can still change. Later it is frozen. */
const EDITABLE_VISIT_STATUSES = ["awaiting", "scheduled"] as const;

export function isNdisVisit(scope: NdisVisitScope | null | undefined): boolean {
  return scope?.serviceScope === "ndis" && Boolean(scope.groupCode);
}

export function ndisScopeLabel(scope: NdisVisitScope | null | undefined): string {
  if (!scope || !isNdisVisit(scope)) return "Standard Trade";
  const group = getNdisGroup(scope.groupCode ?? "");
  return group ? `NDIS · ${group.code} ${group.label}` : `NDIS · ${scope.groupCode}`;
}

function millis(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value && typeof value === "object" && "toMillis" in value) {
    const fn = (value as { toMillis?: () => number }).toMillis;
    if (typeof fn === "function") return fn.call(value);
  }
  return null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Reads a stored scope. Anything missing, unknown or malformed reads as
 * Standard Trade, never as NDIS work.
 */
export function parseNdisVisitScope(raw: unknown): NdisVisitScope | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;
  const version =
    typeof data.scopeVersion === "number" && Number.isInteger(data.scopeVersion) && data.scopeVersion > 0
      ? data.scopeVersion
      : 0;
  const by = data.setBy && typeof data.setBy === "object" ? (data.setBy as Record<string, unknown>) : null;
  const setBy: NdisVisitScopeActor | null =
    by && text(by.uid) && (by.role === "owner" || by.role === "admin")
      ? { uid: text(by.uid)!, name: text(by.name), role: by.role }
      : null;
  const checkedOn: NdisVisitScopeCheck | null =
    data.checkedOn === "scheduler" || data.checkedOn === "assignment" || data.checkedOn === "reschedule"
      ? data.checkedOn
      : null;
  const common = {
    scopeVersion: version,
    setBy,
    setAt: millis(data.setAt),
    checkedAt: millis(data.checkedAt),
    checkedOn,
  };
  const code = text(data.groupCode);
  if (data.serviceScope !== "ndis" || !code || !getNdisGroup(code) || !setBy) {
    return { ...common, serviceScope: "standard", groupCode: null, status: "standard", reason: null };
  }
  const status: NdisVisitScopeStatus = data.status === "scoped" ? "scoped" : "pending_review";
  return {
    ...common,
    serviceScope: "ndis",
    groupCode: code,
    status,
    reason: status === "pending_review" ? text(data.reason) ?? "Check this visit's NDIS scope." : null,
  };
}

/** Groups a scheduler may pick for a visit: only those Active for the workspace. */
export function ndisScopeOptions(rows: readonly NdisStatusRow[]): NdisScopeOption[] {
  const options: NdisScopeOption[] = [];
  for (const row of rows) {
    if (!row.key.startsWith("group:") || row.state !== "active" || !row.code) continue;
    const group = getNdisGroup(row.code);
    if (group) options.push({ code: group.code, label: group.label });
  }
  return options;
}

/** Why a group can't be picked, taken from its status row. */
function unavailableReason(code: string, rows: readonly NdisStatusRow[]): string {
  const group = getNdisGroup(code);
  const name = group ? `${group.code} ${group.label}` : code;
  const row = rows.find((entry) => entry.key === `group:${code}`);
  if (!row) return `${name} is not one of your NDIS services. Add it in NDIS setup first.`;
  return `${name} is not active for your workspace yet (${row.stateLabel}). ${row.reason}`;
}

export function canScheduleNdisScope(role: string | null | undefined): role is "owner" | "admin" {
  return role === "owner" || role === "admin";
}

export function isNdisScopeEditable(visitStatus: string): boolean {
  return (EDITABLE_VISIT_STATUSES as readonly string[]).includes(visitStatus);
}

export type NdisScopeChange =
  | { ok: true; changed: boolean; scope: NdisVisitScope }
  | { ok: false; status: number; error: string };

/**
 * Decides a scheduler's request to set one visit to Standard Trade
 * (groupCode null) or to an NDIS group. Returning to Standard Trade is always
 * allowed while the visit is editable; choosing a group needs it Active.
 */
export function decideNdisScopeChange(input: {
  actor: { uid: string; name: string | null; role: string | null };
  visitStatus: string;
  current: NdisVisitScope | null;
  groupCode: string | null;
  rows: readonly NdisStatusRow[];
  now: number;
  /** Evidence has been submitted for this visit (its scope is frozen). */
  evidenceLocked?: boolean;
}): NdisScopeChange {
  const { actor, visitStatus, current, groupCode, rows, now } = input;
  if (!canScheduleNdisScope(actor.role)) {
    return { ok: false, status: 403, error: "Only the business owner or an admin who schedules work can change a visit's NDIS scope." };
  }
  if (!isNdisScopeEditable(visitStatus)) {
    return {
      ok: false,
      status: 409,
      error: "This visit has started or finished, so its scope is frozen. A change needs a reviewed amendment.",
    };
  }
  const version = current?.scopeVersion ?? 0;
  const setBy: NdisVisitScopeActor = { uid: actor.uid, name: actor.name, role: actor.role };
  if (input.evidenceLocked && (groupCode === null || groupCode !== current?.groupCode)) {
    return {
      ok: false,
      status: 409,
      error: "Evidence has been submitted for this visit, so its scope is frozen. You can only confirm the same service again.",
    };
  }

  if (groupCode === null) {
    if (!isNdisVisit(current)) {
      return { ok: true, changed: false, scope: current ?? standardScope(version) };
    }
    return {
      ok: true,
      changed: true,
      scope: {
        serviceScope: "standard",
        groupCode: null,
        scopeVersion: version + 1,
        status: "standard",
        reason: null,
        setBy,
        setAt: now,
        checkedAt: now,
        checkedOn: "scheduler",
      },
    };
  }

  if (!ndisScopeOptions(rows).some((option) => option.code === groupCode)) {
    return { ok: false, status: 409, error: unavailableReason(groupCode, rows) };
  }
  if (current && isNdisVisit(current) && current.groupCode === groupCode && current.status === "scoped") {
    return { ok: true, changed: false, scope: current };
  }
  return {
    ok: true,
    changed: true,
    scope: {
      serviceScope: "ndis",
      groupCode,
      scopeVersion: version + 1,
      status: "scoped",
      reason: null,
      setBy,
      setAt: now,
      checkedAt: now,
      checkedOn: "scheduler",
    },
  };
}

function standardScope(version: number): NdisVisitScope {
  return {
    serviceScope: "standard",
    groupCode: null,
    scopeVersion: version,
    status: "standard",
    reason: null,
    setBy: null,
    setAt: null,
    checkedAt: null,
    checkedOn: null,
  };
}

/**
 * Re-checks a scoped visit after it is reassigned or rescheduled. A visit
 * whose group is no longer Active moves to pending review; it never silently
 * stays NDIS work or silently turns into Standard Trade. A passing check only
 * records when it ran; a visit already pending review stays there until a
 * scheduler confirms it again.
 */
export function recheckNdisVisitScope(
  current: NdisVisitScope,
  rows: readonly NdisStatusRow[],
  trigger: Exclude<NdisVisitScopeCheck, "scheduler">,
  now: number,
): { changed: boolean; scope: NdisVisitScope } {
  if (!isNdisVisit(current)) return { changed: false, scope: current };
  const active = ndisScopeOptions(rows).some((option) => option.code === current.groupCode);
  if (active || current.status === "pending_review") {
    return { changed: false, scope: { ...current, checkedAt: now, checkedOn: trigger } };
  }
  const event = trigger === "assignment" ? "reassigned" : "rescheduled";
  return {
    changed: true,
    scope: {
      ...current,
      status: "pending_review",
      scopeVersion: current.scopeVersion + 1,
      reason: `Checked again when the visit was ${event}. ${unavailableReason(current.groupCode!, rows)} Confirm the scope again or return it to Standard Trade.`,
      checkedAt: now,
      checkedOn: trigger,
    },
  };
}
