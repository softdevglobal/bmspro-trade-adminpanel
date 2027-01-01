"use client";

import { useAuth } from "@/lib/auth/auth-context";
import type { BookingDetail } from "@/lib/bookings/types";
import {
  CHECKLIST_REASON_MAX,
  CHECKLIST_RESULT_LABELS,
  CHECKLIST_RESULTS,
  EVIDENCE_STATUS_LABELS,
  needsReason,
  submitProblems,
  type ChecklistEntry,
  type ChecklistResult,
  type EvidencePermissions,
  type EvidenceRevision,
} from "@/lib/ndis/visit-checklist";
import {
  EVIDENCE_SYNC_LABELS,
  type EvidenceDelivery,
  type EvidenceDeliveryState,
  type EvidenceSyncState,
} from "@/lib/ndis/visit-evidence-delivery";
import { isNdisVisit } from "@/lib/ndis/visit-scope";
import { useCallback, useEffect, useRef, useState } from "react";

type RevisionView = EvidenceRevision & { syncState: EvidenceSyncState; syncDetail: string; delivery?: EvidenceDelivery };

export type VisitEvidenceData = {
  visit: { id: string; status: string; statusLabel: string; scheduledDate: string | null; scopeLabel: string; assignedName: string | null };
  template: { id: string; version: number; title: string; items: Array<{ key: string; label: string }> } | null;
  revisions: RevisionView[];
  draftSeed: ChecklistEntry[] | null;
  permissions: EvidencePermissions;
};

type Action =
  | { action: "save_draft" | "submit"; items: ChecklistEntry[] }
  | { action: "return"; revision: number; items: Array<{ key: string; reason: string }>; note: string }
  | { action: "approve"; revision: number }
  | { action: "start_correction"; reason: string }
  | { action: "resend" };

function when(ms: number | null): string {
  if (!ms) return "";
  return new Date(ms).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

const STATUS_TONE: Record<string, string> = {
  draft: "border-outline-variant bg-surface-container-low text-on-surface-variant",
  submitted: "border-sky-200 bg-sky-50 text-sky-800",
  returned: "border-amber-200 bg-amber-50 text-amber-900",
  approved: "border-emerald-200 bg-emerald-50 text-emerald-800",
  superseded: "border-stone-200 bg-stone-100 text-stone-600",
};

const DELIVERY_TONE: Record<EvidenceDeliveryState, string> = {
  not_ready: "border-outline-variant bg-surface-container-low text-on-surface-variant",
  queued: "border-sky-200 bg-sky-50 text-sky-800",
  awaiting_receipt: "border-sky-200 bg-sky-50 text-sky-800",
  retrying: "border-amber-200 bg-amber-50 text-amber-900",
  received: "border-emerald-200 bg-emerald-50 text-emerald-800",
  failed: "border-rose-200 bg-rose-50 text-rose-800",
  held: "border-amber-200 bg-amber-50 text-amber-900",
};

const LEGACY_DELIVERY: Record<EvidenceSyncState, EvidenceDeliveryState> = {
  not_ready: "not_ready",
  queued: "queued",
  received: "received",
  failed: "failed",
  paused: "held",
};

/** The revision's delivery, or one read from the short status an older server sends. */
function deliveryOf(row: RevisionView): EvidenceDelivery {
  return (
    row.delivery ?? {
      state: LEGACY_DELIVERY[row.syncState] ?? "not_ready",
      label: EVIDENCE_SYNC_LABELS[row.syncState] ?? row.syncState,
      detail: row.syncDetail,
      receipt: null,
      problem: null,
      canSendAgain: false,
    }
  );
}

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

function Pill({ label, value, tone }: { label: string; value: string; tone: string }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-body text-[11px] font-semibold ${tone}`}>
      <span className="font-normal opacity-80">{label}</span> {value}
    </span>
  );
}

/**
 * NDIS visit evidence for one scoped visit: the assigned worker's checklist,
 * the supervisor's return or approval of an exact revision, and every
 * revision kept. Hidden for ordinary visits.
 */
export function NdisVisitEvidenceCard({ booking }: { booking: BookingDetail }) {
  const { user } = useAuth();
  const [data, setData] = useState<VisitEvidenceData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const relevant = isNdisVisit(booking.ndisScope) || Boolean(booking.ndisEvidence);

  useEffect(() => {
    if (!user || !relevant) return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(`/api/jobs/${encodeURIComponent(booking.id)}/ndis-evidence`, {
          headers: { Authorization: `Bearer ${await user.getIdToken()}` },
          cache: "no-store",
        });
        const body = (await response.json()) as VisitEvidenceData & { ok?: boolean; error?: string };
        if (cancelled) return;
        if (!response.ok || !body.ok) {
          setError(body.error ?? "Could not load visit evidence.");
          return;
        }
        setData(body);
        setError(null);
      } catch {
        if (!cancelled) setError("Could not load visit evidence.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, relevant, booking.id, booking.ndisScope?.scopeVersion, booking.status]);

  const send = useCallback(
    async (payload: Action) => {
      if (!user) throw new Error("Sign in again to continue.");
      const response = await fetch(`/api/jobs/${encodeURIComponent(booking.id)}/ndis-evidence`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify(payload),
      });
      const body = (await response.json()) as VisitEvidenceData & { ok?: boolean; error?: string };
      if (!response.ok || !body.ok) throw new Error(body.error ?? "Could not save visit evidence.");
      setData(body);
      return body;
    },
    [user, booking.id],
  );

  if (!relevant) return null;
  if (error && !data) {
    return (
      <section className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest p-3">
        <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">NDIS visit evidence</p>
        <p className="mt-1 font-body text-[12px] text-on-surface-variant">{error}</p>
      </section>
    );
  }
  if (!data) return null;
  return <NdisVisitEvidenceView data={data} onAction={send} />;
}

/** The card, given loaded data. Exported for previews. */
export function NdisVisitEvidenceView({
  data,
  onAction,
}: {
  data: VisitEvidenceData;
  onAction: (payload: Action) => Promise<unknown>;
}) {
  const { permissions, revisions, template } = data;
  const latest = revisions[0] ?? null;
  const approved = revisions.find((row) => row.status === "approved") ?? null;
  const evidenceLabel = latest ? EVIDENCE_STATUS_LABELS[latest.status] : "Not started";
  const delivery = approved ? deliveryOf(approved) : null;

  return (
    <section className="rounded-xl border border-primary/25 bg-surface-container-lowest p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
          NDIS visit evidence
        </p>
        {template ? (
          <span className="font-body text-[11px] text-on-surface-variant">
            {template.title} · v{template.version}
          </span>
        ) : null}
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <Pill label="Visit" value={data.visit.statusLabel} tone="border-outline-variant bg-white text-on-surface" />
        <Pill label="Evidence" value={latest ? `${evidenceLabel} · r${latest.revision}` : evidenceLabel} tone={STATUS_TONE[latest?.status ?? "draft"]} />
        <Pill
          label="CarePlus"
          value={delivery?.label ?? EVIDENCE_SYNC_LABELS.not_ready}
          tone={DELIVERY_TONE[delivery?.state ?? "not_ready"]}
        />
      </div>
      {process.env.NEXT_PUBLIC_NDIS_CLAIMS_ENABLED === "true" &&
        permissions.isSupervisor && approved && data.visit.status === "completed" ? (
          <a className="mt-3 inline-block text-sm font-semibold text-primary underline" href={`/dashboard/ndis/claims?jobId=${encodeURIComponent(data.visit.id)}`}>
            Prepare NDIS claim
          </a>
        ) : null}

      {approved && delivery && delivery.state !== "not_ready" ? (
        <DeliveryPanel revision={approved.revision} delivery={delivery} />
      ) : null}

      {template && permissions.canRecord ? (
        <WorkerChecklist key={data.visit.id} data={data} template={template} onAction={onAction} />
      ) : permissions.isWorker && permissions.recordBlocker ? (
        <p className="mt-3 rounded-lg border border-outline-variant/60 bg-surface-container-low px-2.5 py-2 font-body text-[12px] text-on-surface-variant">
          {permissions.recordBlocker}
        </p>
      ) : null}

      {permissions.canStartCorrection ? <CorrectionStarter onAction={onAction} approved={approved} /> : null}

      {template && latest?.status === "submitted" && permissions.isSupervisor ? (
        permissions.canReview ? (
          <SupervisorReview revision={latest} template={template} onAction={onAction} />
        ) : (
          <p className="mt-3 flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 font-body text-[12px] text-amber-950">
            <span className="material-symbols-outlined mt-px text-[15px]">gpp_maybe</span>
            {permissions.reviewBlocker}
          </p>
        )
      ) : null}

      {!permissions.isWorker && !latest ? (
        <p className="mt-3 font-body text-[12px] text-on-surface-variant">
          {data.visit.assignedName
            ? `Waiting for ${data.visit.assignedName} to record the checklist.`
            : "Assign a worker. They record the checklist for this visit."}
        </p>
      ) : null}

      {permissions.canResend ? <ResendButton onAction={onAction} again={Boolean(delivery?.problem)} /> : null}

      {revisions.length && template ? <RevisionHistory revisions={revisions} template={template} /> : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------

type SaveState = "idle" | "dirty" | "saving" | "saved" | "offline" | "error";

function WorkerChecklist({
  data,
  template,
  onAction,
}: {
  data: VisitEvidenceData;
  template: NonNullable<VisitEvidenceData["template"]>;
  onAction: (payload: Action) => Promise<unknown>;
}) {
  const latest = data.revisions[0] ?? null;
  const openDraft = latest?.status === "draft" && !data.draftSeed ? latest : null;
  const [entries, setEntries] = useState<ChecklistEntry[]>(() => openDraft?.items ?? data.draftSeed ?? []);
  const [state, setState] = useState<SaveState>(openDraft ? "saved" : "idle");
  const [savedAt, setSavedAt] = useState<number | null>(openDraft?.updatedAt ?? null);
  const [message, setMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<ChecklistEntry[] | null>(null);

  // The revision this draft follows: a return stays visible while the worker edits.
  const base = openDraft ? data.revisions.find((row) => row.revision === openDraft.revision - 1) ?? null : latest;
  const returned = base?.status === "returned" ? base.review : null;
  const returnedReasons = new Map((returned?.returnedItems ?? []).map((row) => [row.key, row.reason]));
  const correcting = openDraft?.amendmentOf ? openDraft : null;
  const problems = submitProblems(entries, template);

  const flush = useCallback(async () => {
    const items = pending.current;
    if (!items) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setState("offline");
      return;
    }
    pending.current = null;
    setState("saving");
    try {
      await onAction({ action: "save_draft", items });
      setSavedAt(Date.now());
      setState(pending.current ? "dirty" : "saved");
    } catch (caught) {
      pending.current = pending.current ?? items;
      setState("error");
      setMessage(caught instanceof Error ? caught.message : "Could not save the draft.");
    }
  }, [onAction]);

  useEffect(() => {
    function retry() {
      if (pending.current) void flush();
    }
    window.addEventListener("online", retry);
    return () => {
      window.removeEventListener("online", retry);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [flush]);

  useEffect(() => {
    function warn(event: BeforeUnloadEvent) {
      if (pending.current) event.preventDefault();
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  function update(key: string, patch: Partial<ChecklistEntry>) {
    const next = entries.map((entry) =>
      entry.key === key
        ? { ...entry, ...patch, ...(patch.result && !needsReason(patch.result) ? { reason: "" } : {}) }
        : entry,
    );
    setEntries(next);
    setMessage(null);
    pending.current = next;
    setState("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 1200);
  }

  async function submit() {
    if (problems.length) return;
    if (timer.current) clearTimeout(timer.current);
    pending.current = null;
    setSubmitting(true);
    setMessage(null);
    try {
      await onAction({ action: "submit", items: entries });
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "Could not submit.");
      setSubmitting(false);
    }
  }

  const stateLabel: Record<SaveState, string> = {
    idle: "Not saved yet",
    dirty: "Unsaved changes",
    saving: "Saving…",
    saved: savedAt ? `Draft saved ${when(savedAt)}` : "Draft saved",
    offline: "Offline · changes not sent yet",
    error: "Not saved",
  };

  return (
    <div className="mt-3 space-y-2">
      {returned ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 font-body text-[12px] text-amber-950">
          <p className="font-semibold">
            Revision {base!.revision} was returned by {returned.reviewer.name || "a supervisor"}
            {returned.at ? ` · ${when(returned.at)}` : ""}
          </p>
          {returned.note ? <p className="mt-0.5">{returned.note}</p> : null}
          <p className="mt-0.5">Answer the highlighted items again, then submit revision {base!.revision + 1}.</p>
        </div>
      ) : null}
      {correcting ? (
        <p className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-2 font-body text-[12px] text-sky-900">
          Correcting approved revision {correcting.amendmentOf}: {correcting.amendmentReason}
        </p>
      ) : null}
      <p className="font-body text-[11px] text-on-surface-variant">
        Record what was done on this visit. Don&apos;t include health, medication or other personal details.
      </p>
      <ol className="space-y-1.5">
        {template.items.map((item, index) => {
          const entry = entries.find((row) => row.key === item.key) ?? { key: item.key, result: null, reason: "" };
          const sentBack = returnedReasons.get(item.key);
          return (
            <li
              key={item.key}
              className={`rounded-lg border px-2.5 py-2 ${
                sentBack ? "border-amber-300 bg-amber-50/70" : "border-outline-variant/60 bg-white"
              }`}
            >
              <p className="font-body text-[13px] font-semibold text-on-surface">
                {index + 1}. {item.label}
              </p>
              {sentBack ? <p className="mt-0.5 font-body text-[11px] text-amber-900">Sent back: {sentBack}</p> : null}
              <div className="mt-1.5 flex flex-wrap gap-1" role="radiogroup" aria-label={item.label}>
                {CHECKLIST_RESULTS.map((result) => (
                  <button
                    key={result}
                    type="button"
                    role="radio"
                    aria-checked={entry.result === result}
                    onClick={() => update(item.key, { result })}
                    className={`rounded-full border px-2.5 py-1 font-body text-[12px] font-semibold transition-colors ${
                      entry.result === result
                        ? result === "done"
                          ? "border-emerald-400 bg-emerald-600 text-white"
                          : result === "not_done"
                            ? "border-rose-300 bg-rose-600 text-white"
                            : "border-stone-300 bg-stone-600 text-white"
                        : "border-outline-variant bg-white text-on-surface hover:bg-surface-container-low"
                    }`}
                  >
                    {CHECKLIST_RESULT_LABELS[result]}
                  </button>
                ))}
              </div>
              {needsReason(entry.result) ? (
                <input
                  value={entry.reason}
                  maxLength={CHECKLIST_REASON_MAX}
                  onChange={(event) => update(item.key, { reason: event.target.value })}
                  placeholder={entry.result === "not_done" ? "Why wasn't it done?" : "Why doesn't it apply?"}
                  aria-label={`Reason for ${item.label}`}
                  className="mt-1.5 w-full rounded-lg border border-outline-variant bg-white px-2.5 py-1.5 font-body text-[12px] text-on-surface outline-none focus:border-primary"
                />
              ) : null}
            </li>
          );
        })}
      </ol>
      <p
        className={`flex items-center gap-1 font-body text-[11px] ${
          state === "offline" || state === "error" ? "text-rose-700" : state === "dirty" ? "text-amber-800" : "text-on-surface-variant"
        }`}
        aria-live="polite"
      >
        <span className="material-symbols-outlined text-[14px]">
          {state === "offline" ? "cloud_off" : state === "saving" ? "sync" : state === "saved" ? "cloud_done" : "edit_note"}
        </span>
        {stateLabel[state]}
      </p>
      {message ? (
        <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 font-body text-[12px] text-rose-700">
          {message}
        </p>
      ) : null}
      {problems.length ? (
        <p className="font-body text-[11px] text-on-surface-variant">
          To submit: {problems.length === 1 ? problems[0] : `${problems.length} items still need an answer or a reason.`}
        </p>
      ) : null}
      <button
        type="button"
        onClick={() => void submit()}
        disabled={submitting || problems.length > 0 || state === "offline"}
        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-2 font-body text-[13px] font-semibold text-on-primary transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <span className="material-symbols-outlined text-[17px]">send</span>
        {submitting ? "Submitting…" : "Submit for review"}
      </button>
      <p className="font-body text-[11px] text-on-surface-variant">
        Submitting records the work you did. A supervisor reviews it; it isn&apos;t approved yet.
      </p>
    </div>
  );
}

function CorrectionStarter({
  approved,
  onAction,
}: {
  approved: RevisionView | null;
  onAction: (payload: Action) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 font-body text-[13px] font-semibold text-primary hover:bg-primary/10"
      >
        <span className="material-symbols-outlined text-[17px]">edit_note</span>
        Correct approved revision {approved?.revision}
      </button>
    );
  }
  return (
    <div className="mt-3 space-y-1.5 rounded-lg border border-outline-variant/60 bg-surface-container-low p-2.5">
      <p className="font-body text-[12px] text-on-surface">
        A correction becomes a new revision. Revision {approved?.revision} stays on record and is superseded only
        when the correction is approved.
      </p>
      <input
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        maxLength={280}
        placeholder="What needs correcting?"
        className="w-full rounded-lg border border-outline-variant bg-white px-2.5 py-1.5 font-body text-[12px] outline-none focus:border-primary"
      />
      {message ? <p className="font-body text-[12px] text-rose-700">{message}</p> : null}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy || !reason.trim()}
          onClick={async () => {
            setBusy(true);
            setMessage(null);
            try {
              await onAction({ action: "start_correction", reason });
            } catch (caught) {
              setMessage(caught instanceof Error ? caught.message : "Could not start the correction.");
              setBusy(false);
            }
          }}
          className="rounded-lg bg-primary px-3 py-1.5 font-body text-[12px] font-semibold text-on-primary disabled:opacity-50"
        >
          Start correction
        </button>
        <button type="button" onClick={() => setOpen(false)} className="rounded-lg px-3 py-1.5 font-body text-[12px] font-semibold text-on-surface-variant">
          Cancel
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Supervisor
// ---------------------------------------------------------------------------

function SupervisorReview({
  revision,
  template,
  onAction,
}: {
  revision: RevisionView;
  template: NonNullable<VisitEvidenceData["template"]>;
  onAction: (payload: Action) => Promise<unknown>;
}) {
  const [sendBack, setSendBack] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"return" | "approve" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const chosen = Object.entries(sendBack);
  const missingReason = chosen.some(([, reason]) => !reason.trim());

  async function run(kind: "return" | "approve") {
    setBusy(kind);
    setMessage(null);
    try {
      if (kind === "approve") await onAction({ action: "approve", revision: revision.revision });
      else {
        await onAction({
          action: "return",
          revision: revision.revision,
          items: chosen.map(([key, reason]) => ({ key, reason })),
          note,
        });
      }
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "Could not save the review.");
      setBusy(null);
    }
  }

  return (
    <div className="mt-3 space-y-2 rounded-lg border border-sky-200 bg-sky-50/60 p-2.5">
      <p className="font-body text-[12px] font-semibold text-sky-950">
        Review revision {revision.revision} · submitted by {revision.author.name || "the worker"}
        {revision.submittedAt ? ` · ${when(revision.submittedAt)}` : ""}
      </p>
      {revision.amendmentOf ? (
        <p className="font-body text-[12px] text-sky-950">
          Corrects approved revision {revision.amendmentOf}: {revision.amendmentReason}
        </p>
      ) : null}
      <ol className="space-y-1">
        {template.items.map((item, index) => {
          const entry = revision.items.find((row) => row.key === item.key);
          const flagged = item.key in sendBack;
          return (
            <li key={item.key} className={`rounded-lg border bg-white px-2.5 py-1.5 ${flagged ? "border-amber-300" : "border-outline-variant/50"}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-body text-[12px] font-semibold text-on-surface">
                    {index + 1}. {item.label}
                  </p>
                  <p className="font-body text-[12px] text-on-surface-variant">
                    {entry?.result ? CHECKLIST_RESULT_LABELS[entry.result as ChecklistResult] : "Unanswered"}
                    {entry?.reason ? ` · ${entry.reason}` : ""}
                  </p>
                </div>
                <label className="flex shrink-0 items-center gap-1 font-body text-[11px] font-semibold text-amber-900">
                  <input
                    type="checkbox"
                    checked={flagged}
                    onChange={(event) =>
                      setSendBack((current) => {
                        const next = { ...current };
                        if (event.target.checked) next[item.key] = "";
                        else delete next[item.key];
                        return next;
                      })
                    }
                  />
                  Send back
                </label>
              </div>
              {flagged ? (
                <input
                  value={sendBack[item.key]}
                  maxLength={CHECKLIST_REASON_MAX}
                  onChange={(event) => setSendBack((current) => ({ ...current, [item.key]: event.target.value }))}
                  placeholder="Reason the worker will see"
                  aria-label={`Reason for sending back ${item.label}`}
                  className="mt-1 w-full rounded-lg border border-amber-200 px-2.5 py-1 font-body text-[12px] outline-none focus:border-amber-400"
                />
              ) : null}
            </li>
          );
        })}
      </ol>
      {chosen.length ? (
        <textarea
          value={note}
          onChange={(event) => setNote(event.target.value)}
          maxLength={500}
          rows={2}
          placeholder="Optional note for the worker"
          className="w-full rounded-lg border border-outline-variant bg-white px-2.5 py-1.5 font-body text-[12px] outline-none focus:border-primary"
        />
      ) : null}
      {message ? (
        <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 font-body text-[12px] text-rose-700">
          {message}
        </p>
      ) : null}
      {chosen.length ? (
        <button
          type="button"
          disabled={busy !== null || missingReason}
          onClick={() => void run("return")}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-amber-100 px-3 py-2 font-body text-[13px] font-semibold text-amber-950 hover:bg-amber-200 disabled:opacity-50"
        >
          <span className="material-symbols-outlined text-[17px]">undo</span>
          {busy === "return"
            ? "Returning…"
            : missingReason
              ? "Give a reason for each item"
              : `Return ${chosen.length} item${chosen.length === 1 ? "" : "s"} to the worker`}
        </button>
      ) : (
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void run("approve")}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 font-body text-[13px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
        >
          <span className="material-symbols-outlined text-[17px]">verified</span>
          {busy === "approve" ? "Approving…" : `Approve revision ${revision.revision}`}
        </button>
      )}
      <p className="font-body text-[11px] text-sky-950/80">
        Approval applies to this exact revision. Only approved evidence is sent to CarePlus.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Delivery to CarePlus
// ---------------------------------------------------------------------------

/** CarePlus's receipt for the approved revision, or why it hasn't arrived. */
function DeliveryPanel({ revision, delivery }: { revision: number; delivery: EvidenceDelivery }) {
  const { receipt, problem } = delivery;
  if (receipt) {
    return (
      <div className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 font-body text-[12px] text-emerald-950">
        <p className="flex items-center gap-1.5 font-semibold">
          <span className="material-symbols-outlined text-[16px]">task_alt</span>
          CarePlus received revision {revision}
          {receipt.receivedAt ? ` · ${when(receipt.receivedAt)}` : ""}
        </p>
        <p className="mt-0.5">{receipt.statusLabel}.</p>
        <p className="mt-0.5 text-[11px] text-emerald-900/80" title={receipt.careplusRecordId}>
          CarePlus receipt {shortId(receipt.careplusRecordId)}
        </p>
      </div>
    );
  }
  if (problem) {
    const stopped = delivery.state === "failed" || delivery.state === "held";
    return (
      <div
        role={stopped ? "alert" : undefined}
        className={`mt-2 rounded-lg border px-2.5 py-2 font-body text-[12px] ${
          stopped ? "border-rose-200 bg-rose-50 text-rose-950" : "border-amber-200 bg-amber-50 text-amber-950"
        }`}
      >
        <p className="flex items-center gap-1.5 font-semibold">
          <span className="material-symbols-outlined text-[16px]">{stopped ? "error" : "schedule"}</span>
          {problem.title} · revision {revision}
        </p>
        <p className="mt-0.5">{problem.detail}</p>
        <p className="mt-0.5 text-[11px] opacity-80">
          {problem.retryAt ? `Next try ${when(problem.retryAt)}. ` : ""}
          {problem.attempts > 0 ? `Attempts so far: ${problem.attempts}. ` : ""}
          {problem.retryAt ? "" : problem.nextStep}
        </p>
      </div>
    );
  }
  return (
    <p className="mt-2 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-2 font-body text-[12px] text-sky-950">
      {delivery.detail}
    </p>
  );
}

function ResendButton({ onAction, again }: { onAction: (payload: Action) => Promise<unknown>; again: boolean }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return (
    <div className="mt-2">
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setMessage(null);
          try {
            await onAction({ action: "resend" });
          } catch (caught) {
            setMessage(caught instanceof Error ? caught.message : "Could not send.");
          } finally {
            setBusy(false);
          }
        }}
        className="inline-flex items-center gap-1 rounded-lg border border-outline-variant bg-white px-3 py-1.5 font-body text-[12px] font-semibold text-on-surface hover:bg-surface-container-low disabled:opacity-50"
      >
        <span className="material-symbols-outlined text-[16px]">send</span>
        {busy ? "Checking…" : again ? "Send again to CarePlus" : "Send approved evidence to CarePlus"}
      </button>
      {message ? <p className="mt-1 font-body text-[12px] text-rose-700">{message}</p> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

function RevisionHistory({
  revisions,
  template,
}: {
  revisions: RevisionView[];
  template: NonNullable<VisitEvidenceData["template"]>;
}) {
  return (
    <div className="mt-3 border-t border-outline-variant/50 pt-2">
      <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
        Revisions ({revisions.length}) · none are ever deleted
      </p>
      <ol className="mt-1.5 space-y-1.5">
        {revisions.map((row) => {
          const rowDelivery = deliveryOf(row);
          const sent = row.status === "approved" || row.status === "superseded";
          return (
          <li key={row.revision} className="rounded-lg border border-outline-variant/50 bg-white px-2.5 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-body text-[12px] font-semibold text-on-surface">Revision {row.revision}</span>
              <span className={`rounded-full border px-2 py-0.5 font-body text-[10px] font-bold uppercase tracking-wider ${STATUS_TONE[row.status]}`}>
                {EVIDENCE_STATUS_LABELS[row.status]}
              </span>
              {sent ? (
                <span className={`rounded-full border px-2 py-0.5 font-body text-[10px] font-semibold ${DELIVERY_TONE[rowDelivery.state]}`} title={rowDelivery.detail}>
                  CarePlus: {rowDelivery.label}
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 font-body text-[11px] text-on-surface-variant">
              {row.status === "draft" ? "Draft by " : "Recorded by "}
              {row.author.name || "worker"}
              {row.submittedAt ? ` · submitted ${when(row.submittedAt)}` : row.updatedAt ? ` · saved ${when(row.updatedAt)}` : ""}
            </p>
            {row.amendmentOf ? (
              <p className="font-body text-[11px] text-on-surface-variant">
                Corrects revision {row.amendmentOf}: {row.amendmentReason}
              </p>
            ) : null}
            {row.review ? (
              <p className="font-body text-[11px] text-on-surface-variant">
                {row.review.decision === "approved" ? "Approved" : "Returned"} by {row.review.reviewer.name || "supervisor"} ·{" "}
                {when(row.review.at)}
                {row.review.note ? ` · “${row.review.note}”` : ""}
              </p>
            ) : null}
            {row.review?.returnedItems.length ? (
              <ul className="mt-0.5 list-disc pl-4 font-body text-[11px] text-amber-900">
                {row.review.returnedItems.map((item) => (
                  <li key={item.key}>
                    {template.items.find((entry) => entry.key === item.key)?.label ?? item.key}: {item.reason}
                  </li>
                ))}
              </ul>
            ) : null}
            {row.supersededBy ? (
              <p className="font-body text-[11px] text-stone-600">
                Superseded by revision {row.supersededBy}
                {row.supersededAt ? ` · ${when(row.supersededAt)}` : ""}. Kept for the record.
              </p>
            ) : null}
            {sent ? (
              <p className="font-body text-[11px] text-on-surface-variant">
                {rowDelivery.detail}
                {rowDelivery.receipt
                  ? ` Receipt ${shortId(rowDelivery.receipt.careplusRecordId)}${
                      rowDelivery.receipt.receivedAt ? ` · ${when(rowDelivery.receipt.receivedAt)}` : ""
                    }.`
                  : ""}
              </p>
            ) : null}
            {row.status !== "draft" ? (
              <details className="mt-1">
                <summary className="cursor-pointer font-body text-[11px] font-semibold text-primary">Show answers</summary>
                <ul className="mt-1 space-y-0.5">
                  {template.items.map((item) => {
                    const entry = row.items.find((value) => value.key === item.key);
                    return (
                      <li key={item.key} className="font-body text-[11px] text-on-surface">
                        {item.label}:{" "}
                        <strong>{entry?.result ? CHECKLIST_RESULT_LABELS[entry.result as ChecklistResult] : "Unanswered"}</strong>
                        {entry?.reason ? ` · ${entry.reason}` : ""}
                      </li>
                    );
                  })}
                </ul>
              </details>
            ) : null}
          </li>
          );
        })}
      </ol>
    </div>
  );
}
