"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/lib/auth/auth-context";
import { readJsonResponse } from "@/lib/api/read-json-response";
import type { UsageSummary } from "@/lib/ai/usage/calculation";

const panel = "rounded-2xl border border-outline-variant/20 bg-surface-container-lowest p-5 shadow-sm";
const button = "rounded-lg border border-outline-variant/30 px-3 py-2 text-xs font-semibold hover:bg-surface-container disabled:opacity-50";
const minutes = (ms: number) => (ms / 60_000).toLocaleString(undefined, { maximumFractionDigits: 2 });
const dateTime = (ms: number) => new Date(ms).toLocaleString();
const labels = { voice: "Voice sessions & calls", chat: "Chat replies", email: "Email workflows" };

function Period({ usage }: { usage: UsageSummary }) {
  return <p className="mt-1 text-xs text-on-surface-variant">
    {dateTime(usage.period.start)} – {dateTime(usage.period.end - 1)} (your local time)
    <span className="ml-2 rounded bg-surface-container px-2 py-1">{usage.period.basis === "ai_package" ? "AI package period" : usage.period.basis === "subscription" ? "Subscription period" : "Calendar month · UTC"}</span>
  </p>;
}

function UsageDetails({ usage }: { usage: UsageSummary }) {
  const percent = usage.allowanceMinutes === null ? null : usage.allowanceMinutes === 0 ? (usage.usedMs > 0 ? 100 : 0) : Math.min(100, usage.usedMs / (usage.allowanceMinutes * 60_000) * 100);
  return <div className="space-y-5">
    <div className="rounded-xl border border-primary/15 bg-primary/5 p-4">
      <p className="text-xs text-on-surface-variant">Current AI package</p>
      <p className="mt-1 font-semibold">{usage.package?.name ?? "No AI package selected"}</p>
      {usage.package && <p className="mt-1 text-xs text-on-surface-variant">{usage.package.minutes.toLocaleString()} included minutes · renews every {usage.package.validityDays} days · no rollover</p>}
      {usage.allowanceSource === "admin_override" && <p className="mt-2 text-xs font-semibold text-amber-700">An administrator override sets your allowance to {usage.allowanceMinutes?.toLocaleString()} minutes.</p>}
      {usage.pendingPackage && <p className="mt-2 text-xs font-semibold">{usage.pendingPackage.name} ({usage.pendingPackage.minutes.toLocaleString()} min) starts at the next renewal: {dateTime(usage.period.end)}.</p>}
    </div>
    <div className="grid gap-3 sm:grid-cols-3">
      {[
        ["Included minutes", usage.allowanceMinutes === null ? "Not configured" : usage.allowanceMinutes.toLocaleString()],
        ["Used minutes", minutes(usage.usedMs)],
        ["Remaining minutes", usage.remainingMs === null ? "Not configured" : minutes(usage.remainingMs)],
      ].map(([label, value]) => <div key={label} className="rounded-xl bg-surface-container-low p-4"><p className="text-xs text-on-surface-variant">{label}</p><p className="mt-2 text-2xl font-bold tabular-nums">{value}</p></div>)}
    </div>
    {percent !== null && <div><div role="progressbar" aria-label="AI minutes used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-2 overflow-hidden rounded-full bg-surface-container-high"><div className={`h-full rounded-full ${usage.overageMs > 0 ? "bg-rose-500" : "bg-primary"}`} style={{ width: `${percent}%` }} /></div>{usage.overageMs > 0 && <p className="mt-2 text-xs font-semibold text-rose-600">{minutes(usage.overageMs)} minutes over the allowance. Usage continues to be recorded.</p>}</div>}
    <div className="grid gap-3 sm:grid-cols-3">{(Object.keys(labels) as (keyof typeof labels)[]).map(kind => <div key={kind} className="rounded-xl border border-outline-variant/20 p-3"><p className="text-xs text-on-surface-variant">{labels[kind]}</p><p className="mt-1 font-semibold">{minutes(usage.breakdown[kind])} min</p></div>)}</div>
    <div><h3 className="mb-3 text-sm font-semibold">Recent usage</h3>{usage.recent.length === 0 ? <p className="text-sm text-on-surface-variant">No completed usage recorded in this period yet.</p> : <div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead className="bg-surface-container-low text-on-surface-variant"><tr><th className="p-3">Activity</th><th className="p-3">Completed</th><th className="p-3 text-right">Minutes in period</th></tr></thead><tbody>{usage.recent.map(event => {
      const ms = event.kind === "voice" ? Math.max(0, Math.min(event.endedAt, usage.period.end) - Math.max(event.startedAt, usage.period.start)) : event.serviceMs;
      return <tr key={`${event.kind}:${event.sourceId}`} className="border-b border-outline-variant/15"><td className="p-3">{event.kind === "voice" && event.origin === "owner_dashboard" ? "Talk to Sophie · voice" : labels[event.kind]}</td><td className="p-3">{dateTime(event.endedAt)}</td><td className="p-3 text-right tabular-nums">{minutes(ms)}</td></tr>;
    })}</tbody></table></div>}</div>
  </div>;
}

export function AiUsageSummary({ usage }: { usage: UsageSummary }) {
  return <section className={panel}><div className="mb-5"><h3 className="font-semibold">AI time usage</h3><Period usage={usage} /></div><UsageDetails usage={usage} /></section>;
}

function AllowanceEditor({ usage, save }: { usage: UsageSummary; save: (businessId: string, minutes: number | null) => Promise<void> }) {
  const [value, setValue] = useState(usage.adminOverrideMinutes?.toString() ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setMessage(null);
    try { await save(usage.businessId, value.trim() === "" ? null : Number(value)); setMessage("Allowance saved."); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Could not save allowance."); }
    finally { setBusy(false); }
  }
  return <form onSubmit={submit} className="mt-5 space-y-2 border-t border-outline-variant/20 pt-4">
    <label className="block text-xs font-semibold" htmlFor={`allowance-${usage.businessId}`}>Administrator allowance override</label>
    <div className="flex flex-wrap gap-2"><input id={`allowance-${usage.businessId}`} type="number" min="0" max="10000000" step="1" value={value} onChange={event => setValue(event.target.value)} placeholder="Not configured" className="w-44 rounded-lg border border-outline-variant/30 bg-surface-container-lowest px-3 py-2 text-sm" /><button type="submit" disabled={busy} className={button}>{busy ? "Saving…" : "Save allowance"}</button></div>
    <p className="text-xs text-on-surface-variant">Overrides the package allowance until cleared. Leave blank and save to use the package allowance. Zero is an explicit zero allowance. Saved usage is retained.</p>
    {message && <p role="status" className="text-xs">{message}</p>}
  </form>;
}

export function AiUsageBoard({ admin = false }: { admin?: boolean }) {
  const { user } = useAuth();
  const [rows, setRows] = useState<UsageSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [previous, setPrevious] = useState<(string | null)[]>([]);
  const [search, setSearch] = useState("");
  const requestId = useRef({ sequence: 0 });
  const load = useCallback(async (after: string | null) => {
    if (!user) return;
    const id = ++requestId.current.sequence;
    setLoading(true); setError(null);
    try {
      const token = await user.getIdToken();
      const url = admin ? `/api/admin/ai-usage${after ? `?after=${encodeURIComponent(after)}` : ""}` : "/api/ai/usage";
      const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
      const data = await readJsonResponse<{ ok?: boolean; rows?: UsageSummary[]; usage?: UsageSummary; nextCursor?: string | null; error?: string }>(response);
      if (id !== requestId.current.sequence) return;
      if (!response.ok || !data.ok) throw new Error(data.error ?? "Could not load AI usage.");
      setRows(admin ? data.rows ?? [] : data.usage ? [data.usage] : []);
      setNextCursor(data.nextCursor ?? null);
    } catch (err) { if (id === requestId.current.sequence) { setRows([]); setNextCursor(null); setError(err instanceof Error ? err.message : "Could not load AI usage."); } }
    finally { if (id === requestId.current.sequence) setLoading(false); }
  }, [user, admin]);
  useEffect(() => {
    const requests = requestId.current;
    const timer = setTimeout(() => void load(cursor), 0);
    return () => { clearTimeout(timer); requests.sequence++; };
  }, [load, cursor]);

  async function save(businessId: string, allowanceMinutes: number | null) {
    if (!user) throw new Error("Please sign in again.");
    const token = await user.getIdToken();
    const response = await fetch("/api/admin/ai-usage", { method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ businessId, allowanceMinutes }) });
    const data = await readJsonResponse<{ ok?: boolean; error?: string; usage?: UsageSummary }>(response);
    if (!response.ok || !data.ok) throw new Error(data.error ?? "Could not save allowance.");
    if (data.usage) setRows(current => current.map(row => row.businessId === businessId ? data.usage! : row));
  }

  const visible = rows.filter(row => `${row.businessName} ${row.businessId}`.toLowerCase().includes(search.toLowerCase()));
  return <div className="space-y-5 font-body text-on-surface">
    <div className="flex items-start justify-between gap-3"><div><h2 className="text-xl font-bold">AI time usage</h2><p className="mt-1 text-sm text-on-surface-variant">{admin ? "Service minutes used by each business." : "Your included, used and remaining AI service minutes."}</p></div><button type="button" onClick={() => void load(cursor)} disabled={loading} className={button}>Refresh</button></div>
    <div className="rounded-xl border border-primary/15 bg-primary/5 p-4 text-xs leading-relaxed text-on-surface-variant">Business calls and Talk to Sophie voice use connected time. Each completed Talk to Sophie text reply uses 0.5 service minutes; a completed AI email workflow uses 1 minute. Tools and knowledge searches within these activities add no extra time. Sales calls are excluded. Other standalone AI actions are not included yet. Tracking begins with new activity after this update.</div>
    {error && <p role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">{error}</p>}
    {loading ? <p role="status" className="py-10 text-center text-sm text-on-surface-variant">Loading AI usage…</p> : <>
      {admin && <label className="block text-xs text-on-surface-variant">Filter this page by business<input value={search} onChange={event => setSearch(event.target.value)} placeholder="Business name or ID" className="mt-2 block w-full max-w-sm rounded-lg border border-outline-variant/30 bg-surface-container-lowest px-3 py-2 text-sm text-on-surface" /></label>}
      {admin ? <div className="space-y-3">{visible.map(row => <details key={row.businessId} className={panel}><summary className="cursor-pointer"><div className="inline-grid w-[95%] gap-3 align-middle sm:grid-cols-4"><div><span className="text-sm font-semibold">{row.businessName}</span><p className="mt-1 break-all text-xs text-on-surface-variant">{row.businessId}</p></div><div><p className="text-xs text-on-surface-variant">Included</p><p className="text-sm font-semibold">{row.allowanceMinutes === null ? "Not configured" : `${row.allowanceMinutes.toLocaleString()} min`}</p></div><div><p className="text-xs text-on-surface-variant">Used</p><p className="text-sm font-semibold">{minutes(row.usedMs)} min</p></div><div><p className="text-xs text-on-surface-variant">Remaining</p><p className={`text-sm font-semibold ${row.overageMs > 0 ? "text-rose-600" : "text-primary"}`}>{row.remainingMs === null ? "Not configured" : `${minutes(row.remainingMs)} min`}</p></div></div></summary><div className="mt-5 space-y-5"><Period usage={row} /><UsageDetails usage={row} /><AllowanceEditor usage={row} save={save} /></div></details>)}{visible.length === 0 && <p className={panel}>No businesses found on this page.</p>}</div> : rows.map(row => <section key={row.businessId} className={panel}><div className="mb-5"><h3 className="font-semibold">{row.businessName}</h3><Period usage={row} /></div><UsageDetails usage={row} /></section>)}
      {admin && <div className="flex items-center justify-between"><button type="button" disabled={previous.length === 0} className={button} onClick={() => { setCursor(previous.at(-1) ?? null); setPrevious(stack => stack.slice(0, -1)); }}>Previous</button><span className="text-xs text-on-surface-variant">Page {previous.length + 1}</span><button type="button" disabled={!nextCursor} className={button} onClick={() => { setPrevious(stack => [...stack, cursor]); setCursor(nextCursor); }}>Next</button></div>}
    </>}
    <p className="text-xs text-on-surface-variant">Partial minutes are preserved. Usage continues to be recorded after the allowance is used.</p>
  </div>;
}
