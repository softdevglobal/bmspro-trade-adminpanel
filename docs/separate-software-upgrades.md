# Separate software upgrades for AI customers

An AI customer can buy a higher software tier at its full catalogue price without replacing the AI package. Example: AI Premium remains AU$599/month with 5,000 AI minutes, while Trade Pro is a separate AU$99/28-day subscription. Its 10-seat cap replaces the included 5 seats: 10 total, not 15. There is no AU$29 credit.

The owner sees **Upgrade software** on eligible software cards and a confirmation explaining the extra recurring charge. The current AI plan stays current; after payment, the purchased software tier is also marked current. Existing software-only customers retain the original subscription-change flow. Existing paid standalone software subscriptions are not duplicated by this flow.

Checkout uses the existing Stripe account/configuration and a single full-price recurring line item. It uses the catalogue's actual validity days (28 or 7), independently of the AI billing period. No seats are granted on checkout creation or cancellation. A verified paid invoice atomically writes `businesses/{id}.softwareUpgrade`; the main `planId`, `plan`, `stripeSubscriptionId`, AI usage account, base period and SMS balance are not replaced. This change covers the software staff allowance; it does not add another SMS quota or reset existing SMS use.

Both signed `invoice.paid` webhooks and authenticated checkout-return reconciliation use the same `software_upgrade_invoices/{invoiceId}` receipt. Retries cannot grant seats twice or reset AI minutes. An immutable checkout attempt snapshots price and staff limits. Active subscriptions/open checkouts cannot be duplicated. Failed renewals grant no new software period. Cancellation keeps already-paid seats until the paid period ends; then staff management falls back to the included/base allowance. Existing staff are not deleted, but further creation is blocked when over the effective cap.

Staff creation and the package snapshot use the same effective staff resolver. AI package edits/renewals cannot overwrite the separately paid software allowance. Software and AI limits are never summed.

## Local test

1. Use existing Stripe test keys and sign in to a business with an AI package and a 5-seat base allowance.
2. Open **Packages → Subscription** and choose Trade Pro's **Upgrade software** button. Confirm that the dialog says the full AU$99 every 28 days, 10 total staff and unchanged AI minutes.
3. Use Stripe test Checkout. After returning, both AI Premium and Trade Pro should be marked current, with the separate software tier described above the cards. Team management should allow up to 10 staff.
4. Verify that AI usage still shows the same package/minutes and usage history, and that SMS consumption has not reset.
5. Forward `invoice.paid` and `customer.subscription.deleted` events from the same sandbox to `/api/stripe/webhook` for this software purchase. The separate `/api/stripe/ai-sandbox/webhook` endpoint handles AI sandbox subscriptions, not software upgrades. For localhost:

```powershell
stripe listen --events invoice.paid,customer.subscription.deleted --forward-to localhost:3002/api/stripe/webhook
```

Use that listener's signing secret in `STRIPE_WEBHOOK_SECRET` (comma-separated secrets are supported) and restart when changing environment settings. Test paid renewals, duplicate invoice delivery and cancellation in Stripe. For cancellation, the already-paid software period remains valid until its end.

Deploy the updated Firestore rules before enabling externally: `software_upgrade_checkouts` and `software_upgrade_invoices` are Admin SDK only. No composite indexes are required. No real checkout, subscription or payment is created by the automated tests.

```powershell
node --import tsx --import ./scripts/stub-server-only.mjs --test scripts/test-software-upgrade.ts scripts/test-ai-stripe-sandbox.ts scripts/test-ai-packages-api.ts
```

Self-service switching/proration between already-purchased separate software tiers and cancellation controls are not added here. Manage existing separate subscriptions in Stripe; the UI blocks a second concurrent software purchase. This does not migrate old subscriptions or collect payment automatically.
