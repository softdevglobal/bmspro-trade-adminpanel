"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import { readJsonResponse } from "@/lib/api/read-json-response";
import { useAuth } from "@/lib/auth/auth-context";
import type { CatalogueRow } from "@/lib/care-funding/catalogue-import";
import { NDIS_CATALOGUE_2026_12_09, knownCatalogueSource } from "@/lib/care-funding/known-sources";
import type { NdisPricingResult, NdisRegistrationOnDate } from "@/lib/care-funding/pricing";
import {
  SAH_EKIT_SOURCE_PAGE,
  SAH_EKIT_V1_4_ARCHIVE_SHA256,
  SAH_EKIT_V1_4_EFFECTIVE_FROM,
  SAH_EKIT_V1_4_ROW_COUNT,
  SAH_EKIT_V1_4_SHEET_COUNTS,
  SAH_EKIT_V1_4_WORKBOOK_SHA256,
  SAH_SERVICE_LIST_PUBLICATION_DATE,
  SAH_SERVICE_LIST_SOURCE,
  SAH_TAXONOMY,
  SAH_TAXONOMY_COUNTS,
} from "@/lib/care-funding/sah-taxonomy";
import { NDIS_GROUPS } from "@/lib/ndis/catalogue";
import {
  CATALOGUE_SCHEME_LABELS,
  CATALOGUE_STATE_LABELS,
  type CatalogueScheme,
  type CatalogueVersion,
  type ScheduleChange,
} from "@/lib/care-funding/catalogue-versions";

const API = "/api/admin/care-catalogue";
const inputClass = "w-full rounded-xl border border-outline-variant bg-surface-container-lowest px-3 py-2.5 text-sm text-on-surface outline-none focus:border-primary focus:ring-2 focus:ring-primary/15 disabled:opacity-60";
const buttonClass = "rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-on-primary disabled:opacity-50";
const quietButtonClass = "rounded-xl border border-outline-variant px-4 py-2 text-sm font-medium text-on-surface disabled:opacity-50";

type Reference = {
  knownChanges: ScheduleChange[];
  claimTemplateCount: number;
  namespaces: Array<{ namespace: string; label: string; exported: boolean }>;
  internalServices: Array<{ code: string; label: string; ndisGroups: string[] }>;
  claimTypes: Array<{ value: string; label: string }>;
  claimTypeChecks: Array<{
    value: string;
    label: string;
    check: string;
    flag: string | null;
    quoteItem: boolean;
    agreementMustAllow: boolean;
    scheduleRule: "none" | "always" | "advance_or_milestone" | "authorised_rule";
    evidence: string[];
  }>;
  claimRuleSets: Array<{ id: string; effectiveFrom: string; effectiveTo: string | null; sourceUrl: string; reviewedOn: string; claimTypes: string[]; authorisedRules: number }>;
  claimExceptionRoute: string;
  fundingArrangements: Array<{ value: string; label: string }>;
  priceRegions: Array<{ value: string; label: string }>;
  awards: Array<{ code: string; label: string }>;
  limits: { fileBytes: number; rows: number };
};

type ApiResult = { ok: boolean; error?: string; code?: string; issues?: string[] };
type Resolution =
  | { ok: true; version: CatalogueVersion; row: CatalogueRow | null }
  | { ok: false; code: string; message: string };

const STATE_STYLES: Record<CatalogueVersion["status"], string> = {
  DRAFT: "border-outline-variant bg-surface-container text-on-surface-variant",
  VALIDATED: "border-sky-200 bg-sky-50 text-sky-800",
  PUBLISHED: "border-emerald-200 bg-emerald-50 text-emerald-800",
  RETIRED: "border-outline-variant bg-surface-container-low text-on-surface-variant",
};

const FLAG_SHORT: Record<keyof CatalogueRow["flags"], string> = {
  nonFaceToFace: "Non-F2F",
  providerTravel: "Travel",
  shortNoticeCancel: "Cancel",
  ndiaRequestedReport: "Report",
  irregularSil: "Irr. SIL",
};

/** Whole cents to dollars for display. A blank source price shows as "no price", never $0.00. */
function dollars(cents: number | null): string {
  return cents === null ? "No price" : `$${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

function when(at: number | null | undefined): string {
  return at ? new Date(at).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" }) : "—";
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}

/** SHA-256 of a file, worked out in the browser (nothing is uploaded). */
async function fileSha256(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** "Current Support Items = 998" per line → record. */
function parseSheetCounts(text: string): Record<string, number> | null | "invalid" {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return null;
  const counts: Record<string, number> = {};
  for (const line of lines) {
    const match = /^(.+?)\s*=\s*(\d+)$/.exec(line);
    if (!match) return "invalid";
    counts[match[1].trim()] = Number(match[2]);
  }
  return counts;
}

export function CareCatalogueBoard() {
  const { user, role } = useAuth();
  const [versions, setVersions] = useState<CatalogueVersion[]>([]);
  const [reference, setReference] = useState<Reference | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [issues, setIssues] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [showImport, setShowImport] = useState(false);
  const [importScheme, setImportScheme] = useState<CatalogueScheme>("ndis");
  const sahVersion = versions.find((version) => version.scheme === "sah" && version.sourceWorkbookSha256);

  const authHeaders = useCallback(async () => {
    if (!user || role !== "super_admin") throw new Error("Sign in as a super admin to manage care catalogues.");
    return { Authorization: `Bearer ${await user.getIdToken()}` };
  }, [user, role]);

  const fetchCatalogue = useCallback(async () => {
    const response = await fetch(API, { headers: await authHeaders(), cache: "no-store" });
    const data = await readJsonResponse<ApiResult & { versions: CatalogueVersion[]; reference: Reference }>(response);
    if (!response.ok || !data.ok) throw new Error(data.error || "Could not load care catalogues.");
    return data;
  }, [authHeaders]);

  const load = useCallback(async () => {
    try {
      const data = await fetchCatalogue();
      setVersions(data.versions);
      setReference(data.reference);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load care catalogues.");
    } finally {
      setLoading(false);
    }
  }, [fetchCatalogue]);

  useEffect(() => {
    let cancelled = false;
    void fetchCatalogue().then((data) => {
      if (cancelled) return;
      setVersions(data.versions);
      setReference(data.reference);
      setLoading(false);
    }).catch((err) => {
      if (cancelled) return;
      setError(err instanceof Error ? err.message : "Could not load care catalogues.");
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [fetchCatalogue]);

  /** Sends one action; shows the server's reason and issue list when refused. */
  async function act(body: Record<string, unknown>, done: string): Promise<boolean> {
    setBusy(true);
    setError("");
    setIssues([]);
    setMessage("");
    try {
      const response = await fetch(API, {
        method: "POST",
        headers: { ...(await authHeaders()), "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await readJsonResponse<ApiResult>(response);
      if (!response.ok || !data.ok) {
        setError(data.error || "The catalogue could not be updated.");
        setIssues(data.issues ?? []);
        return false;
      }
      setMessage(done);
      await load();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "The catalogue could not be updated.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4 text-sm text-on-surface-variant">
        <p>
          Official price lists only. Each file is checked against its SHA-256 and row counts, every original cell is kept,
          and rows never change after import. A service uses the published version for its local date.
          Nothing here charges anyone or sends a claim.
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          {reference?.knownChanges.map((change) => (
            <li key={`${change.scheme}-${change.from}`}>
              <span className="font-medium text-on-surface">{change.label}:</span>{" "}
              services from {change.from} are held until a version starting on or after that date is published. Old rates are not carried over.
            </li>
          ))}
          <li>The eKit import provides reference data. It does not approve a participant or unlock a Support at Home invoice export.</li>
          <li>Claim types: {reference?.claimTemplateCount ? `${reference.claimTemplateCount} official template(s)` : "no official claim template yet, so every export is held"}.</li>
        </ul>
      </div>

      <section aria-labelledby="sah-taxonomy-title" className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="sah-taxonomy-title" className="font-display text-lg font-semibold text-on-surface">Support at Home service list</h2>
            <p className="mt-1 text-sm text-on-surface-variant">
              {SAH_TAXONOMY_COUNTS.categories} contribution categories, {SAH_TAXONOMY_COUNTS.serviceTypes} service types and {SAH_TAXONOMY_COUNTS.services} service labels from the government list dated {SAH_SERVICE_LIST_PUBLICATION_DATE}. eKit v1.4 applies from {SAH_EKIT_V1_4_EFFECTIVE_FROM}.
            </p>
            <a href={SAH_SERVICE_LIST_SOURCE} target="_blank" rel="noreferrer" className="mt-2 inline-block text-sm font-medium text-primary underline">
              Open the official Support at Home service list
            </a>
            <a href={SAH_EKIT_SOURCE_PAGE} target="_blank" rel="noreferrer" className="ml-4 mt-2 inline-block text-sm font-medium text-primary underline">
              Get the Services Australia eKit
            </a>
          </div>
          <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${sahVersion?.status === "PUBLISHED" ? "border-emerald-300 bg-emerald-50 text-emerald-900" : "border-amber-300 bg-amber-50 text-amber-900"}`}>
            {sahVersion ? `eKit ${sahVersion.status.toLowerCase()} · service eligibility still required` : "eKit not imported · SAH references held"}
          </span>
        </div>
        <p className="mt-3 text-sm text-on-surface-variant">
          These are display labels, not approval to bill. The eKit import stores official service, item, wraparound, professional and validation references. A participant&apos;s approved services, care plan, delivery and funding source still need to be checked separately before a claim can be made.
        </p>
        <p className="mt-2 text-sm text-on-surface-variant">
          Personal care is in Clinical supports for services delivered from 1 October 2026. Services delivered through 30 September 2026 remain under Independence.
        </p>
        <details className="mt-3 rounded-lg border border-outline-variant/70 p-3">
          <summary className="cursor-pointer text-sm font-semibold text-on-surface">View the 49 service labels</summary>
          <div className="mt-3 grid gap-4 lg:grid-cols-3">
            {SAH_TAXONOMY.map((category) => (
              <section key={category.id} aria-label={category.label} className="rounded-lg bg-surface-container-low p-3">
                <h3 className="font-semibold text-on-surface">{category.label}</h3>
                <div className="mt-3 space-y-3">
                  {category.serviceTypes.map((type) => (
                    <div key={type.id}>
                      <h4 className="text-sm font-medium text-on-surface">{type.label}</h4>
                      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-on-surface-variant">
                        {type.services.map((service) => <li key={service}>{service}</li>)}
                      </ul>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </details>
      </section>

      {error && (
        <div role="alert" className="rounded-xl border border-error/30 bg-error-container px-4 py-3 text-sm text-on-error-container">
          <p>{error}</p>
          {issues.length > 0 && <ul className="mt-2 list-disc space-y-0.5 pl-5">{issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
        </div>
      )}
      {message && <div role="status" className="rounded-xl border border-primary/20 bg-primary-fixed px-4 py-3 text-sm text-on-primary-fixed-variant">{message}</div>}

      <DateCheck authHeaders={authHeaders} />
      {reference && <PriceCheck authHeaders={authHeaders} reference={reference} />}

      <section aria-label="Catalogue versions" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-lg font-semibold text-on-surface">Versions</h2>
          <div className="flex gap-2">
            <button type="button" className={quietButtonClass} disabled={loading || busy} onClick={() => { setLoading(true); void load(); }}>Refresh</button>
            <button type="button" className={buttonClass} disabled={busy} onClick={() => setShowImport((open) => !open)}>
              {showImport ? "Close import" : "Import official file"}
            </button>
          </div>
        </div>
        {showImport && reference && (
          <ImportForm busy={busy} limits={reference.limits} scheme={importScheme} onSchemeChange={setImportScheme} onImport={async (body) => {
            const ok = await act({ action: "import", ...body }, "Imported as a draft. Check its rows, then validate it.");
            if (ok) setShowImport(false);
          }} />
        )}
        {loading ? (
          <p role="status" className="rounded-xl border border-outline-variant p-6 text-center text-sm text-on-surface-variant">Loading catalogues…</p>
        ) : versions.length === 0 ? (
          <p className="rounded-xl border border-outline-variant p-6 text-center text-sm text-on-surface-variant">
            No catalogue imported yet. Until one is published, every NDIS price lookup is held.
          </p>
        ) : (
          versions.map((version) => (
            <VersionCard key={version.id} version={version} busy={busy} act={act} authHeaders={authHeaders} />
          ))
        )}
      </section>

      {reference && <CodeReference reference={reference} />}
    </div>
  );
}

function DateCheck({ authHeaders }: { authHeaders: () => Promise<Record<string, string>> }) {
  const [scheme, setScheme] = useState<CatalogueScheme>("ndis");
  const [date, setDate] = useState("");
  const [code, setCode] = useState("");
  const [result, setResult] = useState<Resolution | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");

  async function check(event: FormEvent) {
    event.preventDefault();
    setChecking(true);
    setError("");
    setResult(null);
    try {
      const params = new URLSearchParams({ resolve: "1", scheme, date, code: code.trim() });
      const response = await fetch(`${API}?${params}`, { headers: await authHeaders(), cache: "no-store" });
      const data = await readJsonResponse<ApiResult & { result: Resolution }>(response);
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not check the date.");
      setResult(data.result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not check the date.");
    } finally {
      setChecking(false);
    }
  }

  return (
    <form onSubmit={check} className="space-y-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
      <h2 className="font-display text-lg font-semibold text-on-surface">Service date check</h2>
      <p className="text-sm text-on-surface-variant">Which published version, and which row, a service on this local date would use.</p>
      <div className="grid gap-3 md:grid-cols-4">
        <label className="text-sm">Scheme
          <select className={inputClass} value={scheme} onChange={(event) => setScheme(event.target.value as CatalogueScheme)}>
            <option value="ndis">NDIS</option>
            <option value="sah">Support at Home</option>
          </select>
        </label>
        <label className="text-sm">Service date
          <input type="date" required className={inputClass} value={date} onChange={(event) => setDate(event.target.value)} />
        </label>
        <label className="text-sm md:col-span-2">Item number (optional)
          <input className={inputClass} value={code} maxLength={64} placeholder="01_020_0120_1_1" onChange={(event) => setCode(event.target.value)} />
        </label>
      </div>
      <button type="submit" className={buttonClass} disabled={checking || !date}>{checking ? "Checking…" : "Check"}</button>
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
      {result && (result.ok ? (
        <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          <p>Uses <span className="font-semibold">{result.version.label}</span> ({result.version.effectiveFrom} to {result.version.effectiveTo ?? "open"}).</p>
          {result.row && (
            <p className="mt-1">
              {result.row.code} · {result.row.name} · unit {result.row.unit ?? "—"} · {result.row.quote ? "quote item" : "not a quote item"} ·
              National {dollars(result.row.prices.NATIONAL)} · Remote {dollars(result.row.prices.REMOTE)} · Very remote {dollars(result.row.prices.VERY_REMOTE)} ·
              {" "}{result.row.sheet} row {result.row.sourceRow}
            </p>
          )}
        </div>
      ) : (
        <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p className="font-semibold">Held: {result.code}</p>
          <p>{result.message}</p>
        </div>
      ))}
    </form>
  );
}

const REGISTRATION_CHOICES: Array<{ value: NdisRegistrationOnDate["status"]; label: string }> = [
  { value: "registered_for_group", label: "Registered for this group on that date" },
  { value: "not_registered_for_group", label: "Not registered for this group" },
  { value: "unknown", label: "Not known" },
];

/** R01 page 9: try the pricing rules on the published catalogue. Reads only. */
function PriceCheck({ authHeaders, reference }: { authHeaders: () => Promise<Record<string, string>>; reference: Reference }) {
  const [form, setForm] = useState({
    serviceDate: "", itemCode: "", approvedGroup: "", funding: "", region: "", claimType: "STANDARD",
    agreedRate: "", agreementRef: "", quoteRef: "", minutes: "", quantity: "", registration: "unknown",
  });
  const [agreementAllows, setAgreementAllows] = useState(false);
  const claimCheck = reference.claimTypeChecks.find((item) => item.value === form.claimType) ?? null;
  const [result, setResult] = useState<NdisPricingResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm((current) => ({ ...current, [key]: event.target.value }));

  async function check(event: FormEvent) {
    event.preventDefault();
    setChecking(true);
    setError("");
    setResult(null);
    try {
      const minutes = form.minutes.trim();
      const response = await fetch(API, {
        method: "POST",
        headers: { ...(await authHeaders()), "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "price",
          serviceDate: form.serviceDate,
          itemCode: form.itemCode.trim(),
          approvedGroup: form.approvedGroup,
          funding: form.funding || null,
          region: form.region || null,
          claimType: form.claimType,
          agreedRate: form.agreedRate,
          agreementRef: form.agreementRef,
          quoteRef: form.quoteRef.trim() || null,
          minutes: minutes ? Number(minutes) : null,
          quantity: form.quantity.trim() || null,
          registration: form.registration,
          agreementAllowsClaimType: Boolean(claimCheck?.agreementMustAllow) && agreementAllows,
        }),
      });
      const data = await readJsonResponse<ApiResult & { result: NdisPricingResult }>(response);
      if (!response.ok || !data.ok) throw new Error([data.error, ...(data.issues ?? [])].filter(Boolean).join(" ") || "Could not run the price check.");
      setResult(data.result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not run the price check.");
    } finally {
      setChecking(false);
    }
  }

  return (
    <form onSubmit={check} className="space-y-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
      <h2 className="font-display text-lg font-semibold text-on-surface">NDIS price check</h2>
      <p className="text-sm text-on-surface-variant">
        Try the pricing rules on the published catalogue. Nothing is saved, claimed or sent. Anything missing or unclear is held, never guessed.
      </p>
      <div className="grid gap-3 md:grid-cols-4">
        <label className="text-sm">Service date (local)
          <input type="date" required className={inputClass} value={form.serviceDate} onChange={set("serviceDate")} />
        </label>
        <label className="text-sm">Item number
          <input required className={inputClass} value={form.itemCode} maxLength={64} placeholder="01_020_0120_1_1" onChange={set("itemCode")} />
        </label>
        <label className="text-sm">Approved group
          <select required className={inputClass} value={form.approvedGroup} onChange={set("approvedGroup")}>
            <option value="">Choose…</option>
            {NDIS_GROUPS.map((group) => <option key={group.code} value={group.code}>{group.code} · {group.label}</option>)}
          </select>
        </label>
        <label className="text-sm">Claim reason
          <select className={inputClass} value={form.claimType} onChange={set("claimType")}>
            {reference.claimTypes.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        <label className="text-sm">Plan managed by
          <select className={inputClass} value={form.funding} onChange={set("funding")}>
            <option value="">Not set</option>
            {reference.fundingArrangements.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        <label className="text-sm">Price region
          <select className={inputClass} value={form.region} onChange={set("region")}>
            <option value="">Not set</option>
            {reference.priceRegions.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        <label className="text-sm md:col-span-2">Provider registration
          <select className={inputClass} value={form.registration} onChange={set("registration")}>
            {REGISTRATION_CHOICES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        <label className="text-sm">Agreed rate per unit ($)
          <input className={inputClass} value={form.agreedRate} inputMode="decimal" maxLength={20} placeholder="60.00" onChange={set("agreedRate")} />
        </label>
        <label className="text-sm">Service agreement reference
          <input className={inputClass} value={form.agreementRef} maxLength={120} onChange={set("agreementRef")} />
        </label>
        <label className="text-sm">Actual minutes (hourly items)
          <input className={inputClass} value={form.minutes} inputMode="numeric" maxLength={5} placeholder="90" onChange={set("minutes")} />
        </label>
        <label className="text-sm">Quantity (other units)
          <input className={inputClass} value={form.quantity} inputMode="decimal" maxLength={20} onChange={set("quantity")} />
        </label>
        <label className="text-sm md:col-span-2">Approved quote reference (quote items)
          <input className={inputClass} value={form.quoteRef} maxLength={120} onChange={set("quoteRef")} />
        </label>
        {claimCheck?.agreementMustAllow && (
          <label className="flex items-start gap-2 text-sm md:col-span-4">
            <input type="checkbox" className="mt-1" checked={agreementAllows} onChange={(event) => setAgreementAllows(event.target.checked)} />
            <span>The reviewed service agreement allows &quot;{claimCheck.label}&quot;</span>
          </label>
        )}
      </div>
      {claimCheck && claimCheck.value !== "STANDARD" && (
        <p className="text-xs text-on-surface-variant">
          {claimCheck.label}: {claimCheck.check} A claim also needs {claimCheck.evidence.join("; ")}. The price check does not take these records.
        </p>
      )}
      <button type="submit" className={buttonClass} disabled={checking}>{checking ? "Checking…" : "Check price"}</button>
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
      {result && (result.ok ? (
        <div role="status" className="space-y-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          <p className="font-semibold">{dollars(result.amountCents)} · {result.calculation}</p>
          <p>
            Price limit ({reference.priceRegions.find((item) => item.value === result.region)?.label ?? result.region}): {result.capCents === null ? "none in the catalogue" : `${dollars(result.capCents)}/${result.unit}`}
            {" · "}{result.capApplied ? "applied" : "not applied"}
          </p>
          <p>{result.row.code} · {result.row.name} · {result.row.sheet} row {result.row.sourceRow} · {result.version.label}</p>
          {result.evidence === "not_given" && <p className="font-medium">Price only: no records were checked, so this is not a claim.</p>}
          {result.notes.map((note) => <p key={note}>{note}</p>)}
        </div>
      ) : (
        <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p className="font-semibold">Held: {result.code}</p>
          <p>{result.message}</p>
          <p className="mt-1 text-xs">On a claim, this goes to the {reference.claimExceptionRoute.toLowerCase()}.</p>
        </div>
      ))}
    </form>
  );
}

function ImportForm({ busy, limits, scheme, onSchemeChange, onImport }: {
  busy: boolean;
  limits: Reference["limits"];
  scheme: CatalogueScheme;
  onSchemeChange: (scheme: CatalogueScheme) => void;
  onImport: (body: Record<string, unknown>) => Promise<void>;
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Catalogue type to import">
        <button type="button" className={scheme === "ndis" ? buttonClass : quietButtonClass} disabled={busy} onClick={() => onSchemeChange("ndis")}>NDIS support catalogue</button>
        <button type="button" className={scheme === "sah" ? buttonClass : quietButtonClass} disabled={busy} onClick={() => onSchemeChange("sah")}>Support at Home eKit</button>
      </div>
      {scheme === "ndis"
        ? <NdisImportForm busy={busy} limits={limits} onImport={onImport} />
        : <SahEkitImportForm busy={busy} limits={limits} onImport={onImport} />}
    </div>
  );
}

function NdisImportForm({ busy, limits, onImport }: {
  busy: boolean;
  limits: Reference["limits"];
  onImport: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [form, setForm] = useState({
    label: "", sourceUrl: "https://www.ndis.gov.au/providers/pricing-and-payments/pricing/what-support-catalogue",
    effectiveFrom: "", effectiveTo: "", expectedSha256: "", sourceWorkbookSha256: "", expectedRowCount: "", sheetCounts: "", note: "",
  });
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState("");
  const [hashing, setHashing] = useState(false);
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm((current) => ({ ...current, [key]: event.target.value }));
  const known = knownCatalogueSource(form.sourceWorkbookSha256);

  function fillKnownSource() {
    const source = NDIS_CATALOGUE_2026_12_09;
    setForm((current) => ({
      ...current,
      label: current.label || source.label,
      sourceUrl: source.sourceUrl,
      sourceWorkbookSha256: source.workbookSha256,
      expectedRowCount: String(source.expectedRowCount),
      sheetCounts: Object.entries(source.sheetCounts).map(([sheet, rows]) => `${sheet} = ${rows}`).join("\n"),
    }));
  }

  async function hashWorkbook(picked: File | null) {
    if (!picked) return;
    setProblem("");
    setHashing(true);
    try {
      const hash = await fileSha256(picked);
      setForm((current) => ({ ...current, sourceWorkbookSha256: hash }));
    } catch {
      setProblem("The workbook could not be read in this browser. Type its SHA-256 instead.");
    } finally {
      setHashing(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setProblem("");
    if (!file) return setProblem("Choose the official CSV file.");
    if (file.size > limits.fileBytes) return setProblem(`The file is larger than ${limits.fileBytes / 1024 / 1024} MB.`);
    const sheetCounts = parseSheetCounts(form.sheetCounts);
    if (sheetCounts === "invalid") return setProblem("Write sheet counts as one \"Sheet name = number\" per line.");
    await onImport({
      scheme: "ndis",
      label: form.label,
      sourceUrl: form.sourceUrl,
      sourceFileName: file.name,
      fileBase64: await fileToBase64(file),
      expectedSha256: form.expectedSha256,
      sourceWorkbookSha256: form.sourceWorkbookSha256.trim().toLowerCase(),
      effectiveFrom: form.effectiveFrom,
      effectiveTo: form.effectiveTo || null,
      expectedRowCount: Number(form.expectedRowCount),
      expectedSheetCounts: sheetCounts,
      note: form.note,
    });
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
      <h3 className="font-semibold text-on-surface">Import the official NDIS support catalogue CSV</h3>
      <p className="text-sm text-on-surface-variant">
        Use the CSV with every record: Source Sheet and Source Row columns, then the workbook&apos;s own columns as they are (prices in National,
        Remote and Very Remote; flags Y, N or NA). The import is refused if the file&apos;s SHA-256, row count or sheet counts differ.
        Support at Home uses a separate eKit ZIP importer.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={quietButtonClass} onClick={fillKnownSource}>Fill in the 9 Dec 2026 source details</button>
        <span className="text-xs text-on-surface-variant">Workbook SHA-256, 1,017 rows (998 current + 19 legacy). You still choose the dates and the CSV.</span>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="text-sm">Version name
          <input required minLength={3} maxLength={120} className={inputClass} value={form.label} onChange={set("label")} placeholder="NDIS support catalogue v1.2 (9 Dec 2026)" />
        </label>
        <label className="text-sm">Official source link
          <input required type="url" maxLength={500} className={inputClass} value={form.sourceUrl} onChange={set("sourceUrl")} />
        </label>
        <label className="text-sm">Applies from
          <input required type="date" className={inputClass} value={form.effectiveFrom} onChange={set("effectiveFrom")} />
        </label>
        <label className="text-sm">Applies until (leave blank if open)
          <input type="date" className={inputClass} value={form.effectiveTo} onChange={set("effectiveTo")} />
        </label>
        <label className="text-sm">SHA-256 of this CSV (from the source pack)
          <input required pattern="[0-9a-fA-F]{64}" className={`${inputClass} font-mono text-xs`} value={form.expectedSha256} onChange={set("expectedSha256")} />
        </label>
        <div className="space-y-1 text-sm">
          <label className="block">SHA-256 of the original Excel workbook
            <input required pattern="[0-9a-fA-F]{64}" className={`${inputClass} font-mono text-xs`} value={form.sourceWorkbookSha256} onChange={set("sourceWorkbookSha256")} />
          </label>
          <label className="block text-xs text-on-surface-variant">Or pick the workbook to work it out here (it is not uploaded)
            <input type="file" accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="mt-1 block text-xs" disabled={hashing}
              onChange={(event) => void hashWorkbook(event.target.files?.[0] ?? null)} />
          </label>
          {known && (
            <p className="text-xs text-emerald-700">
              This is the {known.label}. The import also checks {known.underscoreRows} item numbers plus {known.literalCodes.join(", ")} and the {known.examples.length} verified example rows.
            </p>
          )}
        </div>
        <label className="text-sm">Expected item rows
          <input required type="number" min={1} max={limits.rows} className={inputClass} value={form.expectedRowCount} onChange={set("expectedRowCount")} placeholder="1017" />
        </label>
        <label className="text-sm">Expected rows per sheet (optional)
          <textarea rows={2} className={inputClass} value={form.sheetCounts} onChange={set("sheetCounts")} placeholder={"Current Support Items = 998\nLegacy Support Items = 19"} />
        </label>
        <label className="text-sm md:col-span-2">CSV file
          <input required type="file" accept=".csv,text/csv" className={inputClass} onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
        </label>
        <label className="text-sm md:col-span-2">Note (optional)
          <input maxLength={1000} className={inputClass} value={form.note} onChange={set("note")} />
        </label>
      </div>
      {problem && <p role="alert" className="text-sm text-error">{problem}</p>}
      <button type="submit" className={buttonClass} disabled={busy}>{busy ? "Importing…" : "Import as draft"}</button>
    </form>
  );
}

function SahEkitImportForm({ busy, limits, onImport }: {
  busy: boolean;
  limits: Reference["limits"];
  onImport: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [label, setLabel] = useState("Support at Home eKit v1.4 (1 Oct 2026)");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileHash, setFileHash] = useState("");
  const [problem, setProblem] = useState("");
  const [hashing, setHashing] = useState(false);

  async function chooseFile(next: File | null) {
    setFile(next);
    setFileHash("");
    setProblem("");
    if (!next) return;
    if (next.size > limits.fileBytes) {
      setProblem(`The ZIP is larger than ${limits.fileBytes / 1024 / 1024} MB.`);
      return;
    }
    setHashing(true);
    try {
      const hash = await fileSha256(next);
      setFileHash(hash);
      if (hash !== SAH_EKIT_V1_4_ARCHIVE_SHA256) {
        setProblem("This file does not match the supplied Services Australia eKit v1.4 archive.");
      }
    } catch {
      setProblem("The ZIP could not be read in this browser.");
    } finally {
      setHashing(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setProblem("");
    if (!file) return setProblem("Choose the official Support at Home eKit ZIP.");
    if (fileHash !== SAH_EKIT_V1_4_ARCHIVE_SHA256) return setProblem("Choose the exact eKit v1.4 ZIP so its checksum can be verified.");
    await onImport({
      scheme: "sah",
      label,
      sourceUrl: SAH_EKIT_SOURCE_PAGE,
      sourceFileName: file.name,
      fileBase64: await fileToBase64(file),
      expectedSha256: fileHash,
      sourceWorkbookSha256: SAH_EKIT_V1_4_WORKBOOK_SHA256,
      effectiveFrom: SAH_EKIT_V1_4_EFFECTIVE_FROM,
      effectiveTo: null,
      expectedRowCount: SAH_EKIT_V1_4_ROW_COUNT,
      expectedSheetCounts: SAH_EKIT_V1_4_SHEET_COUNTS,
      note,
    });
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
      <h3 className="font-semibold text-on-surface">Import the official Support at Home eKit v1.4</h3>
      <p className="text-sm text-on-surface-variant">
        This checks the ZIP and workbook checksums, the version/date in the workbook, all six reference sheets ({SAH_EKIT_V1_4_ROW_COUNT} rows), and that the official invoice template matches its sample upload. It creates a draft only.
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="text-sm">Version name
          <input required minLength={3} maxLength={120} className={inputClass} value={label} onChange={(event) => setLabel(event.target.value)} />
        </label>
        <label className="text-sm">Applies from
          <input readOnly className={`${inputClass} bg-surface-container-low`} value={SAH_EKIT_V1_4_EFFECTIVE_FROM} />
        </label>
        <label className="text-sm md:col-span-2">Official ZIP file
          <input required type="file" accept=".zip,application/zip" className={inputClass} disabled={hashing || busy} onChange={(event) => void chooseFile(event.target.files?.[0] ?? null)} />
        </label>
        <div className="text-xs text-on-surface-variant md:col-span-2">
          <p>Expected ZIP SHA-256: <span className="break-all font-mono">{SAH_EKIT_V1_4_ARCHIVE_SHA256}</span></p>
          {fileHash && <p className={fileHash === SAH_EKIT_V1_4_ARCHIVE_SHA256 ? "mt-1 text-emerald-700" : "mt-1 text-error"}>Selected file SHA-256: <span className="break-all font-mono">{fileHash}</span></p>}
        </div>
        <label className="text-sm md:col-span-2">Review note (optional)
          <input maxLength={1000} className={inputClass} value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
      </div>
      {problem && <p role="alert" className="text-sm text-error">{problem}</p>}
      <button type="submit" className={buttonClass} disabled={busy || hashing || !file || fileHash !== SAH_EKIT_V1_4_ARCHIVE_SHA256}>
        {busy || hashing ? "Checking…" : "Import eKit as draft"}
      </button>
    </form>
  );
}

function VersionCard({ version, busy, act, authHeaders }: {
  version: CatalogueVersion;
  busy: boolean;
  act: (body: Record<string, unknown>, done: string) => Promise<boolean>;
  authHeaders: () => Promise<Record<string, string>>;
}) {
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [financeReviewer, setFinanceReviewer] = useState("");
  const [scheduleReviewed, setScheduleReviewed] = useState(false);
  const [schemaReviewed, setSchemaReviewed] = useState(false);
  const [endDate, setEndDate] = useState("");
  const [reason, setReason] = useState("");
  const [showRows, setShowRows] = useState(false);
  const blocked = version.errorRowCount > 0 || version.quarantinedCount > 0;

  return (
    <article className="space-y-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold text-on-surface">{version.label}</h3>
          <p className="text-xs text-on-surface-variant">
            {CATALOGUE_SCHEME_LABELS[version.scheme]} · applies {version.effectiveFrom} to {version.effectiveTo ?? "open"} · {version.sourceFileName}
          </p>
        </div>
        <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${STATE_STYLES[version.status]}`}>{CATALOGUE_STATE_LABELS[version.status]}</span>
      </div>

      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
        <div><dt className="inline text-on-surface-variant">Rows: </dt><dd className="inline">{version.rowCount} (expected {version.expectedRowCount})</dd></div>
        <div><dt className="inline text-on-surface-variant">Sheets: </dt><dd className="inline">{Object.entries(version.sheetCounts).map(([sheet, rows]) => `${sheet} ${rows}`).join(" · ")}</dd></div>
        <div><dt className="inline text-on-surface-variant">Problems: </dt><dd className={`inline ${blocked ? "font-semibold text-error" : ""}`}>{version.errorRowCount} rows, {version.quarantinedCount} quarantined, {version.warningCount} notes</dd></div>
        {version.scheme === "ndis" && (
          <div className="sm:col-span-2 lg:col-span-3">
            <dt className="inline text-on-surface-variant">Registration groups with no items (no code is made up): </dt>
            <dd className="inline font-mono text-xs">{NDIS_GROUPS.filter((group) => !version.groupCounts[group.code]).map((group) => group.code).join(", ") || "none"}</dd>
          </div>
        )}
        <div><dt className="inline text-on-surface-variant">File SHA-256: </dt><dd className="inline font-mono text-xs">{version.sourceSha256.slice(0, 16)}…</dd></div>
        <div><dt className="inline text-on-surface-variant">Workbook SHA-256: </dt><dd className="inline font-mono text-xs">{version.sourceWorkbookSha256 ? `${version.sourceWorkbookSha256.slice(0, 16)}…` : "not recorded"}</dd></div>
        <div><dt className="inline text-on-surface-variant">Schema: </dt><dd className="inline font-mono text-xs">{version.schemaVersion}</dd></div>
        <div className="sm:col-span-2 lg:col-span-3">
          <dt className="inline text-on-surface-variant">Columns BMS does not use (kept in every row): </dt>
          <dd className="inline">{version.unusedHeaders.join(", ") || "none"}</dd>
        </div>
        <div><dt className="inline text-on-surface-variant">Rows digest: </dt><dd className="inline font-mono text-xs">{version.digest.slice(0, 16)}…</dd></div>
        <div><dt className="inline text-on-surface-variant">Imported: </dt><dd className="inline">{when(version.importedAt)}{version.importedByEmail ? ` by ${version.importedByEmail}` : ""}</dd></div>
        {version.validation && <div><dt className="inline text-on-surface-variant">Validated: </dt><dd className="inline">{when(version.validation.at)}{version.validation.email ? ` by ${version.validation.email}` : ""}</dd></div>}
        {version.approval && <div className="sm:col-span-2"><dt className="inline text-on-surface-variant">Approved: </dt><dd className="inline">{when(version.approval.at)}{version.approval.email ? ` by ${version.approval.email}` : ""}{version.approval.financeReviewer ? `, finance reviewer ${version.approval.financeReviewer}` : ""}: “{version.approval.note}”</dd></div>}
        {version.retired && <div className="sm:col-span-2"><dt className="inline text-on-surface-variant">Retired: </dt><dd className="inline">{when(version.retired.at)}: “{version.retired.reason}”</dd></div>}
      </dl>

      {version.sourceCheck && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          <p className="font-medium">Checked against the {version.sourceCheck.label}</p>
          <ul className="mt-1 list-disc pl-5">
            {version.sourceCheck.checks.map((line) => <li key={line}>{line}</li>)}
          </ul>
        </div>
      )}

      {version.status === "DRAFT" && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={buttonClass} disabled={busy || blocked}
            onClick={() => void act({ action: "validate", versionId: version.id }, `${version.label} validated. A finance reviewer can now publish it.`)}>
            Validate (reads every row back)
          </button>
          {blocked && <span className="text-sm text-error">Rows with problems block validation. Fix the source and import it again.</span>}
        </div>
      )}

      {version.status === "VALIDATED" && (
        <div className="space-y-2 rounded-lg border border-outline-variant p-3">
          <p className="text-sm font-medium text-on-surface">Finance approval</p>
          <label className="block text-sm">Finance reviewer
            <input className={inputClass} value={financeReviewer} maxLength={120} onChange={(event) => setFinanceReviewer(event.target.value)} placeholder="Name and role" />
          </label>
          <textarea rows={2} className={inputClass} value={note} maxLength={1000} onChange={(event) => setNote(event.target.value)}
            placeholder="What was checked (at least 10 characters)" />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={scheduleReviewed} onChange={(event) => setScheduleReviewed(event.target.checked)} className="mt-0.5 accent-primary" />
            <span>Schedule reviewed: the dates ({version.effectiveFrom} to {version.effectiveTo ?? "open"}), prices and units are the official schedule for those dates.</span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={schemaReviewed} onChange={(event) => setSchemaReviewed(event.target.checked)} className="mt-0.5 accent-primary" />
            <span>Schema compatible: the columns, units and flags read as BMS expects ({version.schemaVersion}), including the columns BMS does not use listed above.</span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} className="mt-0.5 accent-primary" />
            <span>Finance reviewed these exact rows (digest <span className="font-mono text-xs">{version.digest.slice(0, 16)}…</span>).</span>
          </label>
          <button type="button" className={buttonClass}
            disabled={busy || !confirmed || !scheduleReviewed || !schemaReviewed || financeReviewer.trim().length < 3 || note.trim().length < 10}
            onClick={() => void act({ action: "publish", versionId: version.id, digest: version.digest, note, financeReviewer, scheduleReviewed, schemaReviewed }, `${version.label} published.`)}>
            Publish
          </button>
        </div>
      )}

      {version.status === "PUBLISHED" && (
        <div className="space-y-2 rounded-lg border border-outline-variant p-3">
          <label className="block text-sm">Reason
            <input className={inputClass} value={reason} maxLength={1000} onChange={(event) => setReason(event.target.value)} placeholder="For example: 1 January 2027 schedule published" />
          </label>
          <div className="flex flex-wrap items-end gap-2">
            {version.effectiveTo === null && (
              <>
                <label className="text-sm">Last service date
                  <input type="date" className={inputClass} value={endDate} onChange={(event) => setEndDate(event.target.value)} />
                </label>
                <button type="button" className={quietButtonClass} disabled={busy || !endDate || reason.trim().length < 5}
                  onClick={() => void act({ action: "close", versionId: version.id, effectiveTo: endDate, reason }, `${version.label} now ends ${endDate}.`)}>
                  Set end date (once)
                </button>
              </>
            )}
            <button type="button" className={quietButtonClass} disabled={busy || reason.trim().length < 5}
              onClick={() => void act({ action: "retire", versionId: version.id, reason }, `${version.label} retired.`)}>
              Retire
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="button" className={quietButtonClass} onClick={() => setShowRows((open) => !open)}>{showRows ? "Hide rows" : "View rows"}</button>
        {(version.status === "DRAFT" || version.status === "VALIDATED") && (
          <button type="button" className={quietButtonClass} disabled={busy}
            onClick={() => { if (window.confirm(`Discard ${version.label}? Its rows are deleted.`)) void act({ action: "discard", versionId: version.id }, `${version.label} discarded.`); }}>
            Discard
          </button>
        )}
      </div>

      {showRows && <RowsTable versionId={version.id} scheme={version.scheme} headers={version.headers} headersBySheet={version.sheetHeaders} authHeaders={authHeaders} />}

      {version.history.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-on-surface-variant">History</summary>
          <ul className="mt-2 space-y-1">
            {[...version.history].reverse().map((entry) => (
              <li key={`${entry.at}-${entry.action}`}>{when(entry.at)} · {entry.action}{entry.email ? ` · ${entry.email}` : ""}{entry.note ? ` · ${entry.note}` : ""}</li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}

function RowsTable({ versionId, scheme, headers, headersBySheet, authHeaders }: {
  versionId: string;
  scheme: CatalogueScheme;
  headers: string[];
  headersBySheet?: Record<string, string[]>;
  authHeaders: () => Promise<Record<string, string>>;
}) {
  const [rows, setRows] = useState<CatalogueRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const isSah = scheme === "sah";

  const fetchRows = useCallback(async (next: string | null, search: string) => {
    const params = new URLSearchParams({ versionId, limit: "50" });
    if (next) params.set("cursor", next);
    if (search.trim()) params.set("q", search.trim());
    const response = await fetch(`${API}?${params}`, { headers: await authHeaders(), cache: "no-store" });
    const data = await readJsonResponse<ApiResult & { rows: CatalogueRow[]; nextCursor: string | null }>(response);
    if (!response.ok || !data.ok) throw new Error(data.error || "Could not load rows.");
    return data;
  }, [versionId, authHeaders]);

  async function fetchPage(next: string | null, search: string) {
    setLoading(true);
    setError("");
    try {
      const data = await fetchRows(next, search);
      setRows((current) => (next ? [...current, ...data.rows] : data.rows));
      setCursor(data.nextCursor);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load rows.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    void fetchRows(null, "").then((data) => {
      if (cancelled) return;
      setRows(data.rows);
      setCursor(data.nextCursor);
    }).catch((err) => {
      if (!cancelled) setError(err instanceof Error ? err.message : "Could not load rows.");
    });
    return () => { cancelled = true; };
  }, [fetchRows]);

  return (
    <div className="space-y-2">
      <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void fetchPage(null, query); }}>
        <label className="flex-1"><span className="sr-only">Item number starts with</span>
          <input className={inputClass} value={query} maxLength={64} placeholder={isSah ? "Reference code starts with, e.g. SERV-" : "Item number starts with, e.g. 01_020"} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <button type="submit" className={quietButtonClass} disabled={loading}>Search</button>
      </form>
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
      <div className="overflow-x-auto rounded-lg border border-outline-variant">
        <table className="w-full text-left text-xs">
          <thead className="bg-surface-container-low text-on-surface-variant">
            <tr>
              {(isSah ? ["Source", "Reference code", "Description", "Service relationship", "Classification", "Source details"] : ["Source", "Item number", "Name", "Group", "Unit", "Quote", "Dates", "National", "Remote", "Very remote", "Flags (Y)", "Problems"]).map((label) => (
                <th key={label} scope="col" className="px-3 py-2 font-medium">{label}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-outline-variant/60">
            {rows.map((row) => (
              isSah ? (
                <tr key={row.id} className={row.issues.length ? "bg-error-container/40" : ""}>
                  <td className="whitespace-nowrap px-3 py-2">{row.sheet} · {row.sourceRow}</td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono">
                    <button type="button" className="underline decoration-dotted" onClick={() => setOpen((current) => current === row.id ? null : row.id)}>{row.code || "—"}</button>
                  </td>
                  <td className="px-3 py-2">{row.name}</td>
                  <td className="px-3 py-2">{row.groupName ?? row.group ?? "—"}</td>
                  <td className="px-3 py-2">{row.category ?? "—"}</td>
                  <td className="px-3 py-2">
                    {open === row.id ? (
                      <dl className="space-y-0.5">
                        {(headersBySheet?.[row.sheet] ?? headers).map((header, index) => (
                          <div key={`${header}-${index}`}><dt className="inline text-on-surface-variant">{header}: </dt><dd className="inline">{row.cells[index] === "" ? "(blank)" : row.cells[index]}</dd></div>
                        ))}
                      </dl>
                    ) : <button type="button" className="underline" onClick={() => setOpen(row.id)}>View source row</button>}
                  </td>
                </tr>
              ) : (
              <tr key={row.id} className={row.issues.length ? "bg-error-container/40" : ""}>
                <td className="whitespace-nowrap px-3 py-2">{row.sheet} · {row.sourceRow}</td>
                <td className="whitespace-nowrap px-3 py-2 font-mono">
                  <button type="button" className="underline decoration-dotted" onClick={() => setOpen((current) => (current === row.id ? null : row.id))}>{row.code || "—"}</button>
                  {open === row.id && (
                    <dl className="mt-2 space-y-0.5 font-sans">
                      {headers.map((header, index) => (
                        <div key={`${header}-${index}`}><dt className="inline text-on-surface-variant">{header}: </dt><dd className="inline">{row.cells[index] === "" ? "(blank)" : row.cells[index]}</dd></div>
                      ))}
                    </dl>
                  )}
                </td>
                <td className="px-3 py-2">{row.name}</td>
                <td className="px-3 py-2 font-mono">{row.group ?? "—"}</td>
                <td className="px-3 py-2">{row.unit ?? "—"}</td>
                <td className="px-3 py-2">{row.quote === null ? "—" : row.quote ? "Yes" : "No"}</td>
                <td className="whitespace-nowrap px-3 py-2">{row.startDate ?? "?"} to {row.endDate ?? "?"}</td>
                <td className="whitespace-nowrap px-3 py-2">{dollars(row.prices.NATIONAL)}</td>
                <td className="whitespace-nowrap px-3 py-2">{dollars(row.prices.REMOTE)}</td>
                <td className="whitespace-nowrap px-3 py-2">{dollars(row.prices.VERY_REMOTE)}</td>
                <td className="px-3 py-2">{(Object.keys(FLAG_SHORT) as Array<keyof CatalogueRow["flags"]>).filter((flag) => row.flags[flag] === "Y").map((flag) => FLAG_SHORT[flag]).join(", ") || "—"}</td>
                <td className="px-3 py-2">{[...(row.quarantined ? ["Quarantined"] : []), ...row.issues, ...row.warnings].join(" ") || "—"}</td>
              </tr>
              )
            ))}
            {!loading && rows.length === 0 && <tr><td colSpan={isSah ? 6 : 12} className="px-3 py-4 text-center text-on-surface-variant">No rows.</td></tr>}
          </tbody>
        </table>
      </div>
      {cursor && <button type="button" className={quietButtonClass} disabled={loading} onClick={() => void fetchPage(cursor, query)}>{loading ? "Loading…" : "Load more"}</button>}
    </div>
  );
}

function CodeReference({ reference }: { reference: Reference }) {
  return (
    <details className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4 text-sm">
      <summary className="cursor-pointer font-display text-lg font-semibold text-on-surface">Code types</summary>
      <p className="mt-2 text-on-surface-variant">A registration group is not an item code, and neither is a payroll rate. Only official item codes ever leave BMS.</p>
      <ul className="mt-2 list-disc space-y-0.5 pl-5">
        {reference.namespaces.map((item) => (
          <li key={item.namespace}>{item.label}: {item.exported ? "exported only when it is a row in the published version" : "never exported"}</li>
        ))}
      </ul>
      <h3 className="mt-4 font-semibold text-on-surface">Internal service codes (product mapping only)</h3>
      <ul className="mt-1 space-y-0.5">
        {reference.internalServices.map((service) => (
          <li key={service.code}><span className="font-mono text-xs">{service.code}</span> · {service.label} · NDIS groups {service.ndisGroups.join(", ")}</li>
        ))}
      </ul>
      <h3 className="mt-4 font-semibold text-on-surface">Internal claim types (mapped to official codes before export)</h3>
      <p className="mt-1 text-on-surface-variant">
        BMS names, never sent to a payer. {reference.claimTemplateCount === 0 ? "No official claim template is loaded yet, so every claim type is held at export." : `${reference.claimTemplateCount} official claim template(s) loaded.`}
        {" "}A catalogue flag is needed but is never enough on its own. Claim exceptions go to the {reference.claimExceptionRoute.toLowerCase()}.
      </p>
      <p className="mt-1 text-on-surface-variant">
        {reference.claimRuleSets.length === 0
          ? "Reviewed schedule rules: none yet. Until finance adds them from the current official Pricing Arrangements, every claim type that needs them is held."
          : `Reviewed schedule rules: ${reference.claimRuleSets.map((set) => `${set.id} (${set.effectiveFrom} to ${set.effectiveTo ?? "open"}; ${set.claimTypes.join(", ") || "no claim types"})`).join("; ")}.`}
      </p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-xs">
          <thead className="text-on-surface-variant">
            <tr>
              <th className="py-1 pr-3 font-medium">Claim type</th>
              <th className="py-1 pr-3 font-medium">Business check</th>
              <th className="py-1 pr-3 font-medium">Needs</th>
              <th className="py-1 font-medium">Records for a claim</th>
            </tr>
          </thead>
          <tbody>
            {reference.claimTypeChecks.map((item) => (
              <tr key={item.value} className="border-t border-outline-variant align-top">
                <td className="py-1.5 pr-3"><span className="font-mono">{item.value}</span><br />{item.label}</td>
                <td className="py-1.5 pr-3">{item.check}</td>
                <td className="py-1.5 pr-3">
                  {[
                    item.flag && `Flag "${item.flag}" = Y`,
                    item.quoteItem && "Quote item",
                    item.agreementMustAllow && "Agreement allows it",
                    item.scheduleRule === "always" && "Schedule rule",
                    item.scheduleRule === "advance_or_milestone" && "Schedule rule for an advance or milestone",
                    item.scheduleRule === "authorised_rule" && "Authorised rule",
                  ].filter(Boolean).join(" · ") || "Catalogue row and agreement"}
                </td>
                <td className="py-1.5">{item.evidence.join("; ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3 className="mt-4 font-semibold text-on-surface">Awards (payroll only)</h3>
      <ul className="mt-1 space-y-0.5">
        {reference.awards.map((award) => <li key={award.code}><span className="font-mono text-xs">{award.code}</span> · {award.label}</li>)}
      </ul>
    </details>
  );
}
