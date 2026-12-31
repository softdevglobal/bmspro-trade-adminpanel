import { serverTimer } from "@/lib/server-timing";
import { validateCustomerForm } from "@/lib/customer/form";
import { createBusinessCustomer, deleteBusinessCustomers } from "@/lib/customer/manage";
import { listBusinessCustomerPage, listBusinessCustomers } from "@/lib/customer/server";
import { requireBusinessMember } from "@/lib/onboarding/server";
import { requireBusinessOwner } from "@/lib/onboarding/services/server";
import { consumeRateLimits } from "@/lib/security/rate-limit";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const timer = serverTimer();
  const auth = await timer.time("auth", () => requireBusinessMember(request));
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error },
      { status: auth.status },
    );
  }

  try {
    const url = new URL(request.url);
    if (url.searchParams.has("limit") || url.searchParams.has("cursor")) {
      const rawLimit = url.searchParams.get("limit");
      const limit = rawLimit === null ? 25 : Number(rawLimit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        return NextResponse.json({ ok: false, error: "limit must be an integer from 1 to 100." }, { status: 400 });
      }
      const page = await timer.time("data", () => listBusinessCustomerPage(auth.businessId, url.searchParams.get("cursor"), limit));
      return NextResponse.json({ ok: true, ...page }, { headers: timer.headers() });
    }
    const customers = await timer.time("data", () => listBusinessCustomers(auth.businessId));
    return NextResponse.json({ ok: true, customers }, { headers: timer.headers() });
  } catch (error) {
    console.error("[customers] list failed:", error);
    return NextResponse.json(
      { ok: false, error: "Could not load customers." },
      { status: 500 },
    );
  }
}

/** POST { fullName, email, phone, mobile?, company?, notes?, address?, sendInvite? } — adds one customer. */
export async function POST(request: Request) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const parsed = validateCustomerForm(body);
  if (!parsed.ok) {
    return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });
  }

  const allowed = await consumeRateLimits([
    { key: `customers:create:${auth.businessId}`, limit: 60, windowMs: 3_600_000 },
  ]);
  if (!allowed) {
    return NextResponse.json({ ok: false, error: "Too many customers added. Try again later." }, { status: 429 });
  }

  try {
    const result = await createBusinessCustomer(
      { uid: auth.uid, email: auth.email ?? null, name: null, role: "owner", businessId: auth.businessId },
      parsed.value,
      { sendInvite: body?.sendInvite === true, channel: body?.via === "mcp" || body?.via === "voice" ? body.via : "manual" },
    );
    if (result.status === "DUPLICATE") {
      return NextResponse.json(
        {
          ok: false,
          code: "DUPLICATE",
          error: `${result.customer.fullName || "A customer"} already has this ${result.matchedOn}.`,
          matchedOn: result.matchedOn,
          customer: result.customer,
        },
        { status: 409 },
      );
    }
    return NextResponse.json({ ok: true, customer: result.customer, inviteSent: result.inviteSent });
  } catch (error) {
    console.error("[customers] create failed:", error);
    return NextResponse.json({ ok: false, error: "Could not add the customer." }, { status: 500 });
  }
}

/** DELETE { ids: string[] } — removes saved customers belonging to this business. */
export async function DELETE(request: Request) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const body = await request.json().catch(() => null) as { ids?: unknown } | null;
  if (!Array.isArray(body?.ids) || body.ids.length === 0 || body.ids.length > 5000 || body.ids.some((id) => typeof id !== "string" || !/^[A-Za-z0-9_-]{6,128}$/.test(id))) {
    return NextResponse.json({ ok: false, error: "Choose between 1 and 5,000 valid saved customers." }, { status: 400 });
  }
  const ids = [...new Set(body.ids as string[])];
  const allowed = await consumeRateLimits([
    { key: `customers:delete:${auth.businessId}`, limit: 10, windowMs: 3_600_000 },
  ]);
  if (!allowed) return NextResponse.json({ ok: false, error: "Too many delete requests. Try again later." }, { status: 429 });
  try {
    const result = await deleteBusinessCustomers(
      { uid: auth.uid, email: auth.email ?? null, name: null, role: "owner", businessId: auth.businessId },
      ids,
    );
    return NextResponse.json({ ok: true, deleted: result.deleted, failed: result.failed });
  } catch (error) {
    console.error("[customers] delete failed:", error);
    return NextResponse.json({ ok: false, error: "Could not delete the selected customers." }, { status: 500 });
  }
}
