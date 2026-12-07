"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth/auth-context";
import { SALES_FOLLOW_UPS_CHANGED } from "@/lib/sales/use-due-follow-ups";
import { TradeSalesSyncPanel } from "./trade-sales-sync-panel";

type LeadInput = { businessName: string; contactName: string; email: string; phone: string; tradeType: string; location: string; timezone: string; source: string; notes: string; nextAction: string; nextActionAt: string };
type Lead = LeadInput & { id: string; version: number; createdAt: string; updatedAt: string; stage: string; nextActionTimezone?: string; nextActionTaskId?: string; pendingCallPlanId?: string | null };
type CallPlan = { id: string; state: "PENDING_REVIEW" | "APPROVED" | "DIAL_REQUESTED" | "ANSWERED" | "NO_ANSWER" | "FAILED" | "UNKNOWN" | "CANCELLED"; dueAt: string; timezone: string; reason: string; eligibility: "UNVERIFIED" | "TEST_APPROVED"; dialled: boolean };
type Timeline = {
  stageChanges: { at: string; from: string; to: string; by: string; reason: string }[];
  callOutcomes: { at: string; outcome: string; summary: string }[];
  tasks: { id: string; type: string; dueAt: string; status: string; notes: string; createdBy: string }[];
  activity: { at: string; action: string; by: string }[];
};
type AgentSettings = { paused: boolean; updatedAt: string | null; outboundEnabled: boolean; workerEnabled: boolean; testNumbersConfigured: number; bridgeConfigured: boolean };
type DueTask = { id: string; leadId: string; businessName: string; type: string; dueAt: string; status: string; notes: string; createdBy: string };
type LinkedBusiness = { id: string; businessName: string; status: string; billingStatus: string; linkSource: "signup_link" | "manual" | "unknown"; linkedAt: string | null; events: Partial<Record<"trial" | "paid" | "active", "sent" | "queued">> };
type LinkState = { business: LinkedBusiness | null; eventsEnabled: boolean };
type BusinessChoice = { id: string; businessName: string; status: string; linked: boolean };
const EVENT_LABELS = { trial: "Trial", paid: "Paid", active: "Active" } as const;
/** Stages a person can set. Paid and active come only from signed Trade account events. */
const STAFF_STAGES = ["screen", "qualify", "demo", "trial", "lost"] as const;
const STAGE_LABELS: Record<string, string> = { screen: "Screen", qualify: "Qualify", demo: "Demo", trial: "Trial", paid: "Paid", active: "Active", lost: "Lost" };
const BY_LABELS: Record<string, string> = { human: "staff", ai: "Sales Agent", product_event: "Trade account", system: "system" };
const ACTIVITY_LABELS: Record<string, string> = {
  "lead.created": "Lead added", "lead.updated": "Lead edited", "lead.deleted": "Lead deleted",
  "call_plan.created": "Call plan saved for review", "call_plan.approved": "Test call approved", "call_plan.cancelled": "Call plan cancelled",
  "call_plan.deleted": "Call plan deleted", "call_plan.dialled": "Test call dialled", "call_plan.stopped": "Test call stopped by a safety check",
  "qualification.saved": "Answers saved on a call", "call.outcome": "Call outcome saved", "follow_up.scheduled": "Follow-up booked on a call",
  "contact.suppressed": "Asked not to be called again", "task.reminder": "Follow-up became due", "task.done": "Follow-up marked done",
  "task.reminder_email": "Follow-up reminder emailed to the Sales team",
  "product_event": "Trade account update", "product_event.superseded": "Earlier unmatched account update settled",
};
const OUTCOME_LABELS: Record<string, string> = {
  interested: "Interested", not_interested: "Not interested", call_back_later: "Call back later", wrong_person: "Wrong person",
  no_decision: "No decision yet", voicemail: "Voicemail", other: "Other",
};
const blank = (): LeadInput => ({ businessName: "", contactName: "", email: "", phone: "", tradeType: "", location: "", timezone: "Australia/Sydney", source: "", notes: "", nextAction: "Review lead eligibility", nextActionAt: "" });
const fields: { key: keyof LeadInput; label: string; type?: string; required?: boolean; placeholder?: string }[] = [
  { key: "businessName", label: "Business name", required: true }, { key: "contactName", label: "Contact name" },
  { key: "email", label: "Email", type: "email" }, { key: "phone", label: "Phone (international format)", placeholder: "+61412345678" },
  { key: "tradeType", label: "Trade", required: true }, { key: "location", label: "Service area / location", required: true },
  { key: "timezone", label: "Business timezone", required: true }, { key: "source", label: "Lead source", required: true },
  { key: "nextAction", label: "Next action", required: true }, { key: "nextActionAt", label: "Due date and time (your local time)", type: "datetime-local", required: true },
];
const inputClass = "w-full rounded-xl border border-outline-variant bg-surface-container-lowest px-3 py-2.5 text-sm text-on-surface outline-none focus:border-primary focus:ring-2 focus:ring-primary/15 disabled:opacity-60";
const buttonClass = "inline-flex h-10 items-center justify-center rounded-lg border border-outline-variant bg-surface-container-lowest px-4 text-[13px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const primaryButtonClass = "inline-flex h-10 items-center justify-center rounded-lg bg-primary px-4 text-[13px] font-semibold text-on-primary shadow-md shadow-primary/20 transition-colors hover:bg-primary/90 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
function localDate(value: string) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function businessDate(value: string, timezone: string) {
  return new Intl.DateTimeFormat("en-AU", { timeZone: timezone, dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

export function TradeSalesBoard() {
  const { user } = useAuth();
  const [leads, setLeads] = useState<Lead[]>([]), [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true), [saving, setSaving] = useState(false), [error, setError] = useState("");
  const [message, setMessage] = useState(""), [loadedAt, setLoadedAt] = useState(0);
  const [editing, setEditing] = useState<Lead | "new" | null>(null), [selected, setSelected] = useState<Lead | null>(null), [draft, setDraft] = useState<LeadInput>(blank);
  const [callPlans, setCallPlans] = useState<CallPlan[]>([]), [planTime, setPlanTime] = useState(""), [planReason, setPlanReason] = useState(""), [planBusy, setPlanBusy] = useState(false), [planError, setPlanError] = useState("");
  const [testContactConfirmed, setTestContactConfirmed] = useState(false);
  const [timeline, setTimeline] = useState<Timeline | null>(null), [timelineError, setTimelineError] = useState("");
  const [stageDraft, setStageDraft] = useState(""), [stageReason, setStageReason] = useState("");
  const [agent, setAgent] = useState<AgentSettings | null>(null), [dueTasks, setDueTasks] = useState<DueTask[]>([]), [agentError, setAgentError] = useState(""), [agentBusy, setAgentBusy] = useState(false), [agentLoadedAt, setAgentLoadedAt] = useState(0);
  const [link, setLink] = useState<LinkState | null>(null), [linkError, setLinkError] = useState(""), [linkBusy, setLinkBusy] = useState(false);
  const [linkSearch, setLinkSearch] = useState(""), [linkChoices, setLinkChoices] = useState<BusinessChoice[] | null>(null);
  const requestKey = useRef("");
  const planRequestKey = useRef("");
  const request = useCallback(async (path: string, options?: RequestInit) => {
    if (!user) throw new Error("Sign in again to access sales.");
    const response = await fetch(`/api/sales/leads${path}`, { ...options, cache: "no-store", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` } });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Sales request failed.");
    return body;
  }, [user]);
  const callPlanRequest = useCallback(async (leadId: string, path = "", options?: RequestInit) => {
    if (!user) throw new Error("Sign in again to access sales.");
    const response = await fetch(`/api/sales/call-plans/${leadId}${path}`, { ...options, cache: "no-store", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` } });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Call plan request failed.");
    return body;
  }, [user]);
  const agentRequest = useCallback(async (path: string, options?: RequestInit) => {
    if (!user) throw new Error("Sign in again to access sales.");
    const response = await fetch(`/api/sales/agent/${path}`, { ...options, cache: "no-store", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` } });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Sales Agent request failed.");
    return body;
  }, [user]);
  const linkRequest = useCallback(async (path: string, options?: RequestInit) => {
    if (!user) throw new Error("Sign in again to access sales.");
    const response = await fetch(`/api/sales/links${path}`, { ...options, cache: "no-store", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` } });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Trade account request failed.");
    return body;
  }, [user]);
  const loadLink = useCallback(async (leadId: string) => {
    try { setLinkError(""); setLink(await linkRequest(`/${leadId}`)); }
    catch (cause) { setLinkError(cause instanceof Error ? cause.message : "Could not check the linked business."); }
  }, [linkRequest]);
  const loadAgent = useCallback(async () => {
    try {
      const [settings, tasks] = await Promise.all([agentRequest("settings"), agentRequest("tasks")]);
      setAgent(settings); setDueTasks(tasks.tasks); setAgentError(""); setAgentLoadedAt(Date.now());
    } catch (cause) { setAgentError(cause instanceof Error ? cause.message : "Could not load the Sales Agent status."); }
  }, [agentRequest]);
  const loadTimeline = useCallback(async (leadId: string) => {
    try { setTimelineError(""); setTimeline(await request(`/${leadId}/timeline`)); }
    catch (cause) { setTimelineError(cause instanceof Error ? cause.message : "Could not load the lead history."); }
  }, [request]);
  const loadPlans = useCallback(async (leadId: string) => {
    try { setPlanError(""); setCallPlans((await callPlanRequest(leadId)).callPlans); }
    catch (cause) { setPlanError(cause instanceof Error ? cause.message : "Could not load call plans."); }
  }, [callPlanRequest]);
  const load = useCallback(async (after?: string) => {
    setLoading(true); setError("");
    try {
      const body = await request(after ? `?cursor=${encodeURIComponent(after)}` : "");
      setLeads(previous => after ? [...previous, ...body.leads] : body.leads);
      if (!after) setSelected(previous => previous ? body.leads.find((lead: Lead) => lead.id === previous.id) ?? previous : null);
      setCursor(body.nextCursor); setLoadedAt(Date.now());
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load leads."); }
    finally { setLoading(false); }
  }, [request]);
  useEffect(() => {
    let active = true;
    void request("").then(body => {
      if (!active) return;
      setLeads(body.leads); setCursor(body.nextCursor); setLoadedAt(Date.now()); setLoading(false);
    }).catch(cause => {
      if (!active) return;
      setError(cause instanceof Error ? cause.message : "Could not load leads."); setLoading(false);
    });
    return () => { active = false; };
  }, [request]);
  useEffect(() => {
    let active = true;
    void Promise.all([agentRequest("settings"), agentRequest("tasks")]).then(([settings, tasks]) => {
      if (!active) return;
      setAgent(settings); setDueTasks(tasks.tasks); setAgentLoadedAt(Date.now());
    }).catch(cause => {
      if (active) setAgentError(cause instanceof Error ? cause.message : "Could not load the Sales Agent status.");
    });
    return () => { active = false; };
  }, [agentRequest]);
  function open(lead?: Lead) {
    setError(""); setMessage(""); requestKey.current = crypto.randomUUID(); planRequestKey.current = crypto.randomUUID();
    setEditing(lead ?? "new");
    setDraft(lead ? { businessName: lead.businessName, contactName: lead.contactName, email: lead.email, phone: lead.phone, tradeType: lead.tradeType, location: lead.location, timezone: lead.timezone, source: lead.source, notes: lead.notes, nextAction: lead.nextAction, nextActionAt: localDate(lead.nextActionAt) } : blank());
  }
  function inspect(lead: Lead) {
    setSelected(lead); setEditing(null); setError(""); setCallPlans([]); setPlanTime(""); setPlanReason(""); setTestContactConfirmed(false);
    setTimeline(null); setStageDraft(""); setStageReason(""); planRequestKey.current = crypto.randomUUID();
    setLink(null); setLinkError(""); setLinkSearch(""); setLinkChoices(null);
    void loadPlans(lead.id); void loadTimeline(lead.id); void loadLink(lead.id);
  }
  async function copySignUpLink() {
    if (!selected) return;
    const url = `${window.location.origin}/onboard?salesRef=${selected.id}`;
    try { await navigator.clipboard.writeText(url); setMessage(`Sign-up link for ${selected.businessName} copied.`); }
    catch { window.prompt("Copy this sign-up link:", url); }
  }
  async function findBusinesses(event: React.FormEvent) {
    event.preventDefault(); if (linkBusy) return;
    setLinkBusy(true); setLinkError("");
    try { setLinkChoices((await linkRequest(`?search=${encodeURIComponent(linkSearch.trim())}`)).businesses); }
    catch (cause) { setLinkError(cause instanceof Error ? cause.message : "Could not search businesses."); }
    finally { setLinkBusy(false); }
  }
  async function linkBusiness(choice: { id: string; businessName: string; linked?: boolean }) {
    if (!selected || linkBusy) return;
    // A business linked to another lead moves only when the person confirms it. That lead keeps its stage.
    if (choice.linked && !window.confirm(`${choice.businessName} is linked to another lead. Move it to ${selected.businessName}? The other lead keeps the stage it reached.`)) return;
    setLinkBusy(true); setLinkError("");
    try {
      const body = await linkRequest(`/${selected.id}`, { method: "PUT", body: JSON.stringify({ businessId: choice.id, ...(choice.linked ? { replace: true } : {}) }) });
      setLink(previous => ({ business: body.business, eventsEnabled: previous?.eventsEnabled ?? false })); setLinkChoices(null); setLinkSearch("");
      setMessage(body.changed ? `${choice.businessName} linked to this lead.` : `Account events checked again for ${choice.businessName}.`);
      await Promise.all([load(), loadTimeline(selected.id)]);
    } catch (cause) { setLinkError(cause instanceof Error ? cause.message : "Could not link the business."); }
    finally { setLinkBusy(false); }
  }
  async function unlinkBusiness() {
    if (!selected || !link?.business || linkBusy) return;
    if (!window.confirm(`Unlink ${link.business.businessName} from this lead? The lead keeps its stage; nothing more is sent from that business.`)) return;
    setLinkBusy(true); setLinkError("");
    try { await linkRequest(`/${selected.id}`, { method: "DELETE" }); setLink({ business: null, eventsEnabled: link.eventsEnabled }); setMessage("Business unlinked."); }
    catch (cause) { setLinkError(cause instanceof Error ? cause.message : "Could not unlink the business."); }
    finally { setLinkBusy(false); }
  }
  async function changeStage(event: React.FormEvent) {
    event.preventDefault(); if (!selected || saving || !stageDraft) return;
    setSaving(true); setError("");
    try {
      const body = await request(`/${selected.id}`, { method: "PATCH", body: JSON.stringify({ expectedVersion: selected.version, stage: stageDraft, stageReason }) });
      setSelected(body.lead); setStageDraft(""); setStageReason(""); setMessage(`${body.lead.businessName} moved to ${STAGE_LABELS[body.lead.stage] ?? body.lead.stage}.`);
      await Promise.all([load(), loadTimeline(selected.id)]);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not change the stage."); }
    finally { setSaving(false); }
  }
  async function togglePaused() {
    if (!agent || agentBusy) return;
    if (!agent.paused && !window.confirm("Pause the Sales Agent? Test calls and AI updates stop until you resume. Opt-outs are still honoured.")) return;
    setAgentBusy(true); setAgentError("");
    try { setAgent(await agentRequest("settings/pause", { method: "POST", body: JSON.stringify({ paused: !agent.paused }) })); setMessage(agent.paused ? "Sales Agent resumed." : "Sales Agent paused."); }
    catch (cause) { setAgentError(cause instanceof Error ? cause.message : "Could not change the Sales Agent."); }
    finally { setAgentBusy(false); }
  }
  async function completeTask(task: DueTask) {
    if (agentBusy) return;
    setAgentBusy(true); setAgentError("");
    try {
      await agentRequest(`tasks/${task.id}/done`, { method: "POST" }); setMessage(`Follow-up for ${task.businessName} marked done.`);
      window.dispatchEvent(new Event(SALES_FOLLOW_UPS_CHANGED));
      await Promise.all([loadAgent(), selected?.id === task.leadId ? loadTimeline(task.leadId) : Promise.resolve()]);
    } catch (cause) { setAgentError(cause instanceof Error ? cause.message : "Could not update the follow-up."); }
    finally { setAgentBusy(false); }
  }
  async function saveCallPlan(event: React.FormEvent) {
    event.preventDefault(); if (!selected || planBusy) return;
    setPlanBusy(true); setPlanError("");
    try {
      await callPlanRequest(selected.id, "", { method: "POST", body: JSON.stringify({ requestKey: planRequestKey.current, expectedLeadVersion: selected.version, localDateTime: planTime, timezone: selected.timezone, reason: planReason }) });
      setMessage("Call plan saved for review. No call will be placed."); setPlanTime(""); setPlanReason(""); planRequestKey.current = crypto.randomUUID();
      await Promise.all([load(), loadPlans(selected.id)]);
    } catch (cause) { setPlanError(cause instanceof Error ? cause.message : "Could not save the call plan."); }
    finally { setPlanBusy(false); }
  }
  async function cancelPlan(planId: string) {
    if (!selected || planBusy) return;
    setPlanBusy(true); setPlanError("");
    try { await callPlanRequest(selected.id, `/${planId}/cancel`, { method: "POST" }); setMessage("Call plan cancelled."); await Promise.all([load(), loadPlans(selected.id)]); }
    catch (cause) { setPlanError(cause instanceof Error ? cause.message : "Could not cancel the call plan."); }
    finally { setPlanBusy(false); }
  }
  async function deletePlan(plan: CallPlan) {
    if (!selected || planBusy || !window.confirm("Delete this call plan from the Sales tab?")) return;
    setPlanBusy(true); setPlanError("");
    try { await callPlanRequest(selected.id, `/${plan.id}`, { method: "DELETE" }); setMessage("Call plan deleted."); await Promise.all([load(), loadPlans(selected.id)]); }
    catch (cause) { setPlanError(cause instanceof Error ? cause.message : "Could not delete the call plan."); }
    finally { setPlanBusy(false); }
  }
  async function deleteLead(lead: Lead) {
    if (saving || !window.confirm(`Delete ${lead.businessName} from Sales? Call history and audit records will be retained.`)) return;
    setSaving(true); setError("");
    try { await request(`/${lead.id}`, { method: "DELETE", body: JSON.stringify({ expectedVersion: lead.version }) }); setSelected(null); setEditing(null); setCallPlans([]); setMessage(`${lead.businessName} deleted.`); await load(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not delete the lead."); }
    finally { setSaving(false); }
  }
  async function approvePlan(planId: string) {
    if (!selected || !testContactConfirmed || planBusy) return;
    setPlanBusy(true); setPlanError("");
    try { await callPlanRequest(selected.id, `/${planId}/approve`, { method: "POST", body: JSON.stringify({ expectedLeadVersion: selected.version, testContactConfirmed: true }) }); setMessage("Test call approved. The worker will recheck eligibility when due."); setTestContactConfirmed(false); await Promise.all([load(), loadPlans(selected.id)]); }
    catch (cause) { setPlanError(cause instanceof Error ? cause.message : "Could not approve the test call."); }
    finally { setPlanBusy(false); }
  }
  async function save(event: React.FormEvent) {
    event.preventDefault(); if (!editing) return;
    if (!draft.phone && !draft.email) { setError("Provide a phone number or email."); return; }
    setSaving(true); setError("");
    try {
      const lead = { ...draft, nextActionAt: new Date(draft.nextActionAt).toISOString() };
      const body = await request(editing === "new" ? "" : `/${editing.id}`, {
        method: editing === "new" ? "POST" : "PATCH",
        body: JSON.stringify(editing === "new" ? { requestKey: requestKey.current, lead } : { expectedVersion: editing.version, lead }),
      });
      // Open the saved lead the same way as "View lead", so its history and linked business load (and a
      // previously viewed lead's history, link or plan draft is never shown under this one).
      inspect(body.lead); setMessage(`${body.lead.businessName} saved.`); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save lead. Your draft is still here."); }
    finally { setSaving(false); }
  }
  return <div className="space-y-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-on-surface-variant">{loading ? "Loading leads…" : `${leads.length} ${leads.length === 1 ? "prospect" : "prospects"} loaded`}</p>
      <div className="flex gap-2"><button className={buttonClass} disabled={loading || saving} onClick={() => void load()}><span className="material-symbols-outlined mr-1 text-[18px]" aria-hidden="true">refresh</span>Refresh leads</button><button className={primaryButtonClass} disabled={saving} onClick={() => open()}><span className="material-symbols-outlined mr-1 text-[18px]" aria-hidden="true">add</span>Add lead</button></div>
    </div>
    <div className="flex items-start gap-3 rounded-xl border border-tertiary/30 bg-tertiary-fixed px-4 py-3 text-sm text-on-tertiary-fixed-variant"><span className="material-symbols-outlined text-[20px]" aria-hidden="true">info</span>Trade Sales outbound calling is a controlled test feature. A call plan does not authorise outreach; a super admin must approve an allowlisted test contact, and the backend must be configured before any call can be placed. Campaigns are not available.</div>
    <section aria-labelledby="sales-agent-heading" className="rounded-xl border border-outline-variant bg-surface-container-lowest p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h2 id="sales-agent-heading" className="font-display text-lg font-semibold text-on-surface">Sales Agent</h2>
          <p className="mt-1 text-sm text-on-surface-variant">{!agent ? (agentError ? "Status unavailable." : "Checking status…") : agent.paused ? "Paused. Test calls and AI updates are stopped; opt-outs are still honoured." : "Running."}</p>
          {agent && <p className="mt-1 text-xs text-on-surface-variant">Test calls {agent.outboundEnabled && agent.workerEnabled ? "on" : "off"} · {agent.testNumbersConfigured} test {agent.testNumbersConfigured === 1 ? "number" : "numbers"} · Voice bridge {agent.bridgeConfigured ? "connected" : "not connected"}</p>}</div>
        <div className="flex gap-2"><button type="button" className={buttonClass} disabled={agentBusy} onClick={() => void loadAgent()}>Refresh</button>{agent && <button type="button" className={agent.paused ? primaryButtonClass : buttonClass} disabled={agentBusy} onClick={() => void togglePaused()}>{agent.paused ? "Resume Sales Agent" : "Pause Sales Agent"}</button>}</div>
      </div>
      {agentError && <p role="alert" className="mt-3 text-sm text-error">{agentError}</p>}
      <h3 className="mt-4 text-sm font-medium text-on-surface">Follow-ups</h3>
      {dueTasks.length === 0 ? <p className="mt-1 text-sm text-on-surface-variant">No follow-ups waiting.</p> : <ul className="mt-2 space-y-2">{dueTasks.map(task => {
        const lead = leads.find(item => item.id === task.leadId);
        const label = task.status === "due" || task.status === "failed" ? "Due now" : new Date(task.dueAt).getTime() <= agentLoadedAt ? "Due" : "Upcoming";
        return <li key={task.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-variant p-3 text-sm">
          <span><strong>{task.businessName}</strong> · <span className={label === "Upcoming" ? "text-on-surface-variant" : "text-tertiary"}>{label}</span> · {new Date(task.dueAt).toLocaleString()} (your local time)<br /><span className="text-on-surface-variant">{task.notes || "Follow-up call"} · {task.createdBy === "ai" ? "Booked on a call" : "Added by staff"}</span></span>
          <div className="flex gap-2">{lead && <button type="button" className={buttonClass} onClick={() => inspect(lead)}>View lead</button>}<button type="button" className={buttonClass} disabled={agentBusy} onClick={() => void completeTask(task)}>Mark done</button></div>
        </li>;
      })}</ul>}
    </section>
    <TradeSalesSyncPanel leads={leads} onChanged={text => { setMessage(text); void load(); }} />
    {error && <div role="alert" className="rounded-xl border border-error/30 bg-error-container px-4 py-3 text-sm text-on-error-container">{error} <button className="ml-2 underline" disabled={loading} onClick={() => void load()}>Retry loading</button></div>}
    <p role="status" aria-live="polite" className="text-sm text-primary">{message}</p>
    {selected && !editing && <section aria-labelledby="selected-lead-heading" className="rounded-xl border border-outline-variant bg-surface-container-lowest p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 id="selected-lead-heading" className="font-display text-xl font-semibold text-on-surface">{selected.businessName}</h2><p className="text-sm text-on-surface-variant">Trade lead · {STAGE_LABELS[selected.stage] ?? selected.stage} · Version {selected.version}</p></div><div className="flex gap-2"><button className={buttonClass} onClick={() => open(selected)}>Edit lead</button><button className={buttonClass} disabled={saving || !!selected.pendingCallPlanId} onClick={() => void deleteLead(selected)}>Delete lead</button><button className={buttonClass} onClick={() => setSelected(null)}>Close</button></div></div>
      <dl className="mt-5 grid gap-4 text-sm sm:grid-cols-2"><div><dt className="font-medium">Contact</dt><dd className="mt-1 break-all">{selected.contactName || "Name not recorded"}<br />{selected.email || "No email"}<br />{selected.phone || "No phone"}</dd></div><div><dt className="font-medium">Business</dt><dd className="mt-1">{selected.tradeType} · {selected.location}<br />{selected.timezone}<br />Source: {selected.source}</dd></div><div><dt className="font-medium">Staff next action</dt><dd className="mt-1">{selected.nextAction}<br />{new Date(selected.nextActionAt).toLocaleString()} (your local time){selected.nextActionTaskId ? <><br />Confirmed follow-up</> : null}</dd></div><div><dt className="font-medium">Updated</dt><dd className="mt-1">{new Date(selected.updatedAt).toLocaleString()}</dd></div></dl>
      <div className="mt-5 border-t border-outline-variant pt-4 text-sm"><h3 className="font-medium">Internal notes</h3><p className="mt-2 whitespace-pre-wrap text-on-surface-variant">{selected.notes || "No notes yet."}</p></div>
      <div className="mt-5 border-t border-outline-variant pt-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-display text-lg font-semibold text-on-surface">Outbound call plans</h3><button type="button" className={buttonClass} disabled={planBusy} onClick={() => void Promise.all([load(), loadPlans(selected.id)])}>Refresh call plans</button></div>
        <p className="mt-1 text-on-surface-variant">A plan is a review request. Only an approved test plan can be dialled when its time is due and backend calling is enabled. The staff next action above is separate.</p>
        {planError && <p role="alert" className="mt-3 text-error">{planError} <button type="button" className="underline" onClick={() => void loadPlans(selected.id)}>Retry</button></p>}
        {callPlans.length === 0 && !planError && <p className="mt-3 text-on-surface-variant">No call plans yet.</p>}
        <ul className="mt-3 space-y-2">{callPlans.map(plan => <li key={plan.id} className="rounded-lg border border-outline-variant p-3"><div className="flex flex-wrap items-center justify-between gap-3"><span><strong>{plan.state.replaceAll("_", " ")}</strong> · {businessDate(plan.dueAt, plan.timezone)} ({plan.timezone})<br />{plan.reason}<br /><span className="text-xs text-on-surface-variant">{plan.eligibility === "UNVERIFIED" ? "Eligibility unverified" : "Approved test contact"} · {plan.dialled ? "Dial requested" : "No call placed"}</span></span><div className="flex gap-2">{plan.state === "PENDING_REVIEW" && <button type="button" className={primaryButtonClass} disabled={planBusy || !testContactConfirmed} onClick={() => void approvePlan(plan.id)}>Approve test call</button>}{["PENDING_REVIEW", "APPROVED"].includes(plan.state) && <button type="button" className={buttonClass} disabled={planBusy} onClick={() => void cancelPlan(plan.id)}>Cancel plan</button>}{!plan.dialled && !["DIAL_REQUESTED", "UNKNOWN"].includes(plan.state) && <button type="button" className={buttonClass} disabled={planBusy} onClick={() => void deletePlan(plan)}>Delete plan</button>}</div></div>{plan.state === "PENDING_REVIEW" && <label className="mt-3 flex items-start gap-2 text-xs text-on-surface-variant"><input type="checkbox" checked={testContactConfirmed} onChange={event => setTestContactConfirmed(event.target.checked)} />I confirm this is my authorised test contact and the planned time is suitable.</label>}</li>)}</ul>
        {!selected.pendingCallPlanId && <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={saveCallPlan}><label className="space-y-1"><span>Proposed call time in {selected.timezone} *</span><input className={inputClass} type="datetime-local" required value={planTime} onChange={event => setPlanTime(event.target.value)} disabled={planBusy} /></label><label className="space-y-1"><span>Reason for review *</span><input className={inputClass} required maxLength={500} value={planReason} onChange={event => setPlanReason(event.target.value)} disabled={planBusy} /></label><div className="sm:col-span-2"><button className={primaryButtonClass} type="submit" disabled={planBusy || !selected.phone}>{planBusy ? "Saving…" : "Save call plan for review"}</button>{!selected.phone && <p className="mt-1 text-xs text-on-surface-variant">Add an international phone number to the lead first.</p>}</div></form>}
      </div>
      <div className="mt-5 border-t border-outline-variant pt-4 text-sm">
        <h3 className="font-display text-lg font-semibold text-on-surface">Stage</h3>
        {selected.stage === "paid" || selected.stage === "active"
          ? <p className="mt-1 text-on-surface-variant">{STAGE_LABELS[selected.stage]}: set by the business&apos;s Trade account and cannot be changed here.</p>
          : <form className="mt-2 grid gap-3 sm:grid-cols-[180px_1fr_auto] sm:items-end" onSubmit={changeStage}>
            <label className="space-y-1"><span>Move to</span><select className={inputClass} value={stageDraft} disabled={saving} onChange={event => setStageDraft(event.target.value)}><option value="">Choose a stage</option>{STAFF_STAGES.filter(stage => stage !== selected.stage).map(stage => <option key={stage} value={stage}>{STAGE_LABELS[stage]}</option>)}</select></label>
            <label className="space-y-1"><span>Reason *</span><input className={inputClass} required minLength={3} maxLength={500} value={stageReason} disabled={saving} onChange={event => setStageReason(event.target.value)} /></label>
            <button className={primaryButtonClass} type="submit" disabled={saving || !stageDraft || stageReason.trim().length < 3}>Change stage</button>
          </form>}
        <p className="mt-1 text-xs text-on-surface-variant">Paid and active are set only by signed Trade account events.</p>
      </div>
      <div className="mt-5 border-t border-outline-variant pt-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-display text-lg font-semibold text-on-surface">Trade account</h3><button type="button" className={buttonClass} onClick={() => void copySignUpLink()}><span className="material-symbols-outlined mr-1 text-[18px]" aria-hidden="true">link</span>Copy sign-up link</button></div>
        <p className="mt-1 text-on-surface-variant">Send this prospect the sign-up link. The business they create is linked to this lead. Its trial, first payment and first renewal then move the lead to Trial, Paid and Active.</p>
        {linkError && <p role="alert" className="mt-2 text-error">{linkError} <button type="button" className="underline" onClick={() => void loadLink(selected.id)}>Retry</button></p>}
        {!link && !linkError && <p className="mt-2 text-on-surface-variant">Checking for a linked business…</p>}
        {link && !link.eventsEnabled && <p className="mt-2 text-xs text-on-surface-variant">Account events are turned off on this server. Links are saved, but nothing is sent to Sales until they are turned on.</p>}
        {link?.business && <div className="mt-3 flex flex-wrap items-start justify-between gap-3 rounded-lg border border-outline-variant p-3">
          <span><strong>{link.business.businessName}</strong> · {link.business.status || "unknown status"}{link.business.billingStatus ? ` · billing ${link.business.billingStatus}` : ""}<br />
            <span className="text-xs text-on-surface-variant">{link.business.linkSource === "signup_link" ? "Signed up with the link" : link.business.linkSource === "manual" ? "Linked by a super admin" : "Linked"}{link.business.linkedAt ? ` · ${new Date(link.business.linkedAt).toLocaleString()}` : ""} · Business id {link.business.id}</span><br />
            <span className="text-xs text-on-surface-variant">Sent to Sales: {(Object.keys(EVENT_LABELS) as (keyof typeof EVENT_LABELS)[]).filter(key => link.business!.events[key]).map(key => `${EVENT_LABELS[key]}${link.business!.events[key] === "queued" ? " (waiting to retry)" : ""}`).join(", ") || "nothing yet"}</span></span>
          <div className="flex gap-2"><button type="button" className={buttonClass} disabled={linkBusy} onClick={() => void linkBusiness(link.business!)}>Send account events</button><button type="button" className={buttonClass} disabled={linkBusy} onClick={() => void unlinkBusiness()}>Unlink</button></div>
        </div>}
        {link && !link.business && <>
          <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={findBusinesses}>
            <label className="min-w-[240px] flex-1 space-y-1"><span>Already signed up? Find the business by name or id</span><input className={inputClass} maxLength={120} value={linkSearch} disabled={linkBusy} onChange={event => setLinkSearch(event.target.value)} placeholder="Business name or Trade business id" /></label>
            <button className={buttonClass} type="submit" disabled={linkBusy}>{linkBusy ? "Searching…" : "Find business"}</button>
          </form>
          {linkChoices && linkChoices.length === 0 && <p className="mt-2 text-on-surface-variant">No business matches. The newest 200 businesses are searched by name; paste the business id to find an older one.</p>}
          {linkChoices && linkChoices.length > 0 && <ul className="mt-2 space-y-2">{linkChoices.map(choice => <li key={choice.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-variant p-3">
            <span><strong>{choice.businessName}</strong> · {choice.status || "unknown status"}<br /><span className="text-xs text-on-surface-variant">Business id {choice.id}{choice.linked ? " · already linked to a lead" : ""}</span></span>
            <button type="button" className={buttonClass} disabled={linkBusy} onClick={() => void linkBusiness(choice)}>{choice.linked ? "Move to this lead" : "Link to this lead"}</button>
          </li>)}</ul>}
        </>}
      </div>
      <div className="mt-5 border-t border-outline-variant pt-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-display text-lg font-semibold text-on-surface">History</h3><button type="button" className={buttonClass} onClick={() => void loadTimeline(selected.id)}>Refresh history</button></div>
        {timelineError && <p role="alert" className="mt-2 text-error">{timelineError}</p>}
        {!timeline && !timelineError && <p className="mt-2 text-on-surface-variant">Loading history…</p>}
        {timeline && <ul className="mt-3 space-y-2">{[
          ...timeline.stageChanges.map(item => ({ at: item.at, text: `Stage ${STAGE_LABELS[item.from] ?? item.from} → ${STAGE_LABELS[item.to] ?? item.to} by ${BY_LABELS[item.by] ?? item.by}`, detail: item.reason })),
          ...timeline.callOutcomes.map(item => ({ at: item.at, text: `Call outcome: ${OUTCOME_LABELS[item.outcome] ?? item.outcome}`, detail: item.summary })),
          ...timeline.activity.filter(item => !["call.outcome", "lead.updated"].includes(item.action)).map(item => ({ at: item.at, text: `${ACTIVITY_LABELS[item.action] ?? item.action} · ${BY_LABELS[item.by] ?? item.by}`, detail: "" })),
        ].sort((a, b) => b.at.localeCompare(a.at)).map((item, index) => <li key={`${item.at}-${index}`} className="rounded-lg border border-outline-variant/60 p-3"><span className="text-xs text-on-surface-variant">{new Date(item.at).toLocaleString()}</span><br />{item.text}{item.detail ? <><br /><span className="whitespace-pre-wrap text-on-surface-variant">{item.detail}</span></> : null}</li>)}
          {timeline.stageChanges.length + timeline.callOutcomes.length + timeline.activity.length === 0 && <li className="text-on-surface-variant">No history yet.</li>}</ul>}
        {timeline && timeline.tasks.length > 0 && <p className="mt-3 text-xs text-on-surface-variant">Follow-ups: {timeline.tasks.map(task => `${new Date(task.dueAt).toLocaleString()} (${task.status})`).join(" · ")}</p>}
      </div>
    </section>}
    {editing && <section aria-labelledby="lead-form-heading" className="rounded-xl border border-outline-variant bg-surface-container-lowest p-5 shadow-sm">
      <h2 id="lead-form-heading" className="mb-4 font-display text-lg font-semibold text-on-surface">{editing === "new" ? "New prospect" : `Edit ${editing.businessName}`}</h2>
      <form onSubmit={save} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">{fields.map(field => <label key={field.key} className="space-y-1 text-sm"><span>{field.label}{field.required ? " *" : ""}</span><input className={inputClass} type={field.type ?? "text"} required={field.required} placeholder={field.placeholder} maxLength={field.key === "nextAction" ? 500 : 254} value={draft[field.key]} disabled={saving} onChange={event => setDraft({ ...draft, [field.key]: event.target.value })} /></label>)}</div>
        <label className="block space-y-1 text-sm"><span>Internal notes</span><textarea className={inputClass} rows={3} maxLength={4000} value={draft.notes} disabled={saving} onChange={event => setDraft({ ...draft, notes: event.target.value })} /></label>
        <p className="text-xs text-on-surface-variant">Phone or email is required. Due times use your device timezone. Business timezone is stored separately.</p>
        <div className="flex gap-2"><button className={primaryButtonClass} disabled={saving} type="submit">{saving ? "Saving…" : "Save lead"}</button><button className={buttonClass} disabled={saving} type="button" onClick={() => setEditing(null)}>Cancel</button></div>
      </form>
    </section>}
    <section aria-label="Sales leads" aria-busy={loading} className="rounded-xl border border-outline-variant bg-surface-container-lowest shadow-sm">
      <div className="border-b border-outline-variant p-4 text-sm text-on-surface-variant">{leads.length} loaded leads · {loadedAt ? `Last refreshed ${new Date(loadedAt).toLocaleString()}. Refresh for latest changes.` : "Waiting for sales data."}</div>
      {loading && <div role="status" className="animate-pulse p-8 text-center text-on-surface-variant">Loading sales leads…</div>}
      {!loading && !error && leads.length === 0 && <div className="p-10 text-center"><span className="material-symbols-outlined text-[32px] text-on-surface-variant" aria-hidden="true">person_search</span><h2 className="mt-2 font-semibold text-on-surface">No Trade prospects yet</h2><p className="mt-2 text-sm text-on-surface-variant">Add your first lead and agree a next action.</p><button className={`${buttonClass} mt-4`} onClick={() => open()}>Add first lead</button></div>}
      <div className="divide-y divide-outline-variant/60">{leads.map(lead => <article key={lead.id} className="flex flex-wrap items-start justify-between gap-4 p-5">
        <div className="min-w-0"><h2 className="break-words font-semibold text-on-surface">{lead.businessName} <span className="ml-2 rounded bg-surface-container-high px-2 py-1 text-xs font-normal">{STAGE_LABELS[lead.stage] ?? "New"}</span></h2><p className="mt-1 text-sm text-on-surface-variant">{lead.tradeType} · {lead.location} · {lead.timezone}</p><p className="mt-2 break-all text-sm">{[lead.contactName, lead.email, lead.phone].filter(Boolean).join(" · ")}</p><p className="mt-1 text-xs text-on-surface-variant">Source: {lead.source}</p>
        <p className="mt-3 text-sm"><strong>Next:</strong> {lead.nextAction}</p><p className={`mt-1 text-xs ${new Date(lead.nextActionAt).getTime() < loadedAt ? "text-tertiary" : "text-on-surface-variant"}`}>{new Date(lead.nextActionAt).getTime() < loadedAt ? "Overdue · " : "Due · "}{new Date(lead.nextActionAt).toLocaleString()} (your local time)</p></div>
        <button className={buttonClass} disabled={saving} onClick={() => inspect(lead)} aria-label={`View ${lead.businessName}`}>View lead</button>
      </article>)}</div>
      {cursor && <div className="p-4"><button className={buttonClass} disabled={loading} onClick={() => void load(cursor)}>Load more leads</button></div>}
    </section>
  </div>;
}
