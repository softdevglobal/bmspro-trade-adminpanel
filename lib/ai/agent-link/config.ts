import { commandCentreBackendUrl } from "@/lib/commandCentreBackendUrl";

type Env = Readonly<Record<string, string | undefined>>;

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

/** Other Trade secrets a link secret must never reuse. */
const OTHER_SECRETS = [
  "AI_VOICE_BRIDGE_SECRET", "AI_BRIDGE_CONTROL_SIGNING_SECRET", "AI_STAFF_ASSIGNMENT_SECRET", "CRON_SECRET", "EMAIL_CREDENTIALS_KEY",
  "STRIPE_WEBHOOK_SECRET", "BMS_CAREPLUS_MASTER_SECRET", "BMS_NDIS_SECRET",
];

function secret(name: "AGENT_LINK_TRADE_EVENTS_SECRET" | "AGENT_LINK_TRADE_TASKS_SECRET", env: Env): string | null {
  const value = env[name]?.trim() ?? "";
  if (value.length < 32 || /[\r\n]/.test(value) || /REPLACE_|YOUR_/.test(value)) return null;
  const other = name === "AGENT_LINK_TRADE_EVENTS_SECRET" ? "AGENT_LINK_TRADE_TASKS_SECRET" : "AGENT_LINK_TRADE_EVENTS_SECRET";
  if ([other, ...OTHER_SECRETS].some(key => env[key]?.trim() === value)) return null;
  return value;
}

export function agentLinkConfig(env: Env = process.env): AgentLinkConfig {
  let commandCenterUrl: string | null = null;
  try {
    const raw = env.COMMAND_CENTRE_BACKEND_URL ?? env.NEXT_PUBLIC_COMMAND_CENTRE_BACKEND_URL;
    if (raw?.trim()) commandCenterUrl = commandCentreBackendUrl(raw, env.NODE_ENV !== "production");
  } catch {
    commandCenterUrl = null;
  }
  return {
    enabled: env.AGENT_LINK_ENABLED === "true",
    eventsSecret: secret("AGENT_LINK_TRADE_EVENTS_SECRET", env),
    tasksSecret: secret("AGENT_LINK_TRADE_TASKS_SECRET", env),
    commandCenterUrl,
  };
}
