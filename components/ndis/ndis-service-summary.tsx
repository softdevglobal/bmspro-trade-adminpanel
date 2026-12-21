"use client";

import { summariseNdisServices, type NdisStatusRow } from "@/lib/ndis/status";
import { useMemo } from "react";

type Column = {
  key: "selected" | "awaitingReview" | "active";
  title: string;
  hint: string;
  icon: string;
  tone: string;
  empty: string;
};

const COLUMNS: Column[] = [
  {
    key: "selected",
    title: "Selected",
    hint: "Saved. Waiting on you.",
    icon: "checklist",
    tone: "border-outline-variant bg-surface-container-low text-on-surface",
    empty: "Nothing waiting on you.",
  },
  {
    key: "awaitingReview",
    title: "Awaiting review",
    hint: "Waiting on review or activation checks.",
    icon: "hourglass_top",
    tone: "border-amber-200 bg-amber-50/70 text-amber-950",
    empty: "Nothing in review.",
  },
  {
    key: "active",
    title: "Active",
    hint: "Approved tools on, for scoped visits only.",
    icon: "verified",
    tone: "border-emerald-200 bg-emerald-50/70 text-emerald-950",
    empty: "No service is active yet.",
  },
];

function countLabel(count: number) {
  return `${count} ${count === 1 ? "service" : "services"}`;
}

/**
 * Which NDIS services are selected, awaiting review or active, at a glance.
 * Each service keeps its exact state and who can act, so nothing pending is
 * shown without a reason.
 */
export function NdisServiceSummary({
  rows,
  compact = false,
}: {
  rows: readonly NdisStatusRow[];
  compact?: boolean;
}) {
  const summary = useMemo(() => summariseNdisServices(rows), [rows]);
  const total = summary.selected.length + summary.awaitingReview.length + summary.active.length;

  if (compact) {
    return (
      <ul className="flex flex-wrap gap-2 font-body text-[12px] font-semibold" aria-label="NDIS services by status">
        {COLUMNS.map((column) => (
          <li key={column.key} className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 ${column.tone}`}>
            <span className="material-symbols-outlined text-[15px]">{column.icon}</span>
            {summary[column.key].length} {column.title.toLowerCase()}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section aria-labelledby="ndis-service-summary-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="ndis-service-summary-heading" className="font-display text-[16px] font-semibold text-on-surface">
          Your NDIS services
        </h2>
        <p className="font-body text-[12px] text-on-surface-variant">
          {total === 0 ? "No services selected yet." : `${countLabel(total)} chosen`}
          {summary.withdrawn ? ` · ${summary.withdrawn} withdrawn (kept for the record)` : ""}
        </p>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        {COLUMNS.map((column) => {
          const items = summary[column.key];
          return (
            <div key={column.key} className={`flex flex-col gap-2 rounded-2xl border p-4 ${column.tone}`}>
              <div className="flex items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 font-body text-[13px] font-bold">
                  <span className="material-symbols-outlined text-[18px]">{column.icon}</span>
                  {column.title}
                </p>
                <span className="font-display text-[22px] font-bold leading-none" aria-label={countLabel(items.length)}>
                  {items.length}
                </span>
              </div>
              <p className="font-body text-[12px] opacity-80">{column.hint}</p>
              {items.length ? (
                <ul className="flex flex-col gap-1.5">
                  {items.map((row) => (
                    <li key={row.key} className="rounded-lg bg-white/80 px-2.5 py-2 font-body text-[12px] text-on-surface shadow-[0_0_0_1px_rgba(0,0,0,0.04)]">
                      <span className="font-semibold">
                        <span className="font-mono text-primary">{row.code}</span> {row.label.replace(`${row.code} `, "")}
                      </span>
                      {row.state !== "active" ? (
                        <span className="mt-0.5 block text-on-surface-variant">
                          {row.stateLabel} · {row.nextStep}
                          <span className="block">Who can act: {row.whoCanAct}</span>
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="font-body text-[12px] italic opacity-70">{column.empty}</p>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
