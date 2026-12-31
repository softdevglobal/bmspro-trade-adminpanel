"use client";

import { useAuth } from "@/lib/auth/auth-context";
import { NdisServiceSummary } from "@/components/ndis/ndis-service-summary";
import { getNdisGroup, NDIS_RELEASE_STATE_LABELS } from "@/lib/ndis/catalogue";
import { groupCoverageNote, type NdisItemCoverage } from "@/lib/care-funding/catalogue-versions";
import type { NdisStatusRow } from "@/lib/ndis/status";
import {
  NDIS_GROUP_HOLDING_LABELS,
  NDIS_LINK_STATUS_LABELS,
  type NdisEntitlement,
  type NdisSetupRecord,
} from "@/lib/ndis/types";
import { useCallback, useEffect, useState } from "react";

type AdminView = {
  enabled: boolean;
  setup: NdisSetupRecord | null;
  rows: NdisStatusRow[];
  entitlement: NdisEntitlement;
  history: Array<{ at?: number; action?: string; by?: string; code?: string }>;
  itemCoverage?: NdisItemCoverage | null;
};

const SMALL_BUTTON =
  "rounded-lg border border-outline-variant px-3 py-1.5 font-body text-[12px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low disabled:opacity-60";

/**
 * Super-admin NDIS support panel for one tenant: pilot entitlement, scope
 * review, pause/resume and a fresh check. Support can never turn NDIS on for
 * the owner or link a CarePlus workspace for them.
 */
export function TenantNdisPanel({ businessId }: { businessId: string }) {
  const { user } = useAuth();
  const [view, setView] = useState<AdminView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const request = useCallback(
    async (body?: Record<string, unknown>): Promise<AdminView> => {
      if (!user) throw new Error("Please sign in again.");
      const response = await fetch(`/api/admin/ndis/${encodeURIComponent(businessId)}`, {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${await user.getIdToken()}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
      });
      const data = (await response.json().catch(() => ({}))) as AdminView & { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not load NDIS status.");
      return data;
    },
    [user, businessId],
  );

  const call = useCallback(
    async (body: Record<string, unknown>) => {
      setBusy(true);
      setError(null);
      try {
        setView(await request(body));
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Could not update NDIS status.");
      } finally {
        setBusy(false);
      }
    },
    [request],
  );

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    request()
      .then((data) => {
        if (!cancelled) setView(data);
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "Could not load NDIS status.");
      });
    return () => {
      cancelled = true;
    };
  }, [user, request]);

  if (!view) {
    return (
      <div className="px-4 py-3 font-body text-[13px] text-on-surface-variant">
        {error ?? "Loading NDIS status…"}
      </div>
    );
  }

  const setup = view.setup;
  const link = setup?.link;
  const live = setup?.selections.filter((row) => !row.withdrawnAt) ?? [];

  return (
    <div className="space-y-3 px-4 py-3 font-body text-[13px] text-on-surface">
      {!view.enabled ? (
        <p className="rounded-lg border border-outline-variant bg-surface-container-low px-3 py-2 text-on-surface-variant">
          NDIS setup is switched off on this deployment (NDIS_SETUP_ENABLED). Nothing here is visible to tenants.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-lg border border-error/30 bg-error-container/60 px-3 py-2 text-[12px] text-on-error-container">
          {error}
        </p>
      ) : null}

      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="font-semibold">Pilot access</p>
          <p className="text-[12px] text-on-surface-variant">
            {view.entitlement.pilotEnabled ? "On. No charge is made." : "Off. Owners see “Contact support”."}
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          className={SMALL_BUTTON}
          onClick={() => {
            const next = !view.entitlement.pilotEnabled;
            if (!window.confirm(next ? "Give this tenant NDIS pilot access? It does not turn NDIS on for them." : "Remove NDIS pilot access?")) return;
            void call({ action: "set_pilot", enabled: next });
          }}
        >
          {view.entitlement.pilotEnabled ? "Turn off pilot" : "Turn on pilot"}
        </button>
      </div>

      {!setup ? (
        <p className="text-on-surface-variant">This tenant has not started NDIS setup.</p>
      ) : (
        <>
          {live.length ? <NdisServiceSummary rows={view.rows} compact /> : null}
          <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-[12px]">
            <dt className="text-on-surface-variant">Path</dt>
            <dd>
              {setup.operatingPath === "ndis" && setup.ownerOptIn ? "NDIS (owner confirmed)" : setup.pathRequest ? "Requested, not confirmed" : "Standard Trade"}
            </dd>
            <dt className="text-on-surface-variant">CarePlus link</dt>
            <dd>
              {link ? NDIS_LINK_STATUS_LABELS[link.status] : "—"}
              {link?.careplusProviderName ? ` · ${link.careplusProviderName}` : ""}
            </dd>
            {link?.reason ? (
              <>
                <dt className="text-on-surface-variant">Reason</dt>
                <dd>{link.reason}</dd>
              </>
            ) : null}
            <dt className="text-on-surface-variant">Registration</dt>
            <dd>{setup.registrationStatus ?? "—"}</dd>
            {setup.helpRequested ? (
              <>
                <dt className="text-on-surface-variant">Help asked</dt>
                <dd>{setup.helpNote || "Yes"}</dd>
              </>
            ) : null}
          </dl>

          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className={SMALL_BUTTON} onClick={() => void call({ action: "refresh" })}>
              Run checks
            </button>
            {link?.status === "active" ? (
              <button
                type="button"
                disabled={busy}
                className={SMALL_BUTTON}
                onClick={() => {
                  if (window.confirm("Pause sending to CarePlus? Queued evidence is held; ordinary jobs keep working.")) {
                    void call({ action: "pause_link" });
                  }
                }}
              >
                Pause link
              </button>
            ) : null}
            {link?.status === "paused" ? (
              <button type="button" disabled={busy} className={SMALL_BUTTON} onClick={() => void call({ action: "resume_link" })}>
                Resume link
              </button>
            ) : null}
          </div>

          {live.length ? (
            <div className="overflow-hidden rounded-lg border border-outline-variant">
              {live.map((selection) => {
                const group = getNdisGroup(selection.code);
                const review = setup.groupReviews[selection.code];
                const row = view.rows.find((item) => item.key === `group:${selection.code}`);
                return (
                  <div key={selection.code} className="flex items-start justify-between gap-2 border-t border-outline-variant/60 px-3 py-2 first:border-t-0">
                    <div className="min-w-0">
                      <p className="font-semibold">
                        {selection.code} {group?.label}
                      </p>
                      <p className="text-[12px] text-on-surface-variant">
                        {NDIS_GROUP_HOLDING_LABELS[selection.holding]} ·{" "}
                        {group ? NDIS_RELEASE_STATE_LABELS[group.releaseState] : ""} ·{" "}
                        {selection.servicesConfirmed ? "Services confirmed" : "Not confirmed"}
                        {row ? ` · ${row.stateLabel}` : ""}
                      </p>
                      {group ? (
                        <p className="text-[12px] text-on-surface-variant">
                          Check before marking reviewed: {group.validateWorkflow}. {groupCoverageNote(view.itemCoverage, selection.code)}
                        </p>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      className={SMALL_BUTTON}
                      onClick={() => {
                        const reviewed = !review?.reviewedAt;
                        const note = reviewed ? window.prompt("Review note (optional)", "") ?? "" : "";
                        void call({ action: "review_group", code: selection.code, reviewed, note });
                      }}
                    >
                      {review?.reviewedAt ? "Clear review" : "Mark reviewed"}
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-on-surface-variant">No groups selected.</p>
          )}

          {view.history.length ? (
            <details className="text-[12px]">
              <summary className="cursor-pointer font-semibold text-on-surface-variant">Recent history</summary>
              <ul className="mt-2 space-y-1 text-on-surface-variant">
                {view.history.map((entry, index) => (
                  <li key={`${entry.at ?? index}-${index}`}>
                    {entry.at ? new Date(entry.at).toLocaleString("en-AU") : "—"} · {entry.action}
                    {entry.code ? ` (${entry.code})` : ""}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      )}
    </div>
  );
}
