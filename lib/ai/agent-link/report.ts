import { randomUUID } from "node:crypto";

import type { EmailProvider } from "@/lib/email-integration/types";

import { agentLinkConfig, type AgentLinkConfig } from "./config";
import { LINK_PRODUCT_HEADER, signLinkRequest } from "./signing";

/**
 * Reports a business mailbox change to Command Center's Super Agent, which opens or resolves an incident.
 * Only ids and codes are sent: never addresses, names or message content. Reporting never blocks or
 * breaks the mailbox flow that called it: it waits at most a few seconds and never throws.
 */
export type MailboxReport = {
  type: "mailbox.disconnected" | "mailbox.reconnected";
  businessId: string;
  connectionId: string;
  provider: EmailProvider;
  code?: string | null;
};

export type ReportResult = "sent" | "disabled" | "skipped" | "failed";

const PROVIDERS: Record<EmailProvider, "google" | "microsoft" | "imap" | "other"> = {
  google: "google", microsoft: "microsoft", imap: "imap", yahoo: "other",
};

export async function reportMailboxEvent(
  report: MailboxReport,
  deps: { config?: AgentLinkConfig; fetcher?: typeof fetch; now?: () => Date; newId?: () => string } = {},
): Promise<ReportResult> {
  const config = deps.config ?? agentLinkConfig();
  if (!config.enabled) return "disabled";
  if (!config.eventsSecret || !config.commandCenterUrl) return "skipped";
  // Command Center accepts only plain ids and codes; anything else is left out rather than sent.
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(report.businessId)) return "skipped";
  const detail: Record<string, string> = { provider: PROVIDERS[report.provider] ?? "other" };
  if (/^[A-Za-z0-9_:.-]{1,200}$/.test(report.connectionId)) detail.connectionId = report.connectionId;
  if (report.code && /^[A-Za-z0-9_.:-]{1,64}$/.test(report.code)) detail.code = report.code;
  const now = deps.now?.() ?? new Date();
  const body = JSON.stringify({
    eventId: (deps.newId ?? randomUUID)(), type: report.type, product: "trade", businessId: report.businessId,
    occurredAt: now.toISOString(), detail,
  });
  try {
    const response = await (deps.fetcher ?? fetch)(`${config.commandCenterUrl}/agent-link/events`, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(4000), body,
      headers: { "Content-Type": "application/json", [LINK_PRODUCT_HEADER]: "trade", ...signLinkRequest(config.eventsSecret, body, now) },
    });
    if (response.ok) return "sent";
    console.warn("[agent-link] Mailbox report not accepted", { type: report.type, status: response.status });
    return "failed";
  } catch {
    console.warn("[agent-link] Mailbox report could not reach Command Center", { type: report.type });
    return "failed";
  }
}
