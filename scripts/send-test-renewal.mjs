// Local testing only: sends your own Trade server a signed Stripe "invoice.paid" renewal for one test
// subscription, so the Sales lead moves to Active without waiting a month.
// Run in the Trade folder while `npm run dev` is running:
//   node --env-file=.env.local scripts/send-test-renewal.mjs sub_XXXXXXXX
// It extends that test business's billing period, exactly as a real renewal would.
import Stripe from "stripe";

const subscriptionId = process.argv[2] ?? "";
const key = process.env.STRIPE_SECRET_KEY ?? "";
const secret = (process.env.STRIPE_WEBHOOK_SECRET ?? "").split(",")[0].trim();

if (!/^sub_[A-Za-z0-9]+$/.test(subscriptionId)) throw new Error("Pass the test subscription id: sub_...");
if (!key.startsWith("sk_test_")) throw new Error("Refused: STRIPE_SECRET_KEY is not a test key.");
if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is not set in .env.local.");

const stripe = new Stripe(key);
const payload = JSON.stringify({
  id: `evt_local_${Date.now()}`,
  object: "event",
  type: "invoice.paid",
  data: {
    object: {
      id: `in_local_${Date.now()}`,
      object: "invoice",
      status: "paid",
      billing_reason: "subscription_cycle",
      parent: { type: "subscription_details", subscription_details: { subscription: subscriptionId } },
    },
  },
});

const response = await fetch("http://localhost:3001/api/stripe/webhook", {
  method: "POST",
  headers: { "Content-Type": "application/json", "stripe-signature": stripe.webhooks.generateTestHeaderString({ payload, secret }) },
  body: payload,
});
console.log(response.status, await response.text());
