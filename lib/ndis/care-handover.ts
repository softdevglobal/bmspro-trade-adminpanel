import "server-only";

import { createHmac } from "node:crypto";

import { getCareplusSecretForBusiness } from "@/lib/integrations/careplus/config";
import { CareplusChannelError, careplusOrigin } from "@/lib/ndis/careplus-channel";
import { isNdisVisit, parseNdisVisitScope } from "@/lib/ndis/visit-scope";

/**
 * Care handover for one assigned NDIS visit (CarePlus Shift Handover R01, H08).
 *
 * Trade stores none of it. The signed-in, assigned worker's request is forwarded
 * server-to-server to CarePlus, which resolves the exact provider, linked staff
 * profile and visit, rechecks eligibility and returns only that worker's scoped
 * view. Bodies are never logged, queued, emailed or put in a push preview.
 */

export const TRADE_CARE_HANDOVER_DOMAIN = "careplus-trade-care-handover:v1";
export const CARE_HANDOVER_PATH = "/api/integrations/trade/care-handover";
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_REQUEST_BYTES = 200_000;
const MAX_RESPONSE_BYTES = 512 * 1024;
const RECORD_ID = /^[a-zA-Z0-9_-]{1,128}$/;

/** Actions a worker can send from the job page. CarePlus validates every field again. */
export const CARE_HANDOVER_ACTIONS = [
  "suggest",
  "save_draft",
  "sign",
  "opened",
  "accept",
  "query",
  "escalate",
  "addendum",
  "progress_note",
  "progress_note_correction",
  "concern",
] as const;
export type CareHandoverAction = (typeof CARE_HANDOVER_ACTIONS)[number];

export type CareVisitActor = { uid: string; businessId: string };

/**
 * Only the assigned worker on an NDIS visit of their own business, with an active
 * CarePlus connection, may use the care handover. Ordinary trade jobs never can.
 */
export function assertCareVisit(
  actor: CareVisitActor,
  jobId: string,
  job: Record<string, unknown> | undefined,
  integrationStatus: string | null,
): void {
  assertCareJob(actor, jobId, job);
  if (integrationStatus !== "active") {
    throw new CareplusChannelError(409, "CarePlus is not connected for this business. Ask your supervisor.");
  }
}

/** The job checks alone: the assigned worker's own NDIS visit in their business. */
export function assertCareJob(
  actor: CareVisitActor,
  jobId: string,
  job: Record<string, unknown> | undefined,
): void {
  if (!RECORD_ID.test(jobId) || !job || job.businessId !== actor.businessId) {
    throw new CareplusChannelError(404, "Job not found.");
  }
  if (!isNdisVisit(parseNdisVisitScope(job.ndisScope))) {
    throw new CareplusChannelError(409, "Care handovers are only for NDIS care visits.");
  }
  const assigned = job.assignedTo as { uid?: unknown } | null | undefined;
  if (!assigned || typeof assigned.uid !== "string" || assigned.uid !== actor.uid) {
    throw new CareplusChannelError(403, "Only the worker assigned to this visit can open its care handover.");
  }
}

/** The forwarded request: a known action and a plain object, nothing else. */
export function parseCareHandoverBody(body: unknown): Record<string, unknown> & { action: CareHandoverAction } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new CareplusChannelError(400, "Invalid request body.");
  }
  const action = (body as { action?: unknown }).action;
  if (typeof action !== "string" || !(CARE_HANDOVER_ACTIONS as readonly string[]).includes(action)) {
    throw new CareplusChannelError(400, "Unknown care handover action.");
  }
  return body as Record<string, unknown> & { action: CareHandoverAction };
}

export function careHandoverSignature(secret: string, timestamp: string, raw: string): string {
  return createHmac("sha256", secret)
    .update(`${timestamp}.${TRADE_CARE_HANDOVER_DOMAIN}\n${raw}`)
    .digest("hex");
}

/** Sends one signed request to CarePlus and returns its JSON body. */
export async function careHandoverRequest(
  input: { businessId: string; tradeUid: string; jobId: string; request: Record<string, unknown> },
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<Record<string, unknown>> {
  const secret = getCareplusSecretForBusiness(input.businessId);
  if (!secret) {
    throw new CareplusChannelError(503, "CarePlus is not connected on this server. Contact support.");
  }
  const raw = JSON.stringify({
    businessId: input.businessId,
    tradeUid: input.tradeUid,
    jobId: input.jobId,
    request: input.request,
  });
  if (Buffer.byteLength(raw, "utf8") > MAX_REQUEST_BYTES) {
    throw new CareplusChannelError(413, "This handover is too long to send. Shorten it and try again.");
  }
  const timestamp = String(now);
  let response: Response;
  try {
    response = await fetchImpl(new URL(CARE_HANDOVER_PATH, careplusOrigin()), {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "x-bms-timestamp": timestamp,
        "x-bms-signature": careHandoverSignature(secret, timestamp, raw),
      },
      body: raw,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new CareplusChannelError(
      502,
      "CarePlus could not be reached. Do not rely on an older copy; call your supervisor before starting care.",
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
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new CareplusChannelError(502, "CarePlus sent an unexpected response.");
  }
  if (!response.ok) {
    const message =
      typeof json.error === "string" && json.error.trim()
        ? json.error.trim().slice(0, 500)
        : "CarePlus could not complete the request.";
    throw new CareplusChannelError(response.status >= 500 ? 502 : response.status, message);
  }
  return json;
}
