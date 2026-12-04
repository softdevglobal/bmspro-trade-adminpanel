"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth/auth-context";

type LeadInput = { businessName: string; contactName: string; email: string; phone: string; tradeType: string; location: string; timezone: string; source: string; notes: string; nextAction: string; nextActionAt: string };
type Lead = LeadInput & { id: string; version: number; createdAt: string; updatedAt: string; stage: string; nextActionTimezone?: string; nextActionTaskId?: string; pendingCallPlanId?: string | null };
type CallPlan = { id: string; state: "PENDING_REVIEW" | "APPROVED" | "DIAL_REQUESTED" | "ANSWERED" | "NO_ANSWER" | "FAILED" | "UNKNOWN" | "CANCELLED"; dueAt: string; timezone: string; reason: string; eligibility: "UNVERIFIED" | "TEST_APPROVED"; dialled: boolean };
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
  function open(lead?: Lead) {
    setError(""); setMessage(""); requestKey.current = crypto.randomUUID(); planRequestKey.current = crypto.randomUUID();
    setEditing(lead ?? "new");
    setDraft(lead ? { businessName: lead.businessName, contactName: lead.contactName, email: lead.email, phone: lead.phone, tradeType: lead.tradeType, location: lead.location, timezone: lead.timezone, source: lead.source, notes: lead.notes, nextAction: lead.nextAction, nextActionAt: localDate(lead.nextActionAt) } : blank());
  }
  function inspect(lead: Lead) { setSelected(lead); setEditing(null); setError(""); setCallPlans([]); setPlanTime(""); setPlanReason(""); setTestContactConfirmed(false); planRequestKey.current = crypto.randomUUID(); void loadPlans(lead.id); }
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
      setEditing(null); setSelected(body.lead); setMessage(`${body.lead.businessName} saved.`); await Promise.all([load(), loadPlans(body.lead.id)]);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save lead. Your draft is still here."); }
    finally { setSaving(false); }
  }
  return <div className="space-y-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-on-surface-variant">{loading ? "Loading leads…" : `${leads.length} ${leads.length === 1 ? "prospect" : "prospects"} loaded`}</p>
      <div className="flex gap-2"><button className={buttonClass} disabled={loading || saving} onClick={() => void load()}><span className="material-symbols-outlined mr-1 text-[18px]" aria-hidden="true">refresh</span>Refresh leads</button><button className={primaryButtonClass} disabled={saving} onClick={() => open()}><span className="material-symbols-outlined mr-1 text-[18px]" aria-hidden="true">add</span>Add lead</button></div>
    </div>
    <div className="flex items-start gap-3 rounded-xl border border-tertiary/30 bg-tertiary-fixed px-4 py-3 text-sm text-on-tertiary-fixed-variant"><span className="material-symbols-outlined text-[20px]" aria-hidden="true">info</span>Trade Sales outbound calling is a controlled test feature. A call plan does not authorise outreach; a super admin must approve an allowlisted test contact, and the backend must be configured before any call can be placed. Campaigns and signup automation are not available.</div>
    {error && <div role="alert" className="rounded-xl border border-error/30 bg-error-container px-4 py-3 text-sm text-on-error-container">{error} <button className="ml-2 underline" disabled={loading} onClick={() => void load()}>Retry loading</button></div>}
    <p role="status" aria-live="polite" className="text-sm text-primary">{message}</p>
    {selected && !editing && <section aria-labelledby="selected-lead-heading" className="rounded-xl border border-outline-variant bg-surface-container-lowest p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 id="selected-lead-heading" className="font-display text-xl font-semibold text-on-surface">{selected.businessName}</h2><p className="text-sm text-on-surface-variant">Trade lead · {selected.stage} · Version {selected.version}</p></div><div className="flex gap-2"><button className={buttonClass} onClick={() => open(selected)}>Edit lead</button><button className={buttonClass} disabled={saving || !!selected.pendingCallPlanId} onClick={() => void deleteLead(selected)}>Delete lead</button><button className={buttonClass} onClick={() => setSelected(null)}>Close</button></div></div>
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
      <p className="mt-4 text-xs text-on-surface-variant">Call and qualification history will appear here when the Sales MCP outcome API is available.</p>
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
        <div className="min-w-0"><h2 className="break-words font-semibold text-on-surface">{lead.businessName} <span className="ml-2 rounded bg-surface-container-high px-2 py-1 text-xs font-normal">New</span></h2><p className="mt-1 text-sm text-on-surface-variant">{lead.tradeType} · {lead.location} · {lead.timezone}</p><p className="mt-2 break-all text-sm">{[lead.contactName, lead.email, lead.phone].filter(Boolean).join(" · ")}</p><p className="mt-1 text-xs text-on-surface-variant">Source: {lead.source}</p>
        <p className="mt-3 text-sm"><strong>Next:</strong> {lead.nextAction}</p><p className={`mt-1 text-xs ${new Date(lead.nextActionAt).getTime() < loadedAt ? "text-tertiary" : "text-on-surface-variant"}`}>{new Date(lead.nextActionAt).getTime() < loadedAt ? "Overdue · " : "Due · "}{new Date(lead.nextActionAt).toLocaleString()} (your local time)</p></div>
        <button className={buttonClass} disabled={saving} onClick={() => inspect(lead)} aria-label={`View ${lead.businessName}`}>View lead</button>
      </article>)}</div>
      {cursor && <div className="p-4"><button className={buttonClass} disabled={loading} onClick={() => void load(cursor)}>Load more leads</button></div>}
    </section>
  </div>;
}
