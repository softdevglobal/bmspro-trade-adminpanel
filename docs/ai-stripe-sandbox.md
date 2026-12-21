# AI package Stripe sandbox

This flow tests AI subscriptions for signed-in business owners when the server has a Stripe test secret key. No business ID environment setting is needed: ownership comes from the authenticated session. Existing `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` settings are reused by default. Live customer/product/price IDs, software subscriptions and SMS billing are not changed. One AI package creates one recurring AUD line item; included software does not create a second charge. Only test keys are accepted. Existing software webhook handlers ignore AI sandbox subscriptions.

## Local setup

Add to `.env.local` (never commit actual keys):

```dotenv
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
APP_URL=http://localhost:3002
```

Use a test business. Its AI package enrollment and usage allowance will be controlled by test payments. Existing usage events and administrator overrides are retained. Test secret keys automatically enable sandbox checkout for all business owners on this server. `AI_STRIPE_SANDBOX_ENABLED=false` explicitly disables it; `true` explicitly enables it but checkout still rejects live keys. Optional `AI_STRIPE_SANDBOX_SECRET_KEY` and `AI_STRIPE_SANDBOX_WEBHOOK_SECRET` override the shared settings for a separate sandbox. Disabling the feature does not make an existing Stripe-controlled enrollment renew for free.

Forward events from the same Stripe sandbox:

```powershell
stripe listen --events invoice.paid,invoice.payment_failed,customer.subscription.deleted --forward-to localhost:3002/api/stripe/ai-sandbox/webhook
```

Use that listener's signing secret in `STRIPE_WEBHOOK_SECRET` (it supports comma-separated destination secrets) or set the optional `AI_STRIPE_SANDBOX_WEBHOOK_SECRET` override. The signing secret must match the destination delivering to this new route; an existing destination secret does not automatically match a new listener. Restart the app after changing environment settings. For a deployed test environment, create a sandbox webhook destination for the same events at `https://<test-origin>/api/stripe/ai-sandbox/webhook`. Deploy updated Firestore rules before enabling; the three `ai_stripe_sandbox_*` collections are Admin SDK only. No composite indexes are needed.

## Test

1. Sign in as a test business owner; open **Packages → AI packages**. The page displays a sandbox notice and actual catalogue prices.
2. Select a package and complete Checkout using Stripe test card `4242 4242 4242 4242`, a future expiry and any three-digit CVC. Checkout creation/cancellation does not grant an allowance.
3. The signed paid-invoice event activates the snapshotted package. Returning from Checkout also reconciles against Stripe's API, with the same invoice receipt, in case the webhook arrives later. A forged URL cannot activate minutes. Verify the allowance in the separate **AI time usage** tab on owner and admin dashboards.
4. Check that the existing software subscription ID, staff limit and SMS balance are unchanged. There is no live payment or included-software charge.
5. Retry confirmation/deliver the same invoice again: no extra minutes or reset. Usage events remain untouched. Monthly test subscriptions use actual Stripe calendar-month invoice boundaries; weekly ones use Stripe weekly boundaries.
6. Fail a renewal or cancel the subscription in the sandbox dashboard. Previously paid time remains until the paid period ends; no new allowance is granted without a paid invoice. At expiry the package allowance is zero unless an administrator override explicitly applies. Tracking continues; this is not full access enforcement.

One open Checkout is reserved per test business for roughly 31 minutes and retries reuse the same session. Cancelling the browser checkout does not immediately remove its reservation: resume it or expire/wait for it before choosing another package. Sandbox plan switching/proration and self-service cancellation are deliberately not implemented; cancel the test subscription in Stripe before purchasing another. Catalogue edits do not rewrite an already purchased test subscription's price or minute snapshot.

Disabling sandbox mode leaves existing test enrollment records for review; it does not migrate them into live subscriptions. Live rollout, conversion of existing software subscriptions, trials, full entitlement enforcement and payment-failure recovery policies remain separate work.

Verification uses fake Stripe/Firestore data, not network credentials:

```powershell
node --import tsx --import ./scripts/stub-server-only.mjs --test scripts/test-ai-stripe-sandbox.ts scripts/test-ai-packages-api.ts scripts/test-ai-packages.ts scripts/test-ai-usage.ts scripts/test-ai-owner-usage.ts
```

Stripe references: [sandbox environments](https://docs.stripe.com/sandboxes), [test cards](https://docs.stripe.com/testing), [subscription webhooks](https://docs.stripe.com/billing/subscriptions/webhooks).
