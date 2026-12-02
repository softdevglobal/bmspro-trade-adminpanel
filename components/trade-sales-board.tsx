"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth/auth-context";

type LeadInput = { businessName: string; contactName: string; email: string; phone: string; tradeType: string; location: string; timezone: string; source: string; notes: string; nextAction: string; nextActionAt: string };
type Lead = LeadInput & { id: string; version: number; createdAt: string; updatedAt: string; stage: string };
const blank = (): LeadInput => ({ businessName: "", contactName: "", email: "", phone: "", tradeType: "", location: "", timezone: "Australia/Sydney", source: "", notes: "", nextAction: "Review lead eligibility", nextActionAt: "" });
const fields: { key: keyof LeadInput; label: string; type?: string; required?: boolean; placeholder?: string }[] = [
  { key: "businessName", label: "Business name", required: true }, { key: "contactName", label: "Contact name" },
  { key: "email", label: "Email", type: "email" }, { key: "phone", label: "Phone (international format)", placeholder: "+61412345678" },
  { key: "tradeType", label: "Trade", required: true }, { key: "location", label: "Service area / location", required: true },
  { key: "timezone", label: "Business timezone", required: true }, { key: "source", label: "Lead source", required: true },
  { key: "nextAction", label: "Next action", required: true }, { key: "nextActionAt", label: "Due date and time (your local time)", type: "datetime-local", required: true },
];
const inputClass = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500";
const buttonClass = "rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-blue-500";
function localDate(value: string) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function TradeSalesBoard() {
  const { user } = useAuth();
  const [leads, setLeads] = useState<Lead[]>([]), [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true), [saving, setSaving] = useState(false), [error, setError] = useState("");
  const [message, setMessage] = useState(""), [loadedAt, setLoadedAt] = useState(0);
  const [editing, setEditing] = useState<Lead | "new" | null>(null), [draft, setDraft] = useState<LeadInput>(blank);
  const requestKey = useRef("");
  const request = useCallback(async (path: string, options?: RequestInit) => {
    if (!user) throw new Error("Sign in again to access sales.");
    const response = await fetch(`/api/sales/leads${path}`, { ...options, cache: "no-store", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` } });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Sales request failed.");
    return body;
  }, [user]);
  const load = useCallback(async (after?: string) => {
    setLoading(true); setError("");
    try {
      const body = await request(after ? `?cursor=${encodeURIComponent(after)}` : "");
      setLeads(previous => after ? [...previous, ...body.leads] : body.leads);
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
    setError(""); setMessage(""); requestKey.current = crypto.randomUUID();
    setEditing(lead ?? "new");
    setDraft(lead ? { businessName: lead.businessName, contactName: lead.contactName, email: lead.email, phone: lead.phone, tradeType: lead.tradeType, location: lead.location, timezone: lead.timezone, source: lead.source, notes: lead.notes, nextAction: lead.nextAction, nextActionAt: localDate(lead.nextActionAt) } : blank());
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
      setEditing(null); setMessage(`${body.lead.businessName} saved.`); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save lead."); }
    finally { setSaving(false); }
  }
  return <div className="space-y-6 p-4 md:p-8">
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div><h1 className="text-2xl font-semibold">Trade Sales</h1><p className="mt-1 text-sm text-slate-500">Prospects and next actions for your internal sales team.</p></div>
      <div className="flex gap-2"><button className={buttonClass} disabled={loading || saving} onClick={() => void load()}>Refresh leads</button><button className={`${buttonClass} bg-blue-600 text-white`} disabled={saving} onClick={() => open()}>Add lead</button></div>
    </header>
    <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">Lead management is the first release. Outbound calling, campaigns and signup automation are not available yet. Adding a lead does not authorise outreach.</div>
    {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">{error} <button className="ml-2 underline" disabled={loading} onClick={() => void load()}>Retry loading</button></div>}
    <p role="status" aria-live="polite" className="text-sm text-green-700">{message}</p>
    {editing && <section aria-labelledby="lead-form-heading" className="rounded-xl border border-slate-200 bg-white p-5">
      <h2 id="lead-form-heading" className="mb-4 text-lg font-semibold">{editing === "new" ? "New prospect" : `Edit ${editing.businessName}`}</h2>
      <form onSubmit={save} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">{fields.map(field => <label key={field.key} className="space-y-1 text-sm"><span>{field.label}{field.required ? " *" : ""}</span><input className={inputClass} type={field.type ?? "text"} required={field.required} placeholder={field.placeholder} maxLength={field.key === "nextAction" ? 500 : 254} value={draft[field.key]} disabled={saving} onChange={event => setDraft({ ...draft, [field.key]: event.target.value })} /></label>)}</div>
        <label className="block space-y-1 text-sm"><span>Internal notes</span><textarea className={inputClass} rows={3} maxLength={4000} value={draft.notes} disabled={saving} onChange={event => setDraft({ ...draft, notes: event.target.value })} /></label>
        <p className="text-xs text-slate-500">Phone or email is required. Due times use your device timezone. Business timezone is stored separately.</p>
        <div className="flex gap-2"><button className={`${buttonClass} bg-blue-600 text-white`} disabled={saving} type="submit">{saving ? "Saving…" : "Save lead"}</button><button className={buttonClass} disabled={saving} type="button" onClick={() => setEditing(null)}>Cancel</button></div>
      </form>
    </section>}
    <section aria-label="Sales leads" aria-busy={loading} className="rounded-xl border border-slate-200 bg-white">
      <div className="border-b border-slate-200 p-4 text-sm text-slate-500">{leads.length} loaded leads · {loadedAt ? `Last refreshed ${new Date(loadedAt).toLocaleString()}. Refresh for latest changes.` : "Waiting for sales data."}</div>
      {loading && <div role="status" className="animate-pulse p-6 text-slate-500">Loading sales leads…</div>}
      {!loading && !error && leads.length === 0 && <div className="p-10 text-center"><h2 className="font-semibold">No Trade prospects yet</h2><p className="mt-2 text-sm text-slate-500">Add your first lead and agree a next action.</p><button className={`${buttonClass} mt-4`} onClick={() => open()}>Add first lead</button></div>}
      <div className="divide-y divide-slate-200">{leads.map(lead => <article key={lead.id} className="flex flex-wrap items-start justify-between gap-4 p-5">
        <div className="min-w-0"><h2 className="break-words font-semibold">{lead.businessName} <span className="ml-2 rounded bg-slate-100 px-2 py-1 text-xs font-normal">New</span></h2><p className="mt-1 text-sm text-slate-500">{lead.tradeType} · {lead.location} · {lead.timezone}</p><p className="mt-2 break-all text-sm">{[lead.contactName, lead.email, lead.phone].filter(Boolean).join(" · ")}</p><p className="mt-1 text-xs text-slate-500">Source: {lead.source}</p>
        <p className="mt-3 text-sm"><strong>Next:</strong> {lead.nextAction}</p><p className={`mt-1 text-xs ${new Date(lead.nextActionAt).getTime() < loadedAt ? "text-amber-700" : "text-slate-500"}`}>{new Date(lead.nextActionAt).getTime() < loadedAt ? "Overdue · " : "Due · "}{new Date(lead.nextActionAt).toLocaleString()} (your local time)</p></div>
        <button className={buttonClass} disabled={saving} onClick={() => open(lead)} aria-label={`View and edit ${lead.businessName}`}>View / edit</button>
      </article>)}</div>
      {cursor && <div className="p-4"><button className={buttonClass} disabled={loading} onClick={() => void load(cursor)}>Load more leads</button></div>}
    </section>
  </div>;
}
