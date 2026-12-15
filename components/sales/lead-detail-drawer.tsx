"use client";

import { motion } from "framer-motion";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DeleteConfirmModal } from "@/components/delete-confirm-modal";
import { HandoffCard } from "./handoff-card";
import {
  ACTIVITY_LABELS, BY_LABELS, EVENT_LABELS, OUTCOME_LABELS, OutcomePill, RESPONSE_OPTIONS, responseDescription, PLAN_STATE_LABELS, STAGE_LABELS, STAFF_STAGES,
  CALL_TYPE_OPTIONS, STYLE_OPTIONS, callTypeLabel, defaultCallTypeFor, linesToList, styleLabel,
  DateTimeFields, Icon, Pager, PlanStatePill, StagePill, pageSlice, callingTimeOptions, dangerButtonClass, formatDateTime, inputClass, labelClass, nowIn,
  primaryButtonClass, secondaryButtonClass, selectArrowStyle, selectClass, usePageScrollLock,
  type BusinessChoice, type CallPlan, type CallType, type ConversationStyle, type Lead, type LinkState, type SalesApi, type Timeline,
} from "./sales-shared";

const PLAN_PAGE_SIZE = 5;
const panelTransition = { type: "spring" as const, damping: 32, stiffness: 340 };

/** Why a call's result is unknown, from the code Command Center keeps on the plan. */
function unknownReason(code: string | null | undefined): string {
  if (code === "BRIDGE_RESTARTED_DURING_DIAL") return "The voice bridge restarted while this call was being placed.";
  if (code === "BRIDGE_UNREACHABLE") return "Command Center could not reach the voice bridge to confirm this call.";
  if (code?.startsWith("AMI_")) return "The phone system did not report how this call ended.";
  return "The voice bridge did not confirm how this call ended.";
}
const OUTCOME_CHOICES = ["ANSWERED", "NO_ANSWER", "FAILED"] as const;
const sectionClass = "rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4";
const sectionTitleClass = "flex items-center gap-2 font-display text-[15px] font-semibold text-on-surface";

type Confirm = { title: string; description: string; confirmLabel: string; run: () => Promise<void> };

/** The instant a wall-clock date and time in a time zone stands for. */
function zonedInstant(dateIso: string, time: string, timeZone: string): Date | null {
  const [year, month, day] = dateIso.split("-").map(Number), [hour, minute] = time.split(":").map(Number);
  if (![year, month, day, hour, minute].every(Number.isFinite)) return null;
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const wall = (ms: number) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms)).map(part => [part.type, part.value]));
    return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  };
  let instant = guess - (wall(guess) - guess);
  const second = wall(instant) - instant;
  if (second !== wall(guess) - guess) instant = guess - second;
  return new Date(instant);
}

function Row({ icon, children }: { icon: string; children: React.ReactNode }) {
  return <p className="flex min-w-0 items-start gap-2 font-body text-[13px] text-on-surface"><Icon name={icon} className="mt-0.5 shrink-0 text-[16px] text-on-surface-variant" /><span className="min-w-0 break-words">{children}</span></p>;
}

export function LeadDetailDrawer({ lead, api, now, anyNumber = false, callingWindow = "pilot", onClose, onEdit, onDelete, onLeadChanged, onMessage }: {
  lead: Lead; api: SalesApi; now: number;
  /** Command Center lets a super admin approve calls to any Australian number, not only test numbers. */
  anyNumber?: boolean;
  /** The server's calling window. The time picker offers only times that window accepts. */
  callingWindow?: "pilot" | "standard";
  onClose: () => void; onEdit: (lead: Lead) => void; onDelete: (lead: Lead) => void;
  /** Reload the leads list (and pass the updated lead when this panel has it). */
  onLeadChanged: (lead?: Lead) => Promise<void> | void;
  onMessage: (text: string) => void;
}) {
  usePageScrollLock();
  const [callPlans, setCallPlans] = useState<CallPlan[] | null>(null), [planError, setPlanError] = useState(""), [planBusy, setPlanBusy] = useState(false);
  const [planPage, setPlanPage] = useState(1);
  const [planDate, setPlanDate] = useState(""), [planTime, setPlanTime] = useState(""), [planReason, setPlanReason] = useState("");
  // "" means "not chosen": the form then follows the lead's stage (type) and the type (style), like the server does.
  const [planTypeChoice, setPlanTypeChoice] = useState<CallType | "">(""), [planStyleChoice, setPlanStyleChoice] = useState<ConversationStyle | "">("");
  const [planPoints, setPlanPoints] = useState(""), [planAvoid, setPlanAvoid] = useState("");
  const typeChoices = CALL_TYPE_OPTIONS.filter(option => !option.retired && option.stages.includes(lead.stage));
  const planType = typeChoices.find(option => option.value === planTypeChoice) ?? typeChoices.find(option => option.value === defaultCallTypeFor(lead.stage)) ?? typeChoices[0];
  const planStyle = planStyleChoice || planType?.style || "direct";
  const callWord = anyNumber ? "Call" : "Test call";
  const [outcomeDraft, setOutcomeDraft] = useState<Record<string, string>>({});
  const [resultDraft, setResultDraft] = useState<Record<string, { outcome: string; summary: string }>>({});
  const [timeline, setTimeline] = useState<Timeline | null>(null), [timelineError, setTimelineError] = useState("");
  const [stageDraft, setStageDraft] = useState(""), [stageReason, setStageReason] = useState(""), [stageBusy, setStageBusy] = useState(false), [stageError, setStageError] = useState("");
  const [link, setLink] = useState<LinkState | null>(null), [linkError, setLinkError] = useState(""), [linkBusy, setLinkBusy] = useState(false);
  const [linkSearch, setLinkSearch] = useState(""), [linkChoices, setLinkChoices] = useState<BusinessChoice[] | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null), [confirmBusy, setConfirmBusy] = useState(false);
  const planRequestKey = useRef("");
  // Command Center says whether this lead is a test number. Until it answers, the normal calling window applies.
  const [isTestNumber, setIsTestNumber] = useState(false);

  const loadPlans = useCallback(async () => {
    try { setPlanError(""); setCallPlans((await api.callPlans(lead.id)).callPlans); }
    catch (cause) { setPlanError(cause instanceof Error ? cause.message : "Could not load call plans."); }
  }, [api, lead.id]);
  const loadTimeline = useCallback(async () => {
    try { setTimelineError(""); setTimeline(await api.leads(`/${lead.id}/timeline`)); }
    catch (cause) { setTimelineError(cause instanceof Error ? cause.message : "Could not load the lead history."); }
  }, [api, lead.id]);
  const loadLink = useCallback(async () => {
    try { setLinkError(""); setLink(await api.links(`/${lead.id}`)); }
    catch (cause) { setLinkError(cause instanceof Error ? cause.message : "Could not check the linked business."); }
  }, [api, lead.id]);

  // This panel is keyed by the lead, so everything below belongs to this lead only. Answers that arrive
  // after the panel closes are ignored.
  useEffect(() => {
    let active = true;
    const failed = (fallback: string, set: (text: string) => void) => (cause: unknown) => { if (active) set(cause instanceof Error ? cause.message : fallback); };
    void api.callPlans(lead.id).then(body => { if (active) setCallPlans(body.callPlans); }, failed("Could not load call plans.", setPlanError));
    void api.leads(`/${lead.id}/timeline`).then(body => { if (active) setTimeline(body); }, failed("Could not load the lead history.", setTimelineError));
    void api.links(`/${lead.id}`).then(body => { if (active) setLink(body); }, failed("Could not check the linked business.", setLinkError));
    return () => { active = false; };
  }, [api, lead.id]);
  // Asked again after an edit, because the phone number may have changed.
  useEffect(() => {
    let active = true;
    void api.leads(`/${lead.id}/call-readiness`).then(body => { if (active) setIsTestNumber(body.isTestNumber === true); }, () => { if (active) setIsTestNumber(false); });
    return () => { active = false; };
  }, [api, lead.id, lead.version]);

  const calling = useMemo(() => callingTimeOptions(planDate, lead.timezone, isTestNumber ? "any" : callingWindow), [planDate, lead.timezone, callingWindow, isTestNumber]);
  // A time that is not offered for the chosen day (another weekday, or already passed) is not kept.
  const callTime = calling.options.some(option => option.value === planTime) ? planTime : "";
  const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const planInstant = planDate && callTime ? zonedInstant(planDate, callTime, lead.timezone) : null;

  async function runConfirm() {
    if (!confirm || confirmBusy) return;
    setConfirmBusy(true);
    try { await confirm.run(); } finally { setConfirmBusy(false); setConfirm(null); }
  }

  async function changeStage(event: React.FormEvent) {
    event.preventDefault(); if (stageBusy || !stageDraft) return;
    setStageBusy(true); setStageError("");
    try {
      const body = await api.leads(`/${lead.id}`, { method: "PATCH", body: JSON.stringify({ expectedVersion: lead.version, stage: stageDraft, stageReason }) });
      setStageDraft(""); setStageReason("");
      onMessage(`${body.lead.businessName} moved to ${STAGE_LABELS[body.lead.stage] ?? body.lead.stage}.`);
      await Promise.all([onLeadChanged(body.lead), loadTimeline()]);
    } catch (cause) { setStageError(cause instanceof Error ? cause.message : "Could not change the stage."); }
    finally { setStageBusy(false); }
  }

  async function saveCallPlan(event: React.FormEvent) {
    event.preventDefault(); if (planBusy || !planDate || !callTime) return;
    setPlanBusy(true); setPlanError("");
    // The same key is reused if this save is retried, so a plan is never created twice.
    if (!planRequestKey.current) planRequestKey.current = crypto.randomUUID();
    try {
      const saved = await api.callPlans(lead.id, "", { method: "POST", body: JSON.stringify({ requestKey: planRequestKey.current, expectedLeadVersion: lead.version, localDateTime: `${planDate}T${callTime}`, timezone: lead.timezone, reason: planReason,
        ...(planType ? { callType: planType.value, conversationStyle: planStyle } : {}),
        ...(linesToList(planPoints).length ? { talkingPoints: linesToList(planPoints) } : {}), ...(linesToList(planAvoid).length ? { mustAvoid: linesToList(planAvoid) } : {}) }) });
      const plan = saved.callPlan as CallPlan;
      if (plan.state === "PENDING_REVIEW") {
        await api.callPlans(lead.id, `/${plan.id}/approve`, { method: "POST", body: JSON.stringify({ expectedLeadVersion: lead.version, testContactConfirmed: true }) });
      }
      onMessage("Call scheduled for the selected time.");
      setPlanDate(""); setPlanTime(""); setPlanReason(""); setPlanTypeChoice(""); setPlanStyleChoice(""); setPlanPoints(""); setPlanAvoid(""); planRequestKey.current = "";
      await Promise.all([onLeadChanged(), loadPlans(), loadTimeline()]);
    } catch (cause) {
      await Promise.all([onLeadChanged(), loadPlans(), loadTimeline()]);
      setPlanError(cause instanceof Error ? cause.message : "Could not schedule the call. Retry to finish scheduling the saved plan.");
    }
    finally { setPlanBusy(false); }
  }
  async function planAction(path: string, init: RequestInit, done: string, failed: string): Promise<boolean> {
    if (planBusy) return false;
    setPlanBusy(true); setPlanError("");
    try { await api.callPlans(lead.id, path, init); onMessage(done); await Promise.all([onLeadChanged(), loadPlans(), loadTimeline()]); return true; }
    catch (cause) { setPlanError(cause instanceof Error ? cause.message : failed); return false; }
    finally { setPlanBusy(false); }
  }
  const approvePlan = (plan: CallPlan) => planAction(`/${plan.id}/approve`, { method: "POST", body: JSON.stringify({ expectedLeadVersion: lead.version, testContactConfirmed: true }) },
    `${callWord} scheduled. Eligibility is checked again when it is due.`, `Could not schedule the ${callWord.toLowerCase()}.`);
  const cancelPlan = (plan: CallPlan) => planAction(`/${plan.id}/cancel`, { method: "POST" }, "Call plan cancelled.", "Could not cancel the call plan.");
  const setPlanOutcome = (plan: CallPlan, outcome: string) => planAction(`/${plan.id}/outcome`, { method: "POST", body: JSON.stringify({ outcome, confirmed: true }) },
    `Call result set to ${PLAN_STATE_LABELS[outcome as CallPlan["state"]] ?? outcome}.`, "Could not set the call result.");
  const saveCallResult = (plan: CallPlan, draft: { outcome: string; summary: string }) => planAction(`/${plan.id}/call-result`,
    { method: "POST", body: JSON.stringify({ outcome: draft.outcome, summary: draft.summary.trim(), confirmed: true }) },
    `Call result saved: ${OUTCOME_LABELS[draft.outcome] ?? draft.outcome}.`, "Could not save the call result.");
  const deletePlan = (plan: CallPlan) => setConfirm({ title: "Delete this call plan?", description: "It is removed from the Sales tab. The lead's history keeps a record.", confirmLabel: "Delete plan",
    run: async () => { await planAction(`/${plan.id}`, { method: "DELETE" }, "Call plan deleted.", "Could not delete the call plan."); } });

  async function copySignUpLink() {
    const url = `${window.location.origin}/onboard?salesRef=${lead.id}`;
    try { await navigator.clipboard.writeText(url); onMessage(`Sign-up link for ${lead.businessName} copied.`); }
    catch { window.prompt("Copy this sign-up link:", url); }
  }
  async function findBusinesses(event: React.FormEvent) {
    event.preventDefault(); if (linkBusy) return;
    setLinkBusy(true); setLinkError("");
    try { setLinkChoices((await api.links(`?search=${encodeURIComponent(linkSearch.trim())}`)).businesses); }
    catch (cause) { setLinkError(cause instanceof Error ? cause.message : "Could not search businesses."); }
    finally { setLinkBusy(false); }
  }
  async function doLink(choice: { id: string; businessName: string; linked?: boolean }) {
    setLinkBusy(true); setLinkError("");
    try {
      const body = await api.links(`/${lead.id}`, { method: "PUT", body: JSON.stringify({ businessId: choice.id, ...(choice.linked ? { replace: true } : {}) }) });
      setLink(previous => ({ business: body.business, eventsEnabled: previous?.eventsEnabled ?? false })); setLinkChoices(null); setLinkSearch("");
      onMessage(body.changed ? `${choice.businessName} linked to this lead.` : `Account events checked again for ${choice.businessName}.`);
      await Promise.all([onLeadChanged(), loadTimeline()]);
    } catch (cause) { setLinkError(cause instanceof Error ? cause.message : "Could not link the business."); }
    finally { setLinkBusy(false); }
  }
  function linkBusiness(choice: { id: string; businessName: string; linked?: boolean }) {
    if (linkBusy) return;
    // A business linked to another lead moves only when the person confirms it. That lead keeps its stage.
    if (choice.linked) setConfirm({ title: `Move ${choice.businessName} to this lead?`, description: `It is linked to another lead. That lead keeps the stage it reached.`, confirmLabel: "Move business", run: () => doLink(choice) });
    else void doLink(choice);
  }
  function unlinkBusiness() {
    if (!link?.business || linkBusy) return;
    const business = link.business;
    setConfirm({ title: `Unlink ${business.businessName}?`, description: "The lead keeps its stage. Nothing more is sent to Sales from that business.", confirmLabel: "Unlink", run: async () => {
      setLinkBusy(true); setLinkError("");
      try { await api.links(`/${lead.id}`, { method: "DELETE" }); setLink(previous => ({ business: null, eventsEnabled: previous?.eventsEnabled ?? false })); onMessage("Business unlinked."); }
      catch (cause) { setLinkError(cause instanceof Error ? cause.message : "Could not unlink the business."); }
      finally { setLinkBusy(false); }
    } });
  }

  const overdue = new Date(lead.nextActionAt).getTime() < now;
  const history = timeline ? [
    ...timeline.stageChanges.map(item => ({ at: item.at, icon: "swap_horiz", text: `Stage ${STAGE_LABELS[item.from] ?? item.from} → ${STAGE_LABELS[item.to] ?? item.to}`, by: BY_LABELS[item.by] ?? item.by, detail: item.reason })),
    ...timeline.callOutcomes.map(item => ({ at: item.at, icon: "call", text: `Call outcome: ${OUTCOME_LABELS[item.outcome] ?? item.outcome}`, by: BY_LABELS[item.by ?? "ai"] ?? BY_LABELS.ai, detail: item.summary })),
    ...timeline.activity.filter(item => !["call.outcome", "lead.updated"].includes(item.action)).map(item => ({ at: item.at, icon: "history", text: ACTIVITY_LABELS[item.action] ?? item.action, by: BY_LABELS[item.by] ?? item.by, detail: "" })),
  ].sort((a, b) => b.at.localeCompare(a.at)) : [];

  return <div className="fixed inset-0 z-[100]">
    <motion.button type="button" aria-label="Close lead details" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.22, ease: "easeOut" }} className="absolute inset-0 bg-on-background/45 backdrop-blur-[2px]" />
    <motion.aside role="dialog" aria-modal="true" aria-labelledby="lead-detail-title" initial={{ x: "100%" }} animate={{ x: 0 }} exit={{ x: "100%" }} transition={panelTransition}
      className="absolute inset-y-0 right-0 flex w-[calc(100%-1.25rem)] max-w-[600px] flex-col overflow-hidden rounded-l-2xl border border-y-0 border-r-0 border-outline-variant bg-background shadow-2xl will-change-transform sm:w-full sm:rounded-none sm:border-l">
      <header className="shrink-0 border-b border-outline-variant px-5 py-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-primary-fixed text-primary"><Icon name="storefront" className="material-symbols-filled text-[24px]" /></div>
            <div className="min-w-0">
              <h2 id="lead-detail-title" className="truncate font-display text-headline-sm font-semibold text-on-surface">{lead.businessName}</h2>
              <p className="mt-0.5 font-body text-[13px] text-on-surface-variant">{lead.tradeType} · {lead.location}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2"><StagePill stage={lead.stage} /><span className="font-body text-[11px] text-on-surface-variant">Version {lead.version}</span></div>
            </div>
          </div>
          <button type="button" onClick={onClose} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-on-surface-variant transition-colors hover:bg-surface-container-low" aria-label="Close"><Icon name="close" className="text-[22px]" /></button>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className={secondaryButtonClass} onClick={() => onEdit(lead)}><Icon name="edit" className="text-[16px]" />Edit</button>
          <button type="button" className={secondaryButtonClass} onClick={() => void copySignUpLink()}><Icon name="link" className="text-[16px]" />Copy sign-up link</button>
          <button type="button" className={`${dangerButtonClass} ml-auto`} disabled={!!lead.pendingCallPlanId} title={lead.pendingCallPlanId ? "Cancel the open call plan first" : undefined} onClick={() => onDelete(lead)}><Icon name="delete" className="text-[16px]" />Delete</button>
        </div>
      </header>

      <div className="flex-1 space-y-4 overflow-y-auto bg-surface-container-low/40 px-5 py-5">
        <section className={sectionClass} aria-label="Overview">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5"><p className={labelClass}>Contact</p>
              <Row icon="person">{lead.contactName || "Name not recorded"}</Row>
              <Row icon="call">{lead.phone ? <a className="text-primary hover:underline" href={`tel:${lead.phone}`}>{lead.phone}</a> : "No phone"}</Row>
              <Row icon="mail">{lead.email ? <a className="break-all text-primary hover:underline" href={`mailto:${lead.email}`}>{lead.email}</a> : "No email"}</Row>
            </div>
            <div className="space-y-1.5"><p className={labelClass}>Business</p>
              <Row icon="handyman">{lead.tradeType}</Row>
              <Row icon="location_on">{lead.location}</Row>
              <Row icon="schedule">{lead.timezone.replaceAll("_", " ")}</Row>
              <Row icon="campaign">Source: {lead.source}</Row>
            </div>
          </div>
          <div className={`mt-4 rounded-lg border px-3 py-2.5 ${overdue ? "border-amber-200 bg-amber-50" : "border-primary/15 bg-primary/5"}`}>
            <p className={`flex items-center gap-1.5 font-body text-[11px] font-bold uppercase tracking-wider ${overdue ? "text-amber-800" : "text-primary"}`}><Icon name={overdue ? "warning" : "task_alt"} className="text-[14px]" />{overdue ? "Next action overdue" : "Next action"}</p>
            <p className="mt-1 font-body text-[14px] font-semibold text-on-surface">{lead.nextAction}</p>
            <p className="mt-0.5 font-body text-[12px] text-on-surface-variant">{formatDateTime(lead.nextActionAt)} (your time){lead.nextActionTaskId ? " · confirmed follow-up" : ""}</p>
          </div>
          {lead.notes ? <div className="mt-4"><p className={labelClass}>Internal notes</p><p className="mt-1 whitespace-pre-wrap font-body text-[13px] text-on-surface-variant">{lead.notes}</p></div> : null}
          <p className="mt-4 font-body text-[11px] text-on-surface-variant">Added {formatDateTime(lead.createdAt)} · updated {formatDateTime(lead.updatedAt)}</p>
        </section>

        <section className={sectionClass} aria-labelledby="lead-stage-title">
          <h3 id="lead-stage-title" className={sectionTitleClass}><Icon name="flag" className="text-[18px] text-primary" />Stage</h3>
          {lead.stage === "paid" || lead.stage === "active"
            ? <p className="mt-2 font-body text-[13px] text-on-surface-variant">{STAGE_LABELS[lead.stage]}: set by the business&apos;s Trade account, so it can&apos;t be changed here.</p>
            : <form className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]" onSubmit={changeStage}>
              <label className="block"><span className={labelClass}>Move to</span>
                <select className={selectClass} style={selectArrowStyle} value={stageDraft} disabled={stageBusy} onChange={event => setStageDraft(event.target.value)}>
                  <option value="">Choose a stage</option>
                  {STAFF_STAGES.filter(stage => stage !== lead.stage).map(stage => <option key={stage} value={stage}>{STAGE_LABELS[stage]}</option>)}
                </select></label>
              <label className="block"><span className={labelClass}>Reason</span>
                <input className={inputClass} required minLength={3} maxLength={500} value={stageReason} disabled={stageBusy} onChange={event => setStageReason(event.target.value)} placeholder="Why it is moving" /></label>
              <div className="flex items-center justify-between gap-3 sm:col-span-2">
                <p className="font-body text-[12px] text-on-surface-variant">Paid and Active are set only by the Trade account.</p>
                <button className={primaryButtonClass} type="submit" disabled={stageBusy || !stageDraft || stageReason.trim().length < 3}>{stageBusy ? "Saving…" : "Change stage"}</button>
              </div>
            </form>}
          {stageError ? <p role="alert" className="mt-2 font-body text-[13px] text-error">{stageError}</p> : null}
        </section>

        <section className={sectionClass} aria-labelledby="lead-calls-title">
          <div className="flex items-center justify-between gap-2">
            <h3 id="lead-calls-title" className={sectionTitleClass}><Icon name="phone_in_talk" className="text-[18px] text-primary" />{callWord}</h3>
            <button type="button" className="rounded-lg p-1.5 text-on-surface-variant transition-colors hover:bg-surface-container-low" aria-label="Refresh call plans" disabled={planBusy} onClick={() => void Promise.all([onLeadChanged(), loadPlans()])}><Icon name="refresh" /></button>
          </div>
          <p className="mt-1 font-body text-[12px] text-on-surface-variant">{anyNumber
            ? "Saving schedules the call. The Sales Agent calls only Australian numbers within calling hours, and never a number that opted out."
            : "Saving schedules the test call for an authorised test number at the selected time."}</p>
          {planError ? <p role="alert" className="mt-3 rounded-lg border border-error/30 bg-error-container/50 px-3 py-2 font-body text-[13px] text-on-error-container">{planError}</p> : null}
          {callPlans === null && !planError ? <p className="mt-3 font-body text-[13px] text-on-surface-variant">Loading call plans…</p> : null}
          {callPlans && callPlans.length > 0 ? <><ul className="mt-3 space-y-2">{pageSlice(callPlans, planPage, PLAN_PAGE_SIZE).map(plan => <li key={plan.id} className="rounded-lg border border-outline-variant/60 p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <PlanStatePill state={plan.state} />
                <p className="mt-1.5 font-body text-[13px] font-semibold text-on-surface">{formatDateTime(plan.dueAt, plan.timezone)} <span className="font-normal text-on-surface-variant">({plan.timezone.replaceAll("_", " ")})</span></p>
                {plan.callType ? <p className="mt-1 font-body text-[12px] font-semibold text-on-surface">{callTypeLabel(plan.callType) ?? plan.callType}{plan.conversationStyle ? <span className="font-normal text-on-surface-variant"> · {styleLabel(plan.conversationStyle) ?? plan.conversationStyle} style</span> : null}</p> : null}
                <p className="font-body text-[13px] text-on-surface-variant">{plan.reason}</p>
                {plan.objective ? <p className="mt-0.5 font-body text-[12px] text-on-surface-variant">Goal: {plan.objective}</p> : null}
                {plan.talkingPoints?.length ? <p className="mt-0.5 font-body text-[12px] text-on-surface-variant">Mention: {plan.talkingPoints.join("; ")}</p> : null}
                {plan.mustAvoid?.length ? <p className="mt-0.5 font-body text-[12px] text-on-surface-variant">Avoid: {plan.mustAvoid.join("; ")}</p> : null}
                <p className="mt-0.5 font-body text-[11px] text-on-surface-variant">{plan.eligibility === "UNVERIFIED" ? "Not scheduled yet" : anyNumber ? "Scheduled" : "Scheduled test contact"} · {plan.dialled ? "Dialled" : "No call placed"}{plan.resultCode === "SET_BY_STAFF" ? " · Result set by a super admin" : ""}</p>
                {plan.callResult ? <div className="mt-2 font-body text-[12px] text-on-surface"><OutcomePill outcome={plan.callResult.outcome} />{plan.callResult.summary ? <p className="mt-2 text-on-surface-variant">{plan.callResult.summary}</p> : null}</div> : null}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {plan.state === "PENDING_REVIEW" ? <button type="button" className={primaryButtonClass} disabled={planBusy} onClick={() => void approvePlan(plan)}>Schedule {callWord.toLowerCase()}</button> : null}
                {["PENDING_REVIEW", "APPROVED"].includes(plan.state) ? <button type="button" className={secondaryButtonClass} disabled={planBusy} onClick={() => void cancelPlan(plan)}>Cancel</button> : null}
                {!plan.dialled && !["DIAL_REQUESTED", "UNKNOWN"].includes(plan.state) ? <button type="button" className={dangerButtonClass} disabled={planBusy} onClick={() => deletePlan(plan)} aria-label="Delete call plan"><Icon name="delete" className="text-[16px]" /></button> : null}
              </div>
            </div>
            {plan.state === "UNKNOWN" ? <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2.5">
              <p className="font-body text-[12px] text-amber-900">{unknownReason(plan.resultCode)} It is not dialled again. {anyNumber ? "Check the phone system or ask the contact" : "Ask the test contact"} what happened, then set the result. Your choice is kept in the lead&apos;s history and cannot be changed.</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <label className="sr-only" htmlFor={`outcome-${plan.id}`}>What happened on this call</label>
                <select id={`outcome-${plan.id}`} className={`${selectClass.replace("mt-1 ", "")} sm:w-56`} style={selectArrowStyle} disabled={planBusy} value={outcomeDraft[plan.id] ?? ""}
                  onChange={event => setOutcomeDraft(previous => ({ ...previous, [plan.id]: event.target.value }))}>
                  <option value="">Choose what happened</option>
                  {OUTCOME_CHOICES.map(outcome => <option key={outcome} value={outcome}>{PLAN_STATE_LABELS[outcome]}</option>)}
                </select>
                <button type="button" className={secondaryButtonClass} disabled={planBusy || !outcomeDraft[plan.id]} onClick={() => void setPlanOutcome(plan, outcomeDraft[plan.id]!)}>Set result</button>
              </div>
            </div> : null}
            {plan.state === "ANSWERED" && plan.callResult === null ? <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2.5">
              <p className="font-body text-[12px] text-amber-900">The Sales Agent did not save how this call went, for example because the call ended first. {anyNumber ? "Check with the contact" : "Ask the test contact"}, then save the result. Interested moves a Screen lead to Qualify, and Not interested moves it to Lost. The result is kept in the lead&apos;s history and cannot be changed.</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <label className="sr-only" htmlFor={`result-${plan.id}`}>How the call went</label>
                <select id={`result-${plan.id}`} className={`${selectClass.replace("mt-1 ", "")} sm:w-48`} style={selectArrowStyle} disabled={planBusy} value={resultDraft[plan.id]?.outcome ?? ""}
                  onChange={event => setResultDraft(previous => ({ ...previous, [plan.id]: { outcome: event.target.value, summary: previous[plan.id]?.summary ?? "" } }))}>
                  <option value="">Choose how it went</option>
                  {RESPONSE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
                <label className="sr-only" htmlFor={`result-note-${plan.id}`}>Short note</label>
                <input id={`result-note-${plan.id}`} className={`${inputClass.replace("mt-1 ", "")} min-w-0 flex-1`} maxLength={1000} placeholder="Short note (optional)" disabled={planBusy}
                  value={resultDraft[plan.id]?.summary ?? ""} onChange={event => setResultDraft(previous => ({ ...previous, [plan.id]: { outcome: previous[plan.id]?.outcome ?? "", summary: event.target.value } }))} />
                <button type="button" className={secondaryButtonClass} disabled={planBusy || !resultDraft[plan.id]?.outcome} onClick={() => void saveCallResult(plan, resultDraft[plan.id]!)}>Save result</button>
              </div>
              {resultDraft[plan.id]?.outcome && <p className="mt-2 text-xs text-amber-900">{responseDescription(resultDraft[plan.id].outcome)}</p>}
            </div> : null}
          </li>)}</ul><Pager page={planPage} total={callPlans.length} size={PLAN_PAGE_SIZE} onPage={setPlanPage} /></> : null}
          {callPlans && callPlans.length === 0 && !planError ? <p className="mt-3 font-body text-[13px] text-on-surface-variant">No call plans yet.</p> : null}

          {!lead.pendingCallPlanId ? <form className="mt-4 space-y-3 border-t border-outline-variant/60 pt-4" onSubmit={saveCallPlan}>
            <DateTimeFields label={`Call time (${lead.timezone.replaceAll("_", " ")} time)`} date={planDate} time={callTime} onDateChange={setPlanDate} onTimeChange={setPlanTime}
              minDate={nowIn(lead.timezone).date} timeOptions={calling.options} timeNote={calling.note} disabled={planBusy || !lead.phone}
              hint={planInstant && deviceZone !== lead.timezone ? `That's ${formatDateTime(planInstant.toISOString())} your time.` : isTestNumber ? "Test number: any time, business time." : callingWindow === "pilot" ? "Pilot window: weekdays 9am to 5pm, business time." : "Weekdays 9am to 8pm, Saturdays 9am to 5pm, business time."} />
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block"><span className={labelClass}>Type of call</span>
                <select className={selectClass} style={selectArrowStyle} disabled={planBusy || !lead.phone} value={planType?.value ?? ""}
                  onChange={event => { setPlanTypeChoice(event.target.value as CallType); setPlanStyleChoice(""); }}>
                  {typeChoices.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
                <span className="mt-1 block font-body text-[12px] text-on-surface-variant">{planType?.help}</span></label>
              <label className="block"><span className={labelClass}>How Tinara talks</span>
                <select className={selectClass} style={selectArrowStyle} disabled={planBusy || !lead.phone} value={planStyle}
                  onChange={event => setPlanStyleChoice(event.target.value as ConversationStyle)}>
                  {STYLE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
                <span className="mt-1 block font-body text-[12px] text-on-surface-variant">{STYLE_OPTIONS.find(option => option.value === planStyle)?.help}</span></label>
            </div>
            <label className="block"><span className={labelClass}>Reason for the call</span>
              <input className={inputClass} required maxLength={500} value={planReason} onChange={event => setPlanReason(event.target.value)} disabled={planBusy || !lead.phone} placeholder="e.g. Follow up on the demo" /></label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block"><span className={labelClass}>Things to mention (optional, one per line, up to 5)</span>
                <textarea className={inputClass} rows={3} value={planPoints} onChange={event => setPlanPoints(event.target.value)} disabled={planBusy || !lead.phone} placeholder="e.g. Uses paper job sheets" /></label>
              <label className="block"><span className={labelClass}>Things to avoid (optional, one per line, up to 5)</span>
                <textarea className={inputClass} rows={3} value={planAvoid} onChange={event => setPlanAvoid(event.target.value)} disabled={planBusy || !lead.phone} placeholder="e.g. Do not discuss price" /></label>
            </div>
            <div className="flex items-center justify-between gap-3">
              <p className="font-body text-[12px] text-on-surface-variant">{lead.phone ? "Saving schedules this call for the selected time." : "Add a phone number to the lead first."}</p>
              <button className={primaryButtonClass} type="submit" disabled={planBusy || !lead.phone || !planDate || !callTime || !planReason.trim()}>{planBusy ? "Saving…" : "Save call plan"}</button>
            </div>
          </form> : null}
        </section>

        <HandoffCard lead={lead} api={api} onMessage={onMessage} onChanged={() => onLeadChanged()} />

        <section className={sectionClass} aria-labelledby="lead-account-title">
          <h3 id="lead-account-title" className={sectionTitleClass}><Icon name="domain" className="text-[18px] text-primary" />Trade account</h3>
          <p className="mt-1 font-body text-[12px] text-on-surface-variant">Send the prospect the sign-up link. The business they create is linked to this lead, and its trial, first payment and first renewal move the lead to Trial, Paid and Active.</p>
          {linkError ? <p role="alert" className="mt-2 font-body text-[13px] text-error">{linkError} <button type="button" className="font-semibold underline" onClick={() => void loadLink()}>Retry</button></p> : null}
          {!link && !linkError ? <p className="mt-3 font-body text-[13px] text-on-surface-variant">Checking for a linked business…</p> : null}
          {link && !link.eventsEnabled ? <p className="mt-3 rounded-lg bg-surface-container-low px-3 py-2 font-body text-[12px] text-on-surface-variant">Account events are turned off on this server. Links are saved, but nothing is sent to Sales until they are turned on.</p> : null}
          {link?.business ? <div className="mt-3 rounded-lg border border-outline-variant/60 p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-body text-[14px] font-semibold text-on-surface">{link.business.businessName}</p>
                <p className="font-body text-[12px] text-on-surface-variant">{link.business.status || "unknown status"}{link.business.billingStatus ? ` · billing ${link.business.billingStatus}` : ""}</p>
                <p className="mt-1 font-body text-[11px] text-on-surface-variant">{link.business.linkSource === "signup_link" ? "Signed up with the link" : link.business.linkSource === "manual" ? "Linked by a super admin" : "Linked"}{link.business.linkedAt ? ` · ${formatDateTime(link.business.linkedAt)}` : ""} · id {link.business.id}</p>
                <p className="mt-1 font-body text-[11px] text-on-surface-variant">Sent to Sales: {(Object.keys(EVENT_LABELS) as (keyof typeof EVENT_LABELS)[]).filter(key => link.business!.events[key]).map(key => `${EVENT_LABELS[key]}${link.business!.events[key] === "queued" ? " (waiting to retry)" : ""}`).join(", ") || "nothing yet"}</p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className={secondaryButtonClass} disabled={linkBusy} onClick={() => linkBusiness(link.business!)}>Send events again</button>
                <button type="button" className={dangerButtonClass} disabled={linkBusy} onClick={unlinkBusiness}>Unlink</button>
              </div>
            </div>
          </div> : null}
          {link && !link.business ? <>
            <form className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={findBusinesses}>
              <label className="block flex-1"><span className={labelClass}>Already signed up? Find the business</span>
                <input className={inputClass} maxLength={120} value={linkSearch} disabled={linkBusy} onChange={event => setLinkSearch(event.target.value)} placeholder="Business name or Trade business id" /></label>
              <button className={secondaryButtonClass} type="submit" disabled={linkBusy}><Icon name="search" className="text-[16px]" />{linkBusy ? "Searching…" : "Find"}</button>
            </form>
            {linkChoices && linkChoices.length === 0 ? <p className="mt-2 font-body text-[12px] text-on-surface-variant">No business matches. The newest 200 businesses are searched by name; paste the business id to find an older one.</p> : null}
            {linkChoices && linkChoices.length > 0 ? <ul className="mt-2 space-y-2">{linkChoices.map(choice => <li key={choice.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-outline-variant/60 p-3">
              <div className="min-w-0"><p className="font-body text-[13px] font-semibold text-on-surface">{choice.businessName}</p><p className="font-body text-[11px] text-on-surface-variant">{choice.status || "unknown status"} · id {choice.id}{choice.linked ? " · linked to another lead" : ""}</p></div>
              <button type="button" className={secondaryButtonClass} disabled={linkBusy} onClick={() => linkBusiness(choice)}>{choice.linked ? "Move here" : "Link"}</button>
            </li>)}</ul> : null}
          </> : null}
        </section>

        <section className={sectionClass} aria-labelledby="lead-history-title">
          <div className="flex items-center justify-between gap-2">
            <h3 id="lead-history-title" className={sectionTitleClass}><Icon name="history" className="text-[18px] text-primary" />History</h3>
            <button type="button" className="rounded-lg p-1.5 text-on-surface-variant transition-colors hover:bg-surface-container-low" aria-label="Refresh history" onClick={() => void loadTimeline()}><Icon name="refresh" /></button>
          </div>
          {timelineError ? <p role="alert" className="mt-2 font-body text-[13px] text-error">{timelineError}</p> : null}
          {!timeline && !timelineError ? <p className="mt-3 font-body text-[13px] text-on-surface-variant">Loading history…</p> : null}
          {timeline && timeline.tasks.length > 0 ? <div className="mt-3 flex flex-wrap gap-1.5">{timeline.tasks.map(task => <span key={task.id} className="inline-flex items-center gap-1 rounded-full border border-outline-variant/60 bg-surface-container-low px-2.5 py-1 font-body text-[11px] font-semibold text-on-surface-variant"><Icon name="event" className="text-[13px] text-primary" />Follow-up {formatDateTime(task.dueAt)} · {task.status}</span>)}</div> : null}
          {timeline && history.length === 0 ? <p className="mt-3 font-body text-[13px] text-on-surface-variant">No history yet.</p> : null}
          {history.length > 0 ? <ol className="relative mt-4 space-y-4 border-l border-outline-variant/70 pl-5">{history.map((item, index) => <li key={`${item.at}-${index}`} className="relative">
            <span className="absolute -left-[29px] top-0 flex h-[18px] w-[18px] items-center justify-center rounded-full bg-surface-container-lowest ring-1 ring-outline-variant"><Icon name={item.icon} className="text-[12px] text-primary" /></span>
            <p className="font-body text-[13px] font-semibold text-on-surface">{item.text}</p>
            <p className="font-body text-[11px] text-on-surface-variant">{formatDateTime(item.at)} · {item.by}</p>
            {item.detail ? <p className="mt-1 whitespace-pre-wrap font-body text-[12px] text-on-surface-variant">{item.detail}</p> : null}
          </li>)}</ol> : null}
        </section>
      </div>
    </motion.aside>

    <DeleteConfirmModal open={!!confirm} title={confirm?.title ?? ""} description={confirm?.description ?? ""} confirmLabel={confirm?.confirmLabel} cancelLabel="Keep it"
      isLoading={confirmBusy} onCancel={() => { if (!confirmBusy) setConfirm(null); }} onConfirm={() => void runConfirm()} />
  </div>;
}
