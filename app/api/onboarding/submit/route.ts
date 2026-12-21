import { allowResetCodeRequest } from "@/lib/auth/reset-codes";
import { registerSelfSignupTenant } from "@/lib/onboarding/server";
import { parseLeadRef } from "@/lib/sales/product-events";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid request body." },
      { status: 400 }
    );
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ ok: false, error: "Invalid request body." }, { status: 400 });
  }
  if (!(await allowResetCodeRequest("signup", String((body as Record<string, unknown>).accountEmail ?? ""), request))) {
    return NextResponse.json({ ok: false, error: "Please wait before registering again." }, { status: 429 });
  }
  // A Sales sign-up link carries the lead id (?salesRef=). Anything that is not a lead id is ignored.
  const { salesRef, ...payload } = body as Record<string, unknown>;
  const result = await registerSelfSignupTenant(payload, {
    salesLeadRef: parseLeadRef(salesRef),
  });

  if (!result.ok) {
    return NextResponse.json(result, { status: 400 });
  }

  return NextResponse.json(result, { status: 201 });
}
