import { z } from "zod";
import { requireBusinessOwner } from "@/lib/onboarding/services/server";
import { consumeRateLimits } from "@/lib/security/rate-limit";
import { AiLiveError, confirmAiLiveCheckout, createAiLiveCheckout } from "@/lib/stripe/ai-live";
import { aiLiveEnabled } from "@/lib/stripe/ai-live-config";
import { AiSandboxError, confirmAiSandboxCheckout, createAiSandboxCheckout } from "@/lib/stripe/ai-sandbox";
import { aiSandboxEnabled } from "@/lib/stripe/ai-sandbox-config";
export const runtime = "nodejs";
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("checkout"), packageId: z.string().min(1).max(128).regex(/^[^/]+$/).refine(id => id !== "." && id !== ".."), expectedMinutes: z.number().int().min(0).max(10_000_000), expectedValidityDays: z.union([z.literal(7), z.literal(28)]) }).strict(),
  z.object({ action: z.literal("confirm"), sessionId: z.string().regex(/^cs_(test|live)_/).max(256) }).strict(),
]);
export async function POST(request: Request) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) return Response.json({ ok: false, error: auth.error }, { status: auth.status });
  try {
    const text = await request.text();
    if (text.length > 2048) return Response.json({ ok: false, error: "Invalid checkout request." }, { status: 400 });
    const parsed = schema.safeParse(JSON.parse(text));
    if (!parsed.success) return Response.json({ ok: false, error: "Invalid checkout request." }, { status: 400 });
    if (!await consumeRateLimits([{ key: `ai-checkout:${auth.uid}`, limit: 12, windowMs: 60_000 }])) return Response.json({ ok: false, error: "Please wait before retrying checkout." }, { status: 429 });
    const data = parsed.data;
    if (data.action === "confirm") {
      if (data.sessionId.startsWith("cs_live_") && aiLiveEnabled()) await confirmAiLiveCheckout(auth.businessId, auth.uid, data.sessionId);
      else if (data.sessionId.startsWith("cs_test_") && aiSandboxEnabled(auth.businessId)) await confirmAiSandboxCheckout(auth.businessId, auth.uid, data.sessionId);
      else throw new AiLiveError("Checkout mode is unavailable on this server.", 503);
      return Response.json({ ok: true });
    }
    // A listed test business on the live site pays with a test card even when live payments are on.
    const testBusiness = process.env.NODE_ENV === "production" && aiSandboxEnabled(auth.businessId);
    if (aiLiveEnabled() && !testBusiness) return Response.json({ ok: true, ...await createAiLiveCheckout(auth.businessId, auth.uid, data.packageId, { minutes: data.expectedMinutes, validityDays: data.expectedValidityDays }) });
    if (aiSandboxEnabled(auth.businessId)) return Response.json({ ok: true, ...await createAiSandboxCheckout(auth.businessId, auth.uid, data.packageId, { minutes: data.expectedMinutes, validityDays: data.expectedValidityDays }) });
    throw new AiLiveError("Live checkout is not configured on this server.", 503);
  } catch (error) {
    if (!(error instanceof AiLiveError) && !(error instanceof AiSandboxError)) console.error("[ai checkout]", error);
    const status = error instanceof AiLiveError || error instanceof AiSandboxError ? error.status : error instanceof SyntaxError ? 400 : 503;
    return Response.json({ ok: false, error: error instanceof AiLiveError || error instanceof AiSandboxError ? error.message : "Checkout is unavailable. Check configuration and retry." }, { status });
  }
}
