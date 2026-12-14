import "server-only";

import { createHash, createHmac, randomInt, randomUUID } from "node:crypto";

import {
  getCareplusMasterSecret,
  getCareplusSecretForBusiness,
} from "@/lib/integrations/careplus/config";
import {
  normalizePairingCode,
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
} from "@/lib/ndis/types";

/**
 * Signed server-to-server channel Trade → CarePlus for NDIS onboarding.
 * Same shared platform secret as the directory/learning integrations
 * (BMS_CAREPLUS_MASTER_SECRET here, BMS_WEBHOOK_SECRET in CarePlus) with its
 * own signature domain so a signature for one API is never valid for another.
 */

export const TRADE_ONBOARDING_DOMAIN = "careplus-trade-onboarding:v1";
export const TRADE_SESSION_DOMAIN = "careplus-trade-session:v1";
export const PAIRING_CODE_HASH_PREFIX = "careplus-trade-pairing:v1:";
export const SESSION_TICKET_TTL_MS = 120_000;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const DEFAULT_CAREPLUS_ORIGIN = "https://careplus.bmspros.com.au";

export class CareplusChannelError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "CareplusChannelError";
  }
}

function isLoopback(url: URL): boolean {
  return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

/** CarePlus origin for onboarding calls and the owner sign-in handoff. */
export function careplusOrigin(): URL {
  const raw =
    process.env.BMS_CAREPLUS_ORIGIN?.trim() ||
    process.env.BMS_NDIS_ENDPOINT?.trim() ||
    process.env.BMS_CAREPLUS_EVENTS_ENDPOINT?.trim() ||
    process.env.BMS_CAREPLUS_LEARNING_ENDPOINT?.trim() ||
    DEFAULT_CAREPLUS_ORIGIN;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CareplusChannelError(503, "The CarePlus address is not configured correctly.");
  }
  const localHttp =
    url.protocol === "http:" && isLoopback(url) && process.env.NODE_ENV !== "production";
  if (url.protocol !== "https:" && !localHttp) {
    throw new CareplusChannelError(503, "The CarePlus address must use HTTPS.");
  }
  if (url.username || url.password) {
    throw new CareplusChannelError(503, "The CarePlus address must not include credentials.");
  }
  return new URL(`${url.protocol}//${url.host}`);
}

export function onboardingSignature(
  method: string,
  target: string,
  timestamp: string,
  body: string,
  master: string,
): string {
  return createHmac("sha256", master)
    .update([TRADE_ONBOARDING_DOMAIN, method, target, timestamp, body].join("\n"))
    .digest("hex");
}

function requireMaster(): string {
  const master = getCareplusMasterSecret();
  if (!master) {
    throw new CareplusChannelError(
      503,
      "CarePlus connection is not configured on this server. Contact support.",
    );
  }
  return master;
}

/** Calls a CarePlus onboarding endpoint and returns its JSON body. */
export async function careplusOnboardingRequest<T = Record<string, unknown>>(
  method: "GET" | "POST",
  path: string,
  options: { query?: Record<string, string>; body?: unknown } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const master = requireMaster();
  const url = new URL(path, careplusOrigin());
  for (const [key, value] of Object.entries(options.query ?? {})) {
    url.searchParams.set(key, value);
  }
  const body = method === "POST" ? JSON.stringify(options.body ?? {}) : "";
  const timestamp = Date.now().toString();
  const target = `${url.pathname}${url.search}`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method,
      redirect: "error",
      cache: "no-store",
      headers: {
        accept: "application/json",
        ...(body ? { "content-type": "application/json" } : {}),
        "x-bms-timestamp": timestamp,
        "x-trade-onboarding-signature": onboardingSignature(method, target, timestamp, body, master),
      },
      body: body || undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new CareplusChannelError(
      502,
      "CarePlus could not be reached. Your setup is saved; try again shortly.",
    );
  }
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) {
    throw new CareplusChannelError(502, "CarePlus sent an unexpected response.");
  }
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    throw new CareplusChannelError(502, "CarePlus sent an unexpected response.");
  }
  if (!response.ok) {
    const message =
      typeof json.error === "string" && json.error.trim()
        ? json.error.trim()
        : "CarePlus could not complete the request.";
    const code = typeof json.code === "string" ? json.code : null;
    throw new CareplusChannelError(response.status >= 500 ? 502 : response.status, message, code);
  }
  return json as T;
}

export function pairingCodeHash(code: string): string {
  return createHash("sha256")
    .update(PAIRING_CODE_HASH_PREFIX + normalizePairingCode(code))
    .digest("hex");
}

/** Ten characters from an unambiguous alphabet (~49 bits). Shown once. */
export function generatePairingCode(): string {
  let code = "";
  for (let i = 0; i < PAIRING_CODE_LENGTH; i += 1) {
    code += PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * Receiver handshake: proves CarePlus accepts this business's signing key and
 * maps it to exactly one verified, active provider workspace.
 */
export async function checkCareplusReceiver(
  businessId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const secret = getCareplusSecretForBusiness(businessId);
  if (!secret) {
    return { ok: false, reason: "The CarePlus signing key for this business is not configured. Contact support." };
  }
  const timestamp = Date.now().toString();
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}.careplus-bms-connection:v1\n${businessId}`)
    .digest("hex");
  let response: Response;
  try {
    response = await fetchImpl(new URL("/api/integrations/bms/check", careplusOrigin()), {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      headers: {
        accept: "application/json",
        "x-bms-business-id": businessId,
        "x-bms-timestamp": timestamp,
        "x-bms-signature": signature,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, reason: "CarePlus could not be reached for the connection check." };
  }
  if (response.ok) return { ok: true };
  if (response.status === 409) {
    return { ok: false, reason: "Waiting for CarePlus to activate the linked workspace." };
  }
  if (response.status === 401) {
    return { ok: false, reason: "CarePlus did not accept this business's signing key. Contact support." };
  }
  if (response.status === 429) {
    return { ok: false, reason: "CarePlus asked us to slow down. Check again in a minute." };
  }
  return { ok: false, reason: "The CarePlus connection check did not pass. Contact support." };
}

export type SessionTicketPayload = {
  v: 1;
  aud: "careplus";
  businessId: string;
  providerId: string;
  tradeUid: string;
  email: string;
  iat: number;
  exp: number;
  nonce: string;
};

function base64url(input: string): string {
  return Buffer.from(input, "utf8").toString("base64url");
}

/** One-time, two-minute ticket the CarePlus sign-in page exchanges for a session. */
export function buildSessionTicket(
  input: { businessId: string; providerId: string; tradeUid: string; email: string },
  now = Date.now(),
): string {
  const master = requireMaster();
  const payload: SessionTicketPayload = {
    v: 1,
    aud: "careplus",
    businessId: input.businessId,
    providerId: input.providerId,
    tradeUid: input.tradeUid,
    email: input.email.trim().toLowerCase(),
    iat: now,
    exp: now + SESSION_TICKET_TTL_MS,
    nonce: randomUUID(),
  };
  const encoded = base64url(JSON.stringify(payload));
  const signature = createHmac("sha256", master)
    .update(`${TRADE_SESSION_DOMAIN}\n${encoded}`)
    .digest("hex");
  return `${encoded}.${signature}`;
}

export function careplusSignInUrl(ticket: string): string {
  const url = new URL("/trade-signin", careplusOrigin());
  url.hash = `ticket=${ticket}`;
  return url.toString();
}
