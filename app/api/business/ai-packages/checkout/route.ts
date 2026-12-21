import { z } from "zod";
import { requireBusinessOwner } from "@/lib/onboarding/services/server";
import { consumeRateLimits } from "@/lib/security/rate-limit";
import { AiSandboxError, confirmAiSandboxCheckout, createAiSandboxCheckout } from "@/lib/stripe/ai-sandbox";
export const runtime = "nodejs";
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("checkout"), packageId: z.string().min(1).max(128).regex(/^[^/]+$/).refine(id => id !== "." && id !== ".."), expectedMinutes: z.number().int().min(0).max(10_000_000), expectedValidityDays: z.union([z.literal(7), z.literal(28)]) }).strict(),
  z.object({ action: z.literal("confirm"), sessionId: z.string().startsWith("cs_test_").max(256) }).strict(),
]);
export async function POST(request: Request) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) return Response.json({ ok: false, error: auth.error }, { status: auth.status });
  try {
    const text = await request.text();
    if (text.length > 2048) return Response.json({ ok: false, error: "Invalid checkout request." }, { status: 400 });
    const parsed = schema.safeParse(JSON.parse(text));
    if (!parsed.success) return Response.json({ ok: false, error: "Invalid checkout request." }, { status: 400 });
    if (!await consumeRateLimits([{ key: `ai-sandbox:${auth.uid}`, limit: 12, windowMs: 60_000 }])) return Response.json({ ok: false, error: "Please wait before retrying checkout." }, { status: 429 });
    const data = parsed.data;
    if (data.action === "confirm") {
      await confirmAiSandboxCheckout(auth.businessId, auth.uid, data.sessionId);
      return Response.json({ ok: true });
    }
    return Response.json({ ok: true, ...await createAiSandboxCheckout(auth.businessId, auth.uid, data.packageId, { minutes: data.expectedMinutes, validityDays: data.expectedValidityDays }) });
  } catch (error) {
    if (!(error instanceof AiSandboxError)) console.error("[ai-sandbox checkout]", error);
    const status = error instanceof AiSandboxError ? error.status : error instanceof SyntaxError ? 400 : 503;
    return Response.json({ ok: false, error: error instanceof AiSandboxError ? error.message : "Sandbox checkout is unavailable. Check configuration and retry." }, { status });
  }
}
