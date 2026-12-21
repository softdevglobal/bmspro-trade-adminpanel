import { requireSophieOwner } from "@/lib/ai/owner-call/auth";
import { ownerUsageInput, recordOwnerSessionUsage } from "@/lib/ai/usage/owner-session";
import { adminDb } from "@/lib/firebase/admin";
import { consumeRateLimits } from "@/lib/security/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
export async function POST(request: Request) {
  const auth = await requireSophieOwner(request);
  if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
  try {
    const text = await request.text();
    if (text.length > 2048) return json({ ok: false, error: "Invalid usage receipt." }, 400);
    let body: unknown;
    try { body = JSON.parse(text); } catch { return json({ ok: false, error: "Invalid usage receipt." }, 400); }
    const parsed = ownerUsageInput.safeParse(body);
    if (!parsed.success) return json({ ok: false, error: "Invalid usage receipt." }, 400);
    if (!await consumeRateLimits([{ key: `owner-usage:${auth.uid}`, limit: 240, windowMs: 600_000 }])) return json({ ok: false, error: "Usage receipt limit reached." }, 429);
    const result = await recordOwnerSessionUsage(adminDb, auth.businessId, auth.uid, parsed.data);
    return result === "forbidden" ? json({ ok: false, error: "Usage session unavailable." }, 403) : json({ ok: true, result });
  } catch {
    return json({ ok: false, error: "Usage could not be saved." }, 503);
  }
}
