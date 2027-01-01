"use client";

import { NdisGroupPicker } from "@/components/ndis/group-picker";
import { NdisServiceSummary } from "@/components/ndis/ndis-service-summary";
import { useAuth } from "@/lib/auth/auth-context";
import { getNdisGroup } from "@/lib/ndis/catalogue";
import type { NdisProgress, NdisStatusRow } from "@/lib/ndis/status";
import {
  NDIS_LINK_STATUS_LABELS,
  type NdisEntitlement,
  type NdisServicesInput,
  type NdisSetupRecord,
  type NdisSetupStep,
} from "@/lib/ndis/types";
import type { NdisItemCoverage } from "@/lib/care-funding/catalogue-versions";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type View = {
  enabled: boolean;
  businessId: string;
  businessName: string | null;
  businessType: string | null;
  canEdit: boolean;
  emailVerified: boolean;
  setup: NdisSetupRecord;
  rows: NdisStatusRow[];
  progress: NdisProgress;
  resumeStep: NdisSetupStep;
  entitlement: NdisEntitlement;
  itemCoverage?: NdisItemCoverage | null;
};

const STEPS: { key: NdisSetupStep; label: string; icon: string }[] = [
  { key: "path", label: "Workspace use", icon: "hub" },
  { key: "services", label: "Services", icon: "checklist" },
  { key: "review", label: "Review", icon: "fact_check" },
  { key: "connect", label: "Connect CarePlus", icon: "link" },
  { key: "status", label: "What turns on", icon: "toggle_on" },
];

const TONE: Record<NdisStatusRow["tone"], string> = {
  success: "bg-emerald-50 text-emerald-800 border-emerald-200",
  warning: "bg-amber-50 text-amber-900 border-amber-200",
  info: "bg-primary-fixed/50 text-on-primary-fixed-variant border-primary/20",
  neutral: "bg-surface-container text-on-surface-variant border-outline-variant",
  danger: "bg-error-container text-on-error-container border-error/30",
};

const BUTTON_PRIMARY =
  "inline-flex items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2.5 font-body text-[13px] font-semibold text-on-primary transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60";
const BUTTON_SECONDARY =
  "inline-flex items-center justify-center gap-2 rounded-lg border border-outline-variant bg-surface-container-lowest px-4 py-2.5 font-body text-[13px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low disabled:cursor-not-allowed disabled:opacity-60";

function draftFrom(setup: NdisSetupRecord): NdisServicesInput {
  return {
    registrationStatus: setup.registrationStatus,
    selections: setup.selections
      .filter((row) => !row.withdrawnAt)
      .map((row) => ({
        code: row.code,
        holding: row.holding,
        servicesConfirmed: row.servicesConfirmed,
        servicesNote: row.servicesNote,
      })),
    helpRequested: setup.helpRequested,
    helpNote: setup.helpNote,
  };
}

function formatDate(ms: number | null): string {
  if (!ms) return "";
  return new Date(ms).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" });
}

function StatusPill({ row }: { row: Pick<NdisStatusRow, "tone" | "stateLabel"> }) {
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 font-body text-[11px] font-bold uppercase tracking-wide ${TONE[row.tone]}`}>
      {row.stateLabel}
    </span>
  );
}

export function NdisSetupBoard() {
  const { user } = useAuth();
  const [view, setView] = useState<View | null>(null);
  const [step, setStep] = useState<NdisSetupStep>("path");
  const [draft, setDraft] = useState<NdisServicesInput | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pairing, setPairing] = useState<{ code: string; expiresAt: number } | null>(null);
  const [confirmWorkspace, setConfirmWorkspace] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const autoChecked = useRef(false);

  const call = useCallback(
    async (path: string, body?: Record<string, unknown>) => {
      if (!user) throw new Error("Please sign in again.");
      const response = await fetch(path, {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${await user.getIdToken()}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
      });
      const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok || data.ok === false) {
        throw new Error(typeof data.error === "string" ? data.error : "Something went wrong. Try again.");
      }
      return data;
    },
    [user],
  );

  const apply = useCallback((data: Record<string, unknown>, options: { keepStep?: boolean } = {}) => {
    const next = data as unknown as View;
    setView(next);
    setDraft(draftFrom(next.setup));
    setDirty(false);
    if (!options.keepStep) setStep(next.resumeStep);
  }, []);

  const run = useCallback(
    async (task: () => Promise<void>) => {
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        await task();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Something went wrong. Try again.");
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    call("/api/ndis/setup")
      .then((data) => {
        if (!cancelled) apply(data);
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "Could not load NDIS setup.");
      });
    return () => {
      cancelled = true;
    };
  }, [user, call, apply]);

  // Unsaved service choices: ask before the tab closes or reloads.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // Refresh selections from CarePlus for connected workspaces as well as pending links.
  useEffect(() => {
    if (!view || autoChecked.current || !view.canEdit || !view.enabled) return;
    if (!["pending_careplus", "linked", "active"].includes(view.setup.link.status)) return;
    autoChecked.current = true;
    void call("/api/ndis/careplus", { action: "refresh" })
      .then((data) => apply(data, { keepStep: true }))
      .catch(() => undefined);
  }, [view, call, apply]);

  const linkedStatus = view?.setup.link.status;
  useEffect(() => {
    if (!view?.canEdit || !view.enabled || !["linked", "active"].includes(linkedStatus || "")) return;
    let pending = false;
    const sync = async () => {
      if (pending || dirty || document.visibilityState !== "visible") return;
      pending = true;
      try { apply(await call("/api/ndis/careplus", { action: "refresh" }), { keepStep: true }); }
      catch (cause) { setError(cause instanceof Error ? cause.message : "Could not sync services from CarePlus."); }
      finally { pending = false; }
    };
    const timer = window.setInterval(() => void sync(), 60000);
    const focus = () => void sync();
    window.addEventListener("focus", focus);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", focus); };
  }, [view?.canEdit, view?.enabled, linkedStatus, dirty, call, apply]);

  const linkRow = view?.rows.find((row) => row.key === "link");
  const groupRows = useMemo(() => view?.rows.filter((row) => row.key.startsWith("group:")) ?? [], [view]);
  const withdrawn = view?.setup.selections.filter((row) => row.withdrawnAt) ?? [];

  if (!view || !draft) {
    return (
      <div className="flex min-h-[240px] flex-col items-center justify-center gap-3">
        {error ? (
          <p className="rounded-xl border border-error/30 bg-error-container px-4 py-3 font-body text-[13px] text-on-error-container">{error}</p>
        ) : (
          <span className="material-symbols-outlined animate-spin text-[28px] text-primary">progress_activity</span>
        )}
      </div>
    );
  }

  if (!view.enabled) {
    return (
      <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-6">
        <h1 className="font-display text-headline-sm font-semibold text-on-surface">NDIS with CarePlus</h1>
        <p className="mt-2 font-body text-body-md text-on-surface-variant">
          NDIS setup is not available on this workspace yet. Your normal Trade work is unaffected.
        </p>
      </section>
    );
  }

  const setup = view.setup;
  const link = setup.link;
  const optedIn = Boolean(setup.ownerOptIn) && setup.operatingPath === "ndis";
  const canGo = (key: NdisSetupStep) => key === "path" || optedIn;
  const linkLocked = ["pending_careplus", "linked", "active", "paused", "needs_attention"].includes(link.status);

  async function saveServices(nextStep: NdisSetupStep, message: string) {
    await run(async () => {
      apply(
        await call("/api/ndis/setup", { action: "save_services", services: draft, step: nextStep, revision: setup.revision }),
        { keepStep: true },
      );
      setStep(nextStep);
      setNotice(message);
    });
  }

  async function openCareplus() {
    await run(async () => {
      const data = await call("/api/ndis/careplus", { action: "open_careplus" });
      if (typeof data.url === "string") window.open(data.url, "_blank", "noopener,noreferrer");
    });
  }

  return (
    <div className="flex flex-col gap-5">
      <section className="relative overflow-hidden rounded-2xl border border-outline-variant bg-surface-container-lowest p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-body text-[11px] font-bold uppercase tracking-[0.12em] text-primary">NDIS with CarePlus</p>
            <h1 className="mt-1 font-display text-headline-sm font-semibold text-on-surface">
              {view.businessName || "Your business"}
            </h1>
            <p className="mt-1 max-w-2xl font-body text-[13px] text-on-surface-variant">
              Keep your normal Trade work in this workspace. Connect CarePlus to turn on NDIS visit evidence for
              the services you choose. Business type: <strong>{view.businessType || "not set"}</strong> (unchanged).
            </p>
          </div>
          {linkRow ? <StatusPill row={{ tone: linkRow.tone, stateLabel: NDIS_LINK_STATUS_LABELS[link.status] }} /> : null}
        </div>
        <div className="mt-4">
          <div className="mb-1.5 flex justify-between font-body text-[12px] font-semibold text-on-surface-variant">
            <span>Setup progress</span>
            <span className="text-primary">{view.progress.percent}%</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-surface-variant">
            <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${view.progress.percent}%` }} />
          </div>
        </div>
        {!view.canEdit ? (
          <p className="mt-4 rounded-lg border border-outline-variant bg-surface-container-low px-3 py-2 font-body text-[13px] text-on-surface-variant">
            Only the business owner can change the workspace path or connect CarePlus. You can see the current status below.
          </p>
        ) : null}
      </section>

      {(optedIn || !view.canEdit) && groupRows.length > 0 ? (
        <div className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-5 sm:p-6">
          <NdisServiceSummary rows={view.rows} />
        </div>
      ) : null}

      {view.canEdit ? (
        <nav aria-label="NDIS setup steps" className="flex flex-wrap gap-2">
          {STEPS.map((item, index) => {
            const active = step === item.key;
            const allowed = canGo(item.key);
            return (
              <button
                key={item.key}
                type="button"
                disabled={!allowed || busy}
                aria-current={active ? "step" : undefined}
                onClick={() => {
                  if (dirty && step === "services" && !window.confirm("Leave without saving your service changes?")) return;
                  if (dirty) setDraft(draftFrom(setup));
                  setDirty(false);
                  setStep(item.key);
                }}
                className={`flex items-center gap-2 rounded-lg px-3 py-2 font-body text-[13px] font-semibold transition-colors ${
                  active
                    ? "bg-primary text-on-primary"
                    : "bg-surface-container text-on-surface-variant hover:bg-surface-container-high disabled:opacity-50"
                }`}
              >
                <span className="material-symbols-outlined text-[18px]">{item.icon}</span>
                <span>{index + 1}. {item.label}</span>
              </button>
            );
          })}
        </nav>
      ) : null}

      {error ? (
        <p role="alert" className="rounded-xl border border-error/30 bg-error-container px-4 py-3 font-body text-[13px] text-on-error-container">{error}</p>
      ) : null}
      {notice ? (
        <p role="status" className="rounded-xl border border-primary/25 bg-primary-fixed/40 px-4 py-3 font-body text-[13px] text-on-primary-fixed-variant">{notice}</p>
      ) : null}

      {view.canEdit && step === "path" ? (
        <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-5 sm:p-6">
          <h2 className="font-display text-[18px] font-semibold text-on-surface">How will you use BMS Pro Trade?</h2>
          {setup.pathRequest && !setup.ownerOptIn ? (
            <p className="mt-2 rounded-lg border border-primary/25 bg-primary-fixed/35 px-3 py-2 font-body text-[13px] text-on-primary-fixed-variant">
              {setup.pathRequest.source === "admin_provisioning"
                ? "BMS Pro support recorded that you asked for NDIS setup."
                : setup.pathRequest.source === "self_signup"
                  ? "You chose NDIS with CarePlus when you signed up."
                  : "NDIS setup was started for this business."}{" "}
              Nothing is turned on until you confirm it here.
            </p>
          ) : null}
          {!view.emailVerified ? (
            <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 font-body text-[13px] text-amber-900">
              Verify your email address first. An unverified account stays unlinked.
            </p>
          ) : null}
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div className={`rounded-2xl border-2 p-4 ${!optedIn ? "border-primary bg-primary-fixed/30" : "border-outline-variant"}`}>
              <p className="font-display text-[16px] font-semibold text-on-surface">Standard Trade</p>
              <p className="mt-1 font-body text-[13px] text-on-surface-variant">Requests, quotes, jobs, invoices and bookings as today.</p>
              {optedIn ? (
                <button
                  type="button"
                  className={`${BUTTON_SECONDARY} mt-3`}
                  disabled={busy || linkLocked}
                  title={linkLocked ? "Disconnect CarePlus first" : undefined}
                  onClick={() => {
                    if (!window.confirm("Return to Standard Trade? Your NDIS selections are kept but hidden until you confirm NDIS again.")) return;
                    void run(async () => {
                      apply(await call("/api/ndis/setup", { action: "set_path", path: "standard" }));
                      setNotice("Back on Standard Trade. Your NDIS draft is kept.");
                    });
                  }}
                >
                  Switch back to Standard Trade
                </button>
              ) : null}
              {optedIn && linkLocked ? (
                <p className="mt-2 font-body text-[12px] text-on-surface-variant">Disconnect CarePlus (or cancel the waiting code) before switching back.</p>
              ) : null}
            </div>
            <div className={`rounded-2xl border-2 p-4 ${optedIn ? "border-primary bg-primary-fixed/30" : "border-outline-variant"}`}>
              <p className="font-display text-[16px] font-semibold text-on-surface">Set up NDIS with CarePlus</p>
              <p className="mt-1 font-body text-[13px] text-on-surface-variant">
                Adds NDIS setup for the services you choose. It does not change quotes, invoices, normal jobs or pricing, and nothing is charged.
              </p>
              {optedIn ? (
                <p className="mt-3 font-body text-[12px] font-semibold text-primary">
                  Confirmed by you{setup.ownerOptIn?.at ? ` on ${formatDate(setup.ownerOptIn.at)}` : ""}.
                </p>
              ) : (
                <button
                  type="button"
                  className={`${BUTTON_PRIMARY} mt-3`}
                  disabled={busy || !view.emailVerified}
                  onClick={() =>
                    void run(async () => {
                      apply(await call("/api/ndis/setup", { action: "set_path", path: "ndis" }), { keepStep: true });
                      setStep("services");
                      setNotice("NDIS setup confirmed. Next, confirm the services you deliver.");
                    })
                  }
                >
                  Confirm NDIS setup
                </button>
              )}
            </div>
          </div>
        </section>
      ) : null}

      {view.canEdit && step === "services" && optedIn ? (
        <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-5 sm:p-6">
          <h2 className="font-display text-[18px] font-semibold text-on-surface">Confirm your NDIS services</h2>
          <p className="mt-1 font-body text-[13px] text-on-surface-variant">
            For each group, say what you actually deliver and confirm it. If you change groups later, the affected scope is
            reconfirmed. Old jobs are never relabelled or sent.
          </p>
          <div className="mt-4">
            <NdisGroupPicker
              mode="setup"
              value={draft}
              disabled={busy}
              coverage={view.itemCoverage ?? null}
              onChange={(next) => {
                setDraft(next);
                setDirty(true);
              }}
            />
          </div>
          {withdrawn.length ? (
            <div className="mt-4 rounded-xl border border-outline-variant bg-surface-container-low px-3 py-2 font-body text-[12px] text-on-surface-variant">
              Withdrawn earlier (kept for the record):{" "}
              {withdrawn.map((row) => `${row.code} ${getNdisGroup(row.code)?.label ?? ""}`).join(", ")}
            </div>
          ) : null}
          <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-outline-variant pt-4">
            {dirty ? (
              <span role="status" className="mr-auto font-body text-[12px] font-semibold text-amber-800">
                Unsaved changes
              </span>
            ) : null}
            <button type="button" className={BUTTON_SECONDARY} disabled={busy} onClick={() => void saveServices("services", "Draft saved. You can come back and finish later.")}>
              Save and finish later
            </button>
            <button type="button" className={BUTTON_PRIMARY} disabled={busy} onClick={() => void saveServices("review", "Services saved. Review what turns on.")}>
              Save and continue
            </button>
          </div>
        </section>
      ) : null}

      {view.canEdit && step === "review" && optedIn ? (
        <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-5 sm:p-6">
          <h2 className="font-display text-[18px] font-semibold text-on-surface">Review what turns on</h2>
          <p className="mt-1 font-body text-[13px] text-on-surface-variant">
            One row per group or feature. Pending rows say why, who can act and what happens next.
          </p>
          <StatusTable rows={view.rows.filter((row) => row.key !== "link")} />
          <div className="mt-5 flex flex-wrap justify-end gap-2 border-t border-outline-variant pt-4">
            <button type="button" className={BUTTON_SECONDARY} disabled={busy} onClick={() => setStep("services")}>Change services</button>
            <button
              type="button"
              className={BUTTON_PRIMARY}
              disabled={busy}
              onClick={() => void run(async () => {
                apply(await call("/api/ndis/setup", { action: "save_step", step: "connect" }), { keepStep: true });
                setStep("connect");
              })}
            >
              Continue to Connect CarePlus
            </button>
          </div>
        </section>
      ) : null}

      {view.canEdit && step === "connect" && optedIn ? (
        <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-5 sm:p-6">
          <h2 className="font-display text-[18px] font-semibold text-on-surface">Connect CarePlus</h2>
          <p className="mt-1 font-body text-[13px] text-on-surface-variant">
            Both organisations confirm the link. A matching email, business name or ABN alone never connects accounts.
            You can keep using Trade while this is pending.
          </p>
          {link.reason && !linkLocked ? (
            <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 font-body text-[13px] text-amber-900">{link.reason}</p>
          ) : null}

          {link.status === "legacy" ? (
            <p className="mt-4 rounded-lg border border-outline-variant bg-surface-container-low px-3 py-3 font-body text-[13px] text-on-surface-variant">
              Existing CarePlus account: <strong className="text-on-surface">{link.careplusProviderName || (link.careplusProviderId ? `Provider ID ${link.careplusProviderId}` : "account name unavailable")}</strong>.
              It keeps its current access and record capture while migration is validated. Support reconciles it; nothing is relinked automatically.
            </p>
          ) : link.status === "pending_careplus" ? (
            <div className="mt-4 flex flex-col gap-3 rounded-xl border border-primary/25 bg-primary-fixed/20 p-4">
              <p className="font-body text-[13px] font-semibold text-on-surface">Waiting for CarePlus approval</p>
              {pairing ? (
                <div>
                  <p className="font-body text-[12px] text-on-surface-variant">Your single-use pairing code (shown once):</p>
                  <p className="mt-1 select-all font-mono text-[26px] font-bold tracking-[0.2em] text-primary">{pairing.code}</p>
                </div>
              ) : (
                <p className="font-body text-[13px] text-on-surface-variant">A pairing code is waiting. Lost it? Create a new one; the old code stops working.</p>
              )}
              <p className="font-body text-[13px] text-on-surface-variant">
                Give it to an administrator of the CarePlus workspace. In CarePlus they open <strong>Integrations → BMS Pro Trade</strong>,
                enter the code, check the scope and confirm. It expires at {formatDate(link.pairingExpiresAt)}.
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={BUTTON_PRIMARY} disabled={busy} onClick={() => void run(async () => {
                  apply(await call("/api/ndis/careplus", { action: "refresh" }), { keepStep: true });
                })}>Check status</button>
                <button type="button" className={BUTTON_SECONDARY} disabled={busy} onClick={() => void run(async () => {
                  const data = await call("/api/ndis/careplus", { action: "create_pairing" });
                  setPairing({ code: String(data.code), expiresAt: Number(data.expiresAt) });
                  apply(data, { keepStep: true });
                })}>Create a new code</button>
                <button type="button" className={BUTTON_SECONDARY} disabled={busy} onClick={() => void run(async () => {
                  apply(await call("/api/ndis/careplus", { action: "cancel_pairing" }), { keepStep: true });
                  setPairing(null);
                  setNotice("Pairing code cancelled.");
                })}>Cancel code</button>
              </div>
            </div>
          ) : linkLocked ? (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <p className="font-body text-[13px] text-on-surface">
                Linked to <strong>{link.careplusProviderName || "your CarePlus workspace"}</strong>.
              </p>
              <button type="button" className={BUTTON_PRIMARY} onClick={() => setStep("status")}>See what turns on</button>
            </div>
          ) : (
            <div className="mt-4 grid gap-3 lg:grid-cols-2">
              <div className="flex flex-col gap-3 rounded-2xl border border-outline-variant p-4">
                <p className="font-display text-[16px] font-semibold text-on-surface">Connect an existing CarePlus workspace</p>
                <p className="font-body text-[13px] text-on-surface-variant">
                  We create a 15-minute, single-use code bound to you and this business. An administrator of that CarePlus
                  workspace must confirm the pairing and scope in CarePlus.
                </p>
                <button type="button" className={BUTTON_PRIMARY} disabled={busy} onClick={() => void run(async () => {
                  const data = await call("/api/ndis/careplus", { action: "create_pairing" });
                  setPairing({ code: String(data.code), expiresAt: Number(data.expiresAt) });
                  apply(data, { keepStep: true });
                })}>Create pairing code</button>
              </div>
              <div className="flex flex-col gap-3 rounded-2xl border border-outline-variant p-4">
                <p className="font-display text-[16px] font-semibold text-on-surface">Set up a new CarePlus workspace</p>
                <p className="font-body text-[13px] text-on-surface-variant">
                  CarePlus creates a workspace with you as its administrator, using your verified email. CarePlus reviews it
                  before NDIS tools turn on. If your email already has a CarePlus account, use the first option instead.
                </p>
                <label className="flex items-start gap-2 font-body text-[13px] text-on-surface">
                  <input type="checkbox" className="mt-0.5 h-4 w-4 accent-primary" checked={confirmWorkspace} onChange={(e) => setConfirmWorkspace(e.target.checked)} />
                  I want CarePlus to create a new workspace for this business, administered by me.
                </label>
                <button type="button" className={BUTTON_PRIMARY} disabled={busy || !confirmWorkspace} onClick={() => void run(async () => {
                  apply(await call("/api/ndis/careplus", { action: "create_workspace", confirm: true }), { keepStep: true });
                  setStep("status");
                  setNotice("CarePlus workspace created and linked. CarePlus reviews it before NDIS tools turn on.");
                })}>Set up new workspace</button>
              </div>
            </div>
          )}
        </section>
      ) : null}

      {(step === "status" || !view.canEdit) ? (
        <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-[18px] font-semibold text-on-surface">What turns on</h2>
            {view.canEdit ? (
              <div className="flex flex-wrap gap-2">
                {["linked", "active", "pending_careplus", "needs_attention"].includes(link.status) ? (
                  <button type="button" className={BUTTON_SECONDARY} disabled={busy} onClick={() => void run(async () => {
                    apply(await call("/api/ndis/careplus", { action: "refresh" }), { keepStep: true });
                    setNotice("Connection checked.");
                  })}>Check connection</button>
                ) : null}
                {(link.status === "linked" || link.status === "active") ? (
                  <button type="button" className={BUTTON_PRIMARY} disabled={busy} onClick={() => void openCareplus()}>
                    Open CarePlus workspace
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
          {view.canEdit && !view.entitlement.ok && (link.status === "linked" || link.status === "active") ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 font-body text-[13px] text-amber-900">
              <span>{view.entitlement.reason}</span>
              {view.entitlement.action === "review_plan" ? (
                <Link href="/dashboard/subscription" className="font-semibold underline">Review plan</Link>
              ) : (
                <a href="mailto:support@bmsprotrade.com?subject=NDIS%20pilot%20access" className="font-semibold underline">Contact support</a>
              )}
            </div>
          ) : null}
          <StatusTable
            rows={view.rows}
            onAction={view.canEdit ? (row) => {
              if (row.key === "ordinary") return { label: "Open Jobs", href: "/dashboard/jobs" };
              if (row.nextStep === "Confirm services" || row.nextStep === "Confirm NDIS setup") {
                return { label: row.nextStep, onClick: () => setStep(row.nextStep === "Confirm services" ? "services" : "path") };
              }
              if (row.nextStep === "Connect CarePlus") return { label: "Connect CarePlus", onClick: () => setStep("connect") };
              if (row.key === "medication" && (link.status === "linked" || link.status === "active")) {
                return { label: "Request separate CarePlus review", onClick: () => void openCareplus() };
              }
              // The registration (and its groups) are recorded in CarePlus: the registration row and any group held by it.
              const registrationStep = (row.key === "scheme:ndis" && row.nextStep !== "No action needed")
                || row.nextStep === "Update the registration in CarePlus";
              if (registrationStep && (link.status === "linked" || link.status === "active")) {
                return { label: "Open CarePlus", onClick: () => void openCareplus() };
              }
              return null;
            } : undefined}
          />
          {groupRows.length === 0 && view.canEdit && optedIn ? (
            <p className="mt-3 font-body text-[13px] text-on-surface-variant">
              No groups selected yet. <button type="button" className="font-semibold text-primary underline" onClick={() => setStep("services")}>Choose your services</button>
            </p>
          ) : null}
          {view.canEdit && ["linked", "active", "paused", "needs_attention"].includes(link.status) ? (
            <div className="mt-5 border-t border-outline-variant pt-4">
              {confirmDisconnect ? (
                <div className="flex flex-col gap-2 rounded-xl border border-error/30 bg-error-container/40 p-3 font-body text-[13px] text-on-surface">
                  <p>
                    Disconnecting stops sending to CarePlus. Records and receipts already received stay readable by authorised
                    users. Reconnecting needs your confirmation and a new pairing check.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={BUTTON_SECONDARY} disabled={busy} onClick={() => setConfirmDisconnect(false)}>Keep connected</button>
                    <button type="button" className="inline-flex items-center rounded-lg bg-error px-4 py-2.5 font-body text-[13px] font-semibold text-on-error disabled:opacity-60" disabled={busy} onClick={() => void run(async () => {
                      apply(await call("/api/ndis/careplus", { action: "disconnect", confirm: true }), { keepStep: true });
                      setConfirmDisconnect(false);
                      window.dispatchEvent(new Event("careplus-connection-changed"));
                      setNotice("CarePlus disconnected. Ordinary Trade work is unaffected.");
                    })}>Disconnect CarePlus</button>
                  </div>
                </div>
              ) : (
                <button type="button" className="font-body text-[13px] font-semibold text-error underline" onClick={() => setConfirmDisconnect(true)}>
                  Disconnect CarePlus…
                </button>
              )}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

type RowAction = { label: string; href?: string; onClick?: () => void } | null;

function StatusTable({ rows, onAction }: { rows: NdisStatusRow[]; onAction?: (row: NdisStatusRow) => RowAction }) {
  return (
    <div className="mt-4 overflow-hidden rounded-xl border border-outline-variant">
      <table className="w-full border-collapse text-left font-body text-[13px]">
        <thead className="bg-surface-container-low text-[11px] font-bold uppercase tracking-wide text-on-surface-variant">
          <tr>
            <th scope="col" className="px-3 py-2">Item</th>
            <th scope="col" className="px-3 py-2">Status</th>
            <th scope="col" className="hidden px-3 py-2 md:table-cell">Why · who can act</th>
            <th scope="col" className="px-3 py-2">Next step</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const action = onAction?.(row) ?? null;
            return (
              <tr key={row.key} className="border-t border-outline-variant/70 align-top">
                <th scope="row" className="px-3 py-3 font-semibold text-on-surface">
                  {row.label}
                  <p className="mt-1 font-normal text-[12px] text-on-surface-variant md:hidden">{row.reason}</p>
                </th>
                <td className="px-3 py-3"><StatusPill row={row} /></td>
                <td className="hidden px-3 py-3 text-on-surface-variant md:table-cell">
                  <p>{row.reason}</p>
                  <p className="mt-1 text-[12px] font-semibold text-on-surface">Who can act: {row.whoCanAct}</p>
                </td>
                <td className="px-3 py-3">
                  {action?.href ? (
                    <Link href={action.href} className="font-semibold text-primary underline">{action.label}</Link>
                  ) : action?.onClick ? (
                    <button type="button" className="text-left font-semibold text-primary underline" onClick={action.onClick}>{action.label}</button>
                  ) : (
                    <span className="text-on-surface-variant">{row.nextStep}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
