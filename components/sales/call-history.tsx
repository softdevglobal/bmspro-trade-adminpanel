"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth/auth-context";
import { Icon, OUTCOME_LABELS, PlanStatePill, formatDateTime, secondaryButtonClass, type CallPlan, type Lead, type SalesApi } from "./sales-shared";

type Entry = { lead: Lead; plan: CallPlan };
function Recording({ entry }: { entry: Entry }) {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [audio, setAudio] = useState<string | null>(null), [duration, setDuration] = useState<number | null>(null);
  const [extension, setExtension] = useState("wav");
  useEffect(() => () => { if (audio) URL.revokeObjectURL(audio); }, [audio]);
  async function load() {
    if (!user || busy) return;
    setBusy(true); setError("");
    try {
      const headers = { "Content-Type":"application/json", Authorization:`Bearer ${await user.getIdToken()}` };
      const payload = {leadId:entry.lead.id, planId:entry.plan.id};
      const response = await fetch("/api/sales/recordings", { method:"POST", headers, body:JSON.stringify(payload) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not check recording.");
      if (!body.recording) { setError(body.reason || "Recording not available yet."); return; }
      const media = await fetch("/api/sales/recordings", { method:"POST", headers, body:JSON.stringify({...payload, grant:body.recording.grant}) });
      if (!media.ok) { const result = await media.json().catch(() => ({})); throw new Error(result.error || "Could not load recording."); }
      const blob = await media.blob();
      setExtension(blob.type.includes("mpeg") ? "mp3" : "wav");
      setAudio(URL.createObjectURL(blob)); setDuration(body.recording.duration);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load recording."); }
    finally { setBusy(false); }
  }
  return <div className="mt-3">
    {audio ? <><audio controls preload="metadata" src={audio} className="w-full" aria-label={`Sales call recording for ${entry.lead.businessName}`} /><div className="mt-2 flex gap-3 text-xs text-on-surface-variant"><span>{duration} seconds</span><a className="text-primary underline" href={audio} download={`sales-${entry.plan.id}.${extension}`}>Download recording</a></div></> : <button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => void load()}><Icon name="play_circle" />{busy ? "Checking recording…" : "Load recording"}</button>}
    {error && <p role="status" className="mt-2 text-xs text-on-surface-variant">{error}</p>}
  </div>;
}

export function SalesCallHistory({ api, revision, onOpen }: { api:SalesApi; revision:number; onOpen:(lead:Lead)=>void }) {
  const [entries, setEntries] = useState<Entry[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0), [search, setSearch] = useState("");
  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true); setError("");
      try {
        const leads:Lead[] = [], seen = new Set<string>();
        let cursor:string|null = null;
        do {
          const page = await api.leads(cursor ? `?cursor=${encodeURIComponent(cursor)}` : "");
          if (!active) return;
          leads.push(...page.leads); cursor = page.nextCursor ?? null;
          if (cursor && seen.has(cursor)) throw new Error("Could not finish loading history. Refresh and try again.");
          if (cursor) seen.add(cursor);
        } while (cursor);
        const calls:Entry[] = []; let index = 0;
        await Promise.all(Array.from({length:Math.min(4, leads.length)}, async () => {
          while (active && index < leads.length) {
            const lead = leads[index++]; const result = await api.callPlans(lead.id);
            for (const plan of result.callPlans as CallPlan[]) if (plan.dialled || plan.callResult) calls.push({lead, plan});
          }
        }));
        calls.sort((a,b) => Date.parse(b.plan.callResult?.at ?? b.plan.dueAt) - Date.parse(a.plan.callResult?.at ?? a.plan.dueAt));
        if (active) setEntries(calls);
      } catch (cause) { if (active) setError(cause instanceof Error ? cause.message : "Could not load call history."); }
      finally { if (active) setLoading(false); }
    }
    void load(); return () => { active = false; };
  }, [api, revision, refresh]);
  const query = search.trim().toLowerCase();
  const visible = entries.filter(({lead, plan}) => [lead.businessName, lead.contactName, lead.phone, plan.callResult?.summary ?? ""].some(text => text.toLowerCase().includes(query)));
  return <section aria-labelledby="sales-history-heading" aria-busy={loading} className="mb-4 rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 id="sales-history-heading" className="font-display text-[15px] font-semibold">Call history &amp; recordings</h2><button type="button" className={secondaryButtonClass} disabled={loading} onClick={() => setRefresh(value=>value+1)}>Refresh history</button></div>
    <p className="mt-2 text-xs text-on-surface-variant">Sales call attempts and saved customer responses. Recordings appear only after a unique match to Yeastar.</p>
    <input aria-label="Search Sales call history" placeholder="Search business, contact or response" value={search} onChange={event=>setSearch(event.target.value)} className="my-4 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 text-sm" />
    {loading ? <p role="status">Loading call history…</p> : error ? <p role="alert" className="text-sm text-error">{error}</p> : visible.length === 0 ? <p className="text-sm text-on-surface-variant">No Sales calls found.</p> : <ul className="space-y-3">{visible.map(entry => <li key={`${entry.lead.id}:${entry.plan.id}`} className="rounded-xl border border-outline-variant/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="font-semibold">{entry.lead.businessName}</h3><p className="text-xs text-on-surface-variant">{entry.lead.contactName} · {entry.lead.phone}</p></div><div className="flex items-center gap-2"><PlanStatePill state={entry.plan.state} /><button type="button" className={secondaryButtonClass} onClick={()=>onOpen(entry.lead)}>Open lead</button></div></div>
      <p className="mt-2 text-xs text-on-surface-variant">Scheduled: {formatDateTime(entry.plan.dueAt, entry.plan.timezone)} ({entry.plan.timezone})</p>
      <div className="mt-3 rounded-lg bg-surface-container-low p-3 text-sm"><h4 className="font-semibold">Customer response</h4>{entry.plan.callResult ? <><p className="mt-1">{OUTCOME_LABELS[entry.plan.callResult.outcome] ?? entry.plan.callResult.outcome}</p><p className="mt-1 whitespace-pre-wrap">{entry.plan.callResult.summary || "No response summary recorded."}</p><p className="mt-2 text-xs text-on-surface-variant">Saved {formatDateTime(entry.plan.callResult.at)}</p></> : <p className="mt-1 text-on-surface-variant">No response recorded.</p>}</div>
      {entry.plan.state === "ANSWERED" ? <Recording entry={entry} /> : <p className="mt-3 text-xs text-on-surface-variant">{entry.plan.state === "DIAL_REQUESTED" ? "Call is still being placed." : "No verified answered-call recording available."}</p>}
    </li>)}</ul>}
  </section>;
}
