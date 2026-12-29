import { serverTimer } from "@/lib/server-timing";
import { requireBusinessOwnerWithBusiness } from "@/lib/onboarding/services/server";
import { adminDb } from "@/lib/firebase/admin";
import { getBusinessUsage } from "@/lib/ai/usage/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request) {
  const timer = serverTimer();
  const auth = await timer.time("auth", () => requireBusinessOwnerWithBusiness(request));
  if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
  try {
    const usage = await timer.time("data", () => getBusinessUsage(adminDb, auth.businessId, auth.business));
    const response = json({ ok: true, usage });
    for (const [name, value] of Object.entries(timer.headers())) response.headers.set(name, value);
    return response;
  } catch {
    return json({ ok: false, error: "Could not load AI usage. Please retry." }, 503);
  }
}
