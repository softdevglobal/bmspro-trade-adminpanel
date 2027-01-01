"use client";

import { useAuth } from "@/lib/auth/auth-context";
import { useCallback, useEffect, useState } from "react";

type Claim = {
  id: string; jobId: string; claimRef: string; status: string;
  revision: number; serviceDate: string; itemCode: string; funding: string; route: string;
  amountCents: number | null; hold: { code: string; message: string } | null;
  deadline: { daysSinceDelivery: number; daysRemaining: number; alertAt: number | null; overdue: boolean } | null;
  paidAmountCents?: number; exportBatchId?: string | null; participantIdentityConfigured?: boolean; invoiceId?: string | null;
};

type Form = {
  jobId: string; participantNdisNumber: string; itemCode: string; funding: string; region: string; agreedRate: string;
  agreementRef: string; agreementReviewed: boolean; payerRef: string;
  payerName: string; payerEmail: string; invoiceDueDate: string; taxCode: string; taxCents: string; taxBasis: string;
};

type ProviderSettings = { registrationNumber: string; providerAbn: string; updatedAt: number | null };
const initial: Form = { jobId: "", participantNdisNumber: "", itemCode: "", funding: "ndia_managed", region: "NATIONAL",
  agreedRate: "", agreementRef: "", agreementReviewed: false, payerRef: "", payerName: "", payerEmail: "", invoiceDueDate: "", taxCode: "P2",
  taxCents: "0", taxBasis: "" };
const inputClass = "w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 text-sm text-on-surface";
const buttonClass = "rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-on-primary disabled:opacity-50";

function dollars(cents: number | null) { return cents === null ? "Pending validation" : `$${(cents / 100).toFixed(2)}`; }

export function NdisClaimsBoard() {
  const { user } = useAuth();
  const [form, setForm] = useState<Form>(initial);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [settings, setSettings] = useState<ProviderSettings>({ registrationNumber: "", providerAbn: "", updatedAt: null });
  const [piiKeyReady, setPiiKeyReady] = useState<boolean | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [exportBatchId, setExportBatchId] = useState<string | null>(null);
  const [exportFileReference, setExportFileReference] = useState<string | null>(null);
  const [receiptClaimId, setReceiptClaimId] = useState("");
  const [receiptAmount, setReceiptAmount] = useState("");
  const [receiptDate, setReceiptDate] = useState("");
  const [receiptReference, setReceiptReference] = useState("");

  const call = useCallback(async (body?: Record<string, unknown>, pageCursor?: string) => {
    if (!user) throw new Error("Sign in to view claims.");
    const response = await fetch(`/api/ndis/claims${pageCursor ? `?cursor=${encodeURIComponent(pageCursor)}` : ""}`, {
      method: body ? "POST" : "GET", cache: "no-store",
      headers: { Authorization: `Bearer ${await user.getIdToken()}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.ok) throw new Error(data.error || "Could not load NDIS claims.");
    return data as { claims?: Claim[]; nextCursor?: string | null; claim?: Claim; settings?: ProviderSettings | null; preparedExport?: { batchId: string; fileReference: string } | null; piiKeyReady?: boolean; matched?: number; imported?: number; invoiceNo?: string; recipientEmail?: string; emailed?: boolean };
  }, [user]);

  const reload = useCallback(async () => {
    setPiiKeyReady(null);
    try {
      const data = await call();
      setClaims(data.claims ?? []); setCursor(data.nextCursor ?? null); setError(null);
      setSettings(data.settings ?? { registrationNumber: "", providerAbn: "", updatedAt: null });
      setPiiKeyReady(data.piiKeyReady === true);
      if (data.preparedExport) { setExportBatchId(data.preparedExport.batchId); setExportFileReference(data.preparedExport.fileReference); }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load claims."); }
  }, [call]);

  useEffect(() => {
    const jobId = new URLSearchParams(window.location.search).get("jobId");
    if (!jobId) return;
    const timer = window.setTimeout(() => setForm((current) => ({ ...current, jobId })), 0);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!user) return;
    const timer = window.setTimeout(() => { void reload(); }, 0);
    return () => window.clearTimeout(timer);
  }, [user, reload]);

  const update = (key: keyof Form) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((current) => ({ ...current, [key]: event.target.type === "checkbox" ? (event.target as HTMLInputElement).checked : event.target.value }));

  async function act(body: Record<string, unknown>, message: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      await call(body); setNotice(message);
      if (body.action === "submission-confirmed" || body.action === "submission-unknown") { setExportBatchId(null); setExportFileReference(null); }
      await reload();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Claim action failed."); }
    finally { setBusy(false); }
  }

  function save(event: React.FormEvent) {
    event.preventDefault();
    if (!/^\d+(?:\.\d{1,2})?$/.test(form.agreedRate)) { setError("Enter the agreed rate in dollars and cents."); return; }
    const agreedRateCents = Math.round(Number(form.agreedRate) * 100);
    const taxCents = Number(form.taxCents);
    if (!Number.isSafeInteger(agreedRateCents) || !Number.isSafeInteger(taxCents)) { setError("Enter valid amounts."); return; }
    void act({ action: "save", claim: { ...form, agreedRateCents, taxCents } }, "Claim draft saved. Validate it against the actual visit and approved evidence.");
  }

  async function saveSettings(event: React.FormEvent) {
    event.preventDefault();
    await act({ action: "settings", settings }, "Provider claim settings saved.");
  }

  async function downloadExport(ids?: string[], batchId?: string) {
    if (!user) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const response = await fetch("/api/ndis/claims", { method: "POST", cache: "no-store",
        headers: { Authorization: `Bearer ${await user.getIdToken()}`, "Content-Type": "application/json" },
        body: JSON.stringify(batchId ? { action: "download-export", batchId } : { action: "export", ids }),
      });
      if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error || "NDIA export failed."); }
      const blob = await response.blob();
      const fileName = response.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ?? "NDIS-claims.csv";
      const batch = response.headers.get("x-ndis-export-batch");
      if (batch) setExportBatchId(batch);
      const fileReference = response.headers.get("x-ndis-export-reference");
      if (fileReference) setExportFileReference(fileReference);
      const url = URL.createObjectURL(blob); const link = document.createElement("a");
      link.href = url; link.download = fileName; link.click(); URL.revokeObjectURL(url);
      setNotice("CSV downloaded. Upload it in myplace, then confirm the result below or import the portal results file.");
      await reload();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "NDIA export failed."); }
    finally { setBusy(false); }
  }

  async function importFile(action: "import-portal-results" | "import-payment-summary", file?: File) {
    if (!file) return;
    setBusy(true); setError(null); setNotice(null);
    try { const data = await call({ action, csv: await file.text() });
      setNotice(`${action === "import-portal-results" ? "Portal results" : "Payment summary"} imported: ${data.matched ?? data.imported ?? 0} matched claim(s).`);
      if (action === "import-portal-results") { setExportBatchId(null); setExportFileReference(null); }
      await reload();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not import the CSV."); }
    finally { setBusy(false); }
  }

  async function downloadInvoice(id: string) {
    if (!user) return;
    setBusy(true); setError(null);
    try {
      const response = await fetch("/api/ndis/claims", { method: "POST", cache: "no-store", headers: { Authorization: `Bearer ${await user.getIdToken()}`, "Content-Type": "application/json" }, body: JSON.stringify({ action: "download-invoice", id }) });
      if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error || "Could not create invoice PDF."); }
      const url = URL.createObjectURL(await response.blob()); const link = document.createElement("a"); link.href = url; link.download = response.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ?? "NDIS-invoice.pdf"; link.click(); URL.revokeObjectURL(url);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not create invoice PDF."); }
    finally { setBusy(false); }
  }

  return <div className="space-y-6 pb-12">
    <header className="rounded-2xl bg-surface-container-low p-6">
      <p className="text-xs font-bold uppercase tracking-wider text-primary">NDIS finance · C04</p>
      <h1 className="mt-2 font-display text-2xl font-bold text-on-surface">Claim preparation</h1>
      <p className="mt-2 max-w-3xl text-sm text-on-surface-variant">Prepare, export and reconcile NDIS claims from completed visits. NDIA bulk files use the current provider guide fields. Portal submission still happens in myplace; an upload message never counts as payment.</p>
    </header>

    {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
    {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}

    <form onSubmit={save} className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-5">
      <h2 className="font-display text-lg font-semibold">New claim draft</h2>
      <p className="mb-4 mt-1 text-sm text-on-surface-variant">Use the completed job ID. Delivery time, worker, participant and evidence are read from Trade records.</p>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <label className="text-sm">Job ID<input required className={inputClass} value={form.jobId} onChange={update("jobId")} /></label>
        <label className="text-sm">Participant NDIS number<input required inputMode="numeric" autoComplete="off" className={inputClass} value={form.participantNdisNumber} onChange={update("participantNdisNumber")} /></label>
        <label className="text-sm">Official support item<input required className={inputClass} value={form.itemCode} onChange={update("itemCode")} /></label>
        <label className="text-sm">Funding route<select className={inputClass} value={form.funding} onChange={update("funding")}><option value="ndia_managed">NDIA-managed</option><option value="plan_managed">Plan-managed</option><option value="self_managed">Self-managed</option></select></label>
        <label className="text-sm">Price region<select className={inputClass} value={form.region} onChange={update("region")}><option value="NATIONAL">National</option><option value="REMOTE">Remote</option><option value="VERY_REMOTE">Very remote</option></select></label>
        <label className="text-sm">Agreed rate per unit ($)<input required inputMode="decimal" className={inputClass} value={form.agreedRate} onChange={update("agreedRate")} /></label>
        <label className="text-sm">Signed agreement reference<input required className={inputClass} value={form.agreementRef} onChange={update("agreementRef")} /></label>
        <label className="text-sm">Verified payer reference<input required className={inputClass} value={form.payerRef} onChange={update("payerRef")} /></label>
        {(form.funding === "plan_managed" || form.funding === "self_managed") && <label className="text-sm">Invoice due date<input required type="date" className={inputClass} value={form.invoiceDueDate} onChange={update("invoiceDueDate")} /></label>}
        {form.funding === "plan_managed" && <><label className="text-sm">Plan manager name<input required className={inputClass} value={form.payerName} onChange={update("payerName")} /></label><label className="text-sm">Plan manager invoice email<input required type="email" className={inputClass} value={form.payerEmail} onChange={update("payerEmail")} /></label></>}
        <label className="text-sm">GST code<select className={inputClass} value={form.taxCode} onChange={update("taxCode")}><option value="P1">P1 · tax claimable</option><option value="P2">P2 · GST free</option><option value="P5">P5 · out of scope</option></select></label>
        <label className="text-sm">GST amount (cents)<input required type="number" min="0" className={inputClass} value={form.taxCents} onChange={update("taxCents")} /></label>
        <label className="text-sm sm:col-span-2 lg:col-span-3">Finance-reviewed tax basis<input required minLength={10} className={inputClass} value={form.taxBasis} onChange={update("taxBasis")} /></label>
      </div>
      <label className="mt-4 flex items-start gap-2 text-sm"><input required type="checkbox" checked={form.agreementReviewed} onChange={update("agreementReviewed")} /><span>I checked the signed agreement, payer and tax treatment for this service.</span></label>
      <button className={`${buttonClass} mt-4`} disabled={busy || !user}>Save draft</button>
    </form>

    <form onSubmit={saveSettings} className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-5">
      <h2 className="font-display text-lg font-semibold">Provider details for NDIA export</h2>
      <p className="mb-4 mt-1 text-sm text-on-surface-variant">Stored by this business. The participant NDIS number is encrypted with NDIS_CLAIMS_PII_KEY and never included in list responses.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm">NDIA provider registration number<input required inputMode="numeric" className={inputClass} value={settings.registrationNumber} onChange={(event) => setSettings((current) => ({ ...current, registrationNumber: event.target.value }))} /></label>
        <label className="text-sm">Provider ABN<input required inputMode="numeric" className={inputClass} value={settings.providerAbn} onChange={(event) => setSettings((current) => ({ ...current, providerAbn: event.target.value }))} /></label>
      </div>
      {piiKeyReady === false && <p className="mt-3 text-sm text-amber-800">NDIS_CLAIMS_PII_KEY is not configured on the server. Save and export are disabled until a 32-byte base64 key is set.</p>}
      <button className={`${buttonClass} mt-4`} disabled={busy || !user || piiKeyReady !== true}>Save provider details</button>
    </form>

    <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-5">
      <h2 className="font-display text-lg font-semibold">Export and reconcile</h2>
      <p className="mt-1 text-sm text-on-surface-variant">NDIA-managed claims only. Export up to 50 approved lines, upload the CSV in myplace, then import its payment request results and the Payment Summary download.</p>
      <button type="button" className={`${buttonClass} mt-3`} disabled={busy || piiKeyReady !== true || !selectedIds.length || !settings.registrationNumber || !settings.providerAbn} onClick={() => void downloadExport(selectedIds)}>Download selected NDIA CSV ({selectedIds.length})</button>
      {exportBatchId && <div className="mt-3 space-y-2"><p className="text-sm text-on-surface-variant">File reference for myplace: <strong>{exportFileReference}</strong></p><div className="flex flex-wrap gap-2">
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void act({ action: "submission-confirmed", batchId: exportBatchId }, "Portal submission recorded. Import the results file to update each claim.")}>Confirm uploaded to myplace</button>
        <button type="button" className="rounded-lg border border-outline-variant px-4 py-2 text-sm font-semibold" disabled={busy} onClick={() => void act({ action: "submission-unknown", batchId: exportBatchId }, "Submission marked unknown. Check myplace before retrying.")}>Upload response was unclear</button>
        <button type="button" className="rounded-lg border border-outline-variant px-4 py-2 text-sm font-semibold" disabled={busy} onClick={() => void downloadExport(undefined, exportBatchId)}>Download prepared file again</button>
      </div></div>}
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="text-sm">Import myplace uploaded-file results CSV<input type="file" accept=".csv,text/csv" className={`${inputClass} mt-1`} disabled={busy} onChange={(event) => void importFile("import-portal-results", event.target.files?.[0])} /></label>
        <label className="text-sm">Import myplace Payment Summary CSV<input type="file" accept=".csv,text/csv" className={`${inputClass} mt-1`} disabled={busy} onChange={(event) => void importFile("import-payment-summary", event.target.files?.[0])} /></label>
      </div>
      <form onSubmit={(event) => { event.preventDefault(); if (!/^\d+(?:\.\d{1,2})?$/.test(receiptAmount)) { setError("Enter a receipt amount with up to two decimals."); return; } void act({ action: "record-receipt", id: receiptClaimId, receipt: { amountCents: Math.round(Number(receiptAmount) * 100), paidOn: receiptDate, reference: receiptReference } }, "Payer receipt recorded. Check the updated claim balance."); }} className="mt-4 grid gap-3 border-t border-outline-variant pt-4 sm:grid-cols-4">
        <label className="text-sm sm:col-span-4">Record a plan manager or participant payment. Confirm the amount and reference against the bank or payer statement.<select required className={inputClass} value={receiptClaimId} onChange={(event) => setReceiptClaimId(event.target.value)}><option value="">Select an issued invoice</option>{claims.filter((claim) => claim.invoiceId && ["plan_manager_invoice", "participant_invoice"].includes(claim.route) && ["APPROVED", "PART_PAID", "PAID"].includes(claim.status)).map((claim) => <option key={claim.id} value={claim.id}>{claim.claimRef} · {claim.route.replaceAll("_", " ")}</option>)}</select></label>
        <label className="text-sm">Amount ($)<input required inputMode="decimal" className={inputClass} value={receiptAmount} onChange={(event) => setReceiptAmount(event.target.value)} /></label>
        <label className="text-sm">Paid on<input required type="date" className={inputClass} value={receiptDate} onChange={(event) => setReceiptDate(event.target.value)} /></label>
        <label className="text-sm sm:col-span-2">Bank or payer reference<input required className={inputClass} value={receiptReference} onChange={(event) => setReceiptReference(event.target.value)} /></label>
        <button className={`${buttonClass} sm:col-span-4`} disabled={busy || !receiptClaimId}>Record verified receipt</button>
      </form>
    </section>

    <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-5">
      <h2 className="font-display text-lg font-semibold">Claims</h2>
      <div className="mt-4 space-y-3">{claims.length ? claims.map((claim) => <article key={claim.id} className="rounded-xl border border-outline-variant p-4">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><strong>{claim.claimRef}</strong><p className="text-sm text-on-surface-variant">Visit {claim.jobId} · {claim.serviceDate} · {claim.itemCode}</p><p className="text-sm">{claim.route.replaceAll("_", " ")} · {dollars(claim.amountCents)}</p></div><span className="rounded-full bg-surface-container px-3 py-1 text-xs font-bold">{claim.status}</span></div>
        {claim.hold && <p className="mt-2 text-sm text-amber-800">{claim.hold.code}: {claim.hold.message}</p>}
        {claim.deadline && <p className={`mt-2 text-xs ${claim.deadline.daysRemaining <= 15 ? "text-rose-700" : "text-on-surface-variant"}`}>{claim.deadline.overdue ? "Past 90 days: finance must review the exception." : `${claim.deadline.daysRemaining} days remain before the 90-day claim window.${claim.deadline.alertAt ? ` Finance alert: ${claim.deadline.alertAt} days since delivery.` : ""}`}</p>}
        {claim.status === "APPROVED" && claim.route === "ndia_portal" && <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={selectedIds.includes(claim.id)} onChange={(event) => setSelectedIds((rows) => event.target.checked ? [...rows, claim.id].slice(-50) : rows.filter((id) => id !== claim.id))} />Select for NDIA export</label>}
        {claim.paidAmountCents ? <p className="mt-2 text-sm">Receipts matched: {dollars(claim.paidAmountCents)}</p> : null}
        <div className="mt-3 flex flex-wrap gap-2">{["DRAFT", "VALIDATED", "REJECTED"].includes(claim.status) && <button type="button" disabled={busy} className={buttonClass} onClick={() => void act({ action: "validate", id: claim.id }, "Claim checked against current records.")}>Validate</button>}{claim.status === "VALIDATED" && <button type="button" disabled={busy} className={buttonClass} onClick={() => void act({ action: "approve", id: claim.id, revision: claim.revision }, "Claim approved for the reviewed payer route.")}>Approve</button>}{claim.status === "APPROVED" && ["plan_manager_invoice", "participant_invoice"].includes(claim.route) && !claim.invoiceId && <button type="button" disabled={busy} className={buttonClass} onClick={() => void act({ action: "issue-invoice", id: claim.id }, "Payer invoice created and email attempt made.")}>Create and email invoice</button>}{claim.invoiceId && ["plan_manager_invoice", "participant_invoice"].includes(claim.route) && <button type="button" disabled={busy} className="rounded-lg border border-outline-variant px-4 py-2 text-sm font-semibold" onClick={() => void downloadInvoice(claim.id)}>Download invoice PDF</button>}</div>
      </article>) : <p className="text-sm text-on-surface-variant">No claim drafts yet.</p>}</div>
      {cursor && <button type="button" disabled={busy} className="mt-4 text-sm font-semibold text-primary" onClick={() => void call(undefined, cursor).then((data) => { setClaims((rows) => [...rows, ...(data.claims ?? [])]); setCursor(data.nextCursor ?? null); }).catch((cause) => setError(cause instanceof Error ? cause.message : "Could not load more claims."))}>Load more</button>}
    </section>
  </div>;
}
