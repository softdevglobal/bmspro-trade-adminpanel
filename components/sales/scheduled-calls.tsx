"use client";

import { useEffect, useState } from "react";
import { Icon, Pager, PlanStatePill, pageSlice, formatDateTime, secondaryButtonClass, type CallPlan, type Lead, type SalesApi } from "./sales-shared";

type Entry = { lead: Lead; plan: CallPlan };
const SCHEDULED_PAGE_SIZE = 10;

export function ScheduledCalls({ api, revision, onOpen }: { api: SalesApi; revision: number; onOpen: (lead: Lead) => void }) {
  const [calls, setCalls] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0), [page, setPage] = useState(1);
  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true); setError("");
      try {
        const leads: Lead[] = [], seen = new Set<string>();
        let cursor: string | null = null;
        do {
          const page = await api.leads(cursor ? `?cursor=${encodeURIComponent(cursor)}` : "");
          if (!active) return;
          leads.push(...page.leads);
          cursor = page.nextCursor ?? null;
          if (cursor && seen.has(cursor)) throw new Error("Could not load all scheduled calls. Please refresh.");
          if (cursor) seen.add(cursor);
        } while (cursor);
        const result: Entry[] = [];
        let index = 0;
        // Bound concurrency while reading plans across every page of leads.
        await Promise.all(Array.from({ length: Math.min(4, leads.length) }, async () => {
          while (active && index < leads.length) {
            const lead = leads[index++];
            const body = await api.callPlans(lead.id);
            for (const plan of body.callPlans as CallPlan[]) {
              if (["APPROVED", "DIAL_REQUESTED"].includes(plan.state)) result.push({ lead, plan });
            }
          }
        }));
        result.sort((a, b) => Date.parse(a.plan.dueAt) - Date.parse(b.plan.dueAt));
        if (active) setCalls(result);
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Could not load scheduled calls.");
      } finally { if (active) setLoading(false); }
    }
    void load();
    return () => { active = false; };
  }, [api, revision, refresh]);

  return <section aria-labelledby="sales-scheduled-calls" aria-busy={loading} className="mb-4 rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4 sm:p-5">
    <div className="flex items-center justify-between gap-3">
      <h2 id="sales-scheduled-calls" className="flex items-center gap-2 font-display text-[15px] font-semibold text-on-surface"><Icon name="event" className="text-[18px] text-primary" />Scheduled calls{!loading && !error ? ` (${calls.length})` : ""}</h2>
      <button type="button" className={secondaryButtonClass} disabled={loading} onClick={() => { setRefresh(value => value + 1); setPage(1); }}>Refresh calls</button>
    </div>
    <p className="mt-1 text-xs text-on-surface-variant">All leads, ordered by scheduled time. Open a lead to manage its call.</p>
    {loading ? <p role="status" className="mt-3 text-sm text-on-surface-variant">Loading scheduled calls…</p> : error ? <p role="alert" className="mt-3 text-sm text-error">{error}</p> : calls.length === 0 ? <p className="mt-3 text-sm text-on-surface-variant">No scheduled calls. Open a lead and save a call plan to schedule one.</p> : <><ul className="mt-3 space-y-2">{pageSlice(calls, page, SCHEDULED_PAGE_SIZE).map(({ lead, plan }) => <li key={`${lead.id}:${plan.id}`} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-variant/60 p-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2"><p className="text-sm font-semibold text-on-surface">{lead.businessName}</p><PlanStatePill state={plan.state} /></div>
        <p className="mt-1 text-sm text-on-surface">{formatDateTime(plan.dueAt, plan.timezone)} ({plan.timezone.replaceAll("_", " ")})</p>
        <p className="text-xs text-on-surface-variant">{[lead.contactName, lead.phone, plan.reason].filter(Boolean).join(" · ")}</p>
      </div>
      <button type="button" className={secondaryButtonClass} onClick={() => onOpen(lead)}>Open lead</button>
    </li>)}</ul><Pager page={page} total={calls.length} size={SCHEDULED_PAGE_SIZE} onPage={setPage} /></>}
  </section>;
}
