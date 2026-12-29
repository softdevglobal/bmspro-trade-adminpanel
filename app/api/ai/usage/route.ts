import { serverTimer } from "@/lib/server-timing";
import { requireBusinessOwner } from "@/lib/onboarding/services/server";
import { adminDb } from "@/lib/firebase/admin";
import { getBusinessUsage } from "@/lib/ai/usage/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request) {
  const timer = serverTimer();
  const auth = await timer.time("auth", () => requireBusinessOwner(request));
  if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
  try {
    const business = await adminDb.collection("businesses").doc(auth.businessId).get();
    if (!business.exists) return json({ ok: false, error: "Business not found." }, 404);
    const usage = await timer.time("data", () => getBusinessUsage(adminDb, auth.businessId, business.data()!));
    const response = json({ ok: true, usage });
    for (const [name, value] of Object.entries(timer.headers())) response.headers.set(name, value);
    return response;
  } catch {
    return json({ ok: false, error: "Could not load AI usage. Please retry." }, 503);
  }
}
