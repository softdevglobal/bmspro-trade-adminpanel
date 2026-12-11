"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth/auth-context";
import { useBusinessProfile, useBusinessProfileActions } from "@/lib/business/use-business-profile";
import { OwnerCallNotifications } from "@/components/owner-call-notifications";
import { AGENT_VOICES, agentVoiceMedia } from "@/lib/ai/agent-identity";
import { AgentVoiceAvatar } from "@/components/agent-voice-avatar";
import { useAgentName } from "@/lib/business/use-agent-name";
import { withAgentName } from "@/lib/ai/agent-identity";
import { AI_PACKAGE_REQUIRED } from "@/lib/ai/package-access-message";
import { AiPackageRequiredNotice } from "@/components/ai-settings-gate";

type Permission = "sophieTalkEnabled" | "sophieLiveListenEnabled" | "sophieMissedCallbacksEnabled" | "sophieInvoiceCallsEnabled";
const options: { key: Permission; label: string; description: string }[] = [
  { key: "sophieTalkEnabled", label: "Talk to Sophie", description: "Use Sophie’s voice assistant from the dashboard." },
  { key: "sophieLiveListenEnabled", label: "Listen live", description: "Listen to Sophie’s active calls for this business." },
  { key: "sophieMissedCallbacksEnabled", label: "Automatic missed-call follow-ups", description: "Allow Sophie to return missed calls automatically when the DID mapping also has automatic callbacks enabled." },
  { key: "sophieInvoiceCallsEnabled", label: "Sophie invoice calls", description: "Allow owner-started calls about overdue invoices. Automatic overdue calls also require the platform rollout switch. Off by default." },
];

export function SophieVoicePermissions() {
  const agentLabel = useAgentName();
  const { user } = useAuth();
  const profile = useBusinessProfile();
  const actions = useBusinessProfileActions();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [hours, setHours] = useState({ start: "09:00", end: "17:00", weekdaysOnly: true });
  const [hoursSaved, setHoursSaved] = useState(false);
  const [agentNameInput, setAgentNameInput] = useState("Sophie");
  const [agentVoiceInput, setAgentVoiceInput] = useState("aura-2-asteria-en");
  const [identitySaved, setIdentitySaved] = useState(false);
  const [playingVoice, setPlayingVoice] = useState<string | null>(null);
  const [sampleError, setSampleError] = useState("");
  const sampleAudio = useRef<HTMLAudioElement | null>(null);
  const playSequence = useRef(0);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => { if (active && profile?.sophieCallingHours) setHours(profile.sophieCallingHours); });
    return () => { active = false; };
  }, [profile?.sophieCallingHours]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setAgentNameInput(profile?.sophieAgentName ?? "Sophie");
      setAgentVoiceInput(profile?.sophieAgentVoice ?? "aura-2-asteria-en");
    });
    return () => { active = false; };
  }, [profile?.sophieAgentName, profile?.sophieAgentVoice]);

  async function save(patch: Record<string, unknown>) {
    if (!user || !profile || saving) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/business/sophie-permissions", {
        method: "PATCH",
        headers: { Authorization: "Bearer " + await user.getIdToken(), "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? `Could not save ${agentLabel} permissions.`);
      actions?.mergeBusinessProfile({
        ...(typeof result.sophieTalkEnabled === "boolean" && { sophieTalkEnabled: result.sophieTalkEnabled }),
        ...(typeof result.sophieAgentName === "string" && { sophieAgentName: result.sophieAgentName }),
        ...(typeof result.sophieAgentVoice === "string" && { sophieAgentVoice: result.sophieAgentVoice }),
        ...(typeof result.sophieLiveListenEnabled === "boolean" && { sophieLiveListenEnabled: result.sophieLiveListenEnabled }),
        ...(typeof result.sophieMissedCallbacksEnabled === "boolean" && { sophieMissedCallbacksEnabled: result.sophieMissedCallbacksEnabled }),
        ...(typeof result.sophieInvoiceCallsEnabled === "boolean" && { sophieInvoiceCallsEnabled: result.sophieInvoiceCallsEnabled }),
        ...(result.sophieCallingHours && { sophieCallingHours: result.sophieCallingHours }),
      });
      setHoursSaved("sophieCallingHours" in result);
      setIdentitySaved("sophieAgentName" in result || "sophieAgentVoice" in result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Could not save ${agentLabel} permissions.`);
    } finally { setSaving(false); }
  }

  async function playSample(voice: (typeof AGENT_VOICES)[number]) {
    const audio = sampleAudio.current;
    if (!audio) return;
    const sequence = ++playSequence.current;
    if (playingVoice === voice.id) {
      audio.pause();
      setPlayingVoice(null);
      return;
    }
    audio.pause();
    audio.src = agentVoiceMedia(voice).sample;
    setSampleError("");
    setPlayingVoice(voice.id);
    try {
      await audio.play();
    } catch {
      if (sequence === playSequence.current) {
        setPlayingVoice(null);
        setSampleError("Could not play this voice sample. Please try again.");
      }
    }
  }

  return (
    <div className="space-y-3">
      <h4 className="font-display text-sm font-semibold text-on-surface">Voice permissions</h4>
      <OwnerCallNotifications />
      <div className="space-y-3 rounded-xl border border-outline-variant px-3 py-3">
        <div className="text-sm font-semibold text-on-surface">Agent name and voice</div>
        <p className="text-xs text-on-surface-variant">The agent uses this name and voice on new calls and voice sessions. Play a sample before choosing.</p>
        <label className="grid gap-1 text-xs text-on-surface-variant">Name
          <input value={agentNameInput} maxLength={24} onChange={event => { setAgentNameInput(event.target.value); setIdentitySaved(false); }}
            className="rounded-lg border border-outline-variant bg-surface px-3 py-2 text-sm text-on-surface" />
        </label>
        <div role="group" aria-label="Agent voice" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {AGENT_VOICES.map(voice => (
            <div key={voice.id} className={`flex items-center gap-2 rounded-xl border p-2 ${agentVoiceInput === voice.id ? "border-primary bg-primary/5" : "border-outline-variant bg-surface"}`}>
              <AgentVoiceAvatar voice={voice} />
              <button type="button" aria-pressed={agentVoiceInput === voice.id}
                aria-label={`Select ${voice.label}, ${voice.style} voice`}
                onClick={() => { setAgentVoiceInput(voice.id); setIdentitySaved(false); }}
                className="min-w-0 flex-1 text-left">
                <span className="block truncate text-sm font-semibold text-on-surface">{voice.label}</span>
                <span className="block text-xs text-on-surface-variant">{voice.style}</span>
              </button>
              <button type="button" aria-label={`${playingVoice === voice.id ? "Stop" : "Play"} ${voice.label} sample`}
                onClick={() => void playSample(voice)}
                className="shrink-0 rounded-lg border border-outline-variant px-2 py-1 text-xs font-semibold text-primary">
                {playingVoice === voice.id ? "Stop" : "Play"}
              </button>
            </div>
          ))}
        </div>
        <audio ref={sampleAudio} preload="none" onEnded={() => setPlayingVoice(null)}
          onError={() => { setPlayingVoice(null); setSampleError("Could not play this voice sample. Please try again."); }} />
        {sampleError && <p role="alert" className="text-xs text-error">{sampleError}</p>}
        <p className="text-xs text-on-surface-variant">Samples are provided by Deepgram. Call quality may sound different over a phone line.</p>
        <button type="button" disabled={!profile || saving || !/^[A-Za-z][A-Za-z -]{1,23}$/.test(agentNameInput.trim())}
          onClick={() => void save({ sophieAgentName: agentNameInput.trim(), sophieAgentVoice: agentVoiceInput })}
          className="rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-on-primary disabled:opacity-50">Save agent identity</button>
        {identitySaved && <p role="status" className="text-xs text-primary">Agent name and voice saved.</p>}
      </div>
      <div className="space-y-3">
        {options.map(({ key, label, description }) => {
          const displayLabel = withAgentName(label, agentLabel);
          const displayDescription = withAgentName(description, agentLabel);
          return (
          <label key={key} className="flex items-center justify-between gap-3 rounded-xl border border-outline-variant px-3 py-3">
            <span>
              <span className="block text-sm font-semibold text-on-surface">{displayLabel}</span>
              <span className="block text-xs text-on-surface-variant">{displayDescription}</span>
            </span>
            <input type="checkbox" role="switch" aria-label={displayLabel} checked={profile?.[key] === true}
              disabled={!profile || saving} onChange={event => void save({ [key]: event.target.checked })}
              className="h-4 w-4 shrink-0 accent-primary disabled:opacity-50" />
          </label>
          );
        })}
        <div className="space-y-3 rounded-xl border border-outline-variant px-3 py-3">
          <div>
            <span className="block text-sm font-semibold text-on-surface">Outbound calling hours</span>
            <span className="block text-xs text-on-surface-variant">Automatic calls use your business timezone ({profile?.timezone ?? "business timezone"}). Outside these hours they wait until the next allowed time.</span>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="grid gap-1 text-xs text-on-surface-variant">From
              <input type="time" value={hours.start} onChange={event => { setHours(current => ({ ...current, start: event.target.value })); setHoursSaved(false); }}
                className="rounded-lg border border-outline-variant bg-surface px-3 py-2 text-sm text-on-surface" />
            </label>
            <label className="grid gap-1 text-xs text-on-surface-variant">Until
              <input type="time" value={hours.end} onChange={event => { setHours(current => ({ ...current, end: event.target.value })); setHoursSaved(false); }}
                className="rounded-lg border border-outline-variant bg-surface px-3 py-2 text-sm text-on-surface" />
            </label>
            <label className="flex items-center gap-2 pb-2 text-sm text-on-surface">
              <input type="checkbox" checked={hours.weekdaysOnly} onChange={event => { setHours(current => ({ ...current, weekdaysOnly: event.target.checked })); setHoursSaved(false); }} />
              Weekdays only
            </label>
            <button type="button" disabled={!profile || saving || hours.start >= hours.end}
              onClick={() => void save({ sophieCallingHours: hours })}
              className="rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-on-primary disabled:opacity-50">
              Save calling hours
            </button>
          </div>
          {hoursSaved && <p role="status" className="text-xs text-primary">Calling hours saved.</p>}
          {hours.start >= hours.end && <p role="alert" className="text-xs text-error">The end time must be later than the start time.</p>}
        </div>
        {saving && <p role="status" className="text-xs text-on-surface-variant">Saving permissions…</p>}
        {error && (error === AI_PACKAGE_REQUIRED ? <AiPackageRequiredNotice /> : <p role="alert" className="text-xs text-error">{error}</p>)}
      </div>
    </div>
  );
}
