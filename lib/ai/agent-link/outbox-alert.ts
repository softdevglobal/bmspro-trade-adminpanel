import "server-only";

import { resolveAppBaseUrl } from "@/lib/config/base-url";
import { sendEmail } from "@/lib/email/zeptomail";

import { outboxAlertEmail, type OutboxAlert } from "./outbox";

type Env = Record<string, string | undefined>;

/** AGENT_LINK_ALERT_EMAIL: where failed messages to Command Center are reported. Unset: no alert emails. */
export function outboxAlertAddress(env: Env = process.env): string | null {
  const value = env.AGENT_LINK_ALERT_EMAIL?.trim();
  return value && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value) ? value : null;
}

/** Sends the alert from the system mailbox, or null while alerts are off. */
export function outboxAlertNotifier(env: Env = process.env): ((alert: OutboxAlert) => Promise<boolean>) | null {
  const to = outboxAlertAddress(env);
  if (!to) return null;
  return async (alert) => {
    const base = resolveAppBaseUrl();
    const { subject, htmlBody } = outboxAlertEmail(alert, base ? `${base.replace(/\/+$/, "")}/dashboard/sales` : null);
    return sendEmail({ to, subject, htmlBody });
  };
}
