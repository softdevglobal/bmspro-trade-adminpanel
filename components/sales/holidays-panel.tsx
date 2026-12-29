"use client";

import { useCallback, useState } from "react";

import { Icon, dangerButtonClass, inputClass, labelClass, primaryButtonClass, secondaryButtonClass, type SalesApi } from "./sales-shared";

type Holiday = { date: string; state: string; name?: string };
type Holidays = { added: Holiday[]; fromSettings: Holiday[]; confirmedYears: number[]; yearsFromSettings: number[] };

const STATES = ["NSW", "ACT", "VIC", "QLD", "SA", "WA", "TAS", "NT"];
const where = (state: string) => state || "All of Australia";
const day = (date: string) => new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));

/**
 * Public holidays with no Sales calls (callbacks a customer asked for still go ahead). Super admins add the dates here and confirm when a year's list is
 * complete. Dates set on the server are shown too, and can only be changed there.
 */
export function HolidaysPanel({ api, onMessage, onChanged }: { api: SalesApi; onMessage: (text: string) => void; onChanged: () => void }) {
  const [open, setOpen] = useState(false), [data, setData] = useState<Holidays | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [date, setDate] = useState(""), [state, setState] = useState(""), [name, setName] = useState("");
  const [thisYear] = useState(() => new Date().getFullYear());

  const load = useCallback(async () => {
    try { setError(""); setData(await api.holidays() as Holidays); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load holidays."); }
  }, [api]);
  const toggle = () => { if (!open && data === null) void load(); setOpen(value => !value); };

  async function save(path: string, body: object, done: string) {
    if (busy) return false;
    setBusy(true); setError("");
    try { setData(await api.holidays(path, { method: "POST", body: JSON.stringify(body) }) as Holidays); onMessage(done); onChanged(); return true; }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save the holidays."); return false; }
    finally { setBusy(false); }
  }

  async function add(event: React.FormEvent) {
    event.preventDefault(); if (!date) return;
    if (await save("", { date, state, name: name.trim() }, "Holiday added.")) { setDate(""); setName(""); }
  }

  const rows = data ? [...data.added.map(item => ({ ...item, fixed: false })), ...data.fromSettings.map(item => ({ ...item, fixed: true }))]
    .filter(item => item.date >= `${thisYear}-01-01`)
    .sort((a, b) => a.date.localeCompare(b.date) || a.state.localeCompare(b.state)) : [];

  return <section className="mb-4 rounded-xl border border-outline-variant/60 bg-surface-container-lowest" aria-labelledby="holidays-title">
    <button type="button" className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left" aria-expanded={open} onClick={toggle}>
      <span id="holidays-title" className="flex items-center gap-2 font-display text-[15px] font-semibold text-on-surface"><Icon name="event_busy" className="text-[18px] text-primary" />Holidays</span>
      <span className="flex items-center gap-2 font-body text-[12px] text-on-surface-variant">No calls on these days, except requested callbacks<Icon name={open ? "expand_less" : "expand_more"} className="text-[20px]" /></span>
    </button>
    {open ? <div className="border-t border-outline-variant/40 px-4 pb-4 pt-3">
      <p className="font-body text-[12px] text-on-surface-variant">Add every public holiday for a year, then mark that year as complete. A state holiday only stops calls to people in that state.</p>
      {error ? <p role="alert" className="mt-2 rounded-lg border border-error/30 bg-error-container/50 px-3 py-2 font-body text-[13px] text-on-error-container">{error}</p> : null}
      <form className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_1.4fr_auto] sm:items-end" onSubmit={add}>
        <label className="block"><span className={labelClass}>Date</span><input type="date" className={inputClass} value={date} onChange={event => setDate(event.target.value)} disabled={busy} /></label>
        <label className="block"><span className={labelClass}>Where</span>
          <select className={inputClass} value={state} onChange={event => setState(event.target.value)} disabled={busy}><option value="">All of Australia</option>{STATES.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
        <label className="block"><span className={labelClass}>Name</span><input type="text" maxLength={100} className={inputClass} value={name} onChange={event => setName(event.target.value)} placeholder="Good Friday" disabled={busy} /></label>
        <button type="submit" className={`${primaryButtonClass} sm:mb-px`} disabled={busy || !date}><Icon name="add" className="text-[16px]" />Add</button>
      </form>
      {data === null && !error ? <p className="mt-3 font-body text-[13px] text-on-surface-variant">Loading…</p> : null}
      {data ? <ul className="mt-3 flex flex-wrap gap-2">{[thisYear, thisYear + 1].map(year => {
        const fixed = data.yearsFromSettings.includes(year), confirmed = fixed || data.confirmedYears.includes(year);
        return <li key={year} className="flex items-center gap-2 rounded-lg border border-outline-variant/60 bg-surface-container-low px-3 py-1.5 font-body text-[12px] text-on-surface">
          <Icon name={confirmed ? "check_circle" : "info"} className={`text-[16px] ${confirmed ? "text-primary" : "text-tertiary"}`} />
          {year}: {confirmed ? (fixed ? "complete (set on the server)" : "complete") : "not confirmed"}
          {fixed ? null : <button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => void save("/years", { year, confirmed: !confirmed }, confirmed ? `${year} is no longer marked complete.` : `${year} marked complete.`)}>{confirmed ? "Undo" : "Mark complete"}</button>}
        </li>;
      })}</ul> : null}
      {data && rows.length === 0 ? <p className="mt-3 font-body text-[13px] text-on-surface-variant">No holidays yet.</p> : null}
      {rows.length > 0 ? <ul className="mt-3 divide-y divide-outline-variant/40">{rows.map(item => <li key={`${item.date}:${item.state}:${item.fixed}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
        <span className="font-body text-[13px] text-on-surface"><span className="font-semibold">{day(item.date)}</span> <span className="text-on-surface-variant">{[item.name, where(item.state)].filter(Boolean).join(" · ")}</span></span>
        {item.fixed ? <span className="font-body text-[11px] text-on-surface-variant">Set on the server</span>
          : <button type="button" className={dangerButtonClass} disabled={busy} onClick={() => void save("/remove", { date: item.date, state: item.state }, "Holiday removed.")} aria-label={`Remove ${day(item.date)} ${where(item.state)}`}><Icon name="close" className="text-[16px]" />Remove</button>}
      </li>)}</ul> : null}
    </div> : null}
  </section>;
}
