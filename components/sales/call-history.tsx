"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth/auth-context";
import { Icon, OutcomePill, Pager, pageSlice, responseAppearance, responseDescription, PlanStatePill, formatDateTime, secondaryButtonClass, type CallPlan, type Lead, type SalesApi } from "./sales-shared";

type Entry = { lead: Lead; plan: CallPlan };
export type CoachingTranscriptSeed = { sourceRef: string; excerpt: string; truncated: boolean };
const HISTORY_PAGE_SIZE = 10;
type SavedTranscript = {turns:{speaker:"caller"|"sophie";atMs:number;text:string}[];savedAt:string;endedAt:string};
const COACHING_EXCERPT_MAX = 10000;
function CustomerTranscript({entry,onCoach}:{entry:Entry;onCoach:(seed:CoachingTranscriptSeed)=>void}) {
  const {user} = useAuth();
  const [transcript,setTranscript] = useState<SavedTranscript|null>(null), [busy,setBusy] = useState(false), [error,setError] = useState("");
  const [loaded,setLoaded] = useState(false), [showAll,setShowAll] = useState(false);
  async function load() {
    if(!user||busy)return;
    setBusy(true);setError("");
    try {
      const response=await fetch(`/api/sales/transcripts?${new URLSearchParams({leadId:entry.lead.id,planId:entry.plan.id})}`,{headers:{Authorization:`Bearer ${await user.getIdToken()}`},cache:"no-store"});
      const body=await response.json();
      if(!response.ok)throw new Error(body.error||"Could not load transcript.");
      setTranscript(body.transcript);setLoaded(true);
    }catch(cause){setError(cause instanceof Error?cause.message:"Could not load transcript.");}
    finally{setBusy(false);}
  }
  const turns=transcript?.turns.filter(turn=>showAll||turn.speaker==="caller")??[];
  function useInCoaching() {
    if (!transcript) return;
    const fullExcerpt = transcript.turns.map(turn => {
      const minute = Math.floor(turn.atMs / 60000), second = String(Math.floor(turn.atMs / 1000) % 60).padStart(2, "0");
      return `${turn.speaker === "caller" ? "Customer" : "Tinara"} [${minute}:${second}]: ${turn.text}`;
    }).join("\n");
    const truncationNote = "\n[Transcript shortened; review full call.]";
    const truncated = fullExcerpt.length > COACHING_EXCERPT_MAX;
    const excerpt = truncated ? `${fullExcerpt.slice(0, COACHING_EXCERPT_MAX - truncationNote.length)}${truncationNote}` : fullExcerpt;
    onCoach({ sourceRef: entry.plan.id, excerpt, truncated });
  }
  return <div className="mt-3 rounded-lg border border-outline-variant/60 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-sm font-semibold">Customer response transcript</h4><button type="button" className={secondaryButtonClass} disabled={busy} onClick={()=>void load()}>{busy?"Loading transcript…":loaded?"Refresh transcript":"View transcript"}</button></div>
    {error&&<p role="alert" className="mt-2 text-sm text-error">{error}</p>}
    {loaded&&!transcript&&<p className="mt-2 text-sm text-on-surface-variant">No transcript has been saved for this call yet. If the call just ended, refresh shortly. Otherwise check the Voice Bridge log for “Sales transcript” to confirm delivery. Older calls may only have a recording.</p>}
    {transcript&&<><label className="mt-3 flex items-center gap-2 text-xs"><input type="checkbox" checked={showAll} onChange={event=>setShowAll(event.target.checked)}/>Include Tinara’s conversation</label><p className="mt-2 text-xs text-on-surface-variant">Recognised speech may contain errors. Saved {formatDateTime(transcript.savedAt)}.</p>{turns.length?<ol className="mt-3 max-h-80 space-y-3 overflow-y-auto">{turns.map((turn,index)=><li key={`${turn.atMs}:${index}`} className="text-sm"><p className="text-xs font-semibold text-on-surface-variant">{turn.speaker==="caller"?"Customer":"Tinara"} · {Math.floor(turn.atMs/60000)}:{String(Math.floor(turn.atMs/1000)%60).padStart(2,"0")}</p><p className="mt-1 whitespace-pre-wrap break-words">{turn.text}</p></li>)}</ol>:<p className="mt-2 text-sm text-on-surface-variant">No customer speech was captured.</p>}
      {transcript.turns.length > 0 && <div className="mt-3 border-t border-outline-variant/60 pt-3"><button type="button" className={secondaryButtonClass} onClick={useInCoaching}><Icon name="school" />Use transcript in Coaching</button><p className="mt-2 text-xs text-on-surface-variant">Opens an unsaved draft with both sides of the conversation. Review for speech errors and remove identifying details before saving.{transcript.turns.map(turn=>turn.text).join("\n").length > COACHING_EXCERPT_MAX ? " The draft will be shortened to 10,000 characters." : ""}</p></div>}
    </>}
  </div>;
}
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

export function SalesCallHistory({ api, revision, onOpen, onCoach }: { api:SalesApi; revision:number; onOpen:(lead:Lead)=>void; onCoach:(seed:CoachingTranscriptSeed)=>void }) {
  const [entries, setEntries] = useState<Entry[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0), [search, setSearch] = useState(""), [page, setPage] = useState(1);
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
            for (const plan of result.callPlans as CallPlan[]) if (plan.dialled || plan.resultCode === 'INBOUND_CALLBACK' || plan.callResult) calls.push({lead, plan});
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
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 id="sales-history-heading" className="font-display text-[15px] font-semibold">Call history &amp; recordings</h2><button type="button" className={secondaryButtonClass} disabled={loading} onClick={() => { setRefresh(value=>value+1); setPage(1); }}>Refresh history</button></div>
    <p className="mt-2 text-xs text-on-surface-variant">Sales call attempts and saved customer responses. Recordings appear only after a unique match to Yeastar.</p>
    <input aria-label="Search Sales call history" placeholder="Search business, contact or response" value={search} onChange={event=>{setSearch(event.target.value);setPage(1);}} className="my-4 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 text-sm" />
    {loading ? <p role="status">Loading call history…</p> : error ? <p role="alert" className="text-sm text-error">{error}</p> : visible.length === 0 ? <p className="text-sm text-on-surface-variant">No Sales calls found.</p> : <><ul className="space-y-3">{pageSlice(visible, page, HISTORY_PAGE_SIZE).map(entry => <li key={`${entry.lead.id}:${entry.plan.id}`} className="rounded-xl border border-outline-variant/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="font-semibold">{entry.lead.businessName}</h3><p className="text-xs text-on-surface-variant">{entry.lead.contactName} · {entry.lead.phone}</p></div><div className="flex items-center gap-2"><PlanStatePill state={entry.plan.state} /><button type="button" className={secondaryButtonClass} onClick={()=>onOpen(entry.lead)}>Open lead</button></div></div>
      <p className="mt-2 text-xs text-on-surface-variant">{entry.plan.resultCode === 'INBOUND_CALLBACK' ? 'Customer called back' : 'Scheduled'}: {formatDateTime(entry.plan.dueAt, entry.plan.timezone)} ({entry.plan.timezone})</p>
      <div className={`mt-3 rounded-lg border p-4 text-sm ${responseAppearance(entry.plan.callResult?.outcome).panel}`}><div className="flex flex-wrap items-center justify-between gap-2"><h4 className="font-semibold">Customer response</h4><OutcomePill outcome={entry.plan.callResult?.outcome} /></div>{entry.plan.callResult ? <><p className="mt-3 text-xs text-on-surface-variant">{responseDescription(entry.plan.callResult.outcome)}</p><p className="mt-2 whitespace-pre-wrap">{entry.plan.callResult.summary || "No response summary recorded."}</p><p className="mt-2 text-xs text-on-surface-variant">Saved {formatDateTime(entry.plan.callResult.at)}</p></> : null}</div>
      {entry.plan.dialled && <CustomerTranscript entry={entry} onCoach={onCoach} />}
      {entry.plan.resultCode === 'INBOUND_CALLBACK' ? <p className="mt-3 text-xs text-on-surface-variant">Inbound recording is unavailable.</p> : entry.plan.state === "ANSWERED" ? <Recording entry={entry} /> : <p className="mt-3 text-xs text-on-surface-variant">{entry.plan.state === "DIAL_REQUESTED" ? "Call is still being placed." : "No verified answered-call recording available."}</p>}
    </li>)}</ul><Pager page={page} total={visible.length} size={HISTORY_PAGE_SIZE} onPage={setPage} /></>}
  </section>;
}
