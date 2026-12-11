import "server-only";
import Stripe from "stripe";

function sandboxKey(): string {
  return (process.env.AI_STRIPE_SANDBOX_SECRET_KEY ?? process.env.STRIPE_SECRET_KEY ?? "").trim();
}

export function aiSandboxEnabled(): boolean {
  if (process.env.AI_STRIPE_SANDBOX_ENABLED === "false") return false;
  return process.env.AI_STRIPE_SANDBOX_ENABLED === "true" || sandboxKey().startsWith("sk_test_");
}

export function getAiSandboxWebhookSecrets(): string[] {
  return (process.env.AI_STRIPE_SANDBOX_WEBHOOK_SECRET ?? process.env.STRIPE_WEBHOOK_SECRET ?? "")
    .split(",").map(secret => secret.trim()).filter(secret => secret.startsWith("whsec_"));
}

export function getAiSandboxStripe(): Stripe {
  const key = sandboxKey();
  if (!key?.startsWith("sk_test_")) throw new Error("Configure an AI Stripe sandbox test secret key.");
  if (getAiSandboxWebhookSecrets().length === 0) throw new Error("Configure the AI sandbox webhook signing secret.");
  return new Stripe(key, { typescript: true });
}
