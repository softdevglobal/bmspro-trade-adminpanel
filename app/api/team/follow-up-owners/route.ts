import { listFollowUpOwners } from "@/lib/bookings/missed-follow-up-server";
import {
  extractBearerToken,
  requireBusinessOwnerFromToken,
} from "@/lib/notifications/auth-token";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

/**
 * Who can own a missed-visit follow-up: the business owner and its active
 * admins, with names only. Owner or admin access.
 */
export async function GET(request: Request) {
  const auth = await requireBusinessOwnerFromToken(extractBearerToken(request));
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }
  const owners = await listFollowUpOwners(auth.businessId);
  return NextResponse.json(
    { ok: true, owners },
    { headers: { "Cache-Control": "no-store" } },
  );
}
