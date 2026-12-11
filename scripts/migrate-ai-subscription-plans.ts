import { adminDb } from "../lib/firebase/admin";
import { migrateAiPlans } from "../lib/subscription-plans/migrate-ai-plans";

async function main() {
  const project = process.env.FIREBASE_ADMIN_PROJECT_ID;
  const apply = process.argv.includes("--apply");
  if (process.env.FIRESTORE_EMULATOR_HOST) throw new Error("Unset FIRESTORE_EMULATOR_HOST for this migration.");
  if (apply && !process.argv.includes(`--project=${project}`)) throw new Error("Applying requires --project=<exact Firebase project ID>.");
  console.log(JSON.stringify({ project, mode: apply ? "apply" : "preview", source: "subscription_plans", destination: "ai_subscription_plans" }));
  const moved = await migrateAiPlans(adminDb, apply);
  console.log(JSON.stringify({ count: moved.length, plans: moved }, null, 2));
  if (apply) {
    const remaining = await migrateAiPlans(adminDb);
    if (remaining.length) throw new Error("AI plans remain in the public collection. Review concurrent catalogue writes.");
    console.log("Verified: no AI plans remain in subscription_plans.");
  }
}
main().then(() => process.exit(0)).catch(error => { console.error(error.message); process.exit(1); });
