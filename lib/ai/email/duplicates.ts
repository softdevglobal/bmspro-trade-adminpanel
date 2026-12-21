import { createHash } from "node:crypto";

import type { Firestore } from "firebase-admin/firestore";

import { EMAIL_TRIAGE_COLLECTION } from "./collections";

/**
 * The same email delivered twice under different message ids (a forwarder, a provider re-delivery, a folder move that
 * changed the Message-ID header) must be one email: one reply, one customer, one request
 * (docs/sophie-email-improvements/08). The row's own key is the mailbox and the Message-ID header (triage.ts triageId);
 * this is the second key: the same sender, the same subject and the same newest words, within a few minutes.
 * Pure key; one read.
 */

/** Two emails with the same key this close together are the same email. */
export const DUPLICATE_WINDOW_MS = 10 * 60_000;

/** A short email ("ok") is too common to tell apart; an empty one has nothing to compare. */
const MIN_CHARS = 5;

const squash = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();

/** One-way key of who wrote what: never the words themselves. Null when there is too little to compare. */
export function contentKeyOf(senderKey: string, subject: string, latest: string): string | null {
  const words = squash(latest);
  if (words.length < MIN_CHARS) return null;
  return createHash("sha256").update([senderKey, squash(subject).replace(/^(re|fw|fwd):\s*/g, ""), words].join("\n")).digest("hex").slice(0, 32);
}

/** An earlier row of this business with the same key, written within the window. Never the row being sorted. */
export async function isDuplicateContent(
  db: Firestore,
  input: { businessId: string; connectionId: string; ownRowId: string; contentKey: string | null; at: number },
): Promise<boolean> {
  if (!input.contentKey) return false;
  const snap = await db.collection(EMAIL_TRIAGE_COLLECTION)
    .where("businessId", "==", input.businessId)
    .where("contentKey", "==", input.contentKey)
    .limit(10)
    .get();
  return snap.docs.some((doc) => {
    const data = doc.data();
    const at = typeof data.contentAt === "number" ? data.contentAt : null;
    return doc.id !== input.ownRowId && data.businessId === input.businessId && data.connectionId === input.connectionId
      && at !== null && Math.abs(input.at - at) <= DUPLICATE_WINDOW_MS;
  });
}
