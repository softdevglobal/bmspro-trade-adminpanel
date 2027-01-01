import "server-only";
import Stripe from "stripe";
import { sandboxBusinessListed } from "@/lib/ai/sandbox-businesses";

// On the live site only the AI_STRIPE_SANDBOX_* values are read: the general Stripe ones may be live.
const production = () => process.env.NODE_ENV === "production";

function sandboxKey(): string {
  return (process.env.AI_STRIPE_SANDBOX_SECRET_KEY ?? (production() ? "" : process.env.STRIPE_SECRET_KEY) ?? "").trim();
}

/** Test checkout is a local development tool. A deployed build offers it only to the businesses in
 * AI_SANDBOX_BUSINESS_IDS. Without a business ID this only says whether any business is listed. */
export function aiSandboxEnabled(businessId?: string): boolean {
  if (process.env.AI_STRIPE_SANDBOX_ENABLED === "false") return false;
  if (production()) {
    const listed = businessId === undefined ? Boolean(process.env.AI_SANDBOX_BUSINESS_IDS?.trim()) : sandboxBusinessListed(businessId);
    return listed && sandboxKey().startsWith("sk_test_");
  }
  return process.env.AI_STRIPE_SANDBOX_ENABLED === "true" || sandboxKey().startsWith("sk_test_");
}

export function getAiSandboxWebhookSecrets(): string[] {
  return (process.env.AI_STRIPE_SANDBOX_WEBHOOK_SECRET ?? (production() ? "" : process.env.STRIPE_WEBHOOK_SECRET) ?? "")
    .split(",").map(secret => secret.trim()).filter(secret => secret.startsWith("whsec_"));
}

export function getAiSandboxStripe(): Stripe {
  if (!aiSandboxEnabled()) throw new Error("AI test checkout is not available on this server.");
  const key = sandboxKey();
  if (!key?.startsWith("sk_test_")) throw new Error("Configure an AI Stripe sandbox test secret key.");
  if (getAiSandboxWebhookSecrets().length === 0) throw new Error("Configure the AI sandbox webhook signing secret.");
  return new Stripe(key, { typescript: true });
}
