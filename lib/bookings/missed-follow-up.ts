/**
 * Missed-visit follow-up: who follows up, by when, and whether it is done.
 * Pure rules shared by the server, the jobs board and tests. The server is
 * always the authority; the browser and the app only show what it saved.
 *
 * Stored on the job as `missedFollowUpPlan`. The free-text follow-up note
 * stays in the older `missedFollowUp` field so earlier records keep reading.
 */

export const MISSED_REASON_MIN = 3;
export const MISSED_REASON_MAX = 500;
export const FOLLOW_UP_NOTE_MAX = 500;
export const FOLLOW_UP_OUTCOME_MAX = 500;
/** A follow-up can be due at most this many days ahead. */
export const FOLLOW_UP_MAX_DAYS = 365;

/** Only people who already see every job can own a follow-up. */
export type MissedFollowUpOwnerRole = "owner" | "admin";

export type MissedFollowUpOwner = {
  uid: string;
  name: string;
  role: MissedFollowUpOwnerRole;
};

export type MissedFollowUpActor = {
  uid: string;
  name: string | null;
};

export type MissedFollowUpPlan = {
  owner: MissedFollowUpOwner;
  /** Business-local calendar date, YYYY-MM-DD. */
  due: string;
  setAt: number | null;
  setBy: MissedFollowUpActor | null;
  doneAt: number | null;
  doneBy: MissedFollowUpActor | null;
  outcome: string | null;
};

export type MissedFollowUpState = "none" | "open" | "due_today" | "overdue" | "done";

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isRealIsoDate(value: string): boolean {
  const match = ISO_DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number) as [number, number, number];
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() + 1 === month &&
    parsed.getUTCDate() === day
  );
}

export function addDaysIso(iso: string, days: number): string {
  const [year, month, day] = iso.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

/** Why a due date can't be used, or null when it can. */
export function followUpDueProblem(due: string, today: string): string | null {
  const value = due.trim();
  if (!value) return "Choose a follow-up due date.";
  if (!isRealIsoDate(value)) return "Choose a real calendar date for the follow-up.";
  if (value < today) return "The follow-up can't be due before today.";
  if (value > addDaysIso(today, FOLLOW_UP_MAX_DAYS)) {
    return "Choose a follow-up due date within a year.";
  }
  return null;
}

/** Why a missed-visit reason can't be used, or null when it can. */
export function missedReasonProblem(reason: string): string | null {
  const value = reason.trim();
  if (value.length < MISSED_REASON_MIN) return "Enter a missed-visit reason.";
  if (value.length > MISSED_REASON_MAX) {
    return `Keep the reason under ${MISSED_REASON_MAX} characters.`;
  }
  return null;
}

export function followUpNoteProblem(note: string): string | null {
  return note.trim().length > FOLLOW_UP_NOTE_MAX
    ? `Keep the follow-up note under ${FOLLOW_UP_NOTE_MAX} characters.`
    : null;
}

export function followUpOutcomeProblem(outcome: string): string | null {
  return outcome.trim().length > FOLLOW_UP_OUTCOME_MAX
    ? `Keep the outcome under ${FOLLOW_UP_OUTCOME_MAX} characters.`
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function millis(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === "object" && "toMillis" in value) {
    const toMillis = (value as { toMillis?: () => number }).toMillis;
    if (typeof toMillis === "function") return toMillis.call(value);
  }
  return null;
}

function actor(raw: unknown): MissedFollowUpActor | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const uid = text(data.uid);
  return uid ? { uid, name: text(data.name) } : null;
}

/** Reads the stored plan. Anything malformed reads as no plan at all. */
export function parseMissedFollowUpPlan(raw: unknown): MissedFollowUpPlan | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;
  const owner = data.owner && typeof data.owner === "object"
    ? (data.owner as Record<string, unknown>)
    : null;
  const uid = text(owner?.uid);
  const role = owner?.role === "owner" || owner?.role === "admin" ? owner.role : null;
  const due = text(data.due);
  if (!uid || !role || !due || !isRealIsoDate(due)) return null;
  const doneAt = millis(data.doneAt);
  return {
    owner: { uid, role, name: text(owner?.name) ?? (role === "owner" ? "Business owner" : "Admin") },
    due,
    setAt: millis(data.setAt),
    setBy: actor(data.setBy),
    doneAt,
    doneBy: doneAt === null ? null : actor(data.doneBy),
    outcome: doneAt === null ? null : text(data.outcome),
  };
}

export function missedFollowUpState(
  plan: MissedFollowUpPlan | null,
  today: string,
): MissedFollowUpState {
  if (!plan) return "none";
  if (plan.doneAt !== null) return "done";
  if (plan.due < today) return "overdue";
  if (plan.due === today) return "due_today";
  return "open";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "18 Dec", or "18 Dec 2027" when the year differs from today's. */
export function formatFollowUpDate(iso: string, today: string): string {
  if (!isRealIsoDate(iso)) return iso;
  const [year, month, day] = iso.split("-").map(Number) as [number, number, number];
  const label = `${day} ${MONTHS[month - 1]}`;
  return iso.slice(0, 4) === today.slice(0, 4) ? label : `${label} ${year}`;
}

/** Short status for lists and cards, e.g. "Overdue · due 12 Dec". */
export function missedFollowUpLabel(plan: MissedFollowUpPlan | null, today: string): string {
  const state = missedFollowUpState(plan, today);
  if (!plan || state === "none") return "Follow-up not set";
  if (state === "done") return "Follow-up done";
  const due = formatFollowUpDate(plan.due, today);
  if (state === "overdue") return `Overdue · due ${due}`;
  if (state === "due_today") return "Follow-up due today";
  return `Follow-up due ${due}`;
}

/**
 * A person's name for the follow-up, from their user profile. Never falls
 * back to an email address: the plan is shown to the team and sent to
 * CarePlus.
 */
export function followUpPersonName(
  data: Record<string, unknown> | undefined,
  role: MissedFollowUpOwnerRole,
): string {
  return (
    text(data?.fullName) ??
    text(data?.name) ??
    text(data?.displayName) ??
    (role === "owner" ? "Business owner" : "Admin")
  );
}

/**
 * Whether a user can own a follow-up for this business: its owner, or an
 * active admin of it. Staff can't, because they only see their own jobs.
 */
export function followUpOwnerFromUser(
  businessId: string,
  businessOwnerUid: string | null,
  uid: string,
  data: Record<string, unknown> | undefined,
): MissedFollowUpOwner | null {
  if (!uid) return null;
  if (businessOwnerUid && uid === businessOwnerUid) {
    return { uid, role: "owner", name: followUpPersonName(data, "owner") };
  }
  if (!data || data.businessId !== businessId) return null;
  if (data.status === "suspended" || data.disabled === true) return null;
  if (data.role === "admin") return { uid, role: "admin", name: followUpPersonName(data, "admin") };
  return null;
}

/** Owner first, then admins by name. */
export function sortFollowUpOwners(owners: MissedFollowUpOwner[]): MissedFollowUpOwner[] {
  const seen = new Set<string>();
  return owners
    .filter((owner) => (seen.has(owner.uid) ? false : (seen.add(owner.uid), true)))
    .sort((a, b) =>
      a.role === b.role ? a.name.localeCompare(b.name) : a.role === "owner" ? -1 : 1,
    );
}

/** The fields CarePlus stores on the missed visit. Names only, no emails. */
export function careplusFollowUpFields(
  plan: MissedFollowUpPlan | null,
  note: string | null,
  timeZoneToday: (ms: number) => string,
): {
  missedFollowUpOwner: string;
  missedFollowUpDue: string;
  missedFollowUpNote: string;
  missedFollowUpStatus: "" | "open" | "done";
  missedFollowUpOutcome: string;
  missedFollowUpDoneDate: string;
} {
  return {
    missedFollowUpOwner: plan?.owner.name ?? "",
    missedFollowUpDue: plan?.due ?? "",
    missedFollowUpNote: note?.trim() ?? "",
    missedFollowUpStatus: !plan ? "" : plan.doneAt === null ? "open" : "done",
    missedFollowUpOutcome: plan?.outcome ?? "",
    missedFollowUpDoneDate: plan?.doneAt != null ? timeZoneToday(plan.doneAt) : "",
  };
}
