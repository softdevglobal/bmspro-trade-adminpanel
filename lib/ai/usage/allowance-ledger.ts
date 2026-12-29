import "server-only";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import { AI_USAGE_COLLECTION } from "./collections";

export type AiAllowancePeriod = { start: number; end: number };
type ReserveResult = "reserved" | "already_reserved" | "unavailable";

function ledgerRef(db: Firestore, businessId: string, period: AiAllowancePeriod) {
  return db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("allowance_periods").doc(String(period.start));
}
function reservationRef(db: Firestore, businessId: string, id: string) {
  return db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("allowance_reservations").doc(id);
}

/** Atomically reserves allowance. baselineUsedMs comes from immutable usage events. */
export async function reserveAiAllowance(db: Firestore, input: {
  businessId: string; id: string; period: AiAllowancePeriod; allowanceMs: number;
  baselineUsedMs: number; reserveMs: number; now?: number;
}): Promise<ReserveResult> {
  const now = input.now ?? Date.now();
  if (!input.businessId || !/^[A-Za-z0-9_-]{1,128}$/.test(input.id) ||
      !Number.isFinite(input.period.start) || !Number.isFinite(input.period.end) || input.period.end <= input.period.start ||
      !Number.isFinite(input.allowanceMs) || !Number.isFinite(input.baselineUsedMs) || !Number.isFinite(input.reserveMs) ||
      input.allowanceMs < 0 || input.baselineUsedMs < 0 || input.reserveMs <= 0) return "unavailable";
  const balance = ledgerRef(db, input.businessId, input.period);
  const reservation = reservationRef(db, input.businessId, input.id);
  return db.runTransaction(async tx => {
    const [reservationSnap, balanceSnap] = await Promise.all([tx.get(reservation), tx.get(balance)]);
    const existing = reservationSnap.data();
    if (existing?.state === "reserved" && existing.periodStart === input.period.start && Number(existing.expiresAt) > now) return "already_reserved";
    if (existing?.state === "settled") return "unavailable";

    // Firestore requires every transaction read to finish before the first write.
    const expired = await tx.get(db.collection(AI_USAGE_COLLECTION).doc(input.businessId)
      .collection("allowance_reservations").where("periodStart", "==", input.period.start)
      .where("state", "==", "reserved").where("expiresAt", "<=", now).limit(100));
    let reservedMs = Number(balanceSnap.get("reservedMs") ?? 0);
    if (existing?.state === "reserved" && existing.periodStart === input.period.start) {
      reservedMs = Math.max(0, reservedMs - Math.max(0, Number(existing.reservedMs ?? 0)));
    }
    // Recover abandoned reservations before calculating available allowance.
    for (const row of expired.docs) {
      if (row.id === input.id) continue;
      reservedMs = Math.max(0, reservedMs - Math.max(0, Number(row.get("reservedMs") ?? 0)));
    }
    const usedMs = Math.max(Number(balanceSnap.get("usedMs") ?? 0), input.baselineUsedMs);
    if (usedMs + reservedMs + input.reserveMs > input.allowanceMs) return "unavailable";
    if (existing?.state === "reserved" && existing.periodStart === input.period.start) {
      tx.update(reservation, { state: "released", releasedAt: now, releaseReason: "expired" });
    }
    for (const row of expired.docs) {
      if (row.id !== input.id) tx.update(row.ref, { state: "released", releasedAt: now, releaseReason: "expired" });
    }
    tx.set(balance, { periodStart: input.period.start, periodEnd: input.period.end,
      allowanceMs: input.allowanceMs, usedMs, reservedMs: reservedMs + input.reserveMs,
      revision: Number(balanceSnap.get("revision") ?? 0) + 1, updatedAt: now }, { merge: true });
    tx.set(reservation, { businessId: input.businessId, periodStart: input.period.start,
      periodEnd: input.period.end, reservedMs: input.reserveMs, state: "reserved",
      createdAt: now, expiresAt: Math.min(input.period.end, now + 15 * 60_000),
      expireAt: Timestamp.fromMillis(now + 180 * 86_400_000) });
    return "reserved";
  });
}

/** Releases expired reservations on package checks so crashes cannot strand allowance. */
export async function releaseExpiredAiAllowances(db: Firestore, businessId: string, periodStart: number, now = Date.now()) {
  const reservations = db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("allowance_reservations");
  const balance = db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("allowance_periods").doc(String(periodStart));
  await db.runTransaction(async tx => {
    const [expired, current] = await Promise.all([
      tx.get(reservations.where("periodStart", "==", periodStart).where("state", "==", "reserved").where("expiresAt", "<=", now).limit(100)),
      tx.get(balance),
    ]);
    if (expired.empty) return;
    const releasedMs = expired.docs.reduce((sum, doc) => sum + Math.max(0, Number(doc.get("reservedMs") ?? 0)), 0);
    for (const doc of expired.docs) tx.update(doc.ref, { state: "released", releasedAt: now, releaseReason: "expired" });
    tx.set(balance, { reservedMs: Math.max(0, Number(current.get("reservedMs") ?? 0) - releasedMs),
      revision: Number(current.get("revision") ?? 0) + 1, updatedAt: now }, { merge: true });
  });
}

export async function releaseAiAllowance(db: Firestore, businessId: string, id: string, now = Date.now()): Promise<boolean> {
  const reservation = reservationRef(db, businessId, id);
  return db.runTransaction(async tx => {
    const row = await tx.get(reservation);
    if (row.get("state") === "released") return true;
    if (row.get("state") !== "reserved") return false;
    const balance = ledgerRef(db, businessId, { start: Number(row.get("periodStart")), end: Number(row.get("periodEnd")) });
    const current = await tx.get(balance);
    tx.set(balance, { reservedMs: Math.max(0, Number(current.get("reservedMs") ?? 0) - Number(row.get("reservedMs") ?? 0)),
      revision: Number(current.get("revision") ?? 0) + 1, updatedAt: now }, { merge: true });
    tx.update(reservation, { state: "released", releasedAt: now });
    return true;
  });
}
