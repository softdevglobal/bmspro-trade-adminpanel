import "server-only";
import { getStripe } from "./client";
import { getStripeWebhookSecrets } from "./config";

export function aiLiveEnabled(): boolean {
  return process.env.STRIPE_SECRET_KEY?.trim().startsWith("sk_live_") === true && getStripeWebhookSecrets().length > 0;
}

export function getAiLiveStripe() {
  if (!aiLiveEnabled()) throw new Error("Live Stripe key and webhook signing secret are required.");
  return getStripe();
}
