import "server-only";
import type { Firestore, Transaction } from "firebase-admin/firestore";
import { AI_USAGE_COLLECTION } from "./collections";

/**
 * Minutes held for calls that have started but not yet been logged, so that two calls arriving
 * together cannot both be answered on the same last minutes. All of a business's holds live in one
 * document, which makes competing calls conflict on it.
 */
export const CALL_HOLD_MS = 5 * 60_000;
/** A call that never sends its log stops holding minutes after this long. */
export const CALL_HOLD_TTL_MS = 15 * 60_000;

type Holds = Record<string, { ms: number; expiresAt: number }>;

const holdsRef = (db: Firestore, businessId: string) =>
  db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("holds").doc("calls");

const live = (holds: unknown, now: number): Holds =>
  Object.fromEntries(Object.entries((holds ?? {}) as Holds).filter(([, hold]) => hold.expiresAt > now));

/** True when minutes were left after other calls' holds, and this call now holds some. */
export async function holdCallMinutes(db: Firestore, businessId: string, callId: string,
  remainingMs: () => Promise<number>, now = Date.now()): Promise<boolean> {
  return db.runTransaction(async tx => {
    const ref = holdsRef(db, businessId);
    // Read the holds before the usage, so a call being settled cannot be missed by both.
    const holds = live((await tx.get(ref)).data()?.holds, now);
    const remaining = await remainingMs();
    const held = Object.entries(holds).reduce((sum, [id, hold]) => sum + (id === callId ? 0 : hold.ms), 0);
    if (remaining - held <= 0) return false;
    holds[callId] = { ms: CALL_HOLD_MS, expiresAt: now + CALL_HOLD_TTL_MS };
    tx.set(ref, { holds });
    return true;
  });
}

/** Reads inside the caller's transaction and returns the write that drops this call's hold. */
export async function releaseCallHold(tx: Transaction, db: Firestore, businessId: string, callId: string, now = Date.now()) {
  const ref = holdsRef(db, businessId);
  const holds = live((await tx.get(ref)).data()?.holds, now);
  if (!holds[callId]) return () => {};
  delete holds[callId];
  return () => { tx.set(ref, { holds }); };
}
