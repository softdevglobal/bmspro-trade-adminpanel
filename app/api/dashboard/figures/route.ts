import { isIsoDay } from "@/lib/dashboard/app-figures";
import { getAppDashboardFigures } from "@/lib/dashboard/app-figures.server";
import { requireBusinessOwner } from "@/lib/onboarding/services/server";
import { serverTimer } from "@/lib/server-timing";
import { privateJson } from "@/lib/http/etag";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

/**
 * GET ?today=YYYY-MM-DD — the Trade app owner dashboard's figures (R03 LF-07): revenue, completed
 * jobs, average ticket, utilisation, retention, the seven-day revenue chart ending `today` (the
 * phone's own day), revenue by service and top performers. Owners only.
 */
export async function GET(request: Request) {
  const timer = serverTimer();
  const auth = await timer.time("auth", () => requireBusinessOwner(request));
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }
  const today = new URL(request.url).searchParams.get("today");
  if (!isIsoDay(today)) {
    return NextResponse.json({ ok: false, error: "today must be a date (YYYY-MM-DD)." }, { status: 400 });
  }
  try {
    const figures = await timer.time("data", () => getAppDashboardFigures(auth.businessId, today));
    return privateJson(
      request,
      { ok: true, figures, generatedAt: new Date().toISOString() },
      timer.headers(),
    );
  } catch (error) {
    console.error("[dashboard] figures failed", error instanceof Error ? error.message : "unknown");
    return NextResponse.json({ ok: false, error: "Could not load dashboard figures." }, { status: 500 });
  }
}
