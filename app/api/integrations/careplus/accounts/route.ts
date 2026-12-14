import { NextResponse } from "next/server";

import { resolveAppBaseUrl } from "@/lib/config/base-url";
import {
  CAREPLUS_ACCOUNTS_MAX_BODY_BYTES,
  CAREPLUS_ACCOUNTS_PATH,
  CAREPLUS_ACCOUNTS_SIGNATURE_HEADER,
  CAREPLUS_SUBSCRIPTION_PATH,
  parseCareplusAccountRequest,
  verifyCareplusAccountSignature,
} from "@/lib/integrations/careplus/accounts";
import { getCareplusMasterSecret } from "@/lib/integrations/careplus/config";
import { createCareplusTenant } from "@/lib/onboarding/server";

export const runtime = "nodejs";

function reply(body: Record<string, unknown>, status: number) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * Signed by CarePlus: create a BMS Pro Trade business and owner login for a
 * CarePlus provider, with the email and password the owner confirmed there.
 * The body holds a password, so it is never logged.
 */
export async function POST(request: Request) {
  const master = getCareplusMasterSecret();
  if (!master) {
    return reply({ ok: false, code: "not_configured", error: "The CarePlus connection is not configured on Trade." }, 503);
  }
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/v1\//, "/api/");
  if (path !== CAREPLUS_ACCOUNTS_PATH || url.search) {
    return reply({ ok: false, code: "bad_request", error: "Invalid request." }, 400);
  }
  const raw = await request.text();
  if (Buffer.byteLength(raw, "utf8") > CAREPLUS_ACCOUNTS_MAX_BODY_BYTES) {
    return reply({ ok: false, code: "too_large", error: "Request too large." }, 413);
  }
  const signed = verifyCareplusAccountSignature({
    method: request.method,
    target: CAREPLUS_ACCOUNTS_PATH,
    timestamp: request.headers.get("x-bms-timestamp") || "",
    body: raw,
    signature: request.headers.get(CAREPLUS_ACCOUNTS_SIGNATURE_HEADER) || "",
    master,
  });
  if (!signed) {
    return reply({ ok: false, code: "bad_signature", error: "The CarePlus signature or timestamp is invalid." }, 401);
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return reply({ ok: false, code: "bad_request", error: "Invalid JSON." }, 400);
  }
  const parsed = parseCareplusAccountRequest(body);
  if (!parsed.ok) return reply({ ok: false, code: "bad_request", error: parsed.error }, 400);

  try {
    const result = await createCareplusTenant(parsed.value);
    if (!result.ok) return reply({ ok: false, code: result.code, error: result.error }, result.status);
    const base = resolveAppBaseUrl();
    const subscriptionLogin = base ? new URL("/login", base) : null;
    subscriptionLogin?.searchParams.set("next", CAREPLUS_SUBSCRIPTION_PATH);
    return reply(
      {
        ok: true,
        status: result.status,
        businessId: result.tenantId,
        tradeUid: result.uid,
        loginUrl: base ? new URL("/login", base).toString() : null,
        // Signs the owner in, then opens the page where they add a payment card.
        subscriptionUrl: subscriptionLogin ? subscriptionLogin.toString() : null,
        subscription: result.subscription,
      },
      result.status === "created" ? 201 : 200,
    );
  } catch {
    return reply({ ok: false, code: "failed", error: "BMS Pro Trade could not create the login. Please try again." }, 500);
  }
}
