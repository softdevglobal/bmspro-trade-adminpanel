import { NextResponse } from "next/server";
import { requireBusinessMember } from "@/lib/onboarding/server";
import { getCareplusIntegration } from "@/lib/integrations/careplus/mapping";
import { getNdisSetup } from "@/lib/ndis/server";

export async function GET(request: Request) {
  const auth = await requireBusinessMember(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }
  const [mapping, setup] = await Promise.all([
    getCareplusIntegration(auth.businessId),
    getNdisSetup(auth.businessId),
  ]);
  return NextResponse.json(
    {
      ok: true,
      connected: mapping?.status === "active" && setup?.link.status !== "disconnected",
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
