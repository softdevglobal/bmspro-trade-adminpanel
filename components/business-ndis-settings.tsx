"use client";

import { NdisServiceSummary } from "@/components/ndis/ndis-service-summary";
import { SettingsSection } from "@/components/settings-section";
import { useAuth } from "@/lib/auth/auth-context";
import { useBusinessProfileActions } from "@/lib/business/use-business-profile";
import type { NdisStatusRow } from "@/lib/ndis/status";
import { NDIS_LINK_STATUS_LABELS, type NdisLinkStatus } from "@/lib/ndis/types";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

type Summary = {
  optedIn: boolean;
  linkStatus: NdisLinkStatus;
  percent: number;
  groups: number;
  emailVerified: boolean;
  requested: boolean;
  rows: NdisStatusRow[];
};

/**
 * "Enable NDIS" in Settings. Hidden entirely while NDIS setup is switched off
 * (deploy dark). Turning it on is an explicit owner action; the business type
 * and ordinary Trade work stay the same.
 */
export function BusinessNdisSettings() {
  const { user } = useAuth();
  const router = useRouter();
  const profileActions = useBusinessProfileActions();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/ndis/setup", {
          headers: { Authorization: `Bearer ${await user.getIdToken()}` },
          cache: "no-store",
        });
        if (response.status === 404) {
          if (!cancelled) setHidden(true);
          return;
        }
        const data = (await response.json()) as {
          ok?: boolean;
          emailVerified?: boolean;
          setup?: {
            ownerOptIn: unknown;
            operatingPath: string;
            pathRequest: unknown;
            link: { status: NdisLinkStatus };
            selections: Array<{ withdrawnAt: number | null }>;
          };
          progress?: { percent: number };
          rows?: NdisStatusRow[];
        };
        if (!response.ok || !data.ok || !data.setup) {
          if (!cancelled) setHidden(true);
          return;
        }
        if (cancelled) return;
        setSummary({
          optedIn: Boolean(data.setup.ownerOptIn) && data.setup.operatingPath === "ndis",
          linkStatus: data.setup.link.status,
          percent: data.progress?.percent ?? 0,
          groups: data.setup.selections.filter((row) => !row.withdrawnAt).length,
          emailVerified: data.emailVerified === true,
          requested: Boolean(data.setup.pathRequest),
          rows: Array.isArray(data.rows) ? data.rows : [],
        });
      } catch {
        if (!cancelled) setHidden(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  if (hidden || !summary) return null;

  async function enable() {
    if (!user) return;
    if (
      !window.confirm(
        "Turn on NDIS setup with CarePlus? Your business type, quotes, invoices, normal jobs and pricing stay the same, and nothing is charged.",
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/ndis/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ action: "set_path", path: "ndis" }),
      });
      const data = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not turn on NDIS setup.");
      profileActions?.mergeBusinessProfile({ ndisVisible: true });
      router.push("/dashboard/ndis");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not turn on NDIS setup.");
      setBusy(false);
    }
  }

  return (
    <SettingsSection
      title="NDIS with CarePlus"
      description="Use this workspace for NDIS visit evidence as well as normal Trade work. Your business type stays the same."
      icon="diversity_1"
    >
      {summary.optedIn ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="font-body text-[13px] text-on-surface">
            <p className="font-semibold">NDIS setup is on</p>
            <p className="mt-1 text-on-surface-variant">
              {summary.groups} {summary.groups === 1 ? "group" : "groups"} chosen · CarePlus:{" "}
              {NDIS_LINK_STATUS_LABELS[summary.linkStatus]} · {summary.percent}% complete
            </p>
            {summary.groups > 0 ? (
              <div className="mt-2">
                <NdisServiceSummary rows={summary.rows} compact />
              </div>
            ) : null}
          </div>
          <Link
            href="/dashboard/ndis"
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2.5 font-body text-[13px] font-semibold text-on-primary hover:bg-primary/90"
          >
            Open NDIS setup
          </Link>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="font-body text-[13px] text-on-surface-variant">
            {summary.requested
              ? "NDIS setup was requested for this business but is not turned on yet. Only you can turn it on."
              : "Choose the NDIS registration groups you deliver and connect a CarePlus workspace. Ordinary Trade work is unchanged."}
          </p>
          {!summary.emailVerified ? (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 font-body text-[13px] text-amber-900">
              Verify your email address before turning on NDIS.
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="rounded-lg border border-error/30 bg-error-container px-3 py-2 font-body text-[13px] text-on-error-container">
              {error}
            </p>
          ) : null}
          <div>
            <button
              type="button"
              disabled={busy || !summary.emailVerified}
              onClick={() => void enable()}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2.5 font-body text-[13px] font-semibold text-on-primary hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy ? "Turning on…" : "Enable NDIS"}
            </button>
          </div>
        </div>
      )}
    </SettingsSection>
  );
}
