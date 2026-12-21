import { commandCentreBackendUrl } from "@/lib/commandCentreBackendUrl";

export type Env = Readonly<Record<string, string | undefined>>;

/**
 * The link between Trade and Command Center's Super Agent. Off unless AGENT_LINK_ENABLED=true.
 * - AGENT_LINK_TRADE_EVENTS_SECRET: Trade signs mailbox reports with it (Command Center has the same value).
 * - AGENT_LINK_TRADE_TASKS_SECRET: Command Center signs tasks to Trade with it (Command Center has the same value).
 * - COMMAND_CENTRE_BACKEND_URL: Command Center's API base, including /api.
 */
export type AgentLinkConfig = {
  enabled: boolean;
  eventsSecret: string | null;
  tasksSecret: string | null;
  commandCenterUrl: string | null;
};

/** Every Trade secret. A signing secret must not have the same value as any other one. */
const KNOWN_SECRETS = [
  "AGENT_LINK_TRADE_EVENTS_SECRET", "AGENT_LINK_TRADE_TASKS_SECRET", "SALES_EVENTS_SECRET_TRADE", "SALES_DEMO_EVENTS_SECRET",
  "AI_VOICE_BRIDGE_SECRET", "AI_BRIDGE_CONTROL_SIGNING_SECRET", "AI_STAFF_ASSIGNMENT_SECRET", "CRON_SECRET", "EMAIL_CREDENTIALS_KEY",
  "STRIPE_WEBHOOK_SECRET", "BMS_CAREPLUS_MASTER_SECRET", "BMS_NDIS_SECRET",
];

/** A secret of 32+ characters, not a placeholder, and not reused by any other Trade secret. Otherwise null. */
export function uniqueSecret(name: string, env: Env): string | null {
  const value = env[name]?.trim() ?? "";
  if (value.length < 32 || /[\r\n]/.test(value) || /REPLACE_|YOUR_/.test(value)) return null;
  if (KNOWN_SECRETS.some(key => key !== name && env[key]?.trim() === value)) return null;
  return value;
}

/** Command Center's API base (including /api), or null when unset or not HTTPS outside development. */
export function commandCenterUrlFromEnv(env: Env): string | null {
  try {
    const raw = env.COMMAND_CENTRE_BACKEND_URL ?? env.NEXT_PUBLIC_COMMAND_CENTRE_BACKEND_URL;
    return raw?.trim() ? commandCentreBackendUrl(raw, env.NODE_ENV !== "production") : null;
  } catch {
    return null;
  }
}

export function agentLinkConfig(env: Env = process.env): AgentLinkConfig {
  return {
    enabled: env.AGENT_LINK_ENABLED === "true",
    eventsSecret: uniqueSecret("AGENT_LINK_TRADE_EVENTS_SECRET", env),
    tasksSecret: uniqueSecret("AGENT_LINK_TRADE_TASKS_SECRET", env),
    commandCenterUrl: commandCenterUrlFromEnv(env),
  };
}
