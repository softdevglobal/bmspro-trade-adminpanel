"use client";

import { AnimatePresence } from "framer-motion";
import { useCallback, useEffect, useMemo, useState } from "react";
import { DeleteConfirmModal } from "@/components/delete-confirm-modal";
import { SALES_FOLLOW_UPS_CHANGED } from "@/lib/sales/use-due-follow-ups";
import { DemoTimesPanel } from "./sales/demo-times-panel";
import { HolidaysPanel } from "./sales/holidays-panel";
import { BlockedContactsPanel } from "./sales/blocked-contacts-panel";
import { PilotControlsPanel } from "./sales/pilot-controls-panel";
import { LeadDetailDrawer } from "./sales/lead-detail-drawer";
import { LeadFormModal } from "./sales/lead-form-modal";
import { ScheduledCalls } from "./sales/scheduled-calls";
import { SalesCallHistory, type CoachingTranscriptSeed } from "./sales/call-history";
import { OffersPanel } from "./sales/offers-panel";
import { SalesCoachingPanel } from "./sales/coaching-panel";
import { ALL_STAGES, Icon, STAGE_LABELS, StagePill, formatDateTime, isAutomaticCallbackTask, primaryButtonClass, secondaryButtonClass, useSalesApi, type AgentSettings, type DueTask, type Lead } from "./sales/sales-shared";
import { TradeSalesSyncPanel } from "./trade-sales-sync-panel";

type Tab = "all" | (typeof ALL_STAGES)[number];
type Confirm = { title: string; description: string; confirmLabel: string; run: () => Promise<void> };

function StatCard({ icon, label, value, detail, tone = "default", children }: { icon: string; label: string; value: string; detail?: string; tone?: "default" | "amber" | "green" | "muted"; children?: React.ReactNode }) {
  const toneClass = tone === "amber" ? "border-amber-200 bg-amber-50/70" : tone === "green" ? "border-emerald-200 bg-emerald-50/60" : tone === "muted" ? "border-outline-variant/60 bg-surface-container-low" : "border-outline-variant/60 bg-surface-container-lowest";
  const iconClass = tone === "amber" ? "bg-amber-100 text-amber-800" : tone === "green" ? "bg-emerald-100 text-emerald-800" : "bg-primary-fixed text-primary";
  return <div className={`flex min-w-0 flex-col gap-2 rounded-2xl border px-4 py-3 shadow-sm ${toneClass}`}>
    <div className="flex items-center justify-between gap-2">
      <p className="font-body text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant">{label}</p>
      <span className={`flex h-8 w-8 items-center justify-center rounded-lg ${iconClass}`}><Icon name={icon} className="text-[18px]" /></span>
    </div>
    <p className="font-display text-[22px] font-bold leading-none text-on-surface">{value}</p>
    {detail ? <p className="font-body text-[12px] text-on-surface-variant">{detail}</p> : null}
    {children}
  </div>;
}

function LeadCard({ lead, now, open, onOpen }: { lead: Lead; now: number; open: boolean; onOpen: () => void }) {
  const overdue = new Date(lead.nextActionAt).getTime() < now;
  return <button type="button" onClick={onOpen} aria-label={`Open ${lead.businessName}`}
    className={`group flex w-full min-w-0 flex-col gap-3 rounded-xl border bg-surface-container-lowest p-4 text-left shadow-sm transition-all sm:p-5 ${open ? "border-primary/40 ring-2 ring-primary/15" : "border-outline-variant/60 hover:border-primary/30 hover:shadow-md"}`}>
    <div className="flex min-w-0 items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <StagePill stage={lead.stage} />
          {lead.pendingCallPlanId ? <span className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider text-sky-800"><Icon name="phone_in_talk" className="text-[13px]" />Call planned</span> : null}
        </div>
        <h3 className="mt-2 truncate font-display text-[16px] font-semibold text-on-surface">{lead.businessName}</h3>
        <p className="mt-0.5 font-body text-[13px] text-on-surface-variant">{lead.tradeType} · {lead.location}</p>
        <p className="mt-0.5 truncate font-body text-[13px] text-on-surface-variant">{[lead.contactName, lead.phone, lead.email].filter(Boolean).join(" · ") || "No contact details"}</p>
      </div>
      <Icon name="chevron_right" className="mt-1 shrink-0 text-[22px] text-on-surface-variant transition-transform group-hover:translate-x-0.5" />
    </div>
    <div className="flex flex-wrap items-center gap-2 border-t border-outline-variant/40 pt-3">
      <span className={`inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 font-body text-[11px] font-semibold ring-1 ${overdue ? "bg-amber-50 text-amber-800 ring-amber-200" : "bg-primary/10 text-primary ring-primary/15"}`}>
        <Icon name={overdue ? "warning" : "event"} className="text-[14px]" />
        <span className="truncate">{overdue ? "Overdue" : "Next"}: {lead.nextAction} · {formatDateTime(lead.nextActionAt)}</span>
      </span>
      <span className="inline-flex items-center gap-1.5 rounded-full border border-outline-variant/60 bg-surface-container-low px-2.5 py-1 font-body text-[11px] font-semibold text-on-surface-variant"><Icon name="campaign" className="text-[14px] text-primary" />{lead.source}</span>
    </div>
  </button>;
}

export function TradeSalesBoard() {
  const api = useSalesApi();
  const [leads, setLeads] = useState<Lead[]>([]), [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true), [error, setError] = useState(""), [loadedAt, setLoadedAt] = useState(0);
  const [message, setMessage] = useState("");
  const [selected, setSelected] = useState<Lead | null>(null), [drawerToken, setDrawerToken] = useState(0);
  const [form, setForm] = useState<{ lead: Lead | null; key: number } | null>(null);
  const [agent, setAgent] = useState<AgentSettings | null>(null);
  const anyNumber = agent?.anyNumber === true;
  const [dueTasks, setDueTasks] = useState<DueTask[]>([]), [agentError, setAgentError] = useState(""), [agentBusy, setAgentBusy] = useState(false), [agentLoadedAt, setAgentLoadedAt] = useState(0);
  const [tab, setTab] = useState<Tab>("all"), [search, setSearch] = useState("");
  const [salesView, setSalesView] = useState<"leads" | "scheduled" | "history" | "coaching" | "offers">("leads");
  const [coachingSeed, setCoachingSeed] = useState<CoachingTranscriptSeed | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null), [confirmBusy, setConfirmBusy] = useState(false);
  const openTranscriptInCoaching = useCallback((seed: CoachingTranscriptSeed) => {
    setCoachingSeed(seed);
    setSalesView("coaching");
  }, []);
  const consumeCoachingSeed = useCallback(() => setCoachingSeed(null), []);

  const load = useCallback(async (after?: string) => {
    setLoading(true); setError("");
    try {
      const body = await api.leads(after ? `?cursor=${encodeURIComponent(after)}` : "");
      setLeads(previous => after ? [...previous, ...body.leads] : body.leads);
      if (!after) setSelected(previous => previous ? body.leads.find((lead: Lead) => lead.id === previous.id) ?? previous : null);
      setCursor(body.nextCursor); setLoadedAt(Date.now());
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load leads."); }
    finally { setLoading(false); }
  }, [api]);
  const loadAgent = useCallback(async () => {
    try {
      const [settings, tasks] = await Promise.all([api.agent("settings"), api.agent("tasks")]);
      setAgent(settings); setDueTasks(tasks.tasks); setAgentError(""); setAgentLoadedAt(Date.now());
    } catch (cause) { setAgentError(cause instanceof Error ? cause.message : "Could not load the Sales Agent status."); }
  }, [api]);

  useEffect(() => {
    let active = true;
    void api.leads("").then(body => { if (active) { setLeads(body.leads); setCursor(body.nextCursor); setLoadedAt(Date.now()); setLoading(false); } })
      .catch(cause => { if (active) { setError(cause instanceof Error ? cause.message : "Could not load leads."); setLoading(false); } });
    void Promise.all([api.agent("settings"), api.agent("tasks")]).then(([settings, tasks]) => { if (active) { setAgent(settings); setDueTasks(tasks.tasks); setAgentLoadedAt(Date.now()); } })
      .catch(cause => { if (active) setAgentError(cause instanceof Error ? cause.message : "Could not load the Sales Agent status."); });
    return () => { active = false; };
  }, [api]);
  useEffect(() => { if (!message) return; const timer = setTimeout(() => setMessage(""), 6000); return () => clearTimeout(timer); }, [message]);

  /** Open a lead's panel. A new token reloads its plans, history and linked business from scratch. */
  const inspect = useCallback((lead: Lead) => { setSelected(lead); setDrawerToken(token => token + 1); }, []);
  const closeDrawer = useCallback(() => setSelected(null), []);
  const openForm = (lead: Lead | null) => setForm(previous => ({ lead, key: (previous?.key ?? 0) + 1 }));
  const leadChanged = useCallback(async (lead?: Lead) => { if (lead) setSelected(lead); await load(); }, [load]);

  async function runConfirm() {
    if (!confirm || confirmBusy) return;
    setConfirmBusy(true);
    try { await confirm.run(); } finally { setConfirmBusy(false); setConfirm(null); }
  }
  function deleteLead(lead: Lead) {
    setConfirm({ title: `Delete ${lead.businessName}?`, description: "The lead leaves the Sales list. Its call history and audit records are kept.", confirmLabel: "Delete lead", run: async () => {
      try { await api.leads(`/${lead.id}`, { method: "DELETE", body: JSON.stringify({ expectedVersion: lead.version }) }); setSelected(null); setMessage(`${lead.businessName} deleted.`); await load(); }
      catch (cause) { setError(cause instanceof Error ? cause.message : "Could not delete the lead."); }
    } });
  }
  async function setPaused(paused: boolean) {
    setAgentBusy(true); setAgentError("");
    try { setAgent(await api.agent("settings/pause", { method: "POST", body: JSON.stringify({ paused }) })); setMessage(paused ? "Sales Agent paused." : "Sales Agent resumed."); }
    catch (cause) { setAgentError(cause instanceof Error ? cause.message : "Could not change the Sales Agent."); }
    finally { setAgentBusy(false); }
  }
  function togglePaused() {
    if (!agent || agentBusy) return;
    if (agent.paused) { void setPaused(false); return; }
    setConfirm({ title: "Pause the Sales Agent?", description: "Calls and AI updates stop until you resume. Opt-outs are still honoured.", confirmLabel: "Pause", run: () => setPaused(true) });
  }
  async function completeTask(task: DueTask) {
    if (agentBusy) return;
    setAgentBusy(true); setAgentError("");
    try {
      await api.agent(`tasks/${task.id}/done`, { method: "POST" }); setMessage(`Follow-up for ${task.businessName} marked done.`);
      window.dispatchEvent(new Event(SALES_FOLLOW_UPS_CHANGED));
      await loadAgent();
      if (selected?.id === task.leadId) setDrawerToken(token => token + 1);
    } catch (cause) { setAgentError(cause instanceof Error ? cause.message : "Could not update the follow-up."); }
    finally { setAgentBusy(false); }
  }

  const counts = useMemo(() => {
    const result: Record<string, number> = { all: leads.length };
    for (const stage of ALL_STAGES) result[stage] = 0;
    for (const lead of leads) result[lead.stage] = (result[lead.stage] ?? 0) + 1;
    return result;
  }, [leads]);
  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    return leads.filter(lead => (tab === "all" || lead.stage === tab)
      && (!query || [lead.businessName, lead.contactName, lead.phone, lead.email, lead.tradeType, lead.location, lead.source].some(value => value?.toLowerCase().includes(query))));
  }, [leads, tab, search]);
  const followUpState = (task: DueTask) => task.status === "due" || task.status === "failed" ? "Due now" : new Date(task.dueAt).getTime() <= agentLoadedAt ? "Due" : "Upcoming";
  const staffTasks = dueTasks.filter(task => !isAutomaticCallbackTask(task));
  const dueCount = staffTasks.filter(task => followUpState(task) !== "Upcoming").length;
  const inPipeline = counts.screen + counts.qualify + counts.demo + counts.trial;
  const won = counts.paid + counts.active;
  const overdueCount = leads.filter(lead => new Date(lead.nextActionAt).getTime() < loadedAt).length;
  const agentStatus = !agent ? (agentError ? "Unavailable" : "Checking…") : agent.paused ? "Paused" : "Running";

  return <div>
    {message ? <div role="status" aria-live="polite" className="mb-4 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 font-body text-[13px] text-emerald-800">
      <Icon name="check_circle" className="text-[18px]" /><span className="flex-1">{message}</span>
      <button type="button" className="rounded p-0.5 hover:bg-emerald-100" aria-label="Dismiss" onClick={() => setMessage("")}><Icon name="close" className="text-[16px]" /></button>
    </div> : null}

    <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="font-body text-[12px] text-on-surface-variant sm:flex-1">
        {loading && !loadedAt ? "Loading leads…" : `${leads.length} ${leads.length === 1 ? "lead" : "leads"}${cursor ? " loaded" : ""} · ${overdueCount} overdue · tap a lead to open its details`}
      </p>
      <div className="flex w-full shrink-0 gap-2 sm:w-auto">
        <button type="button" className={`${secondaryButtonClass} flex-1 sm:flex-none`} disabled={loading} onClick={() => { void load(); void loadAgent(); }}><Icon name="refresh" className={`text-[16px] ${loading ? "animate-spin" : ""}`} />Refresh</button>
        <button type="button" className={`${primaryButtonClass} flex-1 sm:flex-none`} onClick={() => openForm(null)}><Icon name="add" className="text-[16px]" />Add lead</button>
      </div>
    </div>

    <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard icon="smart_toy" label="Sales Agent" value={agentStatus} tone={agent?.paused ? "amber" : "default"}
        detail={agent ? `Calls ${anyNumber && agent.outboundEnabled && agent.workerEnabled ? "on" : "off"} · Australian numbers · voice ${agent.bridgeConfigured ? "connected" : "not connected"}` : agentError || undefined}>
        {agent ? <button type="button" className={`${agent.paused ? primaryButtonClass : secondaryButtonClass} mt-1 !py-1.5`} disabled={agentBusy} onClick={togglePaused}><Icon name={agent.paused ? "play_arrow" : "pause"} className="text-[16px]" />{agent.paused ? "Resume" : "Pause"}</button> : null}
      </StatCard>
      <StatCard icon="notifications_active" label="Follow-ups due" value={String(dueCount)} tone={dueCount > 0 ? "amber" : "default"} detail={staffTasks.length > dueCount ? `${staffTasks.length - dueCount} upcoming` : "Booked by the Sales Agent on calls"} />
      <StatCard icon="filter_alt" label="In the pipeline" value={String(inPipeline)} detail={`${counts.trial} on trial · ${counts.demo} at demo`} />
      <StatCard icon="workspace_premium" label="Won" value={String(won)} tone={won > 0 ? "green" : "default"} detail={`${counts.paid} paid · ${counts.active} active`} />
    </div>

    {agent && agent.releaseHold !== undefined && (
      <ul aria-label="Why calls may be on hold" className="mb-4 flex flex-wrap gap-2 font-body text-[12px] text-on-surface-variant">
        {[
          { ok: agent.releaseHold === false, text: agent.releaseHold ? "Release hold on: no calls" : "Release hold off" },
          { ok: true, text: agent.callingWindow === "anytime" ? "Sales calls: any time, any day (testing)" : agent.callingWindow === "standard" ? "Sales calls: weekdays 9am to 8pm, Saturday 9am to 5pm" : "Sales calls: weekdays 9am to 5pm" },
          { ok: Boolean(agent.holidayYearsConfirmed?.length), text: agent.holidayYearsConfirmed?.length ? `Holiday dates confirmed: ${agent.holidayYearsConfirmed.join(", ")}` : "Holiday dates: none confirmed" },
          { ok: agent.campaignConfigured === true, text: agent.campaignConfigured ? "Campaign details set" : "Campaign details missing" },
          { ok: agent.recordingMode === "on", text: agent.recordingMode === "on" ? "Recording on (approved)" : "Recording off" },
          ...(agent.dncrRequired === undefined ? [] : [{ ok: agent.dncrRequired === false, text: agent.dncrRequired ? "Do Not Call check: needed before each call" : "Do Not Call check: not needed" }]),
        ].map(chip => (
          <li key={chip.text} className="inline-flex items-center gap-1 rounded-full border border-outline-variant/60 bg-surface-container-low px-2.5 py-1">
            <Icon name={chip.ok ? "check_circle" : "info"} className={`text-[14px] ${chip.ok ? "text-primary" : "text-tertiary"}`} />{chip.text}
          </li>
        ))}
      </ul>
    )}

    <DemoTimesPanel api={api} agent={agent} onMessage={setMessage} />
    <HolidaysPanel api={api} onMessage={setMessage} onChanged={() => void loadAgent()} />
    <BlockedContactsPanel api={api} revision={loadedAt} onMessage={setMessage} onChanged={() => load()} />
    <PilotControlsPanel api={api} onMessage={setMessage} onChanged={() => void loadAgent()} />

    <p className="mb-4 flex items-start gap-2 rounded-xl border border-outline-variant/60 bg-surface-container-low px-4 py-2.5 font-body text-[12px] text-on-surface-variant">
      <Icon name="info" className="mt-px text-[16px] text-primary" />{anyNumber
        ? "Calls are a controlled feature: a super admin approves initial calls, customer-requested callbacks follow the agreed time, and opt-outs are always honoured. Only Australian numbers are dialled."
        : "Calls to phone numbers are switched off in Command Center, so nothing is dialled. Campaigns are not available."}
    </p>

    {agentError && agent ? <div role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 font-body text-[13px] text-rose-700">{agentError}</div> : null}
    {error ? <div role="alert" className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 font-body text-[13px] text-rose-700">{error}<button type="button" className="font-semibold underline" disabled={loading} onClick={() => void load()}>Try again</button></div> : null}

    <div role="tablist" aria-label="Sales sections" className="mb-5 flex gap-1 rounded-xl border border-outline-variant/60 bg-surface-container-low p-1">
      {([{ id: "leads", label: "Leads", icon: "groups" }, { id: "scheduled", label: "Scheduled calls", icon: "event" }, { id: "history", label: "Recordings & responses", icon: "graphic_eq" }, { id: "coaching", label: "Coaching", icon: "school" }, { id: "offers", label: "Offers", icon: "sell" }] as const).map(item => <button
        key={item.id} id={`sales-tab-${item.id}`} type="button" role="tab" aria-selected={salesView === item.id} aria-controls={`sales-panel-${item.id}`} tabIndex={salesView === item.id ? 0 : -1}
        onClick={() => setSalesView(item.id)}
        onKeyDown={event => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const views = ["leads", "scheduled", "history", "coaching", "offers"] as const;
          const next = event.key === "Home" ? views[0] : event.key === "End" ? views[4] : views[(views.indexOf(salesView) + (event.key === "ArrowRight" ? 1 : views.length - 1)) % views.length];
          setSalesView(next); document.getElementById(`sales-tab-${next}`)?.focus();
        }}
        className={`inline-flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-3 font-body text-[13px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-primary ${salesView === item.id ? "bg-primary text-on-primary shadow-sm" : "text-on-surface-variant hover:bg-surface-container-lowest hover:text-on-surface"}`}>
        <Icon name={item.icon} className="text-[18px]" />{item.label}
      </button>)}
    </div>

    {salesView === "history" ? <div id="sales-panel-history" role="tabpanel" aria-labelledby="sales-tab-history" tabIndex={0}>
      <SalesCallHistory api={api} revision={loadedAt} onOpen={inspect} onCoach={openTranscriptInCoaching} />
    </div> : null}
    {salesView === "scheduled" ? <div id="sales-panel-scheduled" role="tabpanel" aria-labelledby="sales-tab-scheduled" tabIndex={0}>
      <ScheduledCalls api={api} revision={loadedAt} onOpen={inspect} />
    </div> : null}
    {salesView === "offers" ? <div id="sales-panel-offers" role="tabpanel" aria-labelledby="sales-tab-offers" tabIndex={0}>
      <OffersPanel />
    </div> : null}
    {salesView === "coaching" ? <div id="sales-panel-coaching" role="tabpanel" aria-labelledby="sales-tab-coaching" tabIndex={0}>
      <SalesCoachingPanel api={api} onOpenCallHistory={() => setSalesView("history")} seed={coachingSeed} onSeedConsumed={consumeCoachingSeed} />
    </div> : null}

    {salesView === "leads" ? <div id="sales-panel-leads" role="tabpanel" aria-labelledby="sales-tab-leads" tabIndex={0}>
    {staffTasks.length > 0 ? <section aria-labelledby="sales-follow-ups" className="mb-4 rounded-xl border border-amber-200 bg-amber-50/50 p-4 sm:p-5">
      <h2 id="sales-follow-ups" className="flex items-center gap-2 font-display text-[15px] font-semibold text-on-surface"><Icon name="notifications_active" className="text-[18px] text-amber-700" />Follow-ups</h2>
      <ul className="mt-3 space-y-2">{staffTasks.map(task => {
        const lead = leads.find(item => item.id === task.leadId), state = followUpState(task);
        return <li key={task.id} className="flex flex-col gap-3 rounded-lg border border-outline-variant/60 bg-surface-container-lowest p-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="font-body text-[14px] font-semibold text-on-surface">{task.businessName} <span className={`ml-1 rounded-full px-2 py-0.5 font-body text-[10px] font-bold uppercase tracking-wider ${state === "Upcoming" ? "bg-surface-container-low text-on-surface-variant" : "bg-amber-100 text-amber-800"}`}>{state}</span></p>
            <p className="font-body text-[12px] text-on-surface-variant">{formatDateTime(task.dueAt)} (your time) · {task.notes || "Follow-up call"} · {task.createdBy === "ai" ? "booked on a call" : "added by staff"}</p>
          </div>
          <div className="flex shrink-0 gap-2">
            {lead ? <button type="button" className={secondaryButtonClass} onClick={() => inspect(lead)}>Open lead</button> : null}
            <button type="button" className={primaryButtonClass} disabled={agentBusy} onClick={() => void completeTask(task)}><Icon name="check" className="text-[16px]" />Done</button>
          </div>
        </li>;
      })}</ul>
    </section> : null}

    <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center">
      <div role="tablist" aria-label="Filter leads by stage" className="flex min-w-0 flex-1 gap-1 overflow-x-auto rounded-xl border border-outline-variant/60 bg-surface-container-low p-1">
        {(["all", ...ALL_STAGES] as Tab[]).map(id => {
          const active = tab === id;
          return <button key={id} type="button" role="tab" aria-selected={active} onClick={() => setTab(id)}
            className={`inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 font-body text-[12px] font-bold transition-colors ${active ? "bg-primary text-on-primary shadow-sm" : "text-on-surface-variant hover:bg-surface-container-lowest hover:text-on-surface"}`}>
            {id === "all" ? "All" : STAGE_LABELS[id]}
            <span className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] ${active ? "bg-on-primary/15 text-on-primary" : "bg-surface-container-lowest text-on-surface-variant"}`}>{counts[id] ?? 0}</span>
          </button>;
        })}
      </div>
      <label className="relative block lg:w-72">
        <span className="sr-only">Search leads</span>
        <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-on-surface-variant" />
        <input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search leads"
          className="w-full rounded-xl border border-outline-variant/60 bg-surface-container-lowest py-2.5 pl-10 pr-3 font-body text-[14px] text-on-surface placeholder:text-on-surface-variant/55 focus:border-primary/40 focus:outline-none focus:ring-2 focus:ring-primary/10" />
      </label>
    </div>

    <section aria-label="Sales leads" aria-busy={loading}>
      {loading && leads.length === 0 ? <ul className="space-y-3" aria-hidden="true">{[0, 1, 2].map(index => <li key={index} className="h-[132px] animate-pulse rounded-xl border border-outline-variant/40 bg-surface-container-low" />)}</ul> : null}
      {!loading && !error && leads.length === 0 ? <div className="rounded-xl border border-dashed border-outline-variant/60 bg-surface-container-lowest px-5 py-10 text-center">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-primary-fixed text-primary"><Icon name="person_search" className="text-[26px]" /></span>
        <p className="mt-3 font-display text-[17px] font-semibold text-on-surface">No Trade prospects yet</p>
        <p className="mt-1 font-body text-[13px] text-on-surface-variant">Add your first lead and agree the next thing to do.</p>
        <button type="button" className={`${primaryButtonClass} mt-4`} onClick={() => openForm(null)}><Icon name="add" className="text-[16px]" />Add lead</button>
      </div> : null}
      {leads.length > 0 && visible.length === 0 ? <div className="rounded-xl border border-dashed border-outline-variant/60 bg-surface-container-lowest px-5 py-8 text-center">
        <p className="font-display text-[16px] font-semibold text-on-surface">No leads match</p>
        <p className="mt-1 font-body text-[13px] text-on-surface-variant">{search ? "Try another search, or " : ""}choose another stage.</p>
      </div> : null}
      {visible.length > 0 ? <ul className="space-y-3">{visible.map(lead => <li key={lead.id}><LeadCard lead={lead} now={loadedAt} open={selected?.id === lead.id} onOpen={() => inspect(lead)} /></li>)}</ul> : null}
      {cursor ? <div className="mt-4 flex justify-center"><button type="button" className={secondaryButtonClass} disabled={loading} onClick={() => void load(cursor)}>{loading ? "Loading…" : "Load more leads"}</button></div> : null}
      {loadedAt ? <p className="mt-3 text-center font-body text-[11px] text-on-surface-variant">Last refreshed {new Date(loadedAt).toLocaleTimeString()}</p> : null}
    </section>

    <div className="mt-6"><TradeSalesSyncPanel leads={leads} onChanged={text => { setMessage(text); void load(); }} /></div>
    </div> : null}

    <AnimatePresence>
      {selected ? <LeadDetailDrawer key={`${selected.id}:${drawerToken}`} lead={selected} api={api} now={loadedAt} anyNumber={anyNumber} callingWindow={agent?.callingWindow === "standard" ? "standard" : "pilot"} onClose={closeDrawer}
        onEdit={lead => openForm(lead)} onDelete={deleteLead} onLeadChanged={leadChanged} onMessage={setMessage} /> : null}
    </AnimatePresence>

    {form ? <LeadFormModal key={form.key} lead={form.lead} api={api} anyNumber={anyNumber} onClose={() => setForm(null)}
      onSaved={lead => { setForm(null); inspect(lead); setMessage(`${lead.businessName} saved.`); void load(); }} /> : null}

    <DeleteConfirmModal stacked open={!!confirm} title={confirm?.title ?? ""} description={confirm?.description ?? ""} confirmLabel={confirm?.confirmLabel} cancelLabel="Keep it"
      isLoading={confirmBusy} onCancel={() => { if (!confirmBusy) setConfirm(null); }} onConfirm={() => void runConfirm()} />
  </div>;
}
