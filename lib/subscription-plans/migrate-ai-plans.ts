import type { Firestore } from "firebase-admin/firestore";
import { isDeepStrictEqual } from "node:util";
import { offerType } from "./offers";
import { AI_SUBSCRIPTION_PLANS_COLLECTION, SUBSCRIPTION_PLANS_COLLECTION } from "./types";

/** Preserve IDs and every stored field. Copy and source removal commit atomically. */
export async function migrateAiPlans(db: Firestore, apply = false) {
  const source = db.collection(SUBSCRIPTION_PLANS_COLLECTION);
  const destination = db.collection(AI_SUBSCRIPTION_PLANS_COLLECTION);
  const snapshot = await source.get();
  const candidates = snapshot.docs.filter(doc => offerType(doc.data()) === "ai_agent");
  if (candidates.length > 200) throw new Error("Too many AI plans for a single atomic migration; review manually.");
  const targets = await Promise.all(candidates.map(doc => destination.doc(doc.id).get()));
  candidates.forEach((doc, i) => {
    if (targets[i].exists && !isDeepStrictEqual(targets[i].data(), doc.data())) throw new Error(`Destination conflict for ${doc.id}; nothing moved.`);
  });
  if (apply && candidates.length) await db.runTransaction(async tx => {
    const reads = await Promise.all(candidates.map(async doc => ({
      original: doc,
      current: await tx.get(source.doc(doc.id)),
      target: await tx.get(destination.doc(doc.id)),
    })));
    for (const { original, current, target } of reads) {
      if (!current.exists || !isDeepStrictEqual(current.data(), original.data())) throw new Error("Catalogue changed; run preview again. Nothing moved.");
      if (target.exists && !isDeepStrictEqual(target.data(), current.data())) throw new Error(`Destination conflict for ${original.id}; nothing moved.`);
    }
    for (const { original, current, target } of reads) {
      if (!target.exists) tx.create(destination.doc(original.id), current.data()!);
      tx.delete(source.doc(original.id));
    }
  });
  return candidates.map(doc => ({ id: doc.id, name: doc.data().name, offerType: offerType(doc.data()) }));
}
