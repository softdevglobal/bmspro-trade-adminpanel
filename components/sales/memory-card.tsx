"use client";

import { useCallback, useEffect, useState } from "react";

import { formatDateTime, Icon, inputClass, labelClass, primaryButtonClass, secondaryButtonClass, type Lead, type SalesApi } from "./sales-shared";

type Memory = { summary: string; interests: string | null; objections: string | null; next_step: string | null; call_count: number; last_call_at: string | null };
type Loaded = { enabled: boolean; memory: Memory | null };

const sectionTitleClass = "flex items-center gap-2 font-display text-[15px] font-semibold text-on-surface";
const EMPTY = { summary: "", interests: "", objections: "", nextStep: "" };

/**
 * What Tinara remembers about this lead from earlier calls. It is built from the result she saved at the end of each call,
 * with card-like numbers, emails and passwords removed. A person can read it, correct it or delete it; Tinara reads the
 * note only after the intended contact has confirmed who they are. Command Center checks every change again and keeps it in the history.
 */
export function MemoryCard({ lead, api, onMessage }: { lead: Lead; api: SalesApi; onMessage: (text: string) => void }) {
  const [data, setData] = useState<Loaded | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false), [form, setForm] = useState(EMPTY), [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(async () => {
    try { setData(await api.leads(`/${lead.id}/memory`) as Loaded); setError(""); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load what Tinara remembers."); }
  }, [api, lead.id]);
  // Reads this lead's note when the panel opens and whenever the lead changes (same pattern as Handoff).
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load, lead.version]);

  function startEdit() {
    const memory = data?.memory;
    setForm(memory ? { summary: memory.summary, interests: memory.interests ?? "", objections: memory.objections ?? "", nextStep: memory.next_step ?? "" } : EMPTY);
    setEditing(true); setConfirmDelete(false);
  }

  async function save(event: React.FormEvent) {
    event.preventDefault(); if (busy || !form.summary.trim()) return;
    setBusy(true); setError("");
    try {
      await api.leads(`/${lead.id}/memory`, { method: "PUT", body: JSON.stringify({ summary: form.summary.trim(), interests: form.interests.trim(), objections: form.objections.trim(), nextStep: form.nextStep.trim() }) });
      onMessage("Tinara's note was saved."); setEditing(false); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save the note."); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (busy) return;
    if (!confirmDelete) { setConfirmDelete(true); return; }
    setBusy(true); setError("");
    try {
      await api.leads(`/${lead.id}/memory`, { method: "DELETE" });
      onMessage("Tinara no longer remembers earlier calls with this lead."); setConfirmDelete(false); setEditing(false); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not delete the note."); setConfirmDelete(false); }
    finally { setBusy(false); }
  }

  const memory = data?.memory ?? null;
  const rows: [string, string | null][] = memory ? [["Summary", memory.summary], ["Interested in", memory.interests], ["Concerns", memory.objections], ["Agreed next step", memory.next_step]] : [];

  return <section className="rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4" aria-labelledby="lead-memory-title">
    <div className="flex items-center justify-between gap-2">
      <h3 id="lead-memory-title" className={sectionTitleClass}><Icon name="psychology" className="text-[18px] text-primary" />What Tinara remembers</h3>
      <button type="button" className="rounded-lg p-1.5 text-on-surface-variant hover:bg-surface-container-low" aria-label="Refresh what Tinara remembers" onClick={() => void load()}><Icon name="refresh" /></button>
    </div>
    {error ? <p role="alert" className="mt-2 rounded-lg bg-error/10 px-3 py-2 font-body text-[12px] text-error">{error}</p> : null}
    {!data && !error ? <p className="mt-2 font-body text-[12px] text-on-surface-variant">Checking…</p> : null}
    {data && !data.enabled ? <p className="mt-2 font-body text-[12px] text-on-surface-variant">Call memory is switched off, so Tinara keeps no notes between calls.</p> : null}
    {data?.enabled && !memory && !editing ? <p className="mt-2 font-body text-[12px] text-on-surface-variant">Nothing is remembered yet. A note is saved after the first answered call with this lead.</p> : null}

    {memory && !editing ? <>
      <dl className="mt-2 space-y-2">{rows.filter(([, value]) => value).map(([label, value]) => <div key={label}><dt className={labelClass}>{label}</dt><dd className="mt-0.5 whitespace-pre-wrap break-words font-body text-[13px] text-on-surface">{value}</dd></div>)}</dl>
      <p className="mt-2 font-body text-[11px] text-on-surface-variant">From {memory.call_count} call{memory.call_count === 1 ? "" : "s"}{memory.last_call_at ? `, last on ${formatDateTime(memory.last_call_at, lead.timezone)}` : ""}. Card-like numbers, emails and passwords are removed automatically; delete the note if anything private remains.</p>
    </> : null}

    {data?.enabled && editing ? <form className="mt-3 space-y-2" onSubmit={save}>
      {([["summary", "Summary", 600], ["interests", "Interested in", 300], ["objections", "Concerns", 300], ["nextStep", "Agreed next step", 300]] as const).map(([key, name, max]) =>
        <label key={key} className="block"><span className={labelClass}>{name}</span>
          <input className={inputClass} maxLength={max} value={form[key]} disabled={busy} onChange={event => setForm(previous => ({ ...previous, [key]: event.target.value }))} /></label>)}
      <p className="font-body text-[11px] text-on-surface-variant">Plain facts only. Never put card details, passwords or email addresses here; they are removed if you do.</p>
      <div className="flex gap-2"><button type="submit" className={primaryButtonClass} disabled={busy || !form.summary.trim()}>{busy ? "Saving…" : "Save note"}</button>
        <button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => setEditing(false)}>Cancel</button></div>
    </form> : null}

    {data?.enabled && !editing ? <div className="mt-3 flex flex-wrap gap-2 border-t border-outline-variant/40 pt-3">
      <button type="button" className={secondaryButtonClass} disabled={busy} onClick={startEdit}>{memory ? "Correct note" : "Write note"}</button>
      {memory ? <button type="button" className={confirmDelete ? primaryButtonClass : secondaryButtonClass} disabled={busy} onClick={() => void remove()}>{busy ? "Deleting…" : confirmDelete ? "Confirm delete" : "Delete note"}</button> : null}
      {confirmDelete ? <p role="alert" className="w-full rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 font-body text-[12px] text-amber-900">Tinara will forget earlier calls with this lead. Press Confirm delete to go ahead.</p> : null}
    </div> : null}
  </section>;
}
