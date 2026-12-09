"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/lib/auth/auth-context";
import { readJsonResponse } from "@/lib/api/read-json-response";
import { AiUsageSummary } from "@/components/ai-usage-board";
import { CheckoutConfirmModal } from "@/components/checkout-confirm-modal";
import { planThemeGradient } from "@/lib/subscription-plans/theme";
import { selectAiPackage, type AiPackage } from "@/lib/ai/usage/packages";
import type { UsageSummary } from "@/lib/ai/usage/calculation";

type PackageResponse = { ok?: boolean; packages?: AiPackage[]; usage?: UsageSummary; outcome?: string; error?: string };
const actionClass = "rounded-xl border border-outline-variant px-4 py-2.5 font-body text-xs font-semibold transition-colors hover:bg-surface-container-low disabled:opacity-50";

export function OwnerAiPackagesBoard() {
  const { user } = useAuth();
  const [packages, setPackages] = useState<AiPackage[]>([]);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<AiPackage | null>(null);
  const requestId = useRef({ sequence: 0 });

  const load = useCallback(async () => {
    if (!user) return;
    const id = ++requestId.current.sequence;
    setLoading(true); setError(null);
    try {
      const response = await fetch("/api/business/ai-packages", { headers: { Authorization: `Bearer ${await user.getIdToken()}` }, cache: "no-store" });
      const data = await readJsonResponse<PackageResponse>(response);
      if (id !== requestId.current.sequence) return;
      if (!response.ok || !data.ok || !data.usage) throw new Error(data.error ?? "Could not load AI packages.");
      setPackages(data.packages ?? []); setUsage(data.usage);
    } catch (err) { if (id === requestId.current.sequence) { setUsage(null); setError(err instanceof Error ? err.message : "Could not load AI packages."); } }
    finally { if (id === requestId.current.sequence) setLoading(false); }
  }, [user]);

  useEffect(() => {
    const requests = requestId.current;
    const timer = setTimeout(() => void load(), 0);
    return () => { clearTimeout(timer); requests.sequence++; };
  }, [load]);

  async function change(pkg: AiPackage | null) {
    if (!user || saving) return;
    setSaving(true); setError(null); setNotice(null);
    try {
      const response = await fetch("/api/business/ai-packages", {
        method: "POST", headers: { Authorization: `Bearer ${await user.getIdToken()}`, "Content-Type": "application/json" },
        body: JSON.stringify(pkg ? { action: "select", packageId: pkg.id, expectedMinutes: pkg.minutes, expectedValidityDays: pkg.validityDays } : { action: "cancel_pending" }),
      });
      const data = await readJsonResponse<PackageResponse>(response);
      if (!response.ok || !data.ok || !data.usage) throw new Error(data.error ?? "Could not confirm the package change. Refresh to check your current package.");
      setUsage(data.usage); setSelected(null);
      setNotice(data.outcome === "scheduled" ? "Package change scheduled for the next AI renewal. Your current allowance and usage are retained." : data.outcome === "renewed" ? "The renewal has already occurred. Your current AI package is shown below." : pkg ? "AI package updated. Your recorded usage has been retained." : "Scheduled package change cancelled.");
    } catch (err) { setSelected(null); setError(err instanceof Error ? err.message : "Could not change AI package."); }
    finally { setSaving(false); }
  }

  function outcome(pkg: AiPackage) {
    if (!usage) return "activated";
    return selectAiPackage(usage.package ? { package: usage.package, period: usage.period, pending: usage.pendingPackage ?? null } : null, pkg, usage.period).outcome;
  }

  const scheduled = selected && outcome(selected) === "scheduled";
  const confirmation = selected ? scheduled
    ? `Switch to ${selected.name} (${selected.minutes.toLocaleString()} minutes every ${selected.validityDays} days) at your next AI renewal on ${usage ? new Date(usage.period.end).toLocaleString() : "the renewal date"}? Your current allowance stays in place until then.`
    : `Activate ${selected.name} with ${selected.minutes.toLocaleString()} AI minutes? Existing usage stays counted and the current period end stays the same. Later renewals occur every ${selected.validityDays} days, without rollover. No payment is required. Any administrator override remains in effect.`
    : "";

  return <div className="space-y-6 font-body text-on-surface">
    <div className="flex items-start justify-between gap-4"><div><h2 className="font-display text-xl font-bold">AI packages</h2><p className="mt-1 text-sm text-on-surface-variant">One shared allowance for calls, Talk to Sophie and AI email workflows.</p></div><button type="button" onClick={() => void load()} disabled={loading || saving} className={actionClass}>Refresh</button></div>
    <p className="rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm text-on-surface-variant">Activate an AI-minute package without payment during this phase. Your existing subscription, staff and SMS allowances stay the same.</p>
    {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{error}</p>}
    {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">{notice}</p>}
    {loading ? <p role="status" className="py-10 text-center text-sm text-on-surface-variant">Loading AI packages…</p> : usage && <>
      <AiUsageSummary usage={usage} />
      {usage.pendingPackage && <button type="button" className={actionClass} disabled={saving} onClick={() => void change(null)}>Cancel scheduled change to {usage.pendingPackage.name}</button>}
      <section><h3 className="mb-4 text-lg font-semibold">Available AI packages</h3>
        {packages.length === 0 ? <p className="rounded-xl border border-outline-variant bg-surface-container-lowest p-5 text-sm text-on-surface-variant">No AI packages are available yet. Your administrator needs to add included AI minutes to an active package.</p> : <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{packages.map(pkg => {
          const current = pkg.id === usage.package?.id;
          const pending = pkg.id === usage.pendingPackage?.id;
          const willSchedule = outcome(pkg) === "scheduled";
          return <article key={pkg.id} className={`overflow-hidden rounded-2xl border bg-surface-container-lowest shadow-sm ${current ? "border-primary ring-1 ring-primary/20" : "border-outline-variant"}`}>
            <div className={`bg-gradient-to-br ${planThemeGradient(pkg.color)} p-5 text-white`}><div className="flex items-center justify-between gap-2"><h4 className="font-display text-lg font-bold">{pkg.name}</h4>{current && <span className="rounded-full bg-white/20 px-2 py-1 text-xs">Current</span>}{pending && <span className="rounded-full bg-white/20 px-2 py-1 text-xs">Scheduled</span>}</div><p className="mt-4 text-3xl font-bold tabular-nums">{pkg.minutes.toLocaleString()} <span className="text-sm font-normal">AI minutes</span></p><p className="mt-1 text-xs text-white/85">Every {pkg.validityDays} days · no rollover</p></div>
            <div className="space-y-4 p-5">{pkg.description && <p className="text-sm text-on-surface-variant">{pkg.description}</p>}<p className="text-xs text-on-surface-variant">Voice: connected duration · chat: 30 seconds per reply · email: 1 minute per workflow.</p>
              {current && usage.package && (pkg.minutes !== usage.package.minutes || pkg.validityDays !== usage.package.validityDays) && <p className="text-xs text-amber-700">The catalogue has changed. Your current {usage.package.minutes.toLocaleString()} minutes and {usage.package.validityDays}-day cycle stay in place until renewal.</p>}
              <button type="button" disabled={saving || current || pending} onClick={() => setSelected(pkg)} className={`${actionClass} w-full ${current ? "bg-primary/5 text-primary" : "bg-primary text-on-primary hover:bg-primary/90"}`}>{current ? "Current AI package" : pending ? "Scheduled for renewal" : willSchedule ? "Change at next renewal" : "Activate AI package"}</button>
            </div>
          </article>;
        })}</div>}
      </section>
      <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4 text-xs leading-relaxed text-on-surface-variant">Your first activation retains the current usage window and all usage already recorded in it. Larger allowances in the same renewal cycle apply immediately; smaller allowances and different cycles start at the next renewal. Renewals start a fresh allowance without carrying unused minutes forward. Usage continues to be recorded when the allowance is exceeded. <Link href="/dashboard/subscription/ai-usage" className="font-semibold text-primary underline">View full usage</Link></div>
    </>}
    <CheckoutConfirmModal open={selected !== null} title={scheduled ? "Schedule AI package change" : "Activate AI package"} description={confirmation} icon="timer" confirmLabel={scheduled ? "Schedule change" : "Activate without payment"} isLoading={saving} loadingLabel="Saving package…" onCancel={() => { if (!saving) setSelected(null); }} onConfirm={() => { if (selected) void change(selected); }} />
  </div>;
}
