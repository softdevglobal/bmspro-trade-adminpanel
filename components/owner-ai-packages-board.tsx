"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/lib/auth/auth-context";
import { readJsonResponse } from "@/lib/api/read-json-response";
import { CheckoutConfirmModal } from "@/components/checkout-confirm-modal";
import { planThemeGradient } from "@/lib/subscription-plans/theme";
import { selectAiPackage, type AiPackage } from "@/lib/ai/usage/packages";
import type { UsageSummary } from "@/lib/ai/usage/calculation";

type PackageResponse = { softwareOptions?: { id: string; label: string; existing: boolean }[]; scheduledSwitch?: { name: string; effectiveAt: number } | null; ok?: boolean; packages?: AiPackage[]; usage?: UsageSummary; outcome?: string; error?: string; sandbox?: boolean; paymentRequired?: boolean; sandboxStatus?: string | null; prices?: Record<string, { price: number; billingCycle: string }> };
const actionClass = "rounded-xl border border-outline-variant px-4 py-2.5 font-body text-xs font-semibold transition-colors disabled:opacity-50";

export function OwnerAiPackagesBoard() {
  const { user } = useAuth();
  const [packages, setPackages] = useState<AiPackage[]>([]);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<AiPackage | null>(null);
  const [sandbox, setSandbox] = useState(false);
  const [paymentRequired, setPaymentRequired] = useState(false);
  const [sandboxStatus, setSandboxStatus] = useState<string | null>(null);
  const [prices, setPrices] = useState<NonNullable<PackageResponse["prices"]>>({});
  const [softwareOptions, setOptions] = useState<NonNullable<PackageResponse["softwareOptions"]>>([]);
  const [scheduledSwitch, setScheduledSwitch] = useState<PackageResponse["scheduledSwitch"]>(null);
  const [target, setTarget] = useState("");
  const [confirmSwitch, setConfirmSwitch] = useState(false);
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
      setOptions(data.softwareOptions ?? []); setScheduledSwitch(data.scheduledSwitch);
      setSandbox(data.sandbox === true); setPaymentRequired(data.paymentRequired === true); setSandboxStatus(data.sandboxStatus ?? null); setPrices(data.prices ?? {});
    } catch (err) { if (id === requestId.current.sequence) { setUsage(null); setError(err instanceof Error ? err.message : "Could not load AI packages."); } }
    finally { if (id === requestId.current.sequence) setLoading(false); }
  }, [user]);

  useEffect(() => {
    const requests = requestId.current;
    const timer = setTimeout(() => void load(), 0);
    return () => { clearTimeout(timer); requests.sequence++; };
  }, [load]);

  useEffect(() => {
    if (!user) return;
    const params = new URLSearchParams(window.location.search);
    const state = params.get("ai_checkout");
    const sessionId = params.get("session_id");
    if (!state) return;
    let active = true;
    void (async () => {
      try {
        if (state === "canceled") { if (active) setNotice("Sandbox checkout cancelled. No package was activated."); return; }
        if (state !== "success" || !sessionId) return;
        const response = await fetch("/api/business/ai-packages/checkout", { method: "POST", headers: { Authorization: `Bearer ${await user.getIdToken()}`, "Content-Type": "application/json" }, body: JSON.stringify({ action: "confirm", sessionId }) });
        const data = await readJsonResponse<{ ok?: boolean; error?: string }>(response);
        if (!response.ok || !data.ok) throw new Error(data.error ?? "Payment is pending verification. Refresh shortly.");
        if (active) { setNotice("Sandbox payment verified. Your test AI package is active."); await load(); }
      } catch (err) { if (active) setError(err instanceof Error ? err.message : "Could not verify sandbox payment."); }
      finally {
        if (active) { const url = new URL(window.location.href); url.searchParams.delete("ai_checkout"); url.searchParams.delete("session_id"); window.history.replaceState({}, "", url.pathname + url.search); }
      }
    })();
    return () => { active = false; };
  }, [user, load]);

  async function change(pkg: AiPackage | null) {
    if (!user || saving) return;
    if (pkg && paymentRequired) { setSelected(null); setError("AI package checkout is unavailable. Contact support to activate a package."); return; }
    setSaving(true); setError(null); setNotice(null);
    try {
      if (sandbox && pkg) {
        const response = await fetch("/api/business/ai-packages/checkout", { method: "POST", headers: { Authorization: `Bearer ${await user.getIdToken()}`, "Content-Type": "application/json" }, body: JSON.stringify({ action: "checkout", packageId: pkg.id, expectedMinutes: pkg.minutes, expectedValidityDays: pkg.validityDays }) });
        const data = await readJsonResponse<{ ok?: boolean; url?: string; activated?: boolean; error?: string }>(response);
        if (!response.ok || !data.ok) throw new Error(data.error ?? "Could not start sandbox checkout.");
        if (data.activated) { setSelected(null); setNotice("Your earlier Stripe payment was verified. Your AI package is active."); await load(); return; }
        if (!data.url) throw new Error("Stripe did not return a checkout link.");
        window.location.assign(data.url);
        return;
      }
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

  async function scheduleSwitch() {
    if (!user || saving || !target) return;
    setSaving(true); setError(null);
    try {
      const response = await fetch("/api/business/ai-packages/cancel", { method: "POST", headers: { Authorization: "Bearer " + await user.getIdToken(), "Content-Type": "application/json" }, body: JSON.stringify({ planId: target }) });
      const data = await readJsonResponse<{ ok?: boolean; error?: string }>(response);
      if (!response.ok || !data.ok) throw new Error(data.error ?? "Could not schedule the switch.");
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not schedule the switch."); }
    finally { setSaving(false); setConfirmSwitch(false); }
  }

  function outcome(pkg: AiPackage) {
    if (!usage) return "activated";
    return selectAiPackage(usage.package ? { package: usage.package, period: usage.period, pending: usage.pendingPackage ?? null } : null, pkg, usage.period).outcome;
  }

  const scheduled = !sandbox && selected && outcome(selected) === "scheduled";
  const confirmation = selected ? sandbox ? `Continue to Stripe sandbox for ${selected.name}? This is a test subscription. Its allowance starts only after payment verification and renews on Stripe's weekly or calendar-month billing dates. No real money is charged.` : scheduled
    ? `Switch to ${selected.name} (${selected.minutes.toLocaleString()} minutes every ${selected.validityDays} days) at your next AI renewal on ${usage ? new Date(usage.period.end).toLocaleString() : "the renewal date"}? Your current allowance stays in place until then.`
    : `Activate ${selected.name} with ${selected.minutes.toLocaleString()} AI minutes? Checkout is required before this package can be activated.`
    : "";

  return <div className="space-y-6 font-body text-on-surface">
    <div className="flex items-start justify-between gap-4"><div><h2 className="font-display text-xl font-bold">AI packages</h2><p className="mt-1 text-sm text-on-surface-variant">One shared allowance for calls, Talk to Sophie and AI email workflows.</p></div><button type="button" onClick={() => void load()} disabled={loading || saving} className={`${actionClass} enabled:hover:bg-surface-container-low`}>Refresh</button></div>
    <p className="rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm text-on-surface-variant">{sandbox ? `Stripe sandbox testing: no real money is charged. Your live subscription, staff and SMS allowances stay the same.${sandboxStatus ? ` Test subscription: ${sandboxStatus}.` : ""}` : paymentRequired ? "AI package checkout is currently unavailable. Contact support to activate a package." : "Your existing subscription, staff and SMS allowances stay the same."}</p>
    {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{error}</p>}
    {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">{notice}</p>}
    {sandbox && usage?.package && !sandboxStatus && <p role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">Your current AI package is part of your main Trade subscription. The AI renewal cancellation control is not available for this subscription yet.</p>}
    {scheduledSwitch ? <p role="status" className="rounded-xl border border-outline-variant p-4 text-sm">AI renewal cancelled. {scheduledSwitch.name} continues from {new Date(scheduledSwitch.effectiveAt).toLocaleString()}.</p> : softwareOptions.length > 0 && <section className="space-y-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
      <h3 className="font-semibold">Continue with software only</h3>
      <p className="text-sm text-on-surface-variant">Cancel AI renewal and keep AI features until your paid period ends.</p>
      <label className="block text-sm">Software plan <select className="mt-1 block w-full rounded-lg border border-outline-variant bg-surface-container-lowest p-2" value={target} onChange={e => setTarget(e.target.value)}><option value="">Choose a plan</option>{softwareOptions.map(option => <option key={option.id} value={option.id}>{option.label}{option.existing ? " (already subscribed)" : ""}</option>)}</select></label>
      <button type="button" className={actionClass} disabled={!target || saving} onClick={() => setConfirmSwitch(true)}>Cancel AI renewal</button>
    </section>}
    {loading ? <p role="status" className="py-10 text-center text-sm text-on-surface-variant">Loading AI packages…</p> : usage && <>
      {!sandbox && usage.pendingPackage && <button type="button" className={`${actionClass} enabled:hover:bg-surface-container-low`} disabled={saving} onClick={() => void change(null)}>Cancel scheduled change to {usage.pendingPackage.name}</button>}
      <section><h3 className="mb-4 text-lg font-semibold">Available AI packages</h3>
        {packages.length === 0 ? <p className="rounded-xl border border-outline-variant bg-surface-container-lowest p-5 text-sm text-on-surface-variant">No AI packages are available yet. Your administrator needs to add included AI minutes to an active package.</p> : <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{packages.map(pkg => {
          const current = pkg.id === usage.package?.id;
          const pending = !sandbox && pkg.id === usage.pendingPackage?.id;
          const willSchedule = outcome(pkg) === "scheduled";
          return <article key={pkg.id} className={`overflow-hidden rounded-2xl border bg-surface-container-lowest shadow-sm ${current ? "border-primary ring-1 ring-primary/20" : "border-outline-variant"}`}>
            <div className={`bg-gradient-to-br ${planThemeGradient(pkg.color)} p-5 text-white`}><div className="flex items-center justify-between gap-2"><h4 className="font-display text-lg font-bold">{pkg.name}</h4>{current && <span className="rounded-full bg-white/20 px-2 py-1 text-xs">Current</span>}{pending && <span className="rounded-full bg-white/20 px-2 py-1 text-xs">Scheduled</span>}</div><p className="mt-4 text-3xl font-bold tabular-nums">{pkg.minutes.toLocaleString()} <span className="text-sm font-normal">AI minutes</span></p><p className="mt-1 text-xs text-white/85">{sandbox ? `Every ${pkg.validityDays === 28 ? "calendar month" : "week"}` : `Every ${pkg.validityDays} days`} · no rollover</p></div>
            <div className="space-y-4 p-5">{sandbox && prices[pkg.id] && <p className="text-xl font-bold">{new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(prices[pkg.id].price)} / {prices[pkg.id].billingCycle === "monthly" ? "month" : "week"}</p>}{sandbox && <p className="text-xs text-on-surface-variant">Allowance follows the paid Stripe {pkg.validityDays === 28 ? "calendar month" : "week"}.</p>}{pkg.description && <p className="text-sm text-on-surface-variant">{pkg.description}</p>}<p className="text-xs text-on-surface-variant">Voice: connected duration · chat: 30 seconds per reply · email: 1 minute per workflow.</p>
              {!sandbox && current && usage.package && (pkg.minutes !== usage.package.minutes || pkg.validityDays !== usage.package.validityDays) && <p className="text-xs text-amber-700">The catalogue has changed. Your current {usage.package.minutes.toLocaleString()} minutes and {usage.package.validityDays}-day cycle stay in place until renewal.</p>}
              <button type="button" disabled={saving || current || pending || paymentRequired || Boolean(sandbox && sandboxStatus && sandboxStatus !== "canceled")} onClick={() => setSelected(pkg)} className={`${actionClass} w-full ${current ? "bg-primary/5 text-primary" : "bg-primary text-on-primary enabled:hover:bg-primary/90 enabled:hover:text-on-primary"}`}>{current ? "Current AI package" : paymentRequired ? "Checkout unavailable" : sandbox ? sandboxStatus && sandboxStatus !== "canceled" ? "Manage in Stripe sandbox" : "Continue to test checkout" : pending ? "Scheduled for renewal" : willSchedule ? "Change at next renewal" : "Activate AI package"}</button>
            </div>
          </article>;
        })}</div>}
      </section>
      <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4 text-xs leading-relaxed text-on-surface-variant">{sandbox ? `Test allowances renew only after a paid Stripe invoice. Failed payments do not grant another allowance. ${sandboxStatus === "active" ? "Choose a software plan above to stop AI renewal. " : ""}` : "Your first activation retains the current usage window and all usage already recorded in it. Larger allowances in the same renewal cycle apply immediately; smaller allowances and different cycles start at the next renewal. Renewals start a fresh allowance without carrying unused minutes forward. Usage continues to be recorded when the allowance is exceeded. "}<Link href="/dashboard/subscription/ai-usage" className="font-semibold text-primary underline">View full usage</Link></div>
    </>}
    <CheckoutConfirmModal open={confirmSwitch} title="Cancel AI renewal?" description={`Keep AI access until ${usage ? new Date(usage.period.end).toLocaleString() : "the paid period ends"}. No refund is issued. ${softwareOptions.find(option => option.id === target)?.existing ? "Your existing software subscription continues on its current billing cycle." : "Recurring software billing starts when your AI period ends."}`} confirmLabel="Confirm switch" icon="event" isLoading={saving} onCancel={() => setConfirmSwitch(false)} onConfirm={() => void scheduleSwitch()} />
    <CheckoutConfirmModal open={selected !== null} title={sandbox ? "Stripe sandbox checkout" : scheduled ? "Schedule AI package change" : "Activate AI package"} description={confirmation} icon="timer" confirmLabel={sandbox ? "Continue to test checkout" : scheduled ? "Schedule change" : "Continue to checkout"} isLoading={saving} loadingLabel="Saving package…" onCancel={() => { if (!saving) setSelected(null); }} onConfirm={() => { if (selected) void change(selected); }} />
  </div>;
}
