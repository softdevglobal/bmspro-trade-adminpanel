"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Icon,
  formatDateTime,
  inputClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
  selectArrowStyle,
  selectClass,
  type LeadBrief,
  type LeadEvidence,
  type LeadEvidenceStatus,
  type SalesApi,
} from "./sales-shared";

const panelClass = "rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4";
const statusLabel: Record<LeadEvidenceStatus, string> = {
  CONFIRMED: "Confirmed",
  INFERRED: "Inferred",
  UNKNOWN: "Unknown",
  DISPUTED: "Disputed",
};
const statusClass: Record<LeadEvidenceStatus, string> = {
  CONFIRMED: "border-emerald-200 bg-emerald-50 text-emerald-800",
  INFERRED: "border-amber-200 bg-amber-50 text-amber-800",
  UNKNOWN: "border-outline-variant/60 bg-surface-container-low text-on-surface-variant",
  DISPUTED: "border-rose-200 bg-rose-50 text-rose-800",
};
const sourceLabel: Record<LeadEvidence["source"], string> = {
  call: "Call",
  staff: "Staff note",
  company_record: "Company record",
  public_business_info: "Public business information",
  other: "Other",
};

type Draft = Omit<LeadEvidence, "timestamp"> & { timestampLocal: string };

function toLocalInput(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function newDraft(existing: LeadEvidence | null): Draft {
  return {
    need_id: existing?.need_id ?? `need_${crypto.randomUUID().replaceAll("-", "")}`,
    status: existing?.status ?? "UNKNOWN",
    source: existing?.source ?? "staff",
    conversation_id: existing?.conversation_id ?? null,
    timestampLocal: toLocalInput(existing?.timestamp ?? new Date().toISOString()),
    confirmed_by: existing?.confirmed_by ?? null,
    pain: existing?.pain ?? "",
    approved_demo_id: existing?.approved_demo_id ?? null,
  };
}

export function LeadBriefCard({ leadId, api, onSaved }: {
  leadId: string;
  api: SalesApi;
  onSaved: () => Promise<void> | void;
}) {
  const [brief, setBrief] = useState<LeadBrief | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError("");
    try {
      const body = await api.leads(`/${leadId}/brief`) as { brief?: LeadBrief };
      if (!body.brief) throw new Error("The lead brief response was incomplete.");
      if (requestId.current === id) setBrief(body.brief);
    } catch (cause) {
      if (requestId.current === id) setError(cause instanceof Error ? cause.message : "Could not load the lead brief.");
    } finally {
      if (requestId.current === id) setLoading(false);
    }
  }, [api.leads, leadId]);

  useEffect(() => {
    void load();
    return () => { requestId.current++; };
  }, [load]);

  function patchDraft<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft(current => current ? { ...current, [key]: value } : current);
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!draft || !brief || saving) return;
    if (draft.status === "CONFIRMED" && !draft.confirmed_by) {
      setError("Choose who confirmed this need.");
      return;
    }
    const evidence: LeadEvidence = {
      need_id: draft.need_id,
      status: draft.status,
      source: draft.source,
      conversation_id: draft.conversation_id?.trim() || null,
      timestamp: new Date(draft.timestampLocal).toISOString(),
      confirmed_by: draft.status === "CONFIRMED" ? draft.confirmed_by : null,
      pain: draft.pain.trim(),
      approved_demo_id: draft.approved_demo_id?.trim() || null,
    };
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const body = await api.leads(`/${leadId}/brief`, {
        method: "PUT",
        body: JSON.stringify({ expectedVersion: brief.version, leadEvidence: evidence }),
      }) as { brief?: LeadBrief };
      if (!body.brief) throw new Error("The saved lead brief response was incomplete.");
      setBrief(body.brief);
      setDraft(null);
      setMessage("Lead brief saved.");
      await onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the lead brief.");
    } finally {
      setSaving(false);
    }
  }

  const evidence = brief?.leadEvidence ?? null;
  return (
    <section className={panelClass} aria-labelledby="lead-brief-title">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 id="lead-brief-title" className="flex items-center gap-2 font-display text-[15px] font-semibold text-on-surface">
            <Icon name="fact_check" className="text-[18px] text-primary" />Prospect need
          </h3>
          <p className="mt-1 font-body text-[12px] text-on-surface-variant">Evidence is labelled so a guess is not mistaken for something the prospect confirmed.</p>
        </div>
        <button type="button" className="rounded-lg p-1.5 text-on-surface-variant transition-colors hover:bg-surface-container-low" aria-label="Refresh lead brief" disabled={loading || saving} onClick={() => void load()}>
          <Icon name="refresh" />
        </button>
      </div>

      {loading ? <p role="status" className="mt-3 font-body text-[13px] text-on-surface-variant">Loading lead brief…</p> : null}
      {error ? <p role="alert" className="mt-3 rounded-lg border border-error/30 bg-error-container/40 px-3 py-2 font-body text-[13px] text-on-error-container">{error}</p> : null}
      {message ? <p role="status" className="mt-3 font-body text-[12px] text-primary">{message}</p> : null}

      {!loading && !error && evidence ? (
        <div className="mt-3 rounded-lg border border-outline-variant/50 bg-surface-container-low/40 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`inline-flex rounded-full border px-2.5 py-1 font-body text-[11px] font-bold ${statusClass[evidence.status]}`}>{statusLabel[evidence.status]}</span>
            <span className="font-body text-[11px] text-on-surface-variant">{sourceLabel[evidence.source]} · {formatDateTime(evidence.timestamp)}</span>
          </div>
          <p className="mt-2 whitespace-pre-wrap break-words font-body text-[13px] text-on-surface">{evidence.pain}</p>
          {evidence.confirmed_by ? <p className="mt-2 font-body text-[11px] text-on-surface-variant">Confirmed by {evidence.confirmed_by === "prospect" ? "the prospect" : "staff"}.</p> : null}
          {evidence.conversation_id ? <p className="mt-1 break-all font-body text-[11px] text-on-surface-variant">Conversation: {evidence.conversation_id}</p> : null}
          {evidence.approved_demo_id ? <p className="mt-1 font-body text-[11px] text-on-surface-variant">Suggested demo: {evidence.approved_demo_id}</p> : null}
          <button type="button" className={`${secondaryButtonClass} mt-3`} onClick={() => { setError(""); setDraft(newDraft(evidence)); }}>Correct this need</button>
        </div>
      ) : null}

      {!loading && !error && !evidence && !draft ? <p className="mt-3 font-body text-[13px] text-on-surface-variant">No prospect need has been recorded yet.</p> : null}
      {!loading && !error && !evidence && !draft ? <button type="button" className={`${secondaryButtonClass} mt-3`} onClick={() => { setError(""); setDraft(newDraft(null)); }}>Record a need</button> : null}

      {draft ? (
        <form className="mt-3 space-y-3 rounded-lg border border-outline-variant/50 p-3" onSubmit={save}>
          <label className="block"><span className={labelClass}>Need</span>
            <textarea className={`${inputClass} min-h-20 resize-y`} required maxLength={300} value={draft.pain} onChange={event => patchDraft("pain", event.target.value)} placeholder="Describe the prospect’s stated business need" />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block"><span className={labelClass}>Evidence status</span>
              <select className={selectClass} style={selectArrowStyle} value={draft.status} disabled={saving} onChange={event => patchDraft("status", event.target.value as LeadEvidenceStatus)}>
                <option value="CONFIRMED">Confirmed</option><option value="INFERRED">Inferred</option><option value="UNKNOWN">Unknown</option><option value="DISPUTED">Disputed</option>
              </select>
            </label>
            <label className="block"><span className={labelClass}>Source</span>
              <select className={selectClass} style={selectArrowStyle} value={draft.source} disabled={saving} onChange={event => patchDraft("source", event.target.value as LeadEvidence["source"])}>
                <option value="call">Call</option><option value="staff">Staff note</option><option value="company_record">Company record</option><option value="public_business_info">Public business information</option><option value="other">Other</option>
              </select>
            </label>
            {draft.status === "CONFIRMED" ? <label className="block"><span className={labelClass}>Confirmed by</span>
              <select className={selectClass} style={selectArrowStyle} value={draft.confirmed_by ?? ""} disabled={saving} required onChange={event => patchDraft("confirmed_by", (event.target.value || null) as Draft["confirmed_by"])}>
                <option value="">Choose who confirmed it</option><option value="prospect">Prospect</option><option value="staff">Staff</option>
              </select>
            </label> : null}
            <label className="block"><span className={labelClass}>Evidence time</span>
              <input type="datetime-local" className={inputClass} required value={draft.timestampLocal} disabled={saving} onChange={event => patchDraft("timestampLocal", event.target.value)} />
            </label>
            <label className="block"><span className={labelClass}>Conversation ID (optional)</span>
              <input className={inputClass} maxLength={128} value={draft.conversation_id ?? ""} disabled={saving} onChange={event => patchDraft("conversation_id", event.target.value || null)} />
            </label>
            <label className="block"><span className={labelClass}>Approved demo ID (optional)</span>
              <input className={inputClass} maxLength={80} value={draft.approved_demo_id ?? ""} disabled={saving} onChange={event => patchDraft("approved_demo_id", event.target.value || null)} />
            </label>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={secondaryButtonClass} disabled={saving} onClick={() => { setDraft(null); setError(""); }}>Cancel</button>
            <button type="submit" className={primaryButtonClass} disabled={saving || !draft.pain.trim() || !draft.timestampLocal}>{saving ? "Saving…" : "Save need"}</button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
