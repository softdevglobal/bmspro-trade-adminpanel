import { getCustomerDirectory } from "@/lib/customer/directory.server";
import { requireBusinessMember } from "@/lib/onboarding/server";
import { serverTimer } from "@/lib/server-timing";
import { privateJson } from "@/lib/http/etag";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

/**
 * GET — the compact customer directory for the app's Customers screen (R03 LF-08): one row per
 * customer with name, email, phone, job / request counts and the last activity. Owners get every
 * customer of the business; staff only the customers of work assigned to them. History is read
 * per customer on demand (/api/customers/history).
 */
export async function GET(request: Request) {
  const timer = serverTimer();
  const auth = await timer.time("auth", () => requireBusinessMember(request));
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }
  try {
    const directory = await timer.time("data", () => getCustomerDirectory(auth.businessId, auth));
    return privateJson(
      request,
      { ok: true, ...directory, generatedAt: new Date().toISOString() },
      timer.headers(),
    );
  } catch (error) {
    console.error("[customers] directory failed:", error instanceof Error ? error.message : "unknown");
    return NextResponse.json({ ok: false, error: "Could not load customers." }, { status: 500 });
  }
}
