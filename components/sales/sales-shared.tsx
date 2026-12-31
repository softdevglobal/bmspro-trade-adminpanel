"use client";

import { useCallback, useEffect, useMemo } from "react";
import { MonthCalendarField } from "@/components/month-calendar-field";
import { useAuth } from "@/lib/auth/auth-context";
import { formatClockTime } from "@/lib/inspection/types";

/** Shared types, labels, styles and fields for the super-admin Sales page. */

export type LeadInput = { businessName: string; contactName: string; email: string; phone: string; tradeType: string; location: string; timezone: string; source: string; notes: string; nextAction: string; nextActionAt: string };
export type Lead = LeadInput & { id: string; version: number; createdAt: string; updatedAt: string; stage: string; nextActionTimezone?: string; nextActionTaskId?: string; pendingCallPlanId?: string | null };
export type LeadEvidenceStatus = "CONFIRMED" | "INFERRED" | "UNKNOWN" | "DISPUTED";
export type LeadEvidence = {
  need_id: string;
  status: LeadEvidenceStatus;
  source: "call" | "staff" | "company_record" | "public_business_info" | "other";
  conversation_id: string | null;
  timestamp: string;
  confirmed_by: "prospect" | "staff" | null;
  pain: string;
  approved_demo_id: string | null;
};
export type LeadBrief = { leadId: string; version: number; leadEvidence: LeadEvidence | null };
export type CallType = "intro" | "qualification" | "demo_booking" | "demo_followup" | "trial_checkin" | "payment_nudge" | "callback" | "winback";
export type ConversationStyle = "direct" | "consultative";
export type CallPlan = {
  id: string; state: "PENDING_REVIEW" | "APPROVED" | "DIAL_REQUESTED" | "ANSWERED" | "NO_ANSWER" | "FAILED" | "UNKNOWN" | "CANCELLED";
  dueAt: string; timezone: string; reason: string; eligibility: "UNVERIFIED" | "TEST_APPROVED"; dialled: boolean; resultCode?: string | null;
  /** How the call went, saved by the Sales Agent during the call or by staff afterwards. Null when not saved; missing from older Command Center versions. */
  callResult?: { outcome: string; summary: string; at: string } | null;
  /** Sent by Command Center once call types are deployed; older servers omit them. */
  callType?: CallType; conversationStyle?: ConversationStyle; objective?: string; talkingPoints?: string[]; mustAvoid?: string[]; contextNote?: string;
};

/**
 * What each call type is for and which lead stages it fits. Mirrors command-center-backend src/modules/sales/call-types.ts,
 * which is the authority: it refuses a type that does not fit the stage. This copy only decides what the form offers.
 */
export const CALL_TYPE_OPTIONS: { value: CallType; label: string; help: string; stages: string[]; style: ConversationStyle; retired?: boolean }[] = [
  { value: "intro", label: "First call", help: "Reach the right person and see if they are open to a short chat.", stages: ["screen"], style: "direct" },
  // Retired: the Tinara sales pack forbids a discovery questionnaire. Old plans still show this label; new plans cannot pick it.
  { value: "qualification", label: "Qualification (retired)", help: "No longer used for new calls.", stages: ["screen", "qualify"], style: "consultative", retired: true },
  { value: "demo_booking", label: "Book a demo", help: "Agree a date and time for a demo.", stages: ["qualify", "demo"], style: "direct" },
  { value: "demo_followup", label: "After a demo", help: "Answer questions after the demo and agree a next step.", stages: ["demo", "trial"], style: "consultative" },
  { value: "trial_checkin", label: "Trial check-in", help: "Find out how the trial is going and what is in the way.", stages: ["trial"], style: "consultative" },
  { value: "payment_nudge", label: "Trial ending", help: "Find out what is stopping them continuing after the trial.", stages: ["trial"], style: "direct" },
  { value: "callback", label: "Promised call back", help: "Do what was promised on an earlier call.", stages: ["screen", "qualify", "demo", "trial", "paid", "active", "lost"], style: "direct" },
  { value: "winback", label: "Check back in", help: "One respectful check on a lost lead. A no is accepted straight away.", stages: ["lost"], style: "direct" },
];
export const STYLE_OPTIONS: { value: ConversationStyle; label: string; help: string }[] = [
  { value: "direct", label: "Direct", help: "Short turns, purpose stated early, quick next step." },
  { value: "consultative", label: "Consultative", help: "Open questions first, then links one benefit to what they said." },
];
export const callTypeLabel = (value?: string) => CALL_TYPE_OPTIONS.find(option => option.value === value)?.label;
export const styleLabel = (value?: string) => STYLE_OPTIONS.find(option => option.value === value)?.label;
/** The call type the server picks when none is sent, so the form can start on the same choice. */
export const defaultCallTypeFor = (stage: string): CallType =>
  ({ screen: "intro", qualify: "demo_booking", demo: "demo_followup", trial: "trial_checkin", lost: "winback" } as Record<string, CallType>)[stage] ?? "callback";
/** One entry per line, blanks dropped, at most five of 160 characters, matching the server's limits. */
export const linesToList = (text: string) => text.split("\n").map(line => line.trim().slice(0, 160)).filter(Boolean).slice(0, 5);
export type Timeline = {
  stageChanges: { at: string; from: string; to: string; by: string; reason: string }[];
  /** by: "ai" (the Sales Agent) or "human" (saved by staff); missing from older Command Center versions. */
  callOutcomes: { at: string; outcome: string; summary: string; by?: string }[];
  tasks: { id: string; type: string; dueAt: string; status: string; notes: string; createdBy: string }[];
  activity: { at: string; action: string; by: string }[];
};
export type AgentSettings = {
  paused: boolean; updatedAt: string | null; outboundEnabled: boolean; workerEnabled: boolean; bridgeConfigured: boolean;
  /** Calls to phone numbers are switched on in Command Center, so a call can be approved. Missing from older Command Center versions. */
  anyNumber?: boolean;
  /** What is holding calls right now. Missing from older Command Center versions. */
  /** What Tinara can do after a yes: book into this calendar ("none" when none), and send the demo link. Missing from older Command Center versions. */
  calendarProvider?: string; demoLinksEnabled?: boolean;
  releaseHold?: boolean; callingWindow?: "pilot" | "standard" | "anytime"; campaignConfigured?: boolean; recordingMode?: "off" | "on"; holidayYearsConfirmed?: number[];
  /** A number needs a Do Not Call Register check on record before it is called. Missing from older Command Center versions. */
  dncrRequired?: boolean;
};
/** Command Center's answer to "what would hold a call to this lead right now?" */
export type CallReadiness = {
  ready: boolean; hold: { code: string; message: string } | null; dncrRequired: boolean;
  dncr: { result: string; checkedAt: string; reference: string } | null;
};
/** Plain wording for the codes Command Center gives when it holds a call. Unknown codes fall back to its own message. */
export const GATE_HOLD_LABELS: Record<string, string> = {
  SUPPRESSED: "this contact asked not to be contacted.",
  CALL_REFUSED: "this contact refused calls.",
  NUMBER_NOT_DIALLABLE: "only Australian mobile and landline numbers can be called.",
  RELEASE_HOLD: "calls are on hold until the release decision.",
  CALLS_NOT_OPEN: "calls to phone numbers are not switched on in Command Center.",
  OUTSIDE_CALLING_WINDOW: "it is outside the calling window for the contact's time zone.",
  HOLIDAY: "today is a public holiday where the contact is.",
  HOLIDAY_CALENDAR_STALE: "this year's public holiday dates have not been confirmed.",
  STATE_UNKNOWN: "the contact's time zone does not say which state they are in, so holidays cannot be checked.",
  TIMEZONE_INVALID: "the contact's time zone is not valid.",
  ATTEMPT_CAP_REACHED: "this contact has already been called the most times allowed this week.",
  DAILY_CAP_REACHED: "this contact has already been called today.",
  DNCR_EVIDENCE_MISSING: "there is no Do Not Call Register check on record. Save one below.",
  DNCR_EVIDENCE_STALE: "the Do Not Call Register check is too old. Save a new one below.",
  DNCR_REGISTERED: "this number is on the Do Not Call Register.",
};
export type DueTask = { id: string; leadId: string; businessName: string; type: string; dueAt: string; status: string; notes: string; createdBy: string; automaticCallback?: boolean };
/** Older Command Center versions saved an explicit customer callback as an AI follow-up. */
export const isAutomaticCallbackTask = (task: Pick<DueTask, "automaticCallback" | "createdBy" | "type" | "notes">) =>
  task.automaticCallback === true || (task.createdBy === "ai" && task.type === "follow_up" && /\b(?:requested|asked|agreed)\b.{0,80}\bcall\s?back\b|\b(?:requested|asked|agreed)\b.{0,80}\bcallback\b/i.test(task.notes));
export type LinkedBusiness = { id: string; businessName: string; status: string; billingStatus: string; linkSource: "signup_link" | "manual" | "unknown"; linkedAt: string | null; events: Partial<Record<"trial" | "paid" | "active", "sent" | "queued">> };
export type LinkState = { business: LinkedBusiness | null; eventsEnabled: boolean };
export type BusinessChoice = { id: string; businessName: string; status: string; linked: boolean };

export const EVENT_LABELS = { trial: "Trial", paid: "Paid", active: "Active" } as const;
/** Stages a person can set. Paid and active come only from signed Trade account events. */
export const STAFF_STAGES = ["screen", "qualify", "demo", "trial", "lost"] as const;
export const ALL_STAGES = ["screen", "qualify", "demo", "trial", "paid", "active", "lost"] as const;
export const STAGE_LABELS: Record<string, string> = { screen: "Screen", qualify: "Qualify", demo: "Demo", trial: "Trial", paid: "Paid", active: "Active", lost: "Lost" };
export const BY_LABELS: Record<string, string> = { human: "staff", ai: "Sales Agent", product_event: "Trade account", system: "system" };
export const ACTIVITY_LABELS: Record<string, string> = {
  "lead.created": "Lead added", "lead.updated": "Lead edited", "lead.deleted": "Lead deleted",
  "call_plan.created": "Call plan saved for review", "call_plan.approved": "Call approved", "call_plan.cancelled": "Call plan cancelled",
  "call_plan.deleted": "Call plan deleted", "call_plan.dialled": "Call dialled", "call_plan.stopped": "Call stopped by a safety check",
  "call_plan.outcome_set": "Unknown call result set by a super admin",
  "qualification.saved": "Answers saved on a call", "lead.brief.updated": "Lead need updated", "call.outcome": "Call outcome saved", "follow_up.scheduled": "Follow-up booked on a call",
  "contact.suppressed": "Asked not to be called again", "task.reminder": "Follow-up became due", "task.done": "Follow-up marked done",
  "task.reminder_email": "Follow-up reminder emailed to the Sales team",
  "product_event": "Trade account update", "product_event.superseded": "Earlier unmatched account update settled",
};
export const OUTCOME_LABELS: Record<string, string> = {
  interested: "Interested", not_interested: "Not interested", call_back_later: "Call back later", wrong_person: "Other · Wrong person",
  no_decision: "Undecided", voicemail: "Other · Voicemail", other: "Other",
  demo_booked: "Interested · Demo booked", needs_human: "Other · Needs a human", gatekeeper: "Other · Reached someone else", already_customer: "Other · Already a customer",
};
export const RESPONSE_OPTIONS = [
  { value: "interested", label: "Interested", description: "Wants a demo, trial, or more information." },
  { value: "not_interested", label: "Not interested", description: "Explicitly declines Trade." },
  { value: "call_back_later", label: "Call back later", description: "Agrees to another call time. Save the agreed follow-up separately." },
  { value: "no_decision", label: "Undecided", description: "Needs time or has not given a clear answer." },
  { value: "other", label: "Other", description: "Voicemail, wrong person, or needs a human. Explain in the response summary." },
] as const;
export function responseDescription(outcome: string) {
  const group = outcome === "demo_booked" ? "interested" : ["wrong_person", "voicemail", "needs_human", "gatekeeper", "already_customer"].includes(outcome) ? "other" : outcome;
  return RESPONSE_OPTIONS.find(option => option.value === group)?.description;
}
export function responseAppearance(outcome?: string) {
  if (outcome === "interested" || outcome === "demo_booked") return { badge:"border-emerald-300 bg-emerald-100 text-emerald-900", panel:"border-emerald-200 bg-emerald-50", icon:"thumb_up" };
  if (outcome === "not_interested") return { badge:"border-rose-300 bg-rose-100 text-rose-900", panel:"border-rose-200 bg-rose-50", icon:"thumb_down" };
  if (outcome === "call_back_later") return { badge:"border-sky-300 bg-sky-100 text-sky-900", panel:"border-sky-200 bg-sky-50", icon:"schedule" };
  if (outcome === "no_decision") return { badge:"border-amber-300 bg-amber-100 text-amber-900", panel:"border-amber-200 bg-amber-50", icon:"help" };
  return { badge:"border-slate-300 bg-slate-100 text-slate-800", panel:"border-slate-200 bg-slate-50", icon:"chat_bubble" };
}
export function OutcomePill({outcome}:{outcome?:string}) {
  const appearance = responseAppearance(outcome);
  return <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 font-body text-[12px] font-bold ${appearance.badge}`}><Icon name={appearance.icon} className="text-[16px]" />{outcome ? OUTCOME_LABELS[outcome] ?? outcome : "No response recorded"}</span>;
}
export const PLAN_STATE_LABELS: Record<CallPlan["state"], string> = {
  PENDING_REVIEW: "Not scheduled", APPROVED: "Scheduled", DIAL_REQUESTED: "Dialling", ANSWERED: "Answered",
  NO_ANSWER: "No answer", FAILED: "Failed", UNKNOWN: "Result unknown", CANCELLED: "Cancelled",
};

const STAGE_PILL: Record<string, string> = {
  screen: "border-outline-variant/60 bg-surface-container-low text-on-surface-variant",
  qualify: "border-primary/25 bg-primary/10 text-primary",
  demo: "border-sky-200 bg-sky-50 text-sky-800",
  trial: "border-amber-200 bg-amber-50 text-amber-800",
  paid: "border-emerald-200 bg-emerald-50 text-emerald-800",
  active: "border-emerald-300 bg-emerald-100 text-emerald-900",
  lost: "border-rose-200 bg-rose-50 text-rose-700",
};
const PLAN_PILL: Record<CallPlan["state"], string> = {
  PENDING_REVIEW: "border-amber-200 bg-amber-50 text-amber-800", APPROVED: "border-primary/25 bg-primary/10 text-primary",
  DIAL_REQUESTED: "border-sky-200 bg-sky-50 text-sky-800", ANSWERED: "border-emerald-200 bg-emerald-50 text-emerald-800",
  NO_ANSWER: "border-outline-variant/60 bg-surface-container-low text-on-surface-variant", FAILED: "border-rose-200 bg-rose-50 text-rose-700",
  UNKNOWN: "border-outline-variant/60 bg-surface-container-low text-on-surface-variant", CANCELLED: "border-outline-variant/60 bg-surface-container-low text-on-surface-variant",
};

const PILL = "inline-flex items-center rounded-full border px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider";
export function StagePill({ stage }: { stage: string }) {
  return <span className={`${PILL} ${STAGE_PILL[stage] ?? STAGE_PILL.screen}`}>{STAGE_LABELS[stage] ?? "New"}</span>;
}
export function PlanStatePill({ state }: { state: CallPlan["state"] }) {
  return <span className={`${PILL} ${PLAN_PILL[state]}`}>{PLAN_STATE_LABELS[state] ?? state.replaceAll("_", " ")}</span>;
}

export const labelClass = "font-body text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant";
export const inputClass = "mt-1 w-full rounded-xl border border-outline-variant/60 bg-surface-container-lowest px-3 py-2.5 font-body text-[14px] text-on-surface placeholder:text-on-surface-variant/55 focus:border-primary/40 focus:outline-none focus:ring-2 focus:ring-primary/10 disabled:opacity-60";
/** A drop-down with Trade's own arrow, set in from the edge like the time pickers. Use with `selectArrowStyle`. */
export const selectClass = "mt-1 w-full min-w-0 appearance-none rounded-xl border border-outline-variant/60 bg-surface-container-lowest bg-[length:1.25rem] bg-[right_0.95rem_center] bg-no-repeat py-2.5 pl-3 pr-10 font-body text-[14px] text-on-surface focus:border-primary/40 focus:outline-none focus:ring-2 focus:ring-primary/10 disabled:opacity-60";
const SELECT_ARROW = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23191b23' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E\")";
export const selectArrowStyle = { backgroundImage: SELECT_ARROW };
export const primaryButtonClass = "inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-2.5 font-body text-[13px] font-semibold text-on-primary shadow-sm transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
export const secondaryButtonClass = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-outline-variant/60 bg-surface-container-lowest px-3 py-2.5 font-body text-[13px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
export const dangerButtonClass = "inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2.5 font-body text-[13px] font-semibold text-error transition-colors hover:bg-error/10 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
export const cardClass = "rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4 shadow-sm sm:p-5";

let scrollLocks = 0;
/**
 * Stops the page behind a pop-up or side panel from scrolling while it is open. It locks the root element, not the
 * body, so Trade's other dialogs (which set and clear the body's overflow) cannot undo it; nested locks are counted.
 */
export function usePageScrollLock() {
  useEffect(() => {
    if (scrollLocks++ === 0) document.documentElement.style.overflow = "hidden";
    return () => { if (--scrollLocks === 0) document.documentElement.style.overflow = ""; };
  }, []);
}

export function Icon({ name, className = "text-[18px]" }: { name: string; className?: string }) {
  return <span className={`material-symbols-outlined leading-none ${className}`} aria-hidden="true">{name}</span>;
}

export function formatDateTime(value: string, timeZone?: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-AU", { timeZone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}

/** Today's date (YYYY-MM-DD) and the time now (minutes after midnight) in a time zone, or on this device. */
export function nowIn(timeZone?: string): { date: string; minutes: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

const pad = (value: number) => String(value).padStart(2, "0");
const clock = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
const minutesOf = (value: string) => { const [hour, minute] = value.split(":").map(Number); return hour * 60 + minute; };

export type TimeOption = { value: string; label: string };
export function timeOptions(fromMinutes: number, toMinutesExclusive: number, step = 15): TimeOption[] {
  const options: TimeOption[] = [];
  for (let minutes = fromMinutes; minutes < toMinutesExclusive; minutes += step) {
    const value = clock(minutes);
    options.push({ value, label: formatClockTime(value) ?? value });
  }
  return options;
}

/** Full-day Sales call times, with one-minute precision. */
export function callingTimeOptions(dateIso: string, timeZone: string, _window: "pilot" | "standard" = "pilot"): { options: TimeOption[]; note: string | null } {
  if (!dateIso) return { options: [], note: null };
  const all = timeOptions(0, 24 * 60, 1);
  const now = nowIn(timeZone);
  const options = dateIso < now.date ? [] : dateIso === now.date ? all.filter(option => minutesOf(option.value) > now.minutes) : all;
  return { options, note: options.length === 0 ? "Choose a future date and time." : null };
}
export function TimeSelect({ value, onChange, options, disabled, ariaLabel, placeholder = "Select time" }: { value: string; onChange: (value: string) => void; options: TimeOption[]; disabled?: boolean; ariaLabel: string; placeholder?: string }) {
  const withCurrent = value && !options.some(option => option.value === value) ? [{ value, label: formatClockTime(value) ?? value }, ...options] : options;
  return <select value={value} disabled={disabled} aria-label={ariaLabel} onChange={event => onChange(event.target.value)} className={selectClass.replace("mt-1 ", "mt-0.5 ")} style={selectArrowStyle}>
    <option value="" disabled>{placeholder}</option>
    {withCurrent.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
  </select>;
}

/** Date (calendar pop-up, as elsewhere in Trade) and time (drop-down) fields side by side. */
export function DateTimeFields({ label, hint, date, time, onDateChange, onTimeChange, minDate, allowPast, timeOptions: options, timeNote, disabled }: {
  label: string; hint?: string; date: string; time: string; onDateChange: (value: string) => void; onTimeChange: (value: string) => void;
  minDate: string; allowPast?: boolean; timeOptions: TimeOption[]; timeNote?: string | null; disabled?: boolean;
}) {
  return <div>
    <span className={labelClass}>{label}</span>
    <div className="mt-1 grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)]">
      <MonthCalendarField selectedIso={date} minDate={minDate} allowPast={allowPast} onSelect={onDateChange} size="comfortable" disabled={disabled} />
      <TimeSelect value={time} onChange={onTimeChange} options={options} disabled={disabled || !date || options.length === 0} ariaLabel={`${label} time`} placeholder={date ? "Select time" : "Pick a date first"} />
    </div>
    {timeNote ? <p className="mt-1.5 font-body text-[12px] text-amber-800">{timeNote}</p> : hint ? <p className="mt-1.5 font-body text-[12px] text-on-surface-variant">{hint}</p> : null}
  </div>;
}

/** Authorised requests to the super-admin Sales routes. Each throws the route's error message. */
export function useSalesApi() {
  const { user } = useAuth();
  const call = useCallback(async (url: string, options?: RequestInit) => {
    if (!user) throw new Error("Sign in again to access sales.");
    const response = await fetch(url, { ...options, cache: "no-store", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || "Sales request failed.");
    return body;
  }, [user]);
  const leads = useCallback((path: string, options?: RequestInit) => call(`/api/sales/leads${path}`, options), [call]);
  const callPlans = useCallback((leadId: string, path = "", options?: RequestInit) => call(`/api/sales/call-plans/${leadId}${path}`, options), [call]);
  const agent = useCallback((path: string, options?: RequestInit) => call(`/api/sales/agent/${path}`, options), [call]);
  const links = useCallback((path: string, options?: RequestInit) => call(`/api/sales/links${path}`, options), [call]);
  const pilot = useCallback((path: string, options?: RequestInit) => call(`/api/sales/pilot/${path}`, options), [call]);
  const demoSlots = useCallback((path = "", options?: RequestInit) => call(`/api/sales/demo-slots${path}`, options), [call]);
  const offers = useCallback((path = "", options?: RequestInit) => call(`/api/sales/offers${path ? `/${path}` : ""}`, options), [call]);
  const holidays = useCallback((path = "", options?: RequestInit) => call(`/api/sales/holidays${path}`, options), [call]);
  const coaching = useCallback((path = "", options?: RequestInit) => call(`/api/sales/coaching${path ? `/${path}` : ""}`, options), [call]);
  return useMemo(() => ({ leads, callPlans, agent, links, demoSlots, pilot, offers, holidays, coaching }), [leads, callPlans, agent, links, demoSlots, pilot, offers, holidays, coaching]);
}
export type SalesApi = ReturnType<typeof useSalesApi>;

/** One page of a list held in the browser. A page past the end falls back to the last page. */
export function pageSlice<T>(rows: T[], page: number, size: number): T[] {
  const last = Math.max(1, Math.ceil(rows.length / size));
  const start = (Math.min(Math.max(page, 1), last) - 1) * size;
  return rows.slice(start, start + size);
}

export function Pager({ page, total, size, onPage }: { page: number; total: number; size: number; onPage: (page: number) => void }) {
  if (total <= size) return null;
  const last = Math.ceil(total / size), current = Math.min(Math.max(page, 1), last);
  return <nav aria-label="Pagination" className="mt-3 flex flex-wrap items-center justify-between gap-2 font-body text-[12px] text-on-surface-variant">
    <span>Showing {(current - 1) * size + 1}–{Math.min(current * size, total)} of {total}</span>
    <div className="flex items-center gap-2">
      <button type="button" className={secondaryButtonClass} disabled={current <= 1} onClick={() => onPage(current - 1)}>Previous</button>
      <span>Page {current} of {last}</span>
      <button type="button" className={secondaryButtonClass} disabled={current >= last} onClick={() => onPage(current + 1)}>Next</button>
    </div>
  </nav>;
}
