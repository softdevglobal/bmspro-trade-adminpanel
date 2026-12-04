"use client";

import { useEffect, useRef, useState } from "react";

import { ComplaintCases } from "@/components/complaint-case-card";
import { EmailDailySummary } from "@/components/email-daily-summary";
import { EmailDecisionCard, type CardChoiceBody, type PickOption } from "@/components/email-decision-card";
import { EmailTemplateOffers } from "@/components/email-reply-templates";
import { EmailRuleOffers } from "@/components/email-rules";
import { EmailSophieActivity } from "@/components/email-sophie-activity";
import { useAuth } from "@/lib/auth/auth-context";
import type { CardView } from "@/lib/ai/email/cards";
import { VOICE_HEADER, voiceWrittenReplies } from "@/lib/ai/email/voice-approvals";
import { sophieQueueVoice, type VoiceDone } from "@/lib/ai/owner-call/owner-sophie-email";
import type { EmailAction } from "@/lib/ai/email/types";
import { useAgentName } from "@/lib/business/use-agent-name";

type User = NonNullable<ReturnType<typeof useAuth>["user"]>;

/** How often the open Sophie tab looks for new and newly sorted email. */
export const SOPHIE_REFRESH_MS = 20_000;
/** "Done recently" and the offers are re-read on every third look (about a minute), or at once when the cards change. */
const SLOW_EVERY = 3;

type Queue = {
  available: boolean;
  enabled?: boolean;
  paused?: boolean;
  cards?: CardView[];
  kinds?: { kind: string; label: string }[];
  actions?: { action: EmailAction; label: string }[];
  /** The owner let Sophie assign staff and confirm bookings: a request is booked when a technician is free. */
  sophieBooks?: boolean;
};

async function sophieApi<T>(user: User, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { Authorization: "Bearer " + await user.getIdToken(), "Content-Type": "application/json", ...(init.headers as Record<string, string> | undefined) },
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Something went wrong.");
  return result as T;
}

/** Whether Sophie's email sorting is switched on for the platform (for showing the Sophie tab). */
export function useSophieEmailAvailable(): boolean {
  const { user } = useAuth();
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void sophieApi<{ available: boolean }>(user, "/api/ai/email/settings")
      .then((result) => { if (!cancelled) setAvailable(result.available === true); })
      .catch(() => { if (!cancelled) setAvailable(false); });
    return () => { cancelled = true; };
  }, [user]);
  return available;
}

/**
 * Emails → Sophie (docs/sophie-email-learning-and-auto-reply.md §6.1, §6.4): the emails waiting for
 * the owner, the Pause button, and the latest daily summary.
 */
export function EmailSophieQueue({ onEmailCustomer }: { onEmailCustomer: (email: string) => void }) {
  const agentLabel = useAgentName();
  const { user } = useAuth();
  const [queue, setQueue] = useState<Queue | null>(null);
  const [version, setVersion] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  /** Bumped after each answer, so "Done recently" shows what Sophie did with it. */
  const [decided, setDecided] = useState(0);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  /** While an answer is being saved, a look-up must not put the card back. */
  const busyRef = useRef<string | null>(null);
  useEffect(() => { busyRef.current = busyId; }, [busyId]);
  const watching = !!user && queue?.available === true && queue.enabled === true;

  // New email shows up by itself: every 20 seconds while this tab is on screen, and at once when you come
  // back to it. Quiet: no loading state, a card you are filling in keeps what you typed, and nothing
  // changes while an answer is being saved.
  useEffect(() => {
    if (!user || !watching) return;
    let cancelled = false;
    let looks = 0;
    let lastIds = "";
    const look = async () => {
      if (cancelled || document.hidden || busyRef.current !== null) return;
      try {
        const result = await sophieApi<Queue>(user, "/api/ai/email/cards");
        if (cancelled || busyRef.current !== null) return;
        const ids = (result.cards ?? []).map((card) => card.triageId).join(",");
        setQueue(result);
        looks += 1;
        if (ids !== lastIds || looks % SLOW_EVERY === 0) setDecided((value) => value + 1);
        lastIds = ids;
      } catch {
        // A failed look is not shown: the next one tries again.
      }
    };
    const timer = window.setInterval(() => void look(), SOPHIE_REFRESH_MS);
    const onVisible = () => { if (!document.hidden) void look(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [user, watching]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void (async () => {
      try {
        const result = await sophieApi<Queue>(user, "/api/ai/email/cards");
        if (!cancelled) setQueue(result);
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : `Could not load ${agentLabel}'s questions.`);
      }
    })();
    return () => { cancelled = true; };
  }, [user, version, agentLabel]);

  async function decide(card: CardView, choice: CardChoiceBody): Promise<VoiceDone> {
    if (!user) return { ok: false, message: "Sign in again." };
    setBusyId(card.triageId);
    setError("");
    setNotice("");
    try {
      const result = await sophieApi<{ actionsStatus: string; sameInARow: number; ruleOffer: unknown }>(
        user,
        `/api/ai/email/cards/${card.triageId}/decide`,
        {
          method: "POST", body: JSON.stringify(choice),
          ...(choice.choice === "confirm" && choice.editedReply && voiceWrittenReplies.has(choice.editedReply.body) ? { headers: { [VOICE_HEADER]: "1" } } : {}),
        },
      );
      const repeat = result.ruleOffer
        ? ` ${agentLabel} has a question for you about emails like this one, above.`
        : result.sameInARow > 1 ? ` You've answered emails like this the same way ${result.sameInARow} times in a row.` : "";
      setNotice(result.actionsStatus === "pending"
        ? `Saved.${repeat} ${agentLabel} is doing it now; see "Done recently" below.`
        : `Thanks, ${agentLabel} has learnt from that.${repeat}`);
      setQueue((current) => current ? { ...current, cards: current.cards?.filter((item) => item.triageId !== card.triageId) } : current);
      // The runner works in the background: look again shortly.
      setDecided((value) => value + 1);
      window.setTimeout(() => setDecided((value) => value + 1), 4000);
      return { ok: true, message: result.actionsStatus === "pending" ? `Saved. ${agentLabel} is doing it now.` : `Saved. ${agentLabel} has learnt from it.` };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not save your answer.";
      setError(message);
      setVersion((value) => value + 1);
      return { ok: false, message };
    } finally {
      setBusyId(null);
    }
  }

  async function setPaused(paused: boolean): Promise<VoiceDone> {
    if (!user) return { ok: false, message: "Sign in again." };
    setError("");
    try {
      const result = await sophieApi<{ paused: boolean }>(user, "/api/ai/email/settings", { method: "PATCH", body: JSON.stringify({ paused }) });
      setQueue((current) => current ? { ...current, paused: result.paused } : current);
      return { ok: true, message: result.paused ? `Paused. ${agentLabel} keeps sorting; the owner presses Resume to start again.` : "Resumed." };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not change Pause.";
      setError(message);
      return { ok: false, message };
    }
  }

  // Talk to Sophie reads and answers the cards through sophieQueueVoice (lib/ai/owner-call/owner-sophie-email.ts).
  const live = useRef({ queue, error, setPaused });
  useEffect(() => { live.current = { queue, error, setPaused }; });
  useEffect(() => sophieQueueVoice.register({
    state() {
      const value = live.current.queue;
      return {
        loading: !value && !live.current.error, enabled: value?.available === true && value.enabled === true, paused: value?.paused === true,
        cards: value?.cards ?? [], kinds: (value?.kinds ?? []).map((item) => ({ value: item.kind, label: item.label })), actions: value?.actions ?? [],
      };
    },
    pause: () => live.current.setPaused(true),
    refresh: () => { setDecided((value) => value + 1); setVersion((value) => value + 1); },
  }), []);

  if (!queue) {
    return error
      ? <p role="alert" className="text-[13px] text-error">{error}</p>
      : <div className="h-24 animate-pulse rounded-2xl bg-surface-container-low" aria-busy="true" />;
  }
  if (!queue.available) return <p className="text-[13px] text-on-surface-variant">{`${agentLabel}'s email sorting isn't switched on yet.`}</p>;
  if (!queue.enabled) {
    return <p className="text-[13px] text-on-surface-variant">{`Switch on “${agentLabel} sorts new email” in Settings → ${agentLabel} settings, and she'll start with the next email that arrives.`}</p>;
  }

  const cards = queue.cards ?? [];
  const kinds: PickOption<string>[] = (queue.kinds ?? []).map((item) => ({ value: item.kind, label: item.label }));
  return (
    <div className="space-y-4">
      <div className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 ${queue.paused ? "border-amber-300 bg-amber-50" : "border-outline-variant/60 bg-surface-container-low/70"}`}>
        <p className="text-[13px] text-on-surface">
          {queue.paused
            ? `${agentLabel}'s email actions are paused. She keeps sorting so nothing is missed.`
            : `${cards.length === 0 ? "Nothing" : cards.length} waiting for you. This list updates by itself.`}
        </p>
        <button type="button" onClick={() => void setPaused(!queue.paused)}
          className="inline-flex h-9 items-center rounded-lg border border-outline-variant bg-white px-3 text-[13px] font-semibold text-on-surface">
          {queue.paused ? "Resume" : "Pause"}
        </button>
      </div>

      {notice ? <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12px] text-emerald-800">{notice}</p> : null}
      {error ? <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">{error}</p> : null}

      <ComplaintCases refreshKey={decided} />

      <EmailRuleOffers refreshKey={decided} />
      <EmailTemplateOffers refreshKey={decided} />

      {cards.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-outline-variant/60 px-5 py-8 text-center text-[13px] text-on-surface-variant">
          No questions right now. New email that needs you will show up here.
        </p>
      ) : (
        <ul className="space-y-3">
          {cards.map((card) => (
            <li key={card.triageId} data-voice-id={card.triageId} className="rounded-2xl">
              <EmailDecisionCard
                card={card}
                kinds={kinds}
                actions={queue.actions ?? []}
                sophieBooks={queue.sophieBooks === true}
                busy={busyId === card.triageId}
                onDecide={(choice) => decide(card, choice)}
                onPreviewReply={(template, details) => user
                  ? sophieApi<{ subject: string; body: string }>(user, `/api/ai/email/cards/${card.triageId}/reply-preview`, { method: "POST", body: JSON.stringify({ template, details }) })
                  : Promise.reject(new Error("Sign in again."))}
                onEmailCustomer={onEmailCustomer}
              />
            </li>
          ))}
        </ul>
      )}

      <EmailSophieActivity refreshKey={decided} />
      <EmailDailySummary />
    </div>
  );
}
