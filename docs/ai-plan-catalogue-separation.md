# AI plan catalogue separation

Software and legacy staff plans remain in `subscription_plans`. AI test packages
live in `ai_subscription_plans`, retaining their document IDs and software-bundle
references. Public signup and ordinary software plan lists exclude AI packages.
Super-admin package management explicitly includes both catalogues. AI selection,
allowance renewal and sandbox checkout read the isolated AI catalogue.

The migration was applied to `bmspro-trade` on 10 December 2026 for AI Agent Starter,
Pro and Premium. It preserved all document fields and IDs and verified that no AI
plans remained in the software catalogue. Business subscriptions, usage accounts,
payments and software catalogue entries were not modified by the migration.

Preview: `node --env-file=.env --import tsx scripts/migrate-ai-subscription-plans.ts`

Apply requires `--apply --project=bmspro-trade`. Copy and source removal use one
transaction; conflicts abort without moving records. Re-running is safe.

The application changes and the Admin-SDK-only rules for the new collection are
local changes; this task did not deploy application code or Firestore rules.
Existing uncommitted billing and sandbox changes were preserved.
