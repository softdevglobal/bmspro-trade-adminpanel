import "server-only";
import { randomUUID } from "node:crypto";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import { z } from "zod";
import { AI_USAGE_COLLECTION, setUsageEvent, usageEventRef } from "./server";
import { taskUsage, USAGE_POLICY_VERSION, type UsageEvent } from "./calculation";

export const OWNER_SESSION_MAX_MS = 600_000;
const RECEIPT_GRACE_MS = 120_000;
export const ownerUsageInput = z.discriminatedUnion("action", [
  z.object({ sessionId: z.string().uuid(), action: z.enum(["connected", "heartbeat", "close"]), elapsedMs: z.number().int().min(0).max(OWNER_SESSION_MAX_MS) }).strict(),
  z.object({ sessionId: z.string().uuid(), action: z.literal("reply"), responseId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/) }).strict(),
]);
export type OwnerUsageInput = z.infer<typeof ownerUsageInput>;

export async function createOwnerUsageSession(db: Firestore, businessId: string, ownerUid: string, mode: "voice" | "chat", now = Date.now()) {
  const id = randomUUID();
  await db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("sessions").doc(id).create({
    ownerUid, mode, createdAt: now, connectedAt: null, elapsedMs: 0, closed: false, replies: 0,
    expireAt: Timestamp.fromMillis(now + 86_400_000),
  });
  return id;
}

/** Browser lifecycle receipts, bounded by a server-issued session, clock and ten-minute cap. */
export async function recordOwnerSessionUsage(db: Firestore, businessId: string, ownerUid: string, input: OwnerUsageInput, now = Date.now()): Promise<"saved" | "ignored" | "forbidden"> {
  const ref = db.collection(AI_USAGE_COLLECTION).doc(businessId).collection("sessions").doc(input.sessionId);
  return db.runTransaction(async tx => {
    const row = (await tx.get(ref)).data();
    if (!row || row.ownerUid !== ownerUid || now < row.createdAt || now > row.createdAt + OWNER_SESSION_MAX_MS + RECEIPT_GRACE_MS) return "forbidden";
    if (input.action === "reply") {
      if (row.mode !== "chat") return "forbidden";
      const event: UsageEvent = { ...taskUsage("chat", `owner-chat:${input.sessionId}:${input.responseId}`, now), origin: "owner_dashboard" };
      const old = await tx.get(usageEventRef(db, businessId, event));
      if (old.exists) return "ignored";
      if (row.replies >= 200) return "forbidden";
      setUsageEvent(tx, db, businessId, event);
      tx.update(ref, { replies: row.replies + 1, updatedAt: now });
      return "saved";
    }
    if (row.mode !== "voice") return "forbidden";
    if (row.closed) return "ignored";
    // A final receipt may arrive before the initial one. Its elapsed time still
    // excludes connection setup and is bounded by the server session's age.
    const connectedAt = row.connectedAt ?? Math.max(row.createdAt, now - input.elapsedMs);
    const elapsedMs = Math.max(row.elapsedMs, Math.min(input.elapsedMs, Math.max(0, now - connectedAt), OWNER_SESSION_MAX_MS));
    const event: UsageEvent = { kind: "voice", sourceId: `owner-voice:${input.sessionId}`, startedAt: connectedAt, endedAt: connectedAt + elapsedMs, serviceMs: elapsedMs, policyVersion: USAGE_POLICY_VERSION };
    tx.set(usageEventRef(db, businessId, event), { ...event, origin: "owner_dashboard", recordedAt: now });
    tx.update(ref, { connectedAt, elapsedMs, closed: input.action === "close", updatedAt: now });
    return "saved";
  });
}
