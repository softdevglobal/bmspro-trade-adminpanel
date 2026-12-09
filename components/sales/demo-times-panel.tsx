"use client";

import { useCallback, useState } from "react";

import { Icon, dangerButtonClass, inputClass, labelClass, primaryButtonClass, secondaryButtonClass, type AgentSettings, type SalesApi } from "./sales-shared";

type Slot = { id: string; startsAt: string; endsAt: string; state: "open" | "held" | "booked" | "cancelled"; heldUntil: string | null };

const STATE_TEXT: Record<Slot["state"], string> = { open: "Open", held: "Held for a call", booked: "Booked", cancelled: "Cancelled" };
const LENGTHS = [30, 45, 60];

const when = (iso: string) => new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));

/**
 * Demo times for the Sales Agent's internal calendar. Staff add the times a demo can happen; Tinara offers only these, holds one
 * for a call, and books it once the person agrees. A booked time can only be changed by a person contacting the prospect.
 * Times are entered in this computer's time zone.
 */
export function DemoTimesPanel({ api, agent, onMessage }: { api: SalesApi; agent: AgentSettings | null; onMessage: (text: string) => void }) {
  const [open, setOpen] = useState(false), [slots, setSlots] = useState<Slot[] | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [start, setStart] = useState(""), [minutes, setMinutes] = useState(30);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll("_", " ");
  const connected = agent?.calendarProvider === "internal";

  const load = useCallback(async () => {
    try { setError(""); setSlots((await api.demoSlots()).slots as Slot[]); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load demo times."); }
  }, [api]);
  // The list is fetched the first time the panel is opened, from the click, not from an effect.
  const toggle = () => { if (!open && slots === null) void load(); setOpen(value => !value); };

  async function add(event: React.FormEvent) {
    event.preventDefault(); if (busy || !start) return;
    setBusy(true); setError("");
    try {
      const result = await api.demoSlots("", { method: "POST", body: JSON.stringify({ startsAt: [new Date(start).toISOString()], durationMinutes: minutes }) });
      if (result.created.length === 0) setError("That time was not added. It must be at least an hour away, within 90 days, and not already listed.");
      else { onMessage("Demo time added."); setStart(""); await load(); }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not add the demo time."); }
    finally { setBusy(false); }
  }

  async function cancel(slot: Slot) {
    if (busy) return;
    setBusy(true); setError("");
    try { await api.demoSlots(`/${slot.id}`, { method: "DELETE" }); onMessage("Demo time cancelled."); await load(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not cancel that time."); }
    finally { setBusy(false); }
  }

  return <section className="mb-4 rounded-xl border border-outline-variant/60 bg-surface-container-lowest" aria-labelledby="demo-times-title">
    <button type="button" className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left" aria-expanded={open} onClick={toggle}>
      <span id="demo-times-title" className="flex items-center gap-2 font-display text-[15px] font-semibold text-on-surface"><Icon name="event_available" className="text-[18px] text-primary" />Demo times</span>
      <span className="flex items-center gap-2 font-body text-[12px] text-on-surface-variant">{connected ? "Tinara books from these" : "Not connected to Tinara yet"}<Icon name={open ? "expand_less" : "expand_more"} className="text-[20px]" /></span>
    </button>
    {open ? <div className="border-t border-outline-variant/40 px-4 pb-4 pt-3">
      <p className="font-body text-[12px] text-on-surface-variant">
        {connected
          ? "Tinara offers only the open times below, and only those inside calling hours for the person she is calling. Times are in your time zone."
          : "These times are saved, but Tinara does not use them until the server's calendar provider is set to internal. Until then a person books every demo."}
      </p>
      {error ? <p role="alert" className="mt-2 rounded-lg border border-error/30 bg-error-container/50 px-3 py-2 font-body text-[13px] text-on-error-container">{error}</p> : null}
      <form className="mt-3 grid gap-2 sm:grid-cols-[1.4fr_0.8fr_auto] sm:items-end" onSubmit={add}>
        <label className="block"><span className={labelClass}>Start ({zone})</span><input type="datetime-local" step={900} className={inputClass} value={start} onChange={event => setStart(event.target.value)} disabled={busy} /></label>
        <label className="block"><span className={labelClass}>Length</span>
          <select className={inputClass} value={minutes} onChange={event => setMinutes(Number(event.target.value))} disabled={busy}>{LENGTHS.map(value => <option key={value} value={value}>{value} minutes</option>)}</select></label>
        <button type="submit" className={`${primaryButtonClass} sm:mb-px`} disabled={busy || !start}><Icon name="add" className="text-[16px]" />Add time</button>
      </form>
      {slots === null && !error ? <p className="mt-3 font-body text-[13px] text-on-surface-variant">Loading…</p> : null}
      {slots && slots.length === 0 ? <p className="mt-3 font-body text-[13px] text-on-surface-variant">No upcoming demo times. Add some so Tinara has something to offer.</p> : null}
      {slots && slots.length > 0 ? <ul className="mt-3 divide-y divide-outline-variant/40">{slots.map(slot => <li key={slot.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
        <span className="font-body text-[13px] text-on-surface"><span className="font-semibold">{when(slot.startsAt)}</span> <span className="text-on-surface-variant">to {new Intl.DateTimeFormat("en-AU", { hour: "numeric", minute: "2-digit" }).format(new Date(slot.endsAt))}</span></span>
        <span className="flex items-center gap-2">
          <span className={`rounded-full border px-2 py-0.5 font-body text-[11px] font-semibold ${slot.state === "booked" ? "border-primary/40 bg-primary/10 text-on-surface" : "border-outline-variant/60 text-on-surface-variant"}`}>{STATE_TEXT[slot.state]}</span>
          {slot.state === "open" || slot.state === "held" ? <button type="button" className={dangerButtonClass} disabled={busy} onClick={() => void cancel(slot)} aria-label={`Cancel ${when(slot.startsAt)}`}><Icon name="close" className="text-[16px]" />Cancel</button> : null}
        </span>
      </li>)}</ul> : null}
      <div className="mt-3"><button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => void load()}><Icon name="refresh" className="text-[16px]" />Refresh</button></div>
    </div> : null}
  </section>;
}
