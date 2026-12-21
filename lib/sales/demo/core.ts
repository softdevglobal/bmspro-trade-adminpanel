import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { commandCenterUrlFromEnv, type Env, uniqueSecret } from "@/lib/ai/agent-link/config";
import { linkSignature } from "@/lib/ai/agent-link/signing";

/**
 * The Sales demo workspace (/demo?t=<link>): a practice copy of two Trade screens, filled with sample data, that a
 * prospect opens from the link Tinara sent. It reports three facts to Command Center, signed with its own secret:
 * the link was opened by the person it was sent to, a session started, and a task was completed on a desktop.
 *
 * This module is the whole contract with Command Center (command-center-backend src/modules/sales, demo-events). It
 * imports no email, SMS, payment or database module. The workspace has nothing to send with, so a real message, charge
 * or record cannot be produced from it.
 *
 * Off unless SALES_DEMO_ENABLED=true. SALES_DEMO_EVENTS_SECRET must equal Command Center's value of the same name.
 */
export const DEMO_TASKS = ["sample_job", "draft_reply", "quote_draft", "follow_up_task", "invoice_reminder", "reschedule_job", "overflow_callback"] as const;
export type DemoTask = (typeof DEMO_TASKS)[number];
export const isDemoTask = (value: unknown): value is DemoTask => typeof value === "string" && (DEMO_TASKS as readonly string[]).includes(value);

export type DemoConfig = { enabled: boolean; secret: string | null; commandCenterUrl: string | null };

export function demoConfig(env: Env = process.env): DemoConfig {
  return {
    enabled: env.SALES_DEMO_ENABLED === "true",
    secret: uniqueSecret("SALES_DEMO_EVENTS_SECRET", env),
    commandCenterUrl: commandCenterUrlFromEnv(env),
  };
}

export const ready = (config: DemoConfig) => config.enabled && Boolean(config.secret) && Boolean(config.commandCenterUrl);

// ---- Recipient binding ---------------------------------------------------------------------------------------------
// Command Center keeps only a hash of the address or number a link was sent to. To open the link, the visitor types that
// address or number; it is hashed here the same way (phone.ts in Command Center) and sent as recipientRef.

/** Lower-cased address, or null when it does not look like one. Same rule as Command Center's normalizeEmail. */
export function normalizeEmail(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  return /^[^\s@,<>"']{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,24}$/.test(value) ? value : null;
}

/** E.164 number, or null. Same rule as Command Center's normalizePhone. */
export function normalizePhone(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let value = trimmed.replace(/[\s().-]/g, "");
  if (value.startsWith("00")) value = `+${value.slice(2)}`;
  if (/^0[23478]\d{8}$/.test(value)) value = `+61${value.slice(1)}`;
  if (/^61[23478]\d{8}$/.test(value)) value = `+${value}`;
  return /^\+[1-9]\d{6,14}$/.test(value) ? value : null;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** The hash of what the visitor typed (an email or a phone number), or null when it is neither. */
export function recipientRef(contact: string): string | null {
  const text = contact.trim();
  if (text.includes("@")) {
    const email = normalizeEmail(text);
    return email ? sha256(`bmspro-sales-suppression:v1:email:${email}`) : null;
  }
  const phone = normalizePhone(text);
  return phone ? sha256(`bmspro-sales-suppression:v1:${phone}`) : null;
}

// ---- Device ------------------------------------------------------------------------------------------------------------
/** A demo counts only from a desktop. Judged on the server from the browser's own header plus the page width it reports. */
export function deviceFor(userAgent: string | null | undefined, viewportWidth: unknown): "desktop" | "mobile" | "tablet" {
  const agent = userAgent ?? "";
  if (/iPad|Tablet|PlayBook|Silk/i.test(agent) || (/Android/i.test(agent) && !/Mobile/i.test(agent))) return "tablet";
  if (/Mobi|iPhone|iPod|Android|Windows Phone|BlackBerry|Opera Mini/i.test(agent)) return "mobile";
  const width = typeof viewportWidth === "number" && Number.isFinite(viewportWidth) ? viewportWidth : 0;
  if (width > 0 && width < 700) return "mobile";
  if (width > 0 && width < 900) return "tablet";
  return "desktop";
}

// ---- Session -----------------------------------------------------------------------------------------------------------
// After Command Center accepts the link-opened fact, the browser gets a cookie that proves it. Only that cookie lets later
// calls report a session or a completed task. The value is a keyed hash of the link, so it cannot be made without the secret.
export const DEMO_COOKIE = "bms_demo_session";
export const DEMO_COOKIE_MAX_AGE = 4 * 60 * 60;

export const sessionValue = (secret: string, token: string) => createHmac("sha256", secret).update(`demo-session:v1:${token}`).digest("hex");

export function sessionValid(secret: string, token: string, cookieHeader: string | null | undefined): boolean {
  const found = (cookieHeader ?? "").split(";").map(part => part.trim()).find(part => part.startsWith(`${DEMO_COOKIE}=`));
  if (!found) return false;
  const supplied = Buffer.from(found.slice(DEMO_COOKIE.length + 1));
  const expected = Buffer.from(sessionValue(secret, token));
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

// ---- Events ------------------------------------------------------------------------------------------------------------
export type DemoEventInput =
  | { type: "demo.link_opened"; token: string; recipientRef: string }
  | { type: "demo.session_started"; token: string; device: "desktop" | "mobile" | "tablet" }
  | { type: "demo.task_completed"; token: string; task: DemoTask; device: "desktop" | "mobile" | "tablet" };

/**
 * One event id per fact: the same link opened by the same recipient twice, or the same task completed twice, is one event
 * for Command Center (it drops the repeat). A different recipient gives a different id, so a wrong entry cannot be
 * confused with a right one.
 */
export function demoEventId(event: DemoEventInput): string {
  const detail = event.type === "demo.link_opened" ? event.recipientRef : event.type === "demo.task_completed" ? event.task : "session";
  return `trade-demo:${event.type.slice(5)}:${sha256(`${event.token}:${detail}`).slice(0, 40)}`;
}

export type DemoSendResult = { ok: true } | { ok: false; kind: "disabled" | "rejected" | "unreachable"; code?: string };

/** Signs one event now and posts it. Never throws. Command Center decides whether the link and the fact are valid. */
export async function sendDemoEvent(event: DemoEventInput, deps: { config?: DemoConfig; fetcher?: typeof fetch; now?: () => Date } = {}): Promise<DemoSendResult> {
  const config = deps.config ?? demoConfig();
  if (!ready(config)) return { ok: false, kind: "disabled" };
  const now = deps.now?.() ?? new Date();
  const body = JSON.stringify({
    eventId: demoEventId(event), type: event.type, product: "trade", occurredAt: now.toISOString(), token: event.token,
    ...(event.type === "demo.link_opened" ? { recipientRef: event.recipientRef } : { device: event.device }),
    ...(event.type === "demo.task_completed" ? { task: event.task } : {}),
  });
  const timestamp = Math.floor(now.getTime() / 1000);
  try {
    const response = await (deps.fetcher ?? fetch)(`${config.commandCenterUrl}/sales/demo-events`, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000), body,
      headers: { "Content-Type": "application/json", "x-bmspro-product": "trade", "x-bmspro-timestamp": String(timestamp), "x-bmspro-signature": linkSignature(config.secret!, timestamp, body) },
    });
    if (response.ok) return { ok: true };
    const detail = await response.json().catch(() => ({})) as { code?: unknown };
    // 4xx is Command Center saying no (bad link, wrong person, not desktop). 5xx and the rest can be tried again.
    return response.status >= 400 && response.status < 500
      ? { ok: false, kind: "rejected", ...(typeof detail.code === "string" ? { code: detail.code } : {}) }
      : { ok: false, kind: "unreachable" };
  } catch {
    return { ok: false, kind: "unreachable" };
  }
}
