import { getAiSandboxStripe, getAiSandboxWebhookSecrets } from "@/lib/stripe/ai-sandbox-config";
import { processAiSandboxEvent } from "@/lib/stripe/ai-sandbox";
export const runtime = "nodejs";
export async function POST(request: Request) {
  const signature = request.headers.get("stripe-signature");
  if (!signature) return Response.json({ error: "Missing Stripe signature." }, { status: 400 });
  let event;
  try {
    const stripe = getAiSandboxStripe();
    const body = await request.text();
    for (const secret of getAiSandboxWebhookSecrets()) {
      try { event = stripe.webhooks.constructEvent(body, signature, secret); break; } catch { /* Try the next configured destination secret. */ }
    }
    if (!event) throw new Error("Invalid signature");
  } catch { return Response.json({ error: "Sandbox webhook signature or configuration is invalid." }, { status: 400 }); }
  try {
    await processAiSandboxEvent(event);
    return Response.json({ received: true });
  } catch (error) {
    console.error("[ai sandbox webhook]", error instanceof Error ? error.message : "Processing failed");
    return Response.json({ error: "Sandbox event processing failed. Retry required." }, { status: 500 });
  }
}
