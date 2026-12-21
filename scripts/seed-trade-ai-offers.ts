import { loadEnvConfig } from "@next/env";

async function main() {
  loadEnvConfig(process.cwd(), true);
  const { adminDb } = await import("../lib/firebase/admin");
  const { seedTradeOffers } = await import("../lib/subscription-plans/seed-trade-offers");
  const apply = process.argv.includes("--apply");
  const changes = await seedTradeOffers(adminDb, apply);
  console.log(JSON.stringify({ mode: apply ? "applied" : "preview", changes }, null, 2));
}
void main().catch(error => { console.error(error instanceof Error ? error.message : "Offer setup failed."); process.exitCode = 1; });
