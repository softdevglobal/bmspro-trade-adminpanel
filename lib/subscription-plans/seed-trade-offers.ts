import "server-only";
import type { Firestore } from "firebase-admin/firestore";
import { FieldValue } from "firebase-admin/firestore";
import { offerType } from "./offers";
import { TRADE_OFFER_PRESETS } from "./offer-seed-data";
import { SUBSCRIPTION_PLANS_COLLECTION, AI_SUBSCRIPTION_PLANS_COLLECTION } from "./types";
import { softwarePackageSummary } from "./software-bundle";
import type { IncludedSoftwarePackage } from "./types";

type RecordRow = { id: string; data: Record<string, unknown> };
type Change = { id: string; action: "create" | "classify_software" | "link_software"; data: Record<string, unknown>; expected: Record<string, unknown> | null };
const fingerprint = (data: Record<string, unknown>) => JSON.stringify([data.price, data.staff, data.aiMinutes ?? null, data.offerType ?? null, data.active ?? null, data.hidden ?? null, data.plan_key ?? null, data.includedSoftwarePlanId ?? null]);

/** Never reclassify the historical $299 / 50-staff plan as an AI offer. */
export function planTradeOfferSeed(rows: RecordRow[]): Change[] {
  const changes: Change[] = [];
  let software: IncludedSoftwarePackage | null = null;
  for (const preset of TRADE_OFFER_PRESETS) {
    const candidates = rows.filter(row => row.data.plan_key === preset.key ||
      (row.data.price === preset.price && row.data.staff === preset.staff &&
       (preset.offerType === "software_only" ? offerType(row.data) !== "ai_agent" && row.data.aiMinutes == null : offerType(row.data) === "ai_agent" && row.data.aiMinutes === preset.aiMinutes)));
    if (candidates.length > 1) throw new Error(`Multiple candidates for ${preset.name}; review the catalogue before applying.`);
    if (candidates.length === 1) {
      const existing = candidates[0];
      if (existing.data.price !== preset.price || existing.data.staff !== preset.staff || (preset.offerType === "ai_agent" && existing.data.aiMinutes !== preset.aiMinutes)) throw new Error(`${preset.name} has different commercial terms; it will not be overwritten.`);
      if (existing.data.active === false || existing.data.hidden === true) throw new Error(`${preset.name} is hidden or inactive; review its availability manually.`);
      if (preset.offerType === "software_only" && offerType(existing.data) !== "software_only") changes.push({ id: existing.id, action: "classify_software", data: { offerType: "software_only" }, expected: existing.data });
      if (preset.offerType === "software_only") software = softwarePackageSummary(existing.id, existing.data);
      if (preset.offerType === "ai_agent" && !existing.data.includedSoftwarePlanId) {
        if (!software) throw new Error("Choose the software package before linking the existing AI offers.");
        changes.push({ id: existing.id, action: "link_software", data: { includedSoftwarePlanId: software.id, includedSoftwarePackage: software }, expected: existing.data });
      }
      continue;
    }
    const id = `trade-${preset.key.toLowerCase().replaceAll("_", "-")}-r01`;
    if (rows.some(row => row.id === id)) throw new Error(`The reserved offer ID ${id} is already in use.`);
    changes.push({ id, action: "create", expected: null, data: {
      name: preset.name, offerType: preset.offerType, price: preset.price, priceLabel: `AU$${preset.price}/month`,
      staff: preset.staff, aiMinutes: preset.aiMinutes, plan_key: preset.key,
      billingCycle: "monthly", validityDays: 28, description: preset.description,
      active: true, hidden: false, trialDays: 0, popular: preset.key === "AI_AGENT_PRO", color: preset.color,
      icon: preset.offerType === "ai_agent" ? "smart_toy" : "inventory_2", smsPackageId: null,
      includedSoftwarePlanId: preset.offerType === "ai_agent" ? software?.id ?? null : null,
      includedSoftwarePackage: preset.offerType === "ai_agent" ? software : null,
      features: preset.offerType === "ai_agent" ? ["$29 software package included free", "5 staff seats included", `${preset.aiMinutes?.toLocaleString("en-AU")} AI service minutes`] : ["Trade business software", "5 staff seats included", "AI Agent not included"],
      catalogueSource: "trade-subscription-handoff-r01",
    } });
    if (preset.offerType === "software_only") software = softwarePackageSummary(id, changes.at(-1)!.data);
  }
  return changes;
}

export async function seedTradeOffers(db: Firestore, apply = false) {
  const collection = db.collection(SUBSCRIPTION_PLANS_COLLECTION);
  const aiCollection = db.collection(AI_SUBSCRIPTION_PLANS_COLLECTION);
  const [snapshot, aiSnapshot] = await Promise.all([collection.get(), aiCollection.get()]);
  if (snapshot.docs.some(doc => offerType(doc.data()) === "ai_agent")) throw new Error("Migrate AI plans to ai_subscription_plans before seeding.");
  const rows = [...snapshot.docs, ...aiSnapshot.docs].map(doc => ({ id: doc.id, data: doc.data() }));
  const changes = planTradeOfferSeed(rows);
  const targetFor = (change: Change) => db.collection(offerType(change.action === "create" ? change.data : change.expected!) === "ai_agent" ? AI_SUBSCRIPTION_PLANS_COLLECTION : SUBSCRIPTION_PLANS_COLLECTION);
  if (apply && changes.length) await db.runTransaction(async tx => {
    // Check all preconditions before writing. A concurrent catalogue edit aborts
    // instead of changing prices, limits or availability behind the operator.
    for (const change of changes) {
      const current = await tx.get(targetFor(change).doc(change.id));
      if (change.action === "create" ? current.exists : !current.exists || fingerprint(current.data() ?? {}) !== fingerprint(change.expected!)) throw new Error("Catalogue changed during preparation. Re-run the preview.");
    }
    for (const change of changes) {
      const ref = targetFor(change).doc(change.id);
      if (change.action === "create") tx.create(ref, { ...change.data, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      else tx.update(ref, { ...change.data, updatedAt: FieldValue.serverTimestamp() });
    }
  });
  return changes.map(change => ({ id: change.id, action: change.action, name: change.data.name ?? change.expected?.name ?? "Software package", price: change.data.price ?? change.expected?.price, aiMinutes: change.data.aiMinutes ?? change.expected?.aiMinutes ?? null, includedSoftwarePlanId: change.data.includedSoftwarePlanId ?? null }));
}
