import "server-only";

import { FieldValue, Timestamp } from "firebase-admin/firestore";

import { adminDb } from "@/lib/firebase/admin";

import { AGENT_LINK_OUTBOX_COLLECTION, OUTBOX_LEASE_MS, type OutboxEntry, type OutboxKind, type OutboxStore } from "./outbox";

/**
 * The outbox in the Admin-SDK-only collection ai_agent_link_outbox (see firestore.rules).
 * Due entries are found with a single-field range query on nextAttemptAt, so no composite index is needed.
 * A failed entry has nextAttemptAt null and is never picked up again.
 */
const KINDS: readonly OutboxKind[] = ["agent-link-event", "sales-event"];
const collection = () => adminDb.collection(AGENT_LINK_OUTBOX_COLLECTION);

export const firestoreOutboxStore: OutboxStore = {
  async put(entry) {
    await collection().doc(entry.id).set({
      kind: entry.kind, body: entry.body, attempts: entry.attempts, supersedeKey: entry.supersedeKey, status: "waiting",
      nextAttemptAt: Timestamp.fromDate(entry.nextAttemptAt), lastCode: entry.lastCode,
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
  },
  async removeSuperseded(supersedeKey) {
    const snap = await collection().where("supersedeKey", "==", supersedeKey).limit(20).get();
    if (snap.empty) return;
    const batch = adminDb.batch();
    for (const doc of snap.docs) batch.delete(doc.ref);
    await batch.commit();
  },
  async claimDue(now, limit) {
    const due = await collection().where("nextAttemptAt", "<=", Timestamp.fromDate(now)).orderBy("nextAttemptAt").limit(limit).get();
    const claimed: OutboxEntry[] = [];
    for (const doc of due.docs) {
      const entry = await adminDb.runTransaction(async (tx) => {
        const snap = await tx.get(doc.ref);
        const data = snap.data();
        const next = data?.nextAttemptAt;
        if (!data || data.status !== "waiting" || !(next instanceof Timestamp) || next.toMillis() > now.getTime()) return null;
        if (!KINDS.includes(data.kind) || typeof data.body !== "string") return null;
        // The lease: a parallel run sees a future nextAttemptAt and skips this entry.
        tx.update(doc.ref, { nextAttemptAt: Timestamp.fromMillis(now.getTime() + OUTBOX_LEASE_MS), updatedAt: FieldValue.serverTimestamp() });
        return { id: doc.id, kind: data.kind as OutboxKind, body: data.body, attempts: typeof data.attempts === "number" ? data.attempts : 1 };
      });
      if (entry) claimed.push(entry);
    }
    return claimed;
  },
  async reschedule(id, update) {
    await collection().doc(id).update({
      attempts: update.attempts, nextAttemptAt: Timestamp.fromDate(update.nextAttemptAt), lastCode: update.lastCode, updatedAt: FieldValue.serverTimestamp(),
    });
  },
  async markFailed(id, update) {
    await collection().doc(id).update({
      status: "failed", attempts: update.attempts, nextAttemptAt: null, lastCode: update.lastCode,
      failedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
  },
  async keepFailed(entry) {
    await collection().doc(entry.id).set({
      kind: entry.kind, body: entry.body, attempts: entry.attempts, supersedeKey: entry.supersedeKey, status: "failed",
      nextAttemptAt: null, lastCode: entry.lastCode,
      createdAt: FieldValue.serverTimestamp(), failedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
  },
  async remove(id) {
    await collection().doc(id).delete();
  },
  async listFailed(limit) {
    // Equality on one field only, so no composite index; sorted here.
    const snap = await collection().where("status", "==", "failed").limit(200).get();
    return snap.docs
      .map(doc => ({ doc, data: doc.data() }))
      .filter(({ data }) => KINDS.includes(data.kind) && typeof data.body === "string")
      .map(({ doc, data }) => ({
        id: doc.id, kind: data.kind as OutboxKind, body: data.body as string, attempts: typeof data.attempts === "number" ? data.attempts : 0,
        lastCode: typeof data.lastCode === "string" ? data.lastCode : "", failedAt: data.failedAt instanceof Timestamp ? data.failedAt.toDate() : null,
      }))
      .sort((a, b) => (b.failedAt?.getTime() ?? 0) - (a.failedAt?.getTime() ?? 0))
      .slice(0, limit);
  },
  async listUnalerted(limit) {
    // Equality on one field only, so no composite index; filtered here.
    const snap = await collection().where("status", "==", "failed").limit(200).get();
    return snap.docs
      .map(doc => ({ doc, data: doc.data() }))
      .filter(({ data }) => !data.alertedAt && KINDS.includes(data.kind) && typeof data.body === "string")
      .slice(0, limit)
      .map(({ doc, data }) => ({
        id: doc.id, kind: data.kind as OutboxKind, body: data.body as string, attempts: typeof data.attempts === "number" ? data.attempts : 0,
        lastCode: typeof data.lastCode === "string" ? data.lastCode : "", failedAt: data.failedAt instanceof Timestamp ? data.failedAt.toDate() : null,
      }));
  },
  async markAlerted(ids) {
    const batch = adminDb.batch();
    for (const id of ids) batch.update(collection().doc(id), { alertedAt: FieldValue.serverTimestamp() });
    await batch.commit();
  },
  async countWaiting() {
    const snap = await collection().where("status", "==", "waiting").count().get();
    return snap.data().count;
  },
  async claimFailed(id, now) {
    const ref = collection().doc(id);
    return adminDb.runTransaction(async (tx) => {
      const data = (await tx.get(ref)).data();
      if (!data || data.status !== "failed" || !KINDS.includes(data.kind) || typeof data.body !== "string") return null;
      // Waiting with a lease while it is sent, so two clicks do not send it twice; markFailed or remove ends it.
      tx.update(ref, { status: "waiting", nextAttemptAt: Timestamp.fromMillis(now.getTime() + OUTBOX_LEASE_MS), updatedAt: FieldValue.serverTimestamp() });
      return { id, kind: data.kind as OutboxKind, body: data.body, attempts: typeof data.attempts === "number" ? data.attempts : 0 };
    });
  },
  async removeFailed(id) {
    const ref = collection().doc(id);
    return adminDb.runTransaction(async (tx) => {
      const data = (await tx.get(ref)).data();
      if (!data || data.status !== "failed") return false;
      tx.delete(ref);
      return true;
    });
  },
};
