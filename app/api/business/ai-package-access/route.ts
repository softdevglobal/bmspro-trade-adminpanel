import { requireBusinessOwner } from "@/lib/onboarding/services/server";
import { adminDb } from "@/lib/firebase/admin";
import { hasActiveAiPackage } from "@/lib/ai/package-access";
import { aiPackageRequiredBody } from "@/lib/ai/package-access-message";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) return Response.json({ error: auth.error }, { status: auth.status, headers: { "Cache-Control": "private, no-store" } });
  try {
    const active = await hasActiveAiPackage(adminDb, auth.businessId);
    return Response.json({ active, ...(!active ? aiPackageRequiredBody : {}) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch { return Response.json({ error: "Could not check your AI package. Please retry." }, { status: 503, headers: { "Cache-Control": "private, no-store" } }); }
}
