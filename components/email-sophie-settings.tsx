"use client";
import { AI_PACKAGE_REQUIRED } from "@/lib/ai/package-access-message";
import { AiPackageRequiredNotice } from "@/components/ai-settings-gate";

import { useEffect, useState } from "react";

import { EmailKindList } from "@/components/email-kinds";
import { ComplaintPolicySettings } from "@/components/complaint-policy-settings";
import { EmailTemplateList } from "@/components/email-reply-templates";
import { EmailRuleList } from "@/components/email-rules";
import { EmailSenderLists } from "@/components/email-sender-lists";
import { EmailStyleSettings } from "@/components/email-style-settings";
import type { PilotItem } from "@/lib/ai/email/readiness";
import type { EmailStyle } from "@/lib/ai/email/style";
import type { StyleSuggestion } from "@/lib/ai/email/style-learning";
import { EMAIL_KIND_LABELS, KINDS_ALWAYS_ON } from "@/lib/ai/email/labels";
import { useAuth } from "@/lib/auth/auth-context";
import { useBusinessProfile } from "@/lib/business/use-business-profile";
import { formatInPlatformTimeZone } from "@/lib/platform/timezone";
import { useAgentName } from "@/lib/business/use-agent-name";

type Settings = { available: boolean; enabled?: boolean; enabledAt?: number | null; paused?: boolean; summaryHour?: number;
  /** The owner lets Sophie send checked answers from published knowledge herself (§8.4). */
  groundedAutoSend?: boolean;
  conversationBooking?: boolean;
  complaintAcknowledge?: boolean;
  routineMail?: boolean;
  /** What the identity form starts from: the business profile. */
  identityDefaults?: { tradingName: string; senderName: string; replyPhone: string; phoneNeedsSave?: boolean };
  /** What is in place, and what is still missing, before Sophie acts on her own. */
  pilotChecklist?: PilotItem[];
  /** False until every pilot item is set or confirmed: Sophie's own switches wait. */
  pilotReady?: boolean;
  /** How the business appears in replies. Empty lines use the business profile. */
  identity?: { tradingName: string | null; senderName: string | null; replyPhone: string | null; approvedAt: number | null };
  /** False until the platform switches allow it. */
  groundedAutoSendAvailable?: boolean;
  /** False until automatic actions and replies are allowed on the platform. */
  conversationBookingAvailable?: boolean;
  complaintAcknowledgeAvailable?: boolean;
  routineMailAvailable?: boolean;
  /** How many of Sophie's answers the owner has sent as written in a row, out of how many are needed (§8.4). */
  groundedTrial?: { needed: number; sent: number; eligible: boolean } | null; kindsOff?: string[]; style?: EmailStyle;
  /** The owner's own safety reply: its words, the version they last changed, and whether those words are approved. */
  safetyReply?: { version: number; approved: boolean; body: string | null };
  /** The reply exactly as it would be sent, with the signature; null until they write one. */
  safetyReplyText?: string | null;
  /** The platform's suggested wording from this business's name, phone, email and local emergency number. A draft only. */
  safetyReplySuggestion?: string | null;
  /** The owner's usual greeting and sign-off, learnt from their sent email (§8.5). */
  styleSuggestion?: StyleSuggestion | null;
};
type Patch = {
  enabled?: boolean;
  paused?: boolean;
  groundedAutoSend?: boolean;
  conversationBooking?: boolean;
  complaintAcknowledge?: boolean;
  routineMail?: boolean;
  identity?: { tradingName: string; senderName: string; replyPhone: string };
  summaryHour?: number;
  kindOff?: { kind: string; off: boolean };
  style?: { greeting: string; greetingUnknown: string; signOff: string };
  safetyReplyVersion?: number | null;
  safetyReplyBody?: string | null;
};

/** Types the owner may tell Sophie to leave alone, in the order of the labels list. */
const OPTIONAL_KINDS = Object.entries(EMAIL_KIND_LABELS).filter(([kind]) => !KINDS_ALWAYS_ON.includes(kind));

const hourLabel = (hour: number) => `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 ? "am" : "pm"}`;

/**
 * What must be in place before Sophie acts on her own. Nothing is ticked by hand: each item is read from the business's
 * settings and profile, or from its published knowledge (where Sophie finds her answers). To tick one, fill it in there.
 */
function PilotChecklist({ items, ready }: { items: PilotItem[] | undefined; ready: boolean }) {
  const agentLabel = useAgentName();
  if (!items) return null;
  const left = items.filter((item) => !item.done).length;
  return (
    <details className="rounded-xl border border-outline-variant px-3 py-3" open={!ready}>
      <summary className="cursor-pointer text-sm font-semibold text-on-surface">{`Before ${agentLabel} acts on her own `}{ready ? "(all set)" : `(${left} to go)`}
      </summary>
      <p className="mt-1 text-xs text-on-surface-variant">{`${agentLabel} never guesses. Until each of these is in place, she only drafts replies for you to send, and the switches below that let her act alone stay off.`}</p>
      <ul className="mt-2 space-y-2">
        {items.map((item) => (
          <li key={item.id} className="flex items-start gap-2 text-[13px] text-on-surface">
            <span aria-hidden className={`mt-0.5 inline-block h-4 w-4 shrink-0 rounded-full border text-center text-[10px] leading-[14px] ${item.done ? "border-primary bg-primary text-on-primary" : "border-outline-variant"}`}>{item.done ? "✓" : ""}</span>
            <span>
              <span className="block font-semibold">{item.label}</span>
              <span className="block text-xs text-on-surface-variant">{item.done ? (item.how === "knowledge" ? `Found in your published knowledge, so ${agentLabel} can use it.` : "Set.") : item.hint}</span>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * How the business appears in Sophie's replies: the trading name, the sender name customers see in their inbox and the
 * phone number replies may quote. The form starts from the business profile; change a line only if replies should show
 * something different. A line left the same as the profile keeps following the profile. The connected mailbox's own
 * account name is never shown to customers.
 */
function IdentityEditor({ identity, defaults, saving, onSave }: {
  identity: Settings["identity"];
  defaults: Settings["identityDefaults"];
  saving: boolean;
  onSave: (identity: { tradingName: string; senderName: string; replyPhone: string }) => void;
}) {
  const start = { tradingName: defaults?.tradingName ?? "", senderName: defaults?.senderName ?? "", replyPhone: defaults?.replyPhone ?? "" };
  const [tradingName, setTradingName] = useState(identity?.tradingName ?? start.tradingName);
  const [senderName, setSenderName] = useState(identity?.senderName ?? start.senderName);
  const [replyPhone, setReplyPhone] = useState(identity?.replyPhone ?? start.replyPhone);
  const input = "rounded-lg border border-outline-variant bg-surface px-3 py-2 text-[13px] text-on-surface";
  // Unchanged from the business profile means "follow the profile" (saved as empty).
  const keep = (value: string, original: string) => (value.trim() === original.trim() ? "" : value);
  // A profile number that can't be a local one is only quoted in replies once it is saved here.
  const phoneNeedsSave = defaults?.phoneNeedsSave === true && identity?.replyPhone == null;
  return (
    <div className="space-y-2 rounded-xl border border-outline-variant px-3 py-3">
      <span className="block text-sm font-semibold text-on-surface">How replies show your business</span>
      <span className="block text-xs text-on-surface-variant">
        Filled in from your business profile. Change a line only if replies should show something different. Customers never see the name of the account your mailbox is connected with.
      </span>
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="grid gap-1 text-[12px] text-on-surface-variant">Trading name
          <input className={input} maxLength={80} value={tradingName} disabled={saving} onChange={(event) => setTradingName(event.target.value)} />
        </label>
        <label className="grid gap-1 text-[12px] text-on-surface-variant">Sender name in their inbox
          <input className={input} maxLength={60} value={senderName} disabled={saving} onChange={(event) => setSenderName(event.target.value)} />
        </label>
        <label className="grid gap-1 text-[12px] text-on-surface-variant">Phone number to quote
          <input className={input} maxLength={30} value={replyPhone} disabled={saving} onChange={(event) => setReplyPhone(event.target.value)} />
          {phoneNeedsSave ? <span className="text-[11px] text-on-surface-variant">This isn&apos;t a local number, so replies only quote it once you save it here.</span> : null}
        </label>
      </div>
      <button type="button" disabled={saving}
        onClick={() => onSave({ tradingName: keep(tradingName, start.tradingName), senderName: keep(senderName, start.senderName), replyPhone: phoneNeedsSave ? replyPhone : keep(replyPhone, start.replyPhone) })}
        className="rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-on-primary disabled:opacity-50">Save how replies show your business</button>
    </div>
  );
}

/**
 * Settings → Sophie: the switch for Sophie sorting new email, and Pause
 * (docs/sophie-email-learning-and-auto-reply.md §16). Hidden until the platform switches are on.
 * Also the sender lists, the types Sophie leaves alone, and the rules she learnt (step 7).
 */
export function EmailSophieSettings() {
  const agentLabel = useAgentName();
  const { user } = useAuth();
  const profile = useBusinessProfile();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/ai/email/settings", {
          headers: { Authorization: "Bearer " + await user.getIdToken() },
        });
        const result = await response.json();
        if (!cancelled) {
          setSettings(response.ok ? result : { available: false });
          if (result.code === "AI_PACKAGE_REQUIRED") setError(AI_PACKAGE_REQUIRED);
        }
      } catch {
        if (!cancelled) setSettings({ available: false });
      }
    })();
    return () => { cancelled = true; };
  }, [user]);

  async function save(patch: Patch) {
    if (!user || saving) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/ai/email/settings", {
        method: "PATCH",
        headers: { Authorization: "Bearer " + await user.getIdToken(), "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? `Could not save ${agentLabel}'s email settings.`);
      // PATCH sends the safety wording back only when it changed; otherwise keep the one already shown.
      // A saved style answers the suggestion; "Not now" is a separate call.
      setSettings((current) => ({
        ...result,
        safetyReplyText: "safetyReplyText" in result ? result.safetyReplyText : current?.safetyReplyText ?? null,
        // PATCH answers don't carry the suggestion; keep the one already loaded.
        safetyReplySuggestion: current?.safetyReplySuggestion ?? null,
        styleSuggestion: patch.style ? null : current?.styleSuggestion ?? null,
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Could not save ${agentLabel}'s email settings.`);
    } finally {
      setSaving(false);
    }
  }

  async function dismissStyle() {
    if (!user) return;
    setSettings((current) => (current ? { ...current, styleSuggestion: null } : current));
    await fetch("/api/ai/email/style-suggestion", { method: "DELETE", headers: { Authorization: "Bearer " + await user.getIdToken() } }).catch(() => undefined);
  }

  if (error === AI_PACKAGE_REQUIRED) return <AiPackageRequiredNotice />;
  if (!settings?.available) return null;
  const since = settings.enabled && settings.enabledAt
    ? formatInPlatformTimeZone(settings.enabledAt, { dateStyle: "medium", timeStyle: "short" }, profile?.timezone)
    : null;

  return (
    <div className="space-y-3 border-t border-outline-variant/50 pt-5">
      <h4 className="font-display text-sm font-semibold text-on-surface">Email</h4>
      <label className="flex items-center justify-between gap-3 rounded-xl border border-outline-variant px-3 py-3">
        <span>
          <span className="block text-sm font-semibold text-on-surface">{`${agentLabel} sorts new email`}</span>
          <span className="block text-xs text-on-surface-variant">
            {since
              ? `On since ${since}. Only email that arrives after this is sorted.`
              : `${agentLabel} sorts email that arrives after you switch this on, and asks you what to do. Email you already have is left alone. Needs a connected mailbox with inbox access.`}
          </span>
        </span>
        <input type="checkbox" role="switch" aria-label={`${agentLabel} sorts new email`} checked={settings.enabled === true}
          disabled={saving} onChange={event => void save({ enabled: event.target.checked })}
          className="h-4 w-4 shrink-0 accent-primary disabled:opacity-50" />
      </label>
      {settings.enabled && settings.groundedAutoSendAvailable && (
        <label className="flex items-center justify-between gap-3 rounded-xl border border-outline-variant px-3 py-3">
          <span>
            <span className="block text-sm font-semibold text-on-surface">{`${agentLabel} answers general questions herself`}</span>
            <span className="block text-xs text-on-surface-variant">{`When someone asks about your services, areas or policies and your published knowledge covers it, ${agentLabel} sends the answer without asking you. She only uses what you published, checks every sentence, and replies at most 5 times a day in one conversation, at any time of day. If your knowledge doesn't cover it, or she isn't sure, it comes to you as a card. Pause stops it at once.`}</span>
            {settings.groundedTrial && !settings.groundedAutoSend ? (
              <span className="mt-1 block text-xs font-semibold text-on-surface">
                {settings.groundedTrial.eligible
                  ? `You've sent her last ${settings.groundedTrial.needed} answers as written. You can let her answer herself now.`
                  : `First, send her answers as written from the ${agentLabel} tab: ${settings.groundedTrial.sent} of ${settings.groundedTrial.needed} in a row so far. Only cards marked "Answer from your knowledge" count.`}
              </span>
            ) : null}
          </span>
          <input type="checkbox" role="switch" aria-label={`${agentLabel} answers general questions herself`} checked={settings.groundedAutoSend === true}
            disabled={saving || (settings.groundedAutoSend !== true && (settings.groundedTrial?.eligible !== true || settings.pilotReady === false))} onChange={event => void save({ groundedAutoSend: event.target.checked })}
            className="h-4 w-4 shrink-0 accent-primary disabled:opacity-50" />
        </label>
      )}
      {settings.enabled && settings.conversationBookingAvailable && (
        <label className="flex items-center justify-between gap-3 rounded-xl border border-outline-variant px-3 py-3">
          <span>
            <span className="block text-sm font-semibold text-on-surface">{`${agentLabel} books requests from conversations`}</span>
            <span className="block text-xs text-on-surface-variant">{`When a customer asks for a visit or a job, ${agentLabel} replies asking for anything missing (name, phone, the work, the address), then saves the customer, adds a pending site inspection or job request and offers free times. She also answers “when are you free?” with your free times. You still confirm every visit, unless you allow ${agentLabel} to assign staff and confirm bookings under Booking authority: then she books a free, qualified technician. Only for known customers or email that passed your mail provider's checks, at most 20 a day. Quote-only requests and complaints always come to you.`}</span>
          </span>
          <input type="checkbox" role="switch" aria-label={`${agentLabel} books requests from conversations`} checked={settings.conversationBooking === true}
            disabled={saving || (settings.conversationBooking !== true && settings.pilotReady === false)} onChange={event => void save({ conversationBooking: event.target.checked })}
            className="h-4 w-4 shrink-0 accent-primary disabled:opacity-50" />
        </label>
      )}
      {settings.enabled && settings.routineMailAvailable && (
        <label className="flex items-center justify-between gap-3 rounded-xl border border-outline-variant px-3 py-3">
          <span>
            <span className="block text-sm font-semibold text-on-surface">{`${agentLabel} files routine mail herself`}</span>
            <span className="block text-xs text-on-surface-variant">
              Promotions go to your Advertising folder and are marked read; supplier notices are marked read; automatic notices (bank statements, system emails)
              are left alone. Nothing is sent to anyone and nothing is added to your records. Anything that looks risky, and everything about a customer, still comes to you.
            </span>
          </span>
          <input type="checkbox" role="switch" aria-label={`${agentLabel} files routine mail herself`} checked={settings.routineMail === true}
            disabled={saving} onChange={event => void save({ routineMail: event.target.checked })}
            className="h-4 w-4 shrink-0 accent-primary disabled:opacity-50" />
        </label>
      )}
      {settings.enabled && settings.complaintAcknowledgeAvailable && (
        <label className="flex items-center justify-between gap-3 rounded-xl border border-outline-variant px-3 py-3">
          <span>
            <span className="block text-sm font-semibold text-on-surface">{`${agentLabel} acknowledges complaints herself`}</span>
            <span className="block text-xs text-on-surface-variant">{`For a complaint about lateness, a missed visit, unfinished or repeated work, quality, or no update, ${agentLabel} sends the short "sorry to hear that, I've passed it on, we'll get back to you by..." reply, opens a complaint case from your records and tells you at once. She never admits fault, offers a visit, a refund or a discount. Complaints about damage, conduct, billing or safety, and anything unclear, always come to you.`}</span>
          </span>
          <input type="checkbox" role="switch" aria-label={`${agentLabel} acknowledges complaints herself`} checked={settings.complaintAcknowledge === true}
            disabled={saving || (settings.complaintAcknowledge !== true && settings.pilotReady === false)} onChange={event => void save({ complaintAcknowledge: event.target.checked })}
            className="h-4 w-4 shrink-0 accent-primary disabled:opacity-50" />
        </label>
      )}
      {settings.enabled && <PilotChecklist items={settings.pilotChecklist} ready={settings.pilotReady !== false} />}
      {settings.enabled && <IdentityEditor identity={settings.identity} defaults={settings.identityDefaults} saving={saving} onSave={(identity) => void save({ identity })} />}
      {settings.enabled && (
        <label className="flex items-center justify-between gap-3 rounded-xl border border-outline-variant px-3 py-3">
          <span>
            <span className="block text-sm font-semibold text-on-surface">{`Pause ${agentLabel}'s email actions`}</span>
            <span className="block text-xs text-on-surface-variant">{`Stops everything ${agentLabel} hasn't done yet, straight away. She keeps sorting so nothing is missed.`}</span>
          </span>
          <input type="checkbox" role="switch" aria-label={`Pause ${agentLabel}'s email actions`} checked={settings.paused === true}
            disabled={saving} onChange={event => void save({ paused: event.target.checked })}
            className="h-4 w-4 shrink-0 accent-primary disabled:opacity-50" />
        </label>
      )}
      {settings.enabled && (
        <label className="flex items-center justify-between gap-3 rounded-xl border border-outline-variant px-3 py-3">
          <span>
            <span className="block text-sm font-semibold text-on-surface">Daily email summary</span>
            <span className="block text-xs text-on-surface-variant">{`A push and a page under Emails → ${agentLabel}, once a day in your business time zone.`}</span>
          </span>
          <select value={settings.summaryHour ?? 17} disabled={saving} aria-label="Daily email summary time"
            onChange={event => void save({ summaryHour: Number(event.target.value) })}
            className="rounded-lg border border-outline-variant bg-surface px-2 py-1.5 text-sm text-on-surface">
            {Array.from({ length: 24 }, (_, hour) => <option key={hour} value={hour}>{hourLabel(hour)}</option>)}
          </select>
        </label>
      )}
      {settings.enabled && <EmailSenderLists />}
      {settings.enabled && <EmailRuleList />}
      {settings.enabled && <EmailKindList />}
      {settings.enabled && <EmailTemplateList />}
      {settings.enabled && <ComplaintPolicySettings />}
      {settings.enabled && settings.safetyReply && (
        <SafetyReplyEditor
          key={settings.safetyReply.version}
          safetyReply={settings.safetyReply}
          preview={settings.safetyReplyText ?? null}
          suggestion={settings.safetyReplySuggestion ?? null}
          saving={saving}
          onSave={(patch) => save(patch)}
        />
      )}
      {settings.enabled && settings.style && settings.styleSuggestion && (
        <div className="space-y-2 rounded-xl border border-teal-200 bg-teal-50/60 px-3 py-3">
          <p className="text-sm font-semibold text-on-surface">{`${agentLabel} noticed how you write`}</p>
          <p className="text-xs text-on-surface-variant">
            From your last {settings.styleSuggestion.samples} emails, you usually start with “{settings.styleSuggestion.greeting}” (or “{settings.styleSuggestion.greetingUnknown}” without a name) and sign off with “{settings.styleSuggestion.signOff}{`”. ${agentLabel} only kept those two lines, nothing else from your email. Use them in her replies?`}</p>
          <div className="flex gap-2">
            <button type="button" disabled={saving}
              onClick={() => void save({ style: { greeting: settings.styleSuggestion!.greeting, greetingUnknown: settings.styleSuggestion!.greetingUnknown, signOff: settings.styleSuggestion!.signOff } })}
              className="inline-flex h-9 items-center rounded-lg bg-primary px-3 text-[13px] font-semibold text-on-primary disabled:opacity-50">Use these</button>
            <button type="button" disabled={saving}
              onClick={() => void dismissStyle()}
              className="inline-flex h-9 items-center rounded-lg border border-outline-variant bg-white px-3 text-[13px] font-semibold text-on-surface disabled:opacity-50">Not now</button>
          </div>
        </div>
      )}
      {settings.enabled && settings.style && (
        <EmailStyleSettings key={settings.style.version} style={settings.style} saving={saving} onSave={(style) => save({ style })} />
      )}
      {settings.enabled && (
        <details className="rounded-xl border border-outline-variant px-3 py-3">
          <summary className="cursor-pointer text-sm font-semibold text-on-surface">{`Email ${agentLabel} leaves alone`}</summary>
          <p className="mt-1 text-xs text-on-surface-variant">{`Ticked types stay in your inbox: ${agentLabel} doesn't ask about them or act on them. She still tells you if one looks like a complaint, a payment or something risky.`}</p>
          <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
            {OPTIONAL_KINDS.map(([kind, label]) => (
              <label key={kind} className="flex items-center gap-2 text-[13px] text-on-surface">
                <input type="checkbox" className="accent-primary" disabled={saving}
                  checked={settings.kindsOff?.includes(kind) ?? false}
                  onChange={event => void save({ kindOff: { kind, off: event.target.checked } })} />
                {label}
              </label>
            ))}
          </div>
        </details>
      )}
      {saving && <p role="status" className="text-xs text-on-surface-variant">Saving…</p>}
      {error && <p role="alert" className="text-xs text-error">{error}</p>}
    </div>
  );
}

const SAFETY_MAX = 1000;

/**
 * The owner's own safety reply (§10.5). Nothing is built in: they write what to do right now, their local
 * emergency number and how to reach them. Sophie sends it straight away to a safety email only after they
 * approve those exact words; changing the words withdraws the approval until they approve again.
 */
function SafetyReplyEditor({ safetyReply, preview, suggestion, saving, onSave }: {
  safetyReply: { version: number; approved: boolean; body: string | null };
  preview: string | null;
  /** The platform's suggested wording, a draft for the owner to read and change. */
  suggestion: string | null;
  saving: boolean;
  onSave: (patch: Patch) => Promise<void>;
}) {
  const agentLabel = useAgentName();
  const saved = safetyReply.body ?? "";
  // The parent remounts this with the saved version as its key, so a save starts a fresh draft.
  const [draft, setDraft] = useState(saved);
  const changed = draft.trim() !== saved.trim();

  return (
    <div className="space-y-2 rounded-xl border border-rose-200 px-3 py-3">
      <p className="text-sm font-semibold text-on-surface">Safety reply</p>
      <p className="text-xs text-on-surface-variant">{`When an email says something is dangerous right now (sparks, gas, water near electrics, someone hurt), ${agentLabel} tells you at once.`}{safetyReply.approved
          ? " She also sends your reply below straight away, at any hour, because waiting could be dangerous."
          : " Write your reply and approve it, and she'll also send it straight away, at any hour. Until then she sends nothing."}
        {" "}{`Write it in your own words: what to do right now, your local emergency number, and how to reach you. ${agentLabel} never says anything is safe.`}</p>
      {suggestion && draft.trim() !== suggestion.trim() ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={saving} onClick={() => setDraft(suggestion)}
            className="inline-flex h-8 items-center rounded-lg border border-outline-variant px-3 text-[12px] font-semibold text-on-surface disabled:opacity-50">
            Use suggested wording
          </button>
          <span className="text-[11px] text-on-surface-variant">Filled from your business name, phone and email, with your local emergency number. Check it, change anything, then save.</span>
        </div>
      ) : null}
      <label className="block">
        <span className="sr-only">Your safety reply</span>
        <textarea
          value={draft}
          maxLength={SAFETY_MAX}
          rows={5}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="What should someone do right now if something is unsafe? Include your local emergency number and how to reach you."
          className="w-full rounded-lg border border-outline-variant bg-surface px-3 py-2 font-body text-[13px] text-on-surface"
        />
        <span className="block text-right text-[11px] text-on-surface-variant">{draft.length}/{SAFETY_MAX}</span>
      </label>
      {changed ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={saving || draft.trim().length < 20}
            onClick={() => void onSave({ safetyReplyBody: draft })}
            className="inline-flex h-9 items-center rounded-lg bg-primary px-3 text-[13px] font-semibold text-on-primary disabled:opacity-50">
            Save safety reply
          </button>
          <button type="button" disabled={saving} onClick={() => setDraft(saved)}
            className="inline-flex h-9 items-center rounded-lg border border-outline-variant px-3 text-[13px] font-semibold text-on-surface disabled:opacity-50">
            Cancel
          </button>
          {safetyReply.approved ? <p className="w-full text-[11px] text-on-surface-variant">{`Saving new words stops ${agentLabel} sending it until you approve them.`}</p> : null}
        </div>
      ) : saved ? (
        <>
          {preview ? (
            <>
              <p className="text-[12px] font-semibold text-on-surface">Exactly what the customer gets:</p>
              <pre className="whitespace-pre-wrap rounded-lg bg-surface-container-low px-3 py-2 font-body text-[12px] text-on-surface-variant">{preview}</pre>
            </>
          ) : (
            <p className="text-xs text-error">Add your business name under Settings first: the reply is signed with it.</p>
          )}
          <button type="button" disabled={saving || (!safetyReply.approved && !preview)}
            onClick={() => void onSave({ safetyReplyVersion: safetyReply.approved ? null : safetyReply.version })}
            className={safetyReply.approved
              ? "inline-flex h-9 items-center rounded-lg border border-outline-variant px-3 text-[13px] font-semibold text-on-surface disabled:opacity-50"
              : "inline-flex h-9 items-center rounded-lg bg-primary px-3 text-[13px] font-semibold text-on-primary disabled:opacity-50"}>
            {safetyReply.approved ? "Stop sending it" : "Approve this safety reply"}
          </button>
        </>
      ) : null}
    </div>
  );
}
