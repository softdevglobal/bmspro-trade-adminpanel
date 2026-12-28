"use client";

import { useCallback, useEffect, useState } from "react";
import {
  GATE_HOLD_LABELS, Icon, dangerButtonClass, formatDateTime, inputClass, labelClass, primaryButtonClass, secondaryButtonClass,
  selectArrowStyle, selectClass,
  type CallReadiness, type Lead, type SalesApi,
} from "./sales-shared";

const DNCR_CHOICES = [
  { value: "not_registered", label: "Not on the register" },
  { value: "registered", label: "On the register" },
  { value: "exempt", label: "Exempt (give the reason)" },
] as const;

/**
 * What would hold a call to this lead right now, the Do Not Call Register check on record, a form to record a new
 * check, and a way to record that the person asked to stop. Command Center decides everything here: this panel only
 * shows its answer and sends what staff type. It never dials or messages anyone.
 */
export function CallingChecks({ lead, api, onMessage, onChanged }: { lead: Lead; api: SalesApi; onMessage: (text: string) => void; onChanged: () => Promise<void> | void }) {
  const [readiness, setReadiness] = useState<CallReadiness | null>(null), [error, setError] = useState("");
  const [result, setResult] = useState<(typeof DNCR_CHOICES)[number]["value"]>("not_registered"), [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false), [confirmStop, setConfirmStop] = useState(false);

  const load = useCallback(async () => {
    try { const next = await api.leads(`/${lead.id}/call-readiness`); setError(""); setReadiness(next); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Could not load the calling checks."); }
  }, [api, lead.id]);

  useEffect(() => {
    let active = true;
    void api.leads(`/${lead.id}/call-readiness`).then(next => {
      if (active) { setError(""); setReadiness(next); }
    }).catch(caught => {
      if (active) setError(caught instanceof Error ? caught.message : "Could not load the calling checks.");
    });
    return () => { active = false; };
  }, [api, lead.id, lead.version]);

  async function recordCheck(event: React.FormEvent) {
    event.preventDefault();
    if (reference.trim().length < 3) { setError("Say where the check came from (at least 3 characters)."); return; }
    setBusy(true);
    try {
      await api.leads(`/${lead.id}/dncr-check`, { method: "POST", body: JSON.stringify({ result, reference: reference.trim() }) });
      setReference(""); onMessage("Do Not Call Register check saved."); await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not save the check."); }
    finally { setBusy(false); }
  }

  async function recordStop() {
    setBusy(true);
    try {
      await api.leads(`/${lead.id}/suppress`, { method: "POST", body: JSON.stringify({ reason: "staff" }) });
      setConfirmStop(false); onMessage("Opt-out saved. No calls or messages will go to this contact."); await load(); await onChanged();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not save the opt-out."); }
    finally { setBusy(false); }
  }

  const holdText = readiness?.hold ? (GATE_HOLD_LABELS[readiness.hold.code] ?? readiness.hold.message) : "";

  return (
    <section className="rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4" aria-labelledby="lead-checks-title">
      <div className="flex items-center justify-between gap-2">
        <h3 id="lead-checks-title" className="flex items-center gap-2 font-display text-[15px] font-semibold text-on-surface"><Icon name="verified_user" className="text-[18px] text-primary" />Calling checks</h3>
        <button type="button" className="rounded-lg p-1.5 text-on-surface-variant transition-colors hover:bg-surface-container-low" aria-label="Refresh calling checks" onClick={() => void load()}><Icon name="refresh" className="text-[18px]" /></button>
      </div>

      {error && <p role="alert" className="mt-2 rounded-lg bg-error/10 px-3 py-2 font-body text-[12px] text-error">{error}</p>}

      {!readiness ? (!error && <p className="mt-2 font-body text-[12px] text-on-surface-variant">Checking…</p>) : (
        <>
          <p className={`mt-2 flex items-start gap-2 rounded-lg px-3 py-2 font-body text-[13px] ${readiness.ready ? "bg-primary/10 text-on-surface" : "bg-tertiary-container/50 text-on-surface"}`}>
            <Icon name={readiness.ready ? "check_circle" : "block"} className="mt-0.5 shrink-0 text-[16px]" />
            <span>{readiness.ready ? "Nothing is holding a call to this contact right now." : `On hold: ${holdText}`}</span>
          </p>
          <p className="mt-2 font-body text-[12px] text-on-surface-variant">
            {readiness.dncr
              ? `Do Not Call Register: ${DNCR_CHOICES.find(choice => choice.value === readiness.dncr?.result)?.label ?? readiness.dncr.result}, checked ${formatDateTime(readiness.dncr.checkedAt)} (${readiness.dncr.reference}).`
              : readiness.dncrRequired
                ? "Do Not Call Register: no check on record. A call cannot be approved until one is saved."
                : "Do Not Call Register: no check on record. Command Center does not need one before a call. If you save a check that says the number is on the register, calls stop."}
          </p>

          <form className="mt-3 grid gap-2 sm:grid-cols-[1fr_1.4fr_auto] sm:items-end" onSubmit={recordCheck}>
            <label className="block"><span className={labelClass}>Register check result</span>
              <select className={selectClass} style={selectArrowStyle} value={result} onChange={event => setResult(event.target.value as typeof result)}>
                {DNCR_CHOICES.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
              </select></label>
            <label className="block"><span className={labelClass}>Where it came from</span>
              <input className={inputClass} value={reference} maxLength={120} placeholder="Wash reference or exemption reason" onChange={event => setReference(event.target.value)} /></label>
            <button type="submit" className={`${primaryButtonClass} sm:mb-px`} disabled={busy}><Icon name="save" className="text-[16px]" />Save check</button>
          </form>
          <p className="mt-1 font-body text-[11px] text-on-surface-variant">Run the register wash outside this page, then record its result here. Only a hash of the number is kept.</p>

          <div className="mt-3 border-t border-outline-variant/40 pt-3">
            {confirmStop ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-body text-[12px] text-on-surface">Stop all calls and messages to this contact?</span>
                <button type="button" className={dangerButtonClass} disabled={busy} onClick={() => void recordStop()}>Yes, record the opt-out</button>
                <button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => setConfirmStop(false)}>Cancel</button>
              </div>
            ) : (
              <button type="button" className={dangerButtonClass} disabled={busy} onClick={() => setConfirmStop(true)}><Icon name="do_not_disturb_on" className="text-[16px]" />Record that they asked to stop</button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
