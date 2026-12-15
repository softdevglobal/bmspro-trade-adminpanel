"use client";

import { useAuth } from "@/lib/auth/auth-context";
import type { BookingDetail } from "@/lib/bookings/types";
import { getNdisGroup } from "@/lib/ndis/catalogue";
import { evidenceLocksScope } from "@/lib/ndis/visit-checklist";
import {
  isNdisScopeEditable,
  isNdisVisit,
  ndisScopeLabel,
  type NdisScopeOption,
  type NdisVisitScope,
} from "@/lib/ndis/visit-scope";
import { useEffect, useState } from "react";

export type SchedulingContext = {
  available: boolean;
  canSchedule: boolean;
  options: NdisScopeOption[];
  waiting: Array<{ code: string; label: string; stateLabel: string; reason: string }>;
};

const STANDARD = "standard";

function formatSetAt(ms: number | null): string {
  if (!ms) return "";
  return new Date(ms).toLocaleString("en-AU", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Short chip for job cards. Renders nothing for an ordinary visit. */
export function NdisVisitScopeChip({ scope }: { scope: NdisVisitScope | null }) {
  if (!scope || !isNdisVisit(scope)) return null;
  const pending = scope.status === "pending_review";
  return (
    <span
      title={pending ? scope.reason ?? undefined : ndisScopeLabel(scope)}
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider ${
        pending
          ? "border-amber-200 bg-amber-50 text-amber-800"
          : "border-emerald-200 bg-emerald-50 text-emerald-800"
      }`}
    >
      NDIS {scope.groupCode}
      {pending ? " · Check scope" : ""}
    </span>
  );
}

/**
 * Lets an authorised scheduler mark this one visit as NDIS work for an
 * Active group, or keep it Standard Trade. Workspaces that have not opted in
 * to NDIS see nothing here, so ordinary jobs look exactly as before.
 */
export function NdisVisitScopeCard({
  booking,
  onUpdated,
}: {
  booking: BookingDetail;
  onUpdated: (next: BookingDetail) => void;
}) {
  const { user } = useAuth();
  const [context, setContext] = useState<SchedulingContext | null>(null);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/ndis/visit-scope", {
          headers: { Authorization: `Bearer ${await user.getIdToken()}` },
          cache: "no-store",
        });
        const data = (await response.json()) as Partial<SchedulingContext> & { ok?: boolean };
        if (cancelled || !response.ok || !data.ok) return;
        setContext({
          available: data.available === true,
          canSchedule: data.canSchedule === true,
          options: Array.isArray(data.options) ? data.options : [],
          waiting: Array.isArray(data.waiting) ? data.waiting : [],
        });
      } catch {
        // Leave the card hidden; ordinary job details still show.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  async function save(groupCode: string | null) {
    if (!user) throw new Error("Sign in again to change this visit's scope.");
    const response = await fetch(`/api/jobs/${encodeURIComponent(booking.id)}/ndis-scope`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${await user.getIdToken()}`,
      },
      body: JSON.stringify({ groupCode }),
    });
    const data = (await response.json()) as { ok?: boolean; error?: string; booking?: BookingDetail };
    if (!response.ok || !data.ok || !data.booking) {
      throw new Error(data.error ?? "Could not change this visit's scope.");
    }
    onUpdated(data.booking);
  }

  return <NdisVisitScopeView booking={booking} context={context} onSave={save} />;
}

/** The card itself, given the scheduling context. Exported for previews. */
export function NdisVisitScopeView({
  booking,
  context,
  onSave,
}: {
  booking: BookingDetail;
  context: SchedulingContext | null;
  onSave: (groupCode: string | null) => Promise<void>;
}) {
  const scope = booking.ndisScope;
  const scoped = isNdisVisit(scope);
  const current = scoped && scope?.groupCode ? scope.groupCode : STANDARD;
  const [choice, setChoice] = useState<string>(current);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastBooking, setLastBooking] = useState(booking.id + ":" + current);

  // Reset the choice when a different visit or a newly saved scope arrives.
  if (lastBooking !== booking.id + ":" + current) {
    setLastBooking(booking.id + ":" + current);
    setChoice(current);
    setError(null);
  }

  if (!scoped && !context?.available) return null;

  const editable = isNdisScopeEditable(booking.status);
  const canEdit = Boolean(context?.canSchedule) && editable;
  const options = context?.options ?? [];
  const pending = scoped && scope?.status === "pending_review";
  // Once evidence is submitted the scope it was recorded against is fixed.
  const frozenByEvidence = evidenceLocksScope(booking.ndisEvidence);
  const canReconfirm =
    frozenByEvidence &&
    canEdit &&
    pending &&
    current !== STANDARD &&
    options.some((option) => option.code === current);
  // Only Standard Trade or an Active group can be saved.
  const choosable = choice === STANDARD || options.some((option) => option.code === choice);
  const dirty = choosable && (choice !== current || (pending && choice !== STANDARD));
  const series =
    booking.seriesIndex && booking.seriesCount && booking.seriesCount > 1
      ? `visit (${booking.seriesIndex} of ${booking.seriesCount})`
      : null;
  const radioName = `ndis-visit-scope-${booking.id}`;

  async function save() {
    if (!dirty) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(choice === STANDARD ? null : choice);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not change this visit's scope.");
    } finally {
      setSaving(false);
    }
  }

  const chosenGroup = choice !== STANDARD ? getNdisGroup(choice) : null;

  return (
    <section
      className={`rounded-xl border p-3 ${
        pending
          ? "border-amber-200 bg-amber-50/60"
          : scoped
            ? "border-emerald-200 bg-emerald-50/50"
            : "border-outline-variant/40 bg-surface-container-lowest"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
          Visit scope
        </p>
        <span
          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-body text-[11px] font-semibold ${
            pending
              ? "border-amber-300 bg-white text-amber-900"
              : scoped
                ? "border-emerald-300 bg-white text-emerald-900"
                : "border-outline-variant bg-surface-container-low text-on-surface-variant"
          }`}
        >
          <span className="material-symbols-outlined text-[14px]">
            {pending ? "pending" : scoped ? "verified" : "work"}
          </span>
          {pending ? "Pending review" : scoped ? "NDIS work" : "Standard Trade"}
        </span>
      </div>

      <p className="mt-1 font-display text-[15px] font-semibold text-on-surface">
        {ndisScopeLabel(scope)}
      </p>
      {scoped && scope ? (
        <p className="mt-0.5 font-body text-[12px] text-on-surface-variant">
          Set by {scope.setBy?.name || "a scheduler"}
          {scope.setAt ? ` · ${formatSetAt(scope.setAt)}` : ""} · version {scope.scopeVersion}
        </p>
      ) : (
        <p className="mt-0.5 font-body text-[12px] text-on-surface-variant">
          Ordinary visit. Stays on the normal job screen and in Trade reporting.
        </p>
      )}
      {pending && scope?.reason ? (
        <p className="mt-2 rounded-lg border border-amber-200 bg-white px-2.5 py-2 font-body text-[12px] leading-snug text-amber-950">
          {scope.reason}
        </p>
      ) : null}

      {!editable ? (
        <p className="mt-2 flex items-start gap-1.5 font-body text-[12px] text-on-surface-variant">
          <span className="material-symbols-outlined mt-px text-[15px]">lock</span>
          Scope is frozen once a visit starts. A change needs a reviewed amendment.
        </p>
      ) : frozenByEvidence ? (
        <div className="mt-2 space-y-2">
          <p className="flex items-start gap-1.5 font-body text-[12px] text-on-surface-variant">
            <span className="material-symbols-outlined mt-px text-[15px]">lock</span>
            Evidence has been submitted for this visit, so its scope is frozen.
            {canReconfirm ? " You can confirm the same service again." : ""}
          </p>
          {error ? (
            <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 font-body text-[12px] text-rose-700">
              {error}
            </p>
          ) : null}
          {canReconfirm ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setChoice(current);
                void (async () => {
                  setSaving(true);
                  setError(null);
                  try {
                    await onSave(current);
                  } catch (caught) {
                    setError(caught instanceof Error ? caught.message : "Could not confirm this visit's scope.");
                  } finally {
                    setSaving(false);
                  }
                })();
              }}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-2 font-body text-[13px] font-semibold text-on-primary transition-colors hover:bg-primary/90 disabled:opacity-60"
            >
              <span className="material-symbols-outlined text-[17px]">
                {saving ? "progress_activity" : "check"}
              </span>
              {saving ? "Saving…" : `Confirm ${current} scope again`}
            </button>
          ) : null}
        </div>
      ) : !context ? null : !context.canSchedule ? (
        <p className="mt-2 font-body text-[12px] text-on-surface-variant">
          The business owner or an admin who schedules work can change this.
        </p>
      ) : (
        <fieldset className="mt-3 space-y-1.5" disabled={saving || !canEdit}>
          <legend className="sr-only">Choose the scope for this visit</legend>
          <ScopeOption
            name={radioName}
            value={STANDARD}
            checked={choice === STANDARD}
            onChange={setChoice}
            title="Standard Trade"
            hint="Normal job screen and reporting."
          />
          {options.map((option) => (
            <ScopeOption
              key={option.code}
              name={radioName}
              value={option.code}
              checked={choice === option.code}
              onChange={setChoice}
              title={`NDIS · ${option.code} ${option.label}`}
              hint="Counts as NDIS work for this visit only."
            />
          ))}
          {options.length === 0 ? (
            <div className="rounded-lg border border-dashed border-outline-variant px-2.5 py-2 font-body text-[12px] text-on-surface-variant">
              <p className="font-semibold text-on-surface">No NDIS service is active yet.</p>
              {context.waiting.slice(0, 2).map((row) => (
                <p key={row.code} className="mt-1">
                  <span className="font-mono text-primary">{row.code}</span> {row.stateLabel}: {row.reason}
                </p>
              ))}
            </div>
          ) : null}
          <p className="pt-1 font-body text-[11px] leading-snug text-on-surface-variant">
            Only this {series ?? "visit"} changes. Other visits in a series, the customer&apos;s other
            jobs and anything already sent stay as they are.
          </p>
          {error ? (
            <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 font-body text-[12px] text-rose-700">
              {error}
            </p>
          ) : null}
          {dirty ? (
            <button
              type="button"
              onClick={() => void save()}
              className="mt-1 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-2 font-body text-[13px] font-semibold text-on-primary transition-colors hover:bg-primary/90 disabled:opacity-60"
            >
              <span className="material-symbols-outlined text-[17px]">
                {saving ? "progress_activity" : "check"}
              </span>
              {saving
                ? "Saving…"
                : choice === STANDARD
                  ? "Return this visit to Standard Trade"
                  : choice === current
                    ? `Confirm ${choice} scope again`
                    : `Mark as NDIS ${chosenGroup?.code ?? choice} work`}
            </button>
          ) : null}
        </fieldset>
      )}
    </section>
  );
}

function ScopeOption({
  name,
  value,
  checked,
  onChange,
  title,
  hint,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChange: (value: string) => void;
  title: string;
  hint: string;
}) {
  return (
    <label
      className={`flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 transition-colors ${
        checked
          ? "border-primary/40 bg-primary/5"
          : "border-outline-variant/60 bg-white hover:bg-surface-container-low"
      }`}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={() => onChange(value)}
        className="mt-0.5 accent-[var(--color-primary)]"
      />
      <span className="min-w-0">
        <span className="block font-body text-[13px] font-semibold text-on-surface">{title}</span>
        <span className="block font-body text-[11px] text-on-surface-variant">{hint}</span>
      </span>
    </label>
  );
}
