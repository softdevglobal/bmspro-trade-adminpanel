/**
 * Read-only AI usage ledger check (QA R01, AI usage). For every saved allowance balance
 * (ai_usage_accounts/{business}/allowance_periods/{periodStart}) it compares the balance's used
 * time with that period's usage events, added up by Firestore. It also counts reservations past
 * their expiry that still hold allowance. Writes nothing. Prints counts and minutes only, never
 * business names or ids.
 *
 *   npm run check:ai-usage-ledger
 *
 * A call reserved in one period is charged whole to that period's balance, while its usage event is
 * split at the period boundary. So a small gap is expected only for a period with a call across an edge.
 */
import type { Firestore } from "firebase-admin/firestore";
import { adminDb } from "../lib/firebase/admin";
import { AI_USAGE_COLLECTION } from "../lib/ai/usage/collections";
import { usageTotals } from "../lib/ai/usage/totals";

/** Gaps under a second are rounding, not drift. */
const TOLERANCE_MS = 1000;

export async function checkAiUsageLedger(db: Firestore, now = Date.now()) {
  const counts = {
    accounts: 0, balances: 0, currentBalances: 0, matching: 0,
    // The balance is lower than the events: calls could run past the paid minutes.
    balanceBelowEvents: 0,
    // The balance is higher than the events: calls could stop before the paid minutes run out.
    balanceAboveEvents: 0,
    balancesWithoutPeriod: 0, expiredHolds: 0, largestGapMinutes: 0,
  };
  let largestGapMs = 0;
  for (const account of await db.collection(AI_USAGE_COLLECTION).listDocuments()) {
    counts.accounts += 1;
    const balances = await account.collection("allowance_periods").get();
    for (const balance of balances.docs) {
      counts.balances += 1;
      const row = balance.data();
      const start = Number(row.periodStart ?? balance.id);
      const end = Number(row.periodEnd);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        counts.balancesWithoutPeriod += 1;
        continue;
      }
      if (start <= now && now < end) counts.currentBalances += 1;
      const { breakdown } = await usageTotals(account.collection("events"), { start, end, basis: "ai_package" });
      const gap = Math.max(0, Number(row.usedMs ?? 0)) - (breakdown.voice + breakdown.chat + breakdown.email);
      if (Math.abs(gap) < TOLERANCE_MS) counts.matching += 1;
      else if (gap < 0) counts.balanceBelowEvents += 1;
      else counts.balanceAboveEvents += 1;
      largestGapMs = Math.max(largestGapMs, Math.abs(gap));
    }
    // One equality filter, so no extra index: the few open reservations are filtered here.
    const open = await account.collection("allowance_reservations").where("state", "==", "reserved").get();
    counts.expiredHolds += open.docs.filter(doc => Number(doc.data().expiresAt) <= now).length;
  }
  counts.largestGapMinutes = Math.round(largestGapMs / 6_000) / 10;
  return counts;
}

if (process.argv[1]?.endsWith("check-ai-usage-ledger.ts")) {
  checkAiUsageLedger(adminDb)
    .then((counts) => {
      console.log(JSON.stringify(counts));
      process.exit(0);
    })
    .catch((error: unknown) => {
      console.error("AI usage ledger check failed:", error instanceof Error ? error.message : "unknown");
      process.exit(1);
    });
}
