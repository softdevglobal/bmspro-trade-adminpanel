"use client";

import { useCallback, useEffect, useState } from "react";
import { DeleteConfirmModal } from "@/components/delete-confirm-modal";
import { selectArrowStyle } from "@/components/sales/sales-shared";
import { useAuth } from "@/lib/auth/auth-context";

/**
 * Sales tab panel for super admins: Trade account events that Sales could not match to a lead (link the
 * business to a lead, or dismiss), and messages to Command Center that failed every retry (send again or
 * dismiss). Shows types, business names and ids, codes and times only.
 */
type LeadChoice = { id: string; businessName: string; stage: string };
type UnmatchedEvent = {
  eventId: string; type: string; businessRef: string; leadRef: string | null; occurredAt: string; receivedAt: string;
  businessName: string | null; linkedLeadRef: string | null;
};
type FailedMessage = { id: string; kind: "agent-link-event" | "sales-event"; type: string; businessId: string | null; occurredAt: string | null; attempts: number; lastCode: string; reason?: FailedReason; failedAt: string | null };
type FailedReason = "setup" | "refused" | "unreachable";
type Outbox = { waiting: number; failed: FailedMessage[]; salesEventsEnabled: boolean; agentLinkEnabled: boolean };

const EVENT_TYPE_LABELS: Record<string, string> = {
  "trial.started": "Trial started", "subscription.paid": "First payment", "account.active": "First renewal paid",
  "mailbox.disconnected": "Mailbox disconnected", "mailbox.reconnected": "Mailbox reconnected", "mailbox.removed": "Mailbox removed",
};
const KIND_LABELS: Record<FailedMessage["kind"], string> = { "sales-event": "Sales event", "agent-link-event": "Super Agent report" };
/** Why a message failed and what to do (lib/ai/agent-link/outbox.ts failedReason). */
const REASONS: Record<FailedReason, { label: string; help: string; tone: string }> = {
  setup: { label: "Setup problem", tone: "bg-amber-50 text-amber-800 ring-amber-200",
    help: "Check the shared secret, the server clock and that this feature is on in Command Center, then send it again." },
  refused: { label: "Refused", tone: "bg-rose-50 text-rose-700 ring-rose-200",
    help: "Command Center refused this message. Sending it again will not help until the cause is fixed; otherwise dismiss it." },
  unreachable: { label: "Not delivered", tone: "bg-surface-container-low text-on-surface-variant ring-outline-variant/60",
    help: "Command Center could not be reached on any retry. Send it again once it is back." },
};
const reasonOf = (message: FailedMessage) => REASONS[message.reason ?? "unreachable"] ?? REASONS.unreachable;
const buttonClass = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-outline-variant/60 bg-surface-container-lowest px-3 py-2 font-body text-[13px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const dangerButtonClass = "inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 font-body text-[13px] font-semibold text-error transition-colors hover:bg-error/10 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const selectClass = "h-9 min-w-[200px] appearance-none rounded-lg border border-outline-variant/60 bg-surface-container-lowest bg-[length:1.125rem] bg-[right_0.7rem_center] bg-no-repeat pl-2.5 pr-8 font-body text-[13px] text-on-surface focus:border-primary/40 focus:outline-none focus:ring-2 focus:ring-primary/10 disabled:opacity-60";

class RequestError extends Error {
  constructor(message: string, readonly code: string | null) { super(message); }
}

export function TradeSalesSyncPanel({ leads, onChanged }: { leads: LeadChoice[]; onChanged: (message: string) => void }) {
  const { user } = useAuth();
  const [events, setEvents] = useState<UnmatchedEvent[] | null>(null), [outbox, setOutbox] = useState<Outbox | null>(null);
  const [eventsError, setEventsError] = useState(""), [outboxError, setOutboxError] = useState(""), [busy, setBusy] = useState("");
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<{ title: string; description: string; confirmLabel: string; run: () => Promise<void> } | null>(null), [confirmBusy, setConfirmBusy] = useState(false);

  const call = useCallback(async (path: string, options?: RequestInit) => {
    if (!user) throw new RequestError("Sign in again to access sales.", null);
    const response = await fetch(path, { ...options, cache: "no-store", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` } });
    const body = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (!response.ok) throw new RequestError(typeof body.error === "string" ? body.error : "Request failed.", typeof body.code === "string" ? body.code : null);
    return body;
  }, [user]);

  const loadEvents = useCallback(async () => {
    try { setEventsError(""); setEvents(((await call("/api/sales/unmatched-events")).events ?? []) as UnmatchedEvent[]); }
    catch (cause) { setEventsError(cause instanceof Error ? cause.message : "Could not load unmatched events."); }
  }, [call]);
  const loadOutbox = useCallback(async () => {
    try { setOutboxError(""); setOutbox(await call("/api/sales/outbox") as Outbox); }
    catch (cause) { setOutboxError(cause instanceof Error ? cause.message : "Could not load messages to Command Center."); }
  }, [call]);

  useEffect(() => {
    let active = true;
    void Promise.allSettled([call("/api/sales/unmatched-events"), call("/api/sales/outbox")]).then(([unmatched, messages]) => {
      if (!active) return;
      if (unmatched.status === "fulfilled") setEvents((unmatched.value.events ?? []) as UnmatchedEvent[]);
      else setEventsError(unmatched.reason instanceof Error ? unmatched.reason.message : "Could not load unmatched events.");
      if (messages.status === "fulfilled") setOutbox(messages.value as Outbox);
      else setOutboxError(messages.reason instanceof Error ? messages.reason.message : "Could not load messages to Command Center.");
    });
    return () => { active = false; };
  }, [call]);

  const leadName = (id: string | null) => (id ? leads.find(lead => lead.id === id)?.businessName ?? "another lead" : null);

  async function runConfirm() {
    if (!confirm || confirmBusy) return;
    setConfirmBusy(true);
    try { await confirm.run(); } finally { setConfirmBusy(false); setConfirm(null); }
  }

  async function doLink(event: UnmatchedEvent, leadId: string, moving: boolean) {
    const name = event.businessName ?? "this business";
    setBusy(event.eventId); setEventsError("");
    try {
      const body = await call(`/api/sales/links/${leadId}`, { method: "PUT", body: JSON.stringify({ businessId: event.businessRef, ...(moving ? { replace: true } : {}) }) });
      const sent = Object.values((body.events ?? {}) as Record<string, string>).filter(result => result === "sent").length;
      await loadEvents();
      onChanged(sent
        ? `${name} linked to ${leadName(leadId)}. Its account events were sent again and earlier unmatched ones are settled.`
        : `${name} linked to ${leadName(leadId)}. Nothing could be sent to Sales right now; if the event is still listed, dismiss it once it is handled.`);
    } catch (cause) {
      setEventsError(cause instanceof RequestError && cause.code === "LEAD_ALREADY_LINKED"
        ? "That lead is linked to another business. Unlink it from the lead first."
        : cause instanceof Error ? cause.message : "Could not link the business.");
    } finally { setBusy(""); }
  }

  function link(event: UnmatchedEvent) {
    const leadId = chosen[event.eventId];
    if (!leadId || busy) return;
    const moving = !!event.linkedLeadRef && event.linkedLeadRef !== leadId;
    if (moving) setConfirm({ title: `Move ${event.businessName ?? "this business"} to ${leadName(leadId)}?`, description: `It is linked to ${leadName(event.linkedLeadRef)}. That lead keeps the stage it reached.`, confirmLabel: "Move business", run: () => doLink(event, leadId, true) });
    else void doLink(event, leadId, false);
  }

  function dismissEvent(event: UnmatchedEvent) {
    if (busy) return;
    setConfirm({ title: `Dismiss this ${EVENT_TYPE_LABELS[event.type] ?? event.type} event?`, description: "No lead moves, and it leaves this list.", confirmLabel: "Dismiss", run: async () => {
      setBusy(event.eventId); setEventsError("");
      try {
        await call(`/api/sales/unmatched-events/${encodeURIComponent(event.eventId)}/dismiss`, { method: "POST", body: JSON.stringify({ reason: "Dismissed in Trade Sales" }) });
        await loadEvents(); onChanged("Event dismissed.");
      } catch (cause) { setEventsError(cause instanceof Error ? cause.message : "Could not dismiss the event."); }
      finally { setBusy(""); }
    } });
  }

  async function retryMessage(message: FailedMessage) {
    if (busy) return;
    setBusy(message.id); setOutboxError("");
    try {
      const body = await call(`/api/sales/outbox/${encodeURIComponent(message.id)}`, { method: "POST" });
      await Promise.all([loadOutbox(), loadEvents()]);
      onChanged(body.result === "sent" ? "Message sent to Command Center." : `Still not delivered (${String(body.code ?? "unknown")}). Check the settings, then try again or dismiss it.`);
    } catch (cause) { setOutboxError(cause instanceof Error ? cause.message : "Could not send the message."); }
    finally { setBusy(""); }
  }

  function dismissMessage(message: FailedMessage) {
    if (busy) return;
    setConfirm({ title: "Dismiss this message?", description: "Command Center will never receive it.", confirmLabel: "Dismiss", run: async () => {
      setBusy(message.id); setOutboxError("");
      try { await call(`/api/sales/outbox/${encodeURIComponent(message.id)}`, { method: "DELETE" }); await loadOutbox(); onChanged("Message dismissed."); }
      catch (cause) { setOutboxError(cause instanceof Error ? cause.message : "Could not dismiss the message."); }
      finally { setBusy(""); }
    } });
  }

  const failed = outbox?.failed ?? [];
  const icon = (name: string, className = "text-[18px]") => <span className={`material-symbols-outlined leading-none ${className}`} aria-hidden="true">{name}</span>;
  const empty = (text: string) => <p className="mt-2 flex items-center gap-2 rounded-lg bg-surface-container-low px-3 py-2.5 font-body text-[13px] text-on-surface-variant">{icon("check_circle", "text-[16px] text-emerald-700")}{text}</p>;
  return <section aria-labelledby="sales-sync-heading" className="rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4 shadow-sm sm:p-5">
    <div className="flex items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-fixed text-primary">{icon("sync_alt", "text-[20px]")}</span>
        <div className="min-w-0"><h2 id="sales-sync-heading" className="font-display text-[16px] font-semibold text-on-surface">Trade account events</h2>
          <p className="mt-0.5 font-body text-[12px] text-on-surface-variant">Events Sales could not match to a lead, and messages Command Center refused or never received.</p></div>
      </div>
      <button type="button" className="rounded-lg p-1.5 text-on-surface-variant transition-colors hover:bg-surface-container-low disabled:opacity-50" aria-label="Refresh account events" disabled={!!busy} onClick={() => void Promise.all([loadEvents(), loadOutbox()])}>{icon("refresh")}</button>
    </div>

    <h3 className="mt-5 font-body text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant">Not matched to a lead{events ? ` (${events.length})` : ""}</h3>
    {eventsError && <p role="alert" className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-body text-[13px] text-rose-700">{eventsError}</p>}
    {!events && !eventsError && <p className="mt-2 font-body text-[13px] text-on-surface-variant">Loading…</p>}
    {events && events.length === 0 && empty("Every event reached a lead.")}
    {events && events.length > 0 && <ul className="mt-2 space-y-2">{events.map(event => <li key={event.eventId} className="rounded-lg border border-outline-variant/60 p-3">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <p className="font-body text-[14px] font-semibold text-on-surface">{event.businessName ?? "Business not found in Trade"} <span className="ml-1 rounded-full bg-amber-50 px-2 py-0.5 font-body text-[10px] font-bold uppercase tracking-wider text-amber-800 ring-1 ring-amber-200">{EVENT_TYPE_LABELS[event.type] ?? event.type}</span></p>
          <p className="font-body text-[12px] text-on-surface-variant">{new Date(event.occurredAt).toLocaleString()} · business id {event.businessRef}{event.linkedLeadRef ? ` · linked to ${leadName(event.linkedLeadRef)}` : " · not linked to a lead"}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor={`lead-for-${event.eventId}`}>Lead for this business</label>
          <select id={`lead-for-${event.eventId}`} className={selectClass} style={selectArrowStyle} disabled={!!busy || !event.businessName} value={chosen[event.eventId] ?? ""} onChange={change => setChosen(previous => ({ ...previous, [event.eventId]: change.target.value }))}>
            <option value="">Choose a lead</option>
            {leads.map(lead => <option key={lead.id} value={lead.id}>{lead.businessName}</option>)}
          </select>
          <button type="button" className={buttonClass} disabled={!!busy || !chosen[event.eventId] || !event.businessName} onClick={() => link(event)}>{busy === event.eventId ? "Working…" : "Link"}</button>
          <button type="button" className={dangerButtonClass} disabled={!!busy} onClick={() => dismissEvent(event)}>Dismiss</button>
        </div>
      </div>
    </li>)}</ul>}
    {events && events.length > 0 && <p className="mt-2 font-body text-[11px] text-on-surface-variant">Only loaded leads are listed. A lead never moves back, and a business is never matched to a lead by name or number.</p>}

    <h3 className="mt-5 font-body text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant">Messages to Command Center{failed.length ? ` (${failed.length} failed)` : ""}</h3>
    {outboxError && <p role="alert" className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-body text-[13px] text-rose-700">{outboxError}</p>}
    {!outbox && !outboxError && <p className="mt-2 font-body text-[13px] text-on-surface-variant">Loading…</p>}
    {outbox && failed.length === 0 && empty(`${outbox.waiting === 0 ? "None waiting to retry." : `${outbox.waiting} waiting to retry automatically.`}${!outbox.salesEventsEnabled && !outbox.agentLinkEnabled ? " Sending is turned off on this server." : ""}`)}
    {outbox && failed.length > 0 && <p className="mt-2 font-body text-[12px] text-on-surface-variant">{outbox.waiting === 0 ? "None waiting to retry." : `${outbox.waiting} waiting to retry automatically.`}</p>}
    {failed.length > 0 && <ul className="mt-2 space-y-2">{failed.map(message => <li key={message.id} className="flex flex-col gap-3 rounded-lg border border-outline-variant/60 p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="font-body text-[14px] font-semibold text-on-surface">{KIND_LABELS[message.kind]} · {EVENT_TYPE_LABELS[message.type] ?? message.type} <span className={`ml-1 rounded-full px-2 py-0.5 font-body text-[10px] font-bold uppercase tracking-wider ring-1 ${reasonOf(message).tone}`}>{reasonOf(message).label}</span></p>
        <p className="font-body text-[12px] text-on-surface-variant">{message.occurredAt ? `${new Date(message.occurredAt).toLocaleString()} · ` : ""}{message.businessId ? `business id ${message.businessId} · ` : ""}{message.attempts} {message.attempts === 1 ? "attempt" : "attempts"} · last result {message.lastCode || "unknown"}{message.failedAt ? ` · failed ${new Date(message.failedAt).toLocaleString()}` : ""}</p>
        <p className="mt-1 font-body text-[12px] text-on-surface">{reasonOf(message).help}</p>
      </div>
      <div className="flex shrink-0 gap-2"><button type="button" className={buttonClass} disabled={!!busy} onClick={() => void retryMessage(message)}>{busy === message.id ? "Sending…" : "Send again"}</button><button type="button" className={dangerButtonClass} disabled={!!busy} onClick={() => dismissMessage(message)}>Dismiss</button></div>
    </li>)}</ul>}

    <DeleteConfirmModal stacked open={!!confirm} title={confirm?.title ?? ""} description={confirm?.description ?? ""} confirmLabel={confirm?.confirmLabel} cancelLabel="Keep it"
      isLoading={confirmBusy} onCancel={() => { if (!confirmBusy) setConfirm(null); }} onConfirm={() => void runConfirm()} />
  </section>;
}
