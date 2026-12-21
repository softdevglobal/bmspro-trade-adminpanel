"use client";

import { useState } from "react";

import { Icon, dangerButtonClass, formatDateTime, inputClass, labelClass, primaryButtonClass, secondaryButtonClass, selectArrowStyle, selectClass, type SalesApi } from "./sales-shared";

type Metrics = {
  period: { from: string; to: string };
  sample: { connectedEligibleCalls: number; smallSample: boolean; smallSampleBelow: number };
  funnel: Record<"connectedEligibleCalls" | "interested" | "demoBookings" | "demoLinksOpened" | "demoSessionsStarted" | "completedDemos" | "subscribed" | "live", number>;
  completedDemosPer100ConnectedEligibleCalls: number | null;
  breakouts: { calls: { answered: number; noAnswer: number; failed: number }; outcomes: Record<string, number>; noShows: number; rescheduled: number; optOuts: number; failedLinks: number; rejectedDemoEvents: number; unknownActions: number };
  notRecorded: string[];
};
type Stop = { id: string; code: string; detail: string; raisedBy: string; raisedAt: string; clearedBy: string | null; clearedReason: string | null; clearedAt: string | null };
type Stops = { open: Stop[]; recentlyCleared: Stop[] };
type Readiness = { ready: boolean; releaseHoldOn: boolean; checks: { id: string; label: string; ok: boolean; detail: string }[]; note: string };

const STOP_LABELS: Record<string, string> = {
  unauthorised_dial: "A call went to someone it should not have", unauthorised_send: "A message went out that should not have", wrong_billing: "Billing was wrong",
  tenant_leak: "One business could see another's data", misrepresented_feature: "A feature was described that does not work", unresolved_record_state: "A record is stuck in an unknown state",
};
const AREAS = ["compliance", "engineering", "product", "support", "owner"] as const;
const FUNNEL: [keyof Metrics["funnel"], string][] = [
  ["connectedEligibleCalls", "Connected calls that counted"], ["interested", "Interested"], ["demoBookings", "Demos booked"], ["demoLinksOpened", "Demo links opened"],
  ["demoSessionsStarted", "Demo sessions started"], ["completedDemos", "Demos completed"], ["subscribed", "Subscribed"], ["live", "Live"],
];
const NOT_RECORDED: Record<string, string> = { plan_selected: "Plan chosen", complaints: "Complaints", qualified_demos: "Qualified demos" };
const DAYS = [7, 30, 90] as const;

type Tab = "numbers" | "stops" | "release";

/**
 * The pilot's controls for a super admin: the numbers, what has stopped the agent, and whether a release could go ahead. Reading
 * a number or a checklist changes nothing. Clearing a stop does not restart the agent, and "ready" does not lift the release hold:
 * both stay separate, deliberate steps.
 */
export function PilotControlsPanel({ api, onMessage, onChanged }: { api: SalesApi; onMessage: (text: string) => void; onChanged: () => void }) {
  const [open, setOpen] = useState(false), [tab, setTab] = useState<Tab>("numbers"), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [days, setDays] = useState<(typeof DAYS)[number]>(30), [metrics, setMetrics] = useState<Metrics | null>(null);
  const [stops, setStops] = useState<Stops | null>(null), [clearing, setClearing] = useState<string | null>(null), [clearReason, setClearReason] = useState("");
  const [raise, setRaise] = useState({ code: "", detail: "" });
  const [readiness, setReadiness] = useState<Readiness | null>(null), [signoff, setSignoff] = useState({ area: "", evidenceRef: "" });

  const fail = (cause: unknown, fallback: string) => setError(cause instanceof Error ? cause.message : fallback);
  async function loadMetrics(period = days) {
    try {
      const to = new Date(), from = new Date(to.getTime() - period * 86_400_000);
      const loaded = await api.pilot(`metrics?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`) as Metrics;
      setMetrics(loaded); setError("");
    } catch (cause) { fail(cause, "Could not load the numbers."); }
  }
  async function loadStops() { try { setStops(await api.pilot("stops") as Stops); setError(""); } catch (cause) { fail(cause, "Could not load stop conditions."); } }
  async function loadReadiness() { try { setReadiness(await api.pilot("release-readiness") as Readiness); setError(""); } catch (cause) { fail(cause, "Could not load release readiness."); } }

  function choose(next: Tab) {
    setTab(next); setError("");
    if (next === "numbers" && !metrics) void loadMetrics(); if (next === "stops" && !stops) void loadStops(); if (next === "release" && !readiness) void loadReadiness();
  }
  const toggle = () => { if (!open && !metrics) void loadMetrics(); setOpen(value => !value); };

  async function clearStop(stop: Stop, event: React.FormEvent) {
    event.preventDefault(); if (busy) return;
    setBusy(true); setError("");
    try { setStops(await api.pilot(`stops/${stop.id}/clear`, { method: "POST", body: JSON.stringify({ reason: clearReason.trim() }) }) as Stops); setClearing(null); setClearReason(""); onMessage("Stop condition cleared. The agent stays paused until you resume it."); onChanged(); }
    catch (cause) { fail(cause, "Could not clear the stop."); } finally { setBusy(false); }
  }
  async function raiseStop(event: React.FormEvent) {
    event.preventDefault(); if (busy) return;
    setBusy(true); setError("");
    try { const result = await api.pilot("stops", { method: "POST", body: JSON.stringify({ code: raise.code, detail: raise.detail.trim() }) }); setStops({ open: result.open, recentlyCleared: result.recentlyCleared }); setRaise({ code: "", detail: "" }); onMessage(result.raised ? "Stop condition raised. The Sales Agent is paused." : "That stop is already open."); onChanged(); }
    catch (cause) { fail(cause, "Could not raise the stop."); } finally { setBusy(false); }
  }
  async function saveSignoff(event: React.FormEvent) {
    event.preventDefault(); if (busy) return;
    setBusy(true); setError("");
    try { setReadiness(await api.pilot("signoffs", { method: "POST", body: JSON.stringify({ area: signoff.area, evidenceRef: signoff.evidenceRef.trim() }) }) as Readiness); setSignoff({ area: "", evidenceRef: "" }); onMessage("Sign-off recorded."); }
    catch (cause) { fail(cause, "Could not record the sign-off."); } finally { setBusy(false); }
  }

  const tabButton = (id: Tab, name: string) => <button type="button" role="tab" aria-selected={tab === id} onClick={() => choose(id)}
    className={`rounded-lg px-3 py-1.5 font-body text-[13px] font-semibold ${tab === id ? "bg-primary text-on-primary" : "border border-outline-variant/60 text-on-surface hover:bg-surface-container-low"}`}>{name}</button>;

  return <section className="mb-4 rounded-xl border border-outline-variant/60 bg-surface-container-lowest" aria-labelledby="pilot-title">
    <button type="button" className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left" aria-expanded={open} onClick={toggle}>
      <span id="pilot-title" className="flex items-center gap-2 font-display text-[15px] font-semibold text-on-surface"><Icon name="monitoring" className="text-[18px] text-primary" />Pilot controls</span>
      <span className="flex items-center gap-2 font-body text-[12px] text-on-surface-variant">Numbers, stops and release sign-offs<Icon name={open ? "expand_less" : "expand_more"} className="text-[20px]" /></span>
    </button>
    {open ? <div className="border-t border-outline-variant/40 px-4 pb-4 pt-3">
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Pilot controls">{tabButton("numbers", "Numbers")}{tabButton("stops", `Stop conditions${stops && stops.open.length ? ` (${stops.open.length})` : ""}`)}{tabButton("release", "Release readiness")}</div>
      {error ? <p role="alert" className="mt-3 rounded-lg border border-error/30 bg-error-container/50 px-3 py-2 font-body text-[13px] text-on-error-container">{error}</p> : null}

      {tab === "numbers" ? <div className="mt-3">
        <div className="flex flex-wrap items-center gap-1.5"><span className={labelClass}>Period</span>{DAYS.map(value => <button key={value} type="button" className={days === value ? primaryButtonClass : secondaryButtonClass} onClick={() => { setDays(value); void loadMetrics(value); }}>Last {value} days</button>)}</div>
        {!metrics && !error ? <p className="mt-3 font-body text-[13px] text-on-surface-variant">Loading…</p> : null}
        {metrics ? <>
          <div className="mt-3 rounded-lg bg-surface-container-low p-3">
            <p className={labelClass}>Completed demos per 100 connected calls that counted</p>
            <p className="mt-1 font-display text-[1.6rem] font-semibold text-on-surface">{metrics.completedDemosPer100ConnectedEligibleCalls ?? "No calls yet"}</p>
            {metrics.sample.smallSample ? <p className="mt-1 font-body text-[12px] text-amber-900">Small sample: {metrics.sample.connectedEligibleCalls} connected {metrics.sample.connectedEligibleCalls === 1 ? "call" : "calls"}, under {metrics.sample.smallSampleBelow}. Do not read this as a trend.</p> : null}
          </div>
          <table className="mt-3 w-full font-body text-[13px]"><tbody>{FUNNEL.map(([key, name]) => <tr key={key} className="border-t border-outline-variant/40"><td className="py-1.5 text-on-surface-variant">{name}</td><td className="py-1.5 text-right font-semibold text-on-surface">{metrics.funnel[key]}</td></tr>)}</tbody></table>
          <p className="mt-3 font-body text-[12px] text-on-surface-variant">
            Calls: {metrics.breakouts.calls.answered} answered, {metrics.breakouts.calls.noAnswer} no answer, {metrics.breakouts.calls.failed} failed. Opt-outs: {metrics.breakouts.optOuts}. No-shows: {metrics.breakouts.noShows}. Rescheduled: {metrics.breakouts.rescheduled}.
            Demo events refused: {metrics.breakouts.rejectedDemoEvents}. Links that failed to send: {metrics.breakouts.failedLinks}. Actions with an unknown result: {metrics.breakouts.unknownActions}.
          </p>
          <p className="mt-1 font-body text-[12px] text-on-surface-variant">Not recorded anywhere yet: {metrics.notRecorded.map(item => NOT_RECORDED[item] ?? item).join(", ")}. Period {formatDateTime(metrics.period.from)} to {formatDateTime(metrics.period.to)}.</p>
        </> : null}
      </div> : null}

      {tab === "stops" ? <div className="mt-3">
        <p className="font-body text-[12px] text-on-surface-variant">A stop pauses the Sales Agent. Clearing a stop does not restart it: resume the agent yourself, when you are sure.</p>
        {!stops && !error ? <p className="mt-3 font-body text-[13px] text-on-surface-variant">Loading…</p> : null}
        {stops && stops.open.length === 0 ? <p className="mt-3 flex items-center gap-1.5 font-body text-[13px] text-on-surface"><Icon name="check_circle" className="text-[18px] text-primary" />No open stop conditions.</p> : null}
        {stops?.open.map(stop => <div key={stop.id} className="mt-3 rounded-lg border border-error/30 bg-error-container/30 p-3">
          <p className="font-body text-[13px] font-semibold text-on-surface">{STOP_LABELS[stop.code] ?? stop.code}</p>
          <p className="font-body text-[13px] text-on-surface">{stop.detail}</p>
          <p className="font-body text-[11px] text-on-surface-variant">Raised {formatDateTime(stop.raisedAt)} by {stop.raisedBy}</p>
          {clearing === stop.id ? <form className="mt-2 space-y-2" onSubmit={event => void clearStop(stop, event)}>
            <label className="block"><span className={labelClass}>Why it is safe to clear (10 or more characters)</span><input className={inputClass} maxLength={300} value={clearReason} disabled={busy} onChange={event => setClearReason(event.target.value)} /></label>
            <div className="flex gap-2"><button type="submit" className={primaryButtonClass} disabled={busy || clearReason.trim().length < 10}>{busy ? "Clearing…" : "Clear this stop"}</button><button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => { setClearing(null); setClearReason(""); }}>Cancel</button></div>
          </form> : <div className="mt-2"><button type="button" className={secondaryButtonClass} onClick={() => { setClearing(stop.id); setClearReason(""); }}>Clear…</button></div>}
        </div>)}
        {stops && stops.recentlyCleared.length > 0 ? <details className="mt-3"><summary className="cursor-pointer font-body text-[12px] font-semibold text-on-surface-variant">Recently cleared ({stops.recentlyCleared.length})</summary>
          <ul className="mt-2 space-y-1">{stops.recentlyCleared.map(stop => <li key={stop.id} className="font-body text-[12px] text-on-surface-variant">{STOP_LABELS[stop.code] ?? stop.code}. Cleared {stop.clearedAt ? formatDateTime(stop.clearedAt) : ""} by {stop.clearedBy}: {stop.clearedReason}</li>)}</ul></details> : null}
        <form className="mt-4 space-y-2 border-t border-outline-variant/40 pt-3" onSubmit={event => void raiseStop(event)}>
          <p className={labelClass}>Raise a stop by hand</p>
          <p className="font-body text-[12px] text-on-surface-variant">Use this if you saw something the system cannot detect. It pauses the Sales Agent straight away.</p>
          <label className="block"><span className={labelClass}>What happened</span><select className={selectClass} style={selectArrowStyle} value={raise.code} disabled={busy} onChange={event => setRaise(previous => ({ ...previous, code: event.target.value }))}><option value="">Choose</option>{Object.entries(STOP_LABELS).map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
          <label className="block"><span className={labelClass}>Details (5 or more characters)</span><input className={inputClass} maxLength={300} value={raise.detail} disabled={busy} onChange={event => setRaise(previous => ({ ...previous, detail: event.target.value }))} /></label>
          <button type="submit" className={dangerButtonClass} disabled={busy || !raise.code || raise.detail.trim().length < 5}><Icon name="pause_circle" className="text-[16px]" />Raise stop and pause the agent</button>
        </form>
      </div> : null}

      {tab === "release" ? <div className="mt-3">
        {!readiness && !error ? <p className="font-body text-[13px] text-on-surface-variant">Loading…</p> : null}
        {readiness ? <>
          <p className={`rounded-lg px-3 py-2 font-body text-[13px] font-semibold ${readiness.ready ? "bg-primary/10 text-on-surface" : "bg-tertiary-container/50 text-on-surface"}`}>{readiness.ready ? "Every check passes." : "Not ready yet."} Release hold is {readiness.releaseHoldOn ? "on" : "off"}.</p>
          <ul className="mt-3 divide-y divide-outline-variant/40">{readiness.checks.map(check => <li key={check.id} className="flex items-start gap-2 py-1.5 font-body text-[13px]"><Icon name={check.ok ? "check_circle" : "radio_button_unchecked"} className={`mt-0.5 text-[18px] ${check.ok ? "text-primary" : "text-on-surface-variant"}`} /><span className="flex-1 text-on-surface">{check.label}<span className="block text-[12px] text-on-surface-variant">{check.detail}</span></span></li>)}</ul>
          <p className="mt-2 font-body text-[12px] text-on-surface-variant">{readiness.note}</p>
        </> : null}
        <form className="mt-4 space-y-2 border-t border-outline-variant/40 pt-3" onSubmit={event => void saveSignoff(event)}>
          <p className={labelClass}>Record your sign-off</p>
          <p className="font-body text-[12px] text-on-surface-variant">Sign off one area you are responsible for, and say where the evidence is. It is recorded under your name and replaces that area&apos;s earlier sign-off.</p>
          <label className="block"><span className={labelClass}>Area</span><select className={selectClass} style={selectArrowStyle} value={signoff.area} disabled={busy} onChange={event => setSignoff(previous => ({ ...previous, area: event.target.value }))}><option value="">Choose</option>{AREAS.map(area => <option key={area} value={area}>{area[0]!.toUpperCase() + area.slice(1)}</option>)}</select></label>
          <label className="block"><span className={labelClass}>Evidence (a document name, ticket or link)</span><input className={inputClass} maxLength={200} value={signoff.evidenceRef} disabled={busy} onChange={event => setSignoff(previous => ({ ...previous, evidenceRef: event.target.value }))} /></label>
          <button type="submit" className={primaryButtonClass} disabled={busy || !signoff.area || signoff.evidenceRef.trim().length < 3 || /[\r\n<>{}]/.test(signoff.evidenceRef)}><Icon name="verified" className="text-[16px]" />Record sign-off</button>
        </form>
      </div> : null}
    </div> : null}
  </section>;
}
