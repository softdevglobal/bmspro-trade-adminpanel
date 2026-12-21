export const DEFAULT_AGENT_NAME = "Sophie";
export const DEFAULT_AGENT_VOICE = "aura-2-asteria-en";
export const AGENT_VOICES = [
  { id: "aura-2-asteria-en", label: "Asteria", style: "Feminine" },
  { id: "aura-2-thalia-en", label: "Thalia", style: "Feminine" },
  { id: "aura-2-luna-en", label: "Luna", style: "Feminine" },
  { id: "aura-2-apollo-en", label: "Apollo", style: "Masculine" },
  { id: "aura-2-arcas-en", label: "Arcas", style: "Masculine" },
  { id: "aura-2-aries-en", label: "Aries", style: "Masculine" },
  { id: "aura-2-orion-en", label: "Orion", style: "Masculine" },
  { id: "aura-2-zeus-en", label: "Zeus", style: "Masculine" },
] as const;

export function agentVoiceMedia(voice: (typeof AGENT_VOICES)[number]) {
  const slug = voice.label.toLowerCase();
  return {
    sample: `https://static.deepgram.com/examples/Aura-2-${slug}.wav`,
  };
}

export function agentName(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z][A-Za-z -]{1,23}$/.test(value.trim())
    ? value.trim() : DEFAULT_AGENT_NAME;
}

export function agentVoice(value: unknown): string {
  return typeof value === "string" && AGENT_VOICES.some(voice => voice.id === value)
    ? value : DEFAULT_AGENT_VOICE;
}

/** Rewrites fixed wording that names the default agent. Only for our own words, never for customer data. */
export function withAgentName(text: string, name: unknown): string {
  return text.replace(/\bSophie\b/g, agentName(name));
}
