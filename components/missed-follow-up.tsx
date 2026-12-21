"use client";

import { useAuth } from "@/lib/auth/auth-context";
import {
  addDaysIso,
  FOLLOW_UP_NOTE_MAX,
  FOLLOW_UP_OUTCOME_MAX,
  followUpDueProblem,
  formatFollowUpDate,
  missedFollowUpLabel,
  missedFollowUpState,
  type MissedFollowUpOwner,
  type MissedFollowUpState,
} from "@/lib/bookings/missed-follow-up";
import type { BookingDetail } from "@/lib/bookings/types";
import { formatInPlatformTimeZone, platformTodayIso } from "@/lib/platform/timezone";
import { useEffect, useState } from "react";

const inputClass =
  "mt-1 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 font-body text-[14px] text-on-surface";

export function businessTodayIso(timeZone?: string | null): string {
  return platformTodayIso(new Date(), timeZone);
}

/** The owner and admins who can follow up, loaded when `enabled`. */
export function useFollowUpOwners(enabled: boolean) {
  const { user } = useAuth();
  const [owners, setOwners] = useState<MissedFollowUpOwner[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || !user || owners) return;
    let cancelled = false;
    void (async () => {
      try {
        const token = await user.getIdToken();
        const response = await fetch("/api/team/follow-up-owners", {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = (await response.json()) as {
          ok?: boolean;
          error?: string;
          owners?: MissedFollowUpOwner[];
        };
        if (!response.ok || !data.ok) throw new Error(data.error ?? "Could not load the team.");
        if (!cancelled) {
          setOwners(data.owners ?? []);
          setError(null);
        }
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Could not load the team.");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, owners, user]);

  return { owners, error, currentUid: user?.uid ?? null };
}

/** Owner to suggest: the person recording it when they can own it. */
export function defaultFollowUpOwner(
  owners: MissedFollowUpOwner[] | null,
  currentUid: string | null,
): string {
  if (!owners?.length) return "";
  return owners.find((owner) => owner.uid === currentUid)?.uid ?? owners[0]!.uid;
}

export function defaultFollowUpDue(timeZone?: string | null): string {
  return addDaysIso(businessTodayIso(timeZone), 1);
}

export function FollowUpFields({
  owners,
  ownersError,
  ownerUid,
  due,
  note,
  today,
  disabled,
  onOwnerChange,
  onDueChange,
  onNoteChange,
}: {
  owners: MissedFollowUpOwner[] | null;
  ownersError: string | null;
  ownerUid: string;
  due: string;
  note: string;
  today: string;
  disabled?: boolean;
  onOwnerChange: (uid: string) => void;
  onDueChange: (due: string) => void;
  onNoteChange: (note: string) => void;
}) {
  const dueProblem = due ? followUpDueProblem(due, today) : null;
  return (
    <div className="mt-3 grid gap-3 sm:grid-cols-2">
      <label className="block font-body text-[12px] text-on-surface-variant">
        Follow-up owner
        <select
          className={inputClass}
          value={ownerUid}
          disabled={disabled || !owners}
          onChange={(event) => onOwnerChange(event.target.value)}
        >
          {!owners ? <option value="">Loading…</option> : null}
          {owners && !ownerUid ? <option value="">Choose who follows up</option> : null}
          {owners?.map((owner) => (
            <option key={owner.uid} value={owner.uid}>
              {owner.name} · {owner.role === "owner" ? "Owner" : "Admin"}
            </option>
          ))}
        </select>
        {ownersError ? (
          <span className="mt-1 block text-[12px] text-rose-700">{ownersError}</span>
        ) : null}
      </label>
      <label className="block font-body text-[12px] text-on-surface-variant">
        Due date
        <input
          type="date"
          className={inputClass}
          value={due}
          min={today}
          max={addDaysIso(today, 365)}
          disabled={disabled}
          onChange={(event) => onDueChange(event.target.value)}
        />
        {dueProblem ? (
          <span className="mt-1 block text-[12px] text-rose-700">{dueProblem}</span>
        ) : null}
      </label>
      <label className="block font-body text-[12px] text-on-surface-variant sm:col-span-2">
        What needs to happen (optional)
        <textarea
          className={`${inputClass} min-h-[64px]`}
          value={note}
          maxLength={FOLLOW_UP_NOTE_MAX}
          disabled={disabled}
          placeholder="e.g. Call the customer to rebook this week."
          onChange={(event) => onNoteChange(event.target.value)}
        />
      </label>
      <p className="font-body text-[11px] text-on-surface-variant sm:col-span-2">
        Only the owner or an admin can follow up, because they see every job.
      </p>
    </div>
  );
}

const STATE_TONE: Record<MissedFollowUpState, string> = {
  none: "border-amber-200 bg-amber-50 text-amber-800",
  open: "border-sky-200 bg-sky-50 text-sky-800",
  due_today: "border-amber-200 bg-amber-50 text-amber-800",
  overdue: "border-rose-300 bg-rose-100 text-rose-800",
  done: "border-emerald-200 bg-emerald-50 text-emerald-800",
};

/** Follow-up status for a missed job's card. Nothing for other jobs. */
export function MissedFollowUpChip({
  booking,
  timeZone,
}: {
  booking: BookingDetail;
  timeZone?: string | null;
}) {
  if (booking.status !== "missed") return null;
  const today = businessTodayIso(timeZone);
  const plan = booking.missedFollowUpPlan;
  const state = missedFollowUpState(plan, today);
  return (
    <span
      className={`inline-flex rounded-full border px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider ${STATE_TONE[state]}`}
    >
      {missedFollowUpLabel(plan, today)}
      {plan && state !== "done" ? ` · ${plan.owner.name}` : ""}
    </span>
  );
}

type Mode = "view" | "edit" | "complete";

/** The missed visit, its reason and who follows it up by when. */
export function MissedVisitSection({
  booking,
  timeZone,
  onUpdated,
}: {
  booking: BookingDetail;
  timeZone?: string | null;
  onUpdated: (next: BookingDetail) => void;
}) {
  const { user } = useAuth();
  const plan = booking.missedFollowUpPlan;
  const today = businessTodayIso(timeZone);
  const state = missedFollowUpState(plan, today);
  const [mode, setMode] = useState<Mode>("view");
  const { owners, error: ownersError, currentUid } = useFollowUpOwners(mode === "edit");
  const [ownerUid, setOwnerUid] = useState("");
  const [due, setDue] = useState("");
  const [note, setNote] = useState("");
  const [outcome, setOutcome] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Until someone picks, keep the current owner (or suggest the person editing).
  const suggestedOwner =
    owners && plan && plan.doneAt === null && owners.some((owner) => owner.uid === plan.owner.uid)
      ? plan.owner.uid
      : defaultFollowUpOwner(owners, currentUid);
  const chosenOwner = ownerUid || suggestedOwner;

  function startEdit() {
    setOwnerUid("");
    setDue(plan && plan.doneAt === null && plan.due >= today ? plan.due : defaultFollowUpDue(timeZone));
    setNote(booking.missedFollowUp ?? "");
    setError(null);
    setMode("edit");
  }

  async function send(body: Record<string, unknown>) {
    if (!user) return;
    setSaving(true);
    setError(null);
    try {
      const token = await user.getIdToken();
      const response = await fetch(`/api/jobs/${encodeURIComponent(booking.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      const data = (await response.json()) as { ok?: boolean; error?: string; booking?: BookingDetail };
      if (!response.ok || !data.ok || !data.booking) {
        throw new Error(data.error ?? "Could not save the follow-up.");
      }
      onUpdated(data.booking);
      setMode("view");
      setOutcome("");
    } catch (sendError) {
      setError(sendError instanceof Error ? sendError.message : "Could not save the follow-up.");
    } finally {
      setSaving(false);
    }
  }

  const when = (ms: number | null) =>
    ms === null ? "" : formatInPlatformTimeZone(ms, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }, timeZone);

  return (
    <section className="rounded-xl border border-rose-200 bg-rose-50/70 p-3">
      <p className="font-body text-[11px] font-bold uppercase tracking-wider text-rose-800">
        Missed visit
      </p>
      <p className="mt-1 font-body text-[14px] text-on-surface">
        {booking.missedReason || "No reason recorded."}
      </p>

      <div className="mt-3 rounded-lg border border-outline-variant/50 bg-surface-container-lowest p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
            Follow-up
          </p>
          <span
            className={`inline-flex rounded-full border px-2 py-0.5 font-body text-[11px] font-bold ${STATE_TONE[state]}`}
          >
            {missedFollowUpLabel(plan, today)}
          </span>
        </div>
        {plan ? (
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-body text-[13px]">
            <dt className="text-on-surface-variant">Owner</dt>
            <dd className="text-on-surface">
              {plan.owner.name} · {plan.owner.role === "owner" ? "Owner" : "Admin"}
            </dd>
            <dt className="text-on-surface-variant">Due</dt>
            <dd className="text-on-surface">{formatFollowUpDate(plan.due, today)}</dd>
            {booking.missedFollowUp ? (
              <>
                <dt className="text-on-surface-variant">To do</dt>
                <dd className="whitespace-pre-line text-on-surface">{booking.missedFollowUp}</dd>
              </>
            ) : null}
            {plan.doneAt !== null ? (
              <>
                <dt className="text-on-surface-variant">Done</dt>
                <dd className="text-on-surface">
                  {when(plan.doneAt)}
                  {plan.doneBy?.name ? ` by ${plan.doneBy.name}` : ""}
                </dd>
                {plan.outcome ? (
                  <>
                    <dt className="text-on-surface-variant">Outcome</dt>
                    <dd className="whitespace-pre-line text-on-surface">{plan.outcome}</dd>
                  </>
                ) : null}
              </>
            ) : plan.setBy?.name ? (
              <>
                <dt className="text-on-surface-variant">Set by</dt>
                <dd className="text-on-surface">
                  {plan.setBy.name}
                  {plan.setAt !== null ? ` · ${when(plan.setAt)}` : ""}
                </dd>
              </>
            ) : null}
          </dl>
        ) : (
          <p className="mt-2 font-body text-[13px] text-on-surface-variant">
            {booking.missedFollowUp ? `Note: ${booking.missedFollowUp}. ` : ""}
            No one has been given this follow-up yet.
          </p>
        )}

        {error ? (
          <p className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-body text-[13px] text-rose-800">
            {error}
          </p>
        ) : null}

        {mode === "edit" ? (
          <>
            <FollowUpFields
              owners={owners}
              ownersError={ownersError}
              ownerUid={chosenOwner}
              due={due}
              note={note}
              today={today}
              disabled={saving}
              onOwnerChange={setOwnerUid}
              onDueChange={setDue}
              onNoteChange={setNote}
            />
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => setMode("view")}
                className="rounded-lg border border-outline-variant px-3 py-2 font-body text-[13px] font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving || !chosenOwner || Boolean(followUpDueProblem(due, today))}
                onClick={() =>
                  void send({
                    action: "update_missed_follow_up",
                    followUpOwnerUid: chosenOwner,
                    followUpDue: due,
                    followUp: note,
                  })
                }
                className="rounded-lg bg-primary px-3 py-2 font-body text-[13px] font-semibold text-white disabled:opacity-50"
              >
                {saving ? "Saving…" : "Save follow-up"}
              </button>
            </div>
          </>
        ) : mode === "complete" ? (
          <>
            <label className="mt-3 block font-body text-[12px] text-on-surface-variant">
              Outcome (optional)
              <textarea
                className={`${inputClass} min-h-[64px]`}
                value={outcome}
                maxLength={FOLLOW_UP_OUTCOME_MAX}
                disabled={saving}
                placeholder="e.g. Customer called, visit rebooked for Friday."
                onChange={(event) => setOutcome(event.target.value)}
              />
            </label>
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => setMode("view")}
                className="rounded-lg border border-outline-variant px-3 py-2 font-body text-[13px] font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void send({ action: "complete_missed_follow_up", outcome })}
                className="rounded-lg bg-emerald-700 px-3 py-2 font-body text-[13px] font-semibold text-white disabled:opacity-50"
              >
                {saving ? "Saving…" : "Mark follow-up done"}
              </button>
            </div>
          </>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            {plan && plan.doneAt === null ? (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setMode("complete");
                }}
                className="rounded-lg bg-emerald-700 px-3 py-2 font-body text-[13px] font-semibold text-white"
              >
                Mark follow-up done
              </button>
            ) : null}
            <button
              type="button"
              onClick={startEdit}
              className="rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 font-body text-[13px] font-semibold text-on-surface"
            >
              {!plan ? "Set follow-up" : plan.doneAt === null ? "Change owner or date" : "Reopen follow-up"}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
