"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { Icon, inputClass, labelClass, primaryButtonClass, secondaryButtonClass, selectArrowStyle, selectClass, useSalesApi } from "./sales-shared";

type Offer = {
  offerId: string;
  description: string;
  eligibility: "new_business";
  limit: number;
  expiresAt: string;
  approved: boolean;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
  useCount: number;
};

function futureDate(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date;
}

function localDateTimeValue(date: Date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function expired(offer: Offer) {
  return new Date(offer.expiresAt).getTime() <= Date.now();
}

function expiryLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Invalid expiry" : new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function statusStyle(status: "pending" | "approved" | "expired") {
  if (status === "expired") return "border-rose-200 bg-rose-50 text-rose-800";
  if (status === "approved") return "border-emerald-200 bg-emerald-50 text-emerald-800";
  return "border-amber-200 bg-amber-50 text-amber-900";
}

export function OffersPanel() {
  const api = useSalesApi();
  const [offers, setOffers] = useState<Offer[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [busyOfferId, setBusyOfferId] = useState<string | null>(null);
  const [pageError, setPageError] = useState("");
  const [formError, setFormError] = useState("");
  const [message, setMessage] = useState("");
  const [canApprove, setCanApprove] = useState(false);
  const [approvalConfigured, setApprovalConfigured] = useState(false);
  const [offerId, setOfferId] = useState("");
  const [description, setDescription] = useState("");
  const [limit, setLimit] = useState("1");
  const [expiresAt, setExpiresAt] = useState(() => localDateTimeValue(futureDate(30)));

  const loadOffers = useCallback(async () => {
    setLoading(true);
    setPageError("");
    try {
      const result = await api.offers();
      setOffers(Array.isArray(result.offers) ? result.offers as Offer[] : []);
      setCanApprove(result.canApprove === true);
      setApprovalConfigured(result.approvalConfigured === true);
    } catch (cause) {
      setPageError(cause instanceof Error ? cause.message : "Offers could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => { void loadOffers(); }, [loadOffers]);

  const totals = useMemo(() => ({
    pending: offers.filter(offer => !offer.approved && !expired(offer)).length,
    approved: offers.filter(offer => offer.approved && !expired(offer)).length,
    expired: offers.filter(expired).length,
  }), [offers]);

  const preview = useMemo(() => {
    const parsed = new Date(expiresAt);
    return {
      offer_id: offerId.trim() || "offer_id",
      description: description.trim(),
      eligibility: "new_business",
      limit: Number(limit) || 0,
      expires_at: expiresAt && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : "",
      approved: false,
    };
  }, [description, expiresAt, limit, offerId]);

  async function addOffer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setFormError("");
    setMessage("");
    const numericLimit = Number(limit);
    const expiry = new Date(expiresAt);
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(offerId.trim())) {
      setFormError("Use 1 to 80 letters, numbers, underscores or hyphens for the offer ID.");
      return;
    }
    if (!description.trim() || description.trim().length > 300 || /[\r\n<>]/.test(description.trim())) {
      setFormError("Enter the exact one-line wording Tinara may say (1 to 300 plain-text characters).");
      return;
    }
    if (!Number.isSafeInteger(numericLimit) || numericLimit < 0 || numericLimit > 2_147_483_647) {
      setFormError("Enter a whole-number usage limit from 0 to 2,147,483,647.");
      return;
    }
    if (!expiresAt || Number.isNaN(expiry.getTime()) || expiry.getTime() <= Date.now()) {
      setFormError("Choose an expiry date and time in the future.");
      return;
    }

    setBusy(true);
    setPageError("");
    try {
      const result = await api.offers("", {
        method: "POST",
        body: JSON.stringify({ offerId: offerId.trim(), description: description.trim(), eligibility: "new_business", limit: numericLimit, expiresAt: expiry.toISOString() }),
      });
      setOffers(current => [result.offer as Offer, ...current]);
      setCanApprove(result.canApprove === true);
      setApprovalConfigured(result.approvalConfigured === true);
      setOfferId("");
      setDescription("");
      setLimit("1");
      setMessage("Offer saved. It is pending commercial-owner approval.");
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : "Offer could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  async function approveOffer(id: string) {
    if (!canApprove || busy) return;
    setBusy(true);
    setBusyOfferId(id);
    setPageError("");
    setMessage("");
    try {
      const result = await api.offers(`${encodeURIComponent(id)}/approve`, { method: "POST", body: "{}" });
      setOffers(current => current.map(offer => offer.offerId === id ? result.offer as Offer : offer));
      setMessage("Offer approved and ready for eligible new businesses until it expires or reaches its usage limit.");
    } catch (cause) {
      setPageError(cause instanceof Error ? cause.message : "Offer could not be approved.");
    } finally {
      setBusy(false);
      setBusyOfferId(null);
    }
  }

  return <section aria-labelledby="sales-offers-title" className="space-y-4">
    <header className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h2 id="sales-offers-title" className="font-display text-[18px] font-semibold text-on-surface">Sales offers</h2>
        <p className="mt-1 font-body text-[13px] text-on-surface-variant">Manage approved wording, eligibility, usage limits and expiry for offers Tinara may use.</p>
      </div>
      <button type="button" className={secondaryButtonClass} disabled={loading} onClick={() => void loadOffers()}><Icon name="refresh" className={`text-[16px] ${loading ? "animate-spin" : ""}`} />Refresh offers</button>
    </header>

    <div role="note" className="flex gap-2.5 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 font-body text-[12px] leading-relaxed text-sky-950">
      <Icon name="info" className="mt-0.5 shrink-0 text-[16px]" />
      <p>Offer acceptance does not change billing. Staff receive a task to apply the accepted offer. Tinara can only use an offer after approval and only while it remains eligible, unexpired and under its use limit.</p>
    </div>

    {pageError ? <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 font-body text-[13px] text-rose-800">{pageError}</div> : null}
    {message ? <div role="status" aria-live="polite" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 font-body text-[13px] text-emerald-800">{message}</div> : null}

    <div className="grid gap-3 sm:grid-cols-3" aria-label="Offer totals">
      {[
        { label: "Pending approval", count: totals.pending, detail: "Needs commercial-owner approval", icon: "pending_actions", tone: "border-amber-200 bg-amber-50/70" },
        { label: "Approved and current", count: totals.approved, detail: "Not past the expiry date", icon: "verified", tone: "border-emerald-200 bg-emerald-50/70" },
        { label: "Expired", count: totals.expired, detail: "Past the expiry date", icon: "event_busy", tone: "border-outline-variant/60 bg-surface-container-lowest" },
      ].map(item => <article key={item.label} className={`rounded-xl border p-4 ${item.tone}`}>
        <div className="flex items-center justify-between gap-2"><p className="font-body text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant">{item.label}</p><Icon name={item.icon} className="text-[18px] text-primary" /></div>
        <p className="mt-2 font-display text-[24px] font-bold leading-none text-on-surface">{loading ? "—" : item.count}</p>
        <p className="mt-1.5 font-body text-[12px] text-on-surface-variant">{item.detail}</p>
      </article>)}
    </div>

    <div className="grid items-start gap-4 xl:grid-cols-[minmax(300px,0.85fr)_minmax(460px,1.15fr)]">
      <section aria-labelledby="offer-create-title" className="rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4 shadow-sm sm:p-5">
        <h3 id="offer-create-title" className="font-display text-[15px] font-semibold text-on-surface">Create an offer</h3>
        <p className="mt-1 font-body text-[12px] text-on-surface-variant">New offers are saved unapproved. Only the configured commercial owner can approve one.</p>
        <form className="mt-4 space-y-3.5" onSubmit={event => void addOffer(event)}>
          <label className="block"><span className={labelClass}>Offer ID</span>
            <input className={inputClass} value={offerId} maxLength={80} onChange={event => setOfferId(event.target.value)} placeholder="e.g. new_business_launch_01" required />
          </label>
          <label className="block"><span className={labelClass}>Exact wording Tinara may say</span>
            <textarea className={`${inputClass} min-h-20 resize-y`} value={description} maxLength={300} onChange={event => setDescription(event.target.value)} placeholder="Write the approved offer in one short sentence." required />
            <span className="mt-1 block text-right font-body text-[11px] text-on-surface-variant">{description.length}/300</span>
          </label>
          <label className="block"><span className={labelClass}>Eligibility</span>
            <select className={selectClass} style={selectArrowStyle} value="new_business" disabled aria-label="Eligibility">
              <option value="new_business">New businesses only</option>
            </select>
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block"><span className={labelClass}>Total use limit</span>
              <input className={inputClass} type="number" min={0} max={2_147_483_647} step={1} value={limit} onChange={event => setLimit(event.target.value)} required />
              <span className="mt-1 block font-body text-[11px] text-on-surface-variant">0 means the offer cannot be claimed.</span>
            </label>
            <label className="block"><span className={labelClass}>Expiry date and time</span>
              <input className={inputClass} type="datetime-local" value={expiresAt} onChange={event => setExpiresAt(event.target.value)} required />
            </label>
          </div>
          {formError ? <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-body text-[12px] text-rose-800">{formError}</p> : null}
          <button type="submit" className={primaryButtonClass} disabled={busy}><Icon name={busy ? "hourglass_top" : "add"} className="text-[16px]" />{busy ? "Saving…" : "Save offer"}</button>
        </form>
        <div className="mt-4 rounded-lg border border-outline-variant/50 bg-surface-container-low p-3">
          <p className={labelClass}>Offer format preview</p>
          <pre className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-on-surface">{JSON.stringify(preview, null, 2)}</pre>
        </div>
      </section>

      <section aria-labelledby="offer-list-title" className="rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4 shadow-sm sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div><h3 id="offer-list-title" className="font-display text-[15px] font-semibold text-on-surface">Offers</h3><p className="mt-1 font-body text-[12px] text-on-surface-variant">Approved, pending and expired offers from the Trade Sales tenant.</p></div>
          <Icon name="sell" className="text-[20px] text-primary" />
        </div>
        {!approvalConfigured && !loading ? <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 font-body text-[12px] text-amber-900">Commercial-owner approval is not configured on the server yet, so approval is disabled.</p> : null}
        {approvalConfigured && !canApprove ? <p className="mt-3 rounded-lg border border-outline-variant/60 bg-surface-container-low px-3 py-2 font-body text-[12px] text-on-surface-variant">Only the configured commercial owner can approve offers.</p> : null}
        {loading ? <p className="mt-4 font-body text-[13px] text-on-surface-variant">Loading offers…</p> : null}
        {!loading && !pageError && offers.length === 0 ? <div className="mt-4 rounded-lg border border-dashed border-outline-variant/60 px-4 py-8 text-center font-body text-[13px] text-on-surface-variant">No offers have been created yet.</div> : null}
        <ul className="mt-4 space-y-3">
          {offers.map(offer => {
            const isExpired = expired(offer), status = isExpired ? "Expired" : offer.approved ? "Approved" : "Pending approval";
            const statusType = isExpired ? "expired" : offer.approved ? "approved" : "pending";
            return <li key={offer.offerId} className="rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-3.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0"><p className="truncate font-mono text-[12px] font-semibold text-on-surface">{offer.offerId}</p><p className="mt-1 font-body text-[12px] text-on-surface-variant">Eligible: new businesses</p></div>
                <span className={`inline-flex rounded-full border px-2.5 py-1 font-body text-[10px] font-bold uppercase tracking-wider ${statusStyle(statusType)}`}>{status}</span>
              </div>
              <p className="mt-3 rounded-lg bg-surface-container-low px-3 py-2 font-body text-[13px] leading-relaxed text-on-surface">“{offer.description}”</p>
              <div className="mt-3 grid gap-2 sm:grid-cols-3">
                <div className="rounded-lg bg-surface-container-low px-3 py-2"><p className="font-body text-[10px] font-semibold uppercase tracking-wide text-on-surface-variant">Uses</p><p className="mt-0.5 font-body text-[13px] font-semibold text-on-surface">{offer.useCount} / {offer.limit}</p></div>
                <div className="rounded-lg bg-surface-container-low px-3 py-2 sm:col-span-2"><p className="font-body text-[10px] font-semibold uppercase tracking-wide text-on-surface-variant">Expires</p><p className="mt-0.5 font-body text-[13px] font-semibold text-on-surface">{expiryLabel(offer.expiresAt)}</p></div>
              </div>
              {!offer.approved && !isExpired ? <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant/40 pt-3">
                <p className="font-body text-[11px] text-on-surface-variant">Commercial owner approval required.</p>
                <button type="button" className={primaryButtonClass} disabled={!canApprove || busy} onClick={() => void approveOffer(offer.offerId)}>
                  <Icon name={busyOfferId === offer.offerId ? "hourglass_top" : "verified"} className="text-[15px]" />{busyOfferId === offer.offerId ? "Approving…" : "Approve offer"}
                </button>
              </div> : null}
              {offer.approved && offer.approvedAt ? <p className="mt-3 border-t border-outline-variant/40 pt-3 font-body text-[11px] text-on-surface-variant">Approved {expiryLabel(offer.approvedAt)} by the commercial owner.</p> : null}
            </li>;
          })}
        </ul>
      </section>
    </div>
  </section>;
}
