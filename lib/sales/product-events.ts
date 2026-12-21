import { createHash } from "node:crypto";

import { commandCenterUrlFromEnv, type Env, uniqueSecret } from "@/lib/ai/agent-link/config";
import { defaultOutboxStore } from "@/lib/ai/agent-link/report";
import { deliverWithOutbox, outcomeForStatus, type OutboxStore, type SendOutcome } from "@/lib/ai/agent-link/outbox";
import { linkSignature } from "@/lib/ai/agent-link/signing";

/**
 * Signed product events from Trade to Command Center's Sales pipeline (command-center-backend
 * docs/sales-events.md). They are the only way a lead reaches "paid" or "active".
 *
 * - trial.started: the owner of a business on a free trial activated their account.
 * - subscription.paid: Stripe paid the subscription's first invoice (billing reason subscription_create).
 * - account.active: Stripe paid the first renewal (billing reason subscription_cycle).
 *
 * Off unless SALES_EVENTS_ENABLED=true. Sent only for a business linked to a lead (salesLeadRef), by its
 * sign-up link or by a super admin. The event id is fixed for a business, lead and type, so a retry or a
 * repeat is dropped by Command Center as a duplicate.
 */
export const SALES_EVENT_TYPES = ["trial.started", "subscription.paid", "account.active"] as const;
export type SalesEventType = (typeof SALES_EVENT_TYPES)[number];

/** Where each event is recorded on the business (Firestore field paths cannot contain dots). */
export const SALES_EVENT_KEYS: Record<SalesEventType, "trial" | "paid" | "active"> = {
  "trial.started": "trial", "subscription.paid": "paid", "account.active": "active",
};

export const LEAD_REF_PATTERN = /^[a-f0-9]{64}$/;
const BUSINESS_REF_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export type SalesEventsConfig = { enabled: boolean; secret: string | null; commandCenterUrl: string | null };

/** SALES_EVENTS_SECRET_TRADE must equal Command Center's value, be 32+ characters and be used for nothing else. */
export function salesEventsConfig(env: Env = process.env): SalesEventsConfig {
  return {
    enabled: env.SALES_EVENTS_ENABLED === "true",
    secret: uniqueSecret("SALES_EVENTS_SECRET_TRADE", env),
    commandCenterUrl: commandCenterUrlFromEnv(env),
  };
}

/** A lead id from a sign-up link or a form, or null when it is not one. */
export function parseLeadRef(value: unknown): string | null {
  return typeof value === "string" && LEAD_REF_PATTERN.test(value.trim()) ? value.trim() : null;
}

export function salesEventId(type: SalesEventType, businessId: string, leadRef: string): string {
  return `trade:${type}:${createHash("sha256").update(`${businessId}:${leadRef}`).digest("hex").slice(0, 32)}`;
}

/** Signs a stored event body now and posts it. Never throws. */
export async function sendSalesEvent(
  body: string,
  deps: { config?: SalesEventsConfig; fetcher?: typeof fetch; now?: () => Date } = {},
): Promise<SendOutcome> {
  const config = deps.config ?? salesEventsConfig();
  if (!config.enabled || !config.secret || !config.commandCenterUrl) return { result: "retry", code: "DISABLED" };
  const timestamp = Math.floor((deps.now?.() ?? new Date()).getTime() / 1000);
  try {
    const response = await (deps.fetcher ?? fetch)(`${config.commandCenterUrl}/sales/events`, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(4000), body,
      headers: {
        "Content-Type": "application/json", "x-bmspro-product": "trade",
        "x-bmspro-timestamp": String(timestamp), "x-bmspro-signature": linkSignature(config.secret, timestamp, body),
      },
    });
    return outcomeForStatus(response.status);
  } catch {
    return { result: "retry", code: "NETWORK" };
  }
}

export type SalesEventResult = "sent" | "queued" | "disabled" | "skipped" | "failed";

export async function reportSalesEvent(
  event: { type: SalesEventType; businessId: string; leadRef: string; occurredAt: Date },
  deps: { config?: SalesEventsConfig; fetcher?: typeof fetch; now?: () => Date; outbox?: () => Promise<OutboxStore> } = {},
): Promise<SalesEventResult> {
  const config = deps.config ?? salesEventsConfig();
  if (!config.enabled) return "disabled";
  if (!config.secret || !config.commandCenterUrl) return "skipped";
  if (!BUSINESS_REF_PATTERN.test(event.businessId) || !LEAD_REF_PATTERN.test(event.leadRef) || Number.isNaN(event.occurredAt.getTime())) return "skipped";
  const eventId = salesEventId(event.type, event.businessId, event.leadRef);
  const body = JSON.stringify({
    eventId, type: event.type, product: "trade", businessRef: event.businessId, leadRef: event.leadRef, occurredAt: event.occurredAt.toISOString(),
  });
  const now = deps.now ?? (() => new Date());
  const result = await deliverWithOutbox(
    { kind: "sales-event", eventId, body },
    { send: (_kind, stored) => sendSalesEvent(stored, { config, ...(deps.fetcher ? { fetcher: deps.fetcher } : {}), now }), store: deps.outbox ?? defaultOutboxStore, now },
  );
  if (result !== "sent") console.warn("[sales-events] Event not delivered now", { type: event.type, result });
  return result;
}
