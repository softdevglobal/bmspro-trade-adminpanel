import { getBusinessDashboardSummary } from "@/lib/dashboard/business-summary.server";
import { requireBusinessMember } from "@/lib/onboarding/server";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireBusinessMember(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }

  try {
    const summary = await getBusinessDashboardSummary(auth.businessId);
    return NextResponse.json({ ok: true, summary }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    console.error("[dashboard] summary failed", error instanceof Error ? error.message : "unknown");
    return NextResponse.json({ ok: false, error: "Could not load dashboard summary." }, { status: 500 });
  }
}
