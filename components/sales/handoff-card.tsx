"use client";

import { useCallback, useEffect, useState } from "react";

import { Icon, inputClass, labelClass, primaryButtonClass, secondaryButtonClass, selectArrowStyle, selectClass, type Lead, type SalesApi } from "./sales-shared";

type Handoff = { handoffState: string; outreachStopped: boolean; provision: { state: string; code: string | null } | null };

export const HANDOFF_LABELS: Record<string, string> = {
  none: "No handoff yet", demo_agreed: "Demo agreed", demo_booked: "Demo booked", demo_completed: "Demo completed", offer_accepted: "Offer accepted",
  billing_verified: "Billing verified by Trade", provisioning: "Setup in progress", shadow: "Shadow mode", live: "Live", manual_review: "Manual review", closed: "Closed",
};

/** The states a person may set. The rest come from a call, the demo or Trade's own account events. Command Center enforces this again. */
const PERSON_MAY_SET = ["demo_agreed", "offer_accepted", "manual_review", "closed"] as const;
const SET_HELP: Record<(typeof PERSON_MAY_SET)[number], string> = {
  demo_agreed: "They agreed to a demo, outside a call.",
  offer_accepted: "They said yes. This stops all sales calls and messages to them.",
  manual_review: "Something needs a person to look at it. Sales calls and messages stop until then.",
  closed: "Nothing more to do for this lead. It cannot be moved again.",
};
const PROVISION_TEXT: Record<string, string> = { confirmed: "Setup request sent to Trade", requested: "Sending the setup request", failed: "The setup request did not go. You can try again", unknown: "The setup request may have reached Trade. Check with Trade before sending another", cancelled: "Cancelled" };

const sectionTitleClass = "flex items-center gap-2 font-display text-[15px] font-semibold text-on-surface";
const plain = (value: string) => /^[^\r\n{}<>]{3,}$/.test(value.trim());

/**
 * Where this lead is on the way from a yes to a live Trade account, and the two things a person can do about it: record a
 * handoff state, and (once Trade has confirmed billing) ask Trade to set up the business. Sales calls and messages stop when an
 * offer is accepted. Each move is checked again by Command Center and kept in the lead's history.
 */
export function HandoffCard({ lead, api, onMessage, onChanged }: { lead: Lead; api: SalesApi; onMessage: (text: string) => void; onChanged: () => Promise<void> | void }) {
  const [data, setData] = useState<Handoff | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [to, setTo] = useState<(typeof PERSON_MAY_SET)[number] | "">(""), [reason, setReason] = useState(""), [confirm, setConfirm] = useState(false);
  const [form, setForm] = useState({ authorisedOwnerRef: "", offerVersion: "", verifiedPurchaseRef: "", agreedSetupScope: "" });

  const load = useCallback(async () => {
    try { const loaded = await api.leads(`/${lead.id}/handoff`) as Handoff; setData(loaded); setError(""); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load the handoff."); }
  }, [api, lead.id]);
  // Reads this lead's handoff when the panel opens and whenever the lead changes (same pattern as Calling checks).
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load, lead.version]);

  async function setState(event: React.FormEvent) {
    event.preventDefault(); if (busy || !to) return;
    if (to === "offer_accepted" && !confirm) { setConfirm(true); return; }
    setBusy(true); setError("");
    try {
      await api.leads(`/${lead.id}/handoff`, { method: "POST", body: JSON.stringify({ state: to, reason: reason.trim() }) });
      onMessage(`Handoff set to ${HANDOFF_LABELS[to]}.`); setTo(""); setReason(""); setConfirm(false);
      await Promise.all([load(), onChanged()]);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not change the handoff."); setConfirm(false); }
    finally { setBusy(false); }
  }

  async function requestSetup(event: React.FormEvent) {
    event.preventDefault(); if (busy) return;
    setBusy(true); setError("");
    try {
      const result = await api.leads(`/${lead.id}/provision-request`, { method: "POST", body: JSON.stringify({ ...Object.fromEntries(Object.entries(form).map(([key, value]) => [key, value.trim()])), currency: "AUD" }) });
      onMessage(result.status === "ALREADY_REQUESTED" ? "A setup request was already sent." : "Setup request sent to Trade.");
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not send the setup request."); await load(); }
    finally { setBusy(false); }
  }

  const state = data?.handoffState ?? "none";
  const canRequest = state === "billing_verified" && !data?.provision;
  const formOk = Object.values(form).every(plain) && form.authorisedOwnerRef.length <= 120 && form.offerVersion.length <= 40 && form.verifiedPurchaseRef.length <= 120;

  return <section className="rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4" aria-labelledby="lead-handoff-title">
    <div className="flex items-center justify-between gap-2">
      <h3 id="lead-handoff-title" className={sectionTitleClass}><Icon name="swap_horiz" className="text-[18px] text-primary" />Handoff to Trade</h3>
      <button type="button" className="rounded-lg p-1.5 text-on-surface-variant hover:bg-surface-container-low" aria-label="Refresh handoff" onClick={() => void load()}><Icon name="refresh" /></button>
    </div>
    {error ? <p role="alert" className="mt-2 rounded-lg bg-error/10 px-3 py-2 font-body text-[12px] text-error">{error}</p> : null}
    {!data && !error ? <p className="mt-2 font-body text-[12px] text-on-surface-variant">Checking…</p> : null}
    {data ? <>
      <p className="mt-2 font-body text-[14px] font-semibold text-on-surface">{HANDOFF_LABELS[state] ?? state}</p>
      {data.outreachStopped ? <p className="mt-1 flex items-start gap-1.5 font-body text-[12px] text-on-surface-variant"><Icon name="block" className="mt-px text-[14px]" />Sales calls and messages to this contact are stopped.</p> : null}
      {data.provision ? <p className="mt-1 font-body text-[12px] text-on-surface-variant">{PROVISION_TEXT[data.provision.state] ?? data.provision.state}.</p> : null}

      {state !== "closed" ? <form className="mt-3 space-y-2 border-t border-outline-variant/40 pt-3" onSubmit={setState}>
        <label className="block"><span className={labelClass}>Record a change</span>
          <select className={selectClass} style={selectArrowStyle} value={to} disabled={busy} onChange={event => { setTo(event.target.value as typeof to); setConfirm(false); }}>
            <option value="">Choose</option>{PERSON_MAY_SET.filter(item => item !== state).map(item => <option key={item} value={item}>{HANDOFF_LABELS[item]}</option>)}</select></label>
        {to ? <>
          <p className="font-body text-[12px] text-on-surface-variant">{SET_HELP[to]}</p>
          <label className="block"><span className={labelClass}>Reason (kept in the history)</span>
            <input className={inputClass} maxLength={300} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} placeholder="e.g. Owner said yes on the phone" /></label>
          {confirm ? <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 font-body text-[12px] text-amber-900">This stops every sales call and message to this contact. Press Confirm to go ahead.</p> : null}
          <button type="submit" className={confirm ? primaryButtonClass : secondaryButtonClass} disabled={busy || reason.trim().length < 3}>{busy ? "Saving…" : confirm ? "Confirm" : "Save change"}</button>
        </> : null}
      </form> : null}

      {canRequest ? <form className="mt-3 space-y-2 border-t border-outline-variant/40 pt-3" onSubmit={requestSetup}>
        <p className={labelClass}>Ask Trade to set up the business</p>
        <p className="font-body text-[12px] text-on-surface-variant">Trade has confirmed billing. Fill in what was agreed, then send the request once.</p>
        {([["authorisedOwnerRef", "Who authorised it (name or reference)"], ["offerVersion", "Offer version"], ["verifiedPurchaseRef", "Purchase reference from Trade"], ["agreedSetupScope", "What was agreed for setup"]] as const).map(([key, name]) =>
          <label key={key} className="block"><span className={labelClass}>{name}</span>
            <input className={inputClass} maxLength={key === "agreedSetupScope" ? 300 : key === "offerVersion" ? 40 : 120} value={form[key]} disabled={busy} onChange={event => setForm(previous => ({ ...previous, [key]: event.target.value }))} /></label>)}
        <p className="font-body text-[11px] text-on-surface-variant">Currency is AUD. No line breaks or the characters &lt; &gt; {"{ }"}.</p>
        <button type="submit" className={primaryButtonClass} disabled={busy || !formOk}>{busy ? "Sending…" : "Send setup request"}</button>
      </form> : null}
    </> : null}
  </section>;
}
