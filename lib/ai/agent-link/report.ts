import { randomUUID } from "node:crypto";

import type { EmailProvider } from "@/lib/email-integration/types";

import { agentLinkConfig, type AgentLinkConfig } from "./config";
import { deliverWithOutbox, outcomeForStatus, type OutboxStore, type SendOutcome } from "./outbox";
import { LINK_PRODUCT_HEADER, signLinkRequest } from "./signing";

/**
 * Reports a business mailbox change to Command Center's Super Agent:
 * - mailbox.disconnected opens an incident,
 * - mailbox.reconnected resolves it,
 * - mailbox.removed (the owner disconnected it on purpose) closes it.
 * Only ids and codes are sent: never addresses, names or message content. Reporting never blocks or
 * breaks the mailbox flow that called it: it waits at most a few seconds and never throws. A report that
 * cannot reach Command Center is kept in the outbox and retried by /api/cron/agent-link-outbox.
 */
export type MailboxReport = {
  type: "mailbox.disconnected" | "mailbox.reconnected" | "mailbox.removed";
  businessId: string;
  connectionId: string;
  provider: EmailProvider;
  code?: string | null;
};

export type ReportResult = "sent" | "queued" | "disabled" | "skipped" | "failed";

export type ReportDeps = {
  config?: AgentLinkConfig;
  fetcher?: typeof fetch;
  now?: () => Date;
  newId?: () => string;
  outbox?: () => Promise<OutboxStore>;
};

const PROVIDERS: Record<EmailProvider, "google" | "microsoft" | "imap" | "other"> = {
  google: "google", microsoft: "microsoft", imap: "imap", yahoo: "other",
};

export const defaultOutboxStore = async (): Promise<OutboxStore> => (await import("./firestore-outbox")).firestoreOutboxStore;

/** Signs a stored report body now and posts it. Never throws. */
export async function sendAgentLinkEvent(
  body: string,
  deps: { config?: AgentLinkConfig; fetcher?: typeof fetch; now?: () => Date } = {},
): Promise<SendOutcome> {
  const config = deps.config ?? agentLinkConfig();
  if (!config.enabled || !config.eventsSecret || !config.commandCenterUrl) return { result: "retry", code: "DISABLED" };
  try {
    const response = await (deps.fetcher ?? fetch)(`${config.commandCenterUrl}/agent-link/events`, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(4000), body,
      headers: { "Content-Type": "application/json", [LINK_PRODUCT_HEADER]: "trade", ...signLinkRequest(config.eventsSecret, body, deps.now?.() ?? new Date()) },
    });
    return outcomeForStatus(response.status);
  } catch {
    return { result: "retry", code: "NETWORK" };
  }
}

export async function reportMailboxEvent(report: MailboxReport, deps: ReportDeps = {}): Promise<ReportResult> {
  const config = deps.config ?? agentLinkConfig();
  if (!config.enabled) return "disabled";
  if (!config.eventsSecret || !config.commandCenterUrl) return "skipped";
  // Command Center accepts only plain ids and codes; anything else is left out rather than sent.
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(report.businessId)) return "skipped";
  const detail: Record<string, string> = { provider: PROVIDERS[report.provider] ?? "other" };
  if (/^[A-Za-z0-9_:.-]{1,200}$/.test(report.connectionId)) detail.connectionId = report.connectionId;
  if (report.code && /^[A-Za-z0-9_.:-]{1,64}$/.test(report.code)) detail.code = report.code;
  const now = deps.now ?? (() => new Date());
  const eventId = (deps.newId ?? randomUUID)();
  const body = JSON.stringify({
    eventId, type: report.type, product: "trade", businessId: report.businessId, occurredAt: now().toISOString(), detail,
  });
  const result = await deliverWithOutbox(
    // Command Center keeps one mailbox incident per business, so the latest state per business wins.
    { kind: "agent-link-event", eventId, body, supersedeKey: `mailbox:${report.businessId}` },
    { send: (_kind, stored) => sendAgentLinkEvent(stored, { config, ...(deps.fetcher ? { fetcher: deps.fetcher } : {}), now }), store: deps.outbox ?? defaultOutboxStore, now },
  );
  if (result !== "sent") console.warn("[agent-link] Mailbox report not delivered now", { type: report.type, result });
  return result;
}
