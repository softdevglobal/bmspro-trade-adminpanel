import "server-only";
import { randomUUID } from "node:crypto";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import { z } from "zod";
import { AI_USAGE_COLLECTION, setUsageEvent, usageEventRef } from "./server";
import { taskUsage, USAGE_POLICY_VERSION, type UsageEvent } from "./calculation";
import { getAiAllowanceBudget } from "../package-access";
import { releaseAiAllowance, reserveAiAllowance } from "./allowance-ledger";

export const OWNER_SESSION_MAX_MS = 600_000;
const RECEIPT_GRACE_MS = 120_000;
export const ownerUsageInput = z.discriminatedUnion("action", [
  z.object({ sessionId: z.string().uuid(), action: z.enum(["connected", "heartbeat", "close"]), elapsedMs: z.number().int().min(0).max(OWNER_SESSION_MAX_MS) }).strict(),
  z.object({ sessionId: z.string().uuid(), action: z.literal("reply"), responseId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/) }).strict(),
]);
export type OwnerUsageInput = z.infer<typeof ownerUsageInput>;

export async function createOwnerUsageSession(db: Firestore, businessId: string, ownerUid: string, mode: "voice" | "chat", now = Date.now()) {
  const id = randomUUID();
  const budget = await getAiAllowanceBudget(db, businessId, now);
  if (!budget) throw new Error("No active AI allowance");
  const remainingMs = budget.allowanceMs - budget.usedMs;
  const reserveMs = Math.min(OWNER_SESSION_MAX_MS, remainingMs, budget.period.end - now);
  if (mode === "chat" && reserveMs < 30_000) throw new Error("No AI allowance remains for a chat reply");
  const reserved = await reserveAiAllowance(db, { businessId, id, period: budget.period,
    allowanceMs: budget.allowanceMs, baselineUsedMs: budget.usedMs, reserveMs, now });
  if (reserved === "unavailable") throw new Error("No AI allowance remains for this session");
  try {
    await db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("sessions").doc(id).create({
      ownerUid, mode, createdAt: now, connectedAt: null, elapsedMs: 0, closed: false, replies: 0,
      reservationId: id, reservedMs: reserveMs, periodStart: budget.period.start, periodEnd: budget.period.end,
      expireAt: Timestamp.fromMillis(now + 86_400_000),
    });
  } catch (error) {
    await releaseAiAllowance(db, businessId, id, now);
    throw error;
  }
  return id;
}

export async function releaseOwnerUsageSession(db: Firestore, businessId: string, id: string, now = Date.now()) {
  await releaseAiAllowance(db, businessId, id, now);
  await db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("sessions").doc(id)
    .set({ closed: true, updatedAt: now }, { merge: true });
}

/** Browser lifecycle receipts, bounded by a server-issued session, clock and ten-minute cap. */
export async function recordOwnerSessionUsage(db: Firestore, businessId: string, ownerUid: string, input: OwnerUsageInput, now = Date.now()): Promise<"saved" | "ignored" | "forbidden"> {
  const ref = db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("sessions").doc(input.sessionId);
  return db.runTransaction(async tx => {
    const sessionSnap = await tx.get(ref);
    const row = sessionSnap.data();
    if (!row || row.ownerUid !== ownerUid || now < row.createdAt || now > row.createdAt + OWNER_SESSION_MAX_MS + RECEIPT_GRACE_MS) return "forbidden";
    const reservationRef = db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("allowance_reservations").doc(input.sessionId);
    const reservationSnap = await tx.get(reservationRef);
    const reservation = reservationSnap.data();
    if (!reservation || reservation.state !== "reserved") return row.closed ? "ignored" : "forbidden";
    const balanceRef = db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("allowance_periods").doc(String(reservation.periodStart));
    const balanceSnap = await tx.get(balanceRef);
    if (input.action === "close" && row.mode === "chat") {
      tx.update(balanceRef, { reservedMs: Math.max(0, Number(balanceSnap.get("reservedMs") ?? 0) - Number(reservation.reservedMs ?? 0)),
        revision: Number(balanceSnap.get("revision") ?? 0) + 1, updatedAt: now });
      tx.update(reservationRef, { state: "settled", actualMs: 0, settledAt: now });
      tx.update(ref, { closed: true, updatedAt: now });
      return "saved";
    }
    if (input.action === "reply") {
      if (row.mode !== "chat") return "forbidden";
      const event: UsageEvent = { ...taskUsage("chat", `owner-chat:${input.sessionId}:${input.responseId}`, now), origin: "owner_dashboard" };
      const old = await tx.get(usageEventRef(db, businessId, event));
      if (old.exists) return "ignored";
      if (row.replies >= Math.min(200, Math.floor(Number(row.reservedMs ?? 0) / event.serviceMs))) return "forbidden";
      const reservedMs = Math.max(0, Number(reservation.reservedMs ?? 0));
      if (reservedMs < event.serviceMs) return "forbidden";
      setUsageEvent(tx, db, businessId, event);
      tx.update(balanceRef, { usedMs: Number(balanceSnap.get("usedMs") ?? 0) + event.serviceMs,
        reservedMs: Math.max(0, Number(balanceSnap.get("reservedMs") ?? 0) - event.serviceMs),
        revision: Number(balanceSnap.get("revision") ?? 0) + 1, updatedAt: now });
      tx.update(reservationRef, { reservedMs: reservedMs - event.serviceMs });
      tx.update(ref, { replies: row.replies + 1, updatedAt: now });
      return "saved";
    }
    if (row.mode === "chat") {
      tx.update(ref, { updatedAt: now });
      return "saved";
    }
    if (row.mode !== "voice") return "forbidden";
    if (row.closed) return "ignored";
    // A final receipt may arrive before the initial one. Its elapsed time still
    // excludes connection setup and is bounded by the server session's age.
    const connectedAt = row.connectedAt ?? Math.max(row.createdAt, now - input.elapsedMs);
    const previousElapsedMs = Math.max(0, Number(row.elapsedMs ?? 0));
    const elapsedMs = Math.max(previousElapsedMs, Math.min(input.elapsedMs, Math.max(0, now - connectedAt),
      Number(row.reservedMs ?? 0), previousElapsedMs + Math.max(0, Number(reservation.reservedMs ?? 0)), OWNER_SESSION_MAX_MS));
    const deltaMs = Math.max(0, elapsedMs - previousElapsedMs);
    const reservationRemainingMs = Math.max(0, Number(reservation.reservedMs ?? 0));
    const event: UsageEvent = { kind: "voice", sourceId: `owner-voice:${input.sessionId}`, startedAt: connectedAt, endedAt: connectedAt + elapsedMs, serviceMs: elapsedMs, policyVersion: USAGE_POLICY_VERSION };
    tx.set(usageEventRef(db, businessId, event), { ...event, origin: "owner_dashboard", recordedAt: now });
    tx.update(balanceRef, { usedMs: Number(balanceSnap.get("usedMs") ?? 0) + deltaMs,
      reservedMs: Math.max(0, Number(balanceSnap.get("reservedMs") ?? 0) -
        (input.action === "close" ? reservationRemainingMs : deltaMs)),
      revision: Number(balanceSnap.get("revision") ?? 0) + 1, updatedAt: now });
    if (input.action === "close") tx.update(reservationRef, { state: "settled", reservedMs: 0, actualMs: elapsedMs, settledAt: now });
    else tx.update(reservationRef, { reservedMs: Math.max(0, reservationRemainingMs - deltaMs) });
    tx.update(ref, { connectedAt, elapsedMs, closed: input.action === "close", updatedAt: now });
    return "saved";
  });
}
