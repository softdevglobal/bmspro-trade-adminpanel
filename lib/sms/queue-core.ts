/**
 * Spaced SMS queue: at most one gateway send per `gapMs`, across all server instances.
 * Takes the Firestore instance as an argument so it can run against the emulator.
 */
import type { Firestore } from "firebase-admin/firestore";

export const SMS_QUEUE_COLLECTION = "sms_queue";
export const SMS_QUEUE_STATE_COLLECTION = "sms_queue_state";

/** 0 = account, quote and invoice messages, 1 = campaigns and review requests. Lower goes first. */
const PRIORITIES = [0, 1] as const;
const MAX_ATTEMPTS = 5;
const RETRY_BASE_MS = 60_000;
const STALE_SENDING_MS = 5 * 60_000;

export type NewQueuedSms = {
  recipient: string;
  message: string;
  businessId: string | null;
  senderName: string | null;
  receiverName: string | null;
  source: string | null;
  creditsReserved: boolean;
};

export type QueuedSms = NewQueuedSms & { id: string; attempts: number };

export type QueueSendResult = {
  ok: boolean;
  status: "sent" | "failed" | "skipped";
  statusDetail: string;
  error?: string;
  httpStatus?: number;
};

export type QueueRunSummary = { sent: number; failed: number; retried: number };

export function smsPriority(source: string | null): 0 | 1 {
  return source === "custom_message" || source === "review_request" ? 1 : 0;
}

/**
 * Stores messages for sending. Returns how many were written: fewer than asked
 * means a write failed and the rest were not stored.
 */
export async function enqueueSms(db: Firestore, messages: NewQueuedSms[], now = Date.now()): Promise<number> {
  let written = 0;
  while (written < messages.length) {
    const chunk = messages.slice(written, written + 400);
    const batch = db.batch();
    for (const sms of chunk) {
      batch.create(db.collection(SMS_QUEUE_COLLECTION).doc(), {
        ...sms,
        priority: smsPriority(sms.source),
        status: "pending",
        attempts: 0,
        availableAt: now,
        createdAt: now,
      });
    }
    try {
      await batch.commit();
    } catch (error) {
      console.error("[sms queue] enqueue failed", error);
      break;
    }
    written += chunk.length;
  }
  return written;
}

type Claim = { kind: "message"; item: QueuedSms } | { kind: "wait"; ms: number } | { kind: "empty" };

/** Takes the next due message and reserves the send slot in one transaction. */
async function claimNext(db: Firestore, slotKey: string, gapMs: number, now: () => number): Promise<Claim> {
  const slotRef = db.collection(SMS_QUEUE_STATE_COLLECTION).doc(slotKey);

  return db.runTransaction<Claim>(async (tx) => {
    const slot = await tx.get(slotRef);
    const time = now();

    for (const priority of PRIORITIES) {
      const head = await tx.get(
        db
          .collection(SMS_QUEUE_COLLECTION)
          .where("status", "==", "pending")
          .where("priority", "==", priority)
          .orderBy("availableAt")
          .limit(1),
      );
      const doc = head.docs[0];
      if (!doc || doc.data().availableAt > time) continue;

      const nextSlotAt = Number(slot.data()?.nextSlotAt ?? 0);
      if (nextSlotAt > time) return { kind: "wait", ms: nextSlotAt - time };

      const attempts = Number(doc.data().attempts ?? 0) + 1;
      tx.update(doc.ref, { status: "sending", attempts, claimedAt: time });
      tx.set(slotRef, { nextSlotAt: time + gapMs });
      return { kind: "message", item: { ...(doc.data() as NewQueuedSms), id: doc.id, attempts } };
    }

    return { kind: "empty" };
  });
}

/**
 * A message left in "sending" means the process died mid-send. It may already have
 * gone out, so it is marked failed and never resent, and its credit is not refunded.
 */
export async function failStaleSends(
  db: Firestore,
  onFinal: (item: QueuedSms, result: QueueSendResult) => Promise<void>,
  now = Date.now(),
): Promise<void> {
  const sending = await db.collection(SMS_QUEUE_COLLECTION).where("status", "==", "sending").get();

  for (const doc of sending.docs) {
    if (Number(doc.data().claimedAt ?? 0) > now - STALE_SENDING_MS) continue;

    const claimed = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(doc.ref);
      if (fresh.data()?.status !== "sending") return false;
      tx.update(doc.ref, { status: "failed", statusDetail: "outcome_unknown", finishedAt: now });
      return true;
    });

    if (claimed) {
      await onFinal(
        { ...(doc.data() as NewQueuedSms), id: doc.id, attempts: Number(doc.data().attempts), creditsReserved: false },
        { ok: false, status: "failed", statusDetail: "outcome_unknown" },
      );
    }
  }
}

/** Sends due messages, one per gap, until the queue is idle or the time budget is used. */
export async function runSmsQueue(options: {
  db: Firestore;
  slotKey: string;
  gapMs: number;
  budgetMs: number;
  send: (item: QueuedSms) => Promise<QueueSendResult>;
  onFinal: (item: QueuedSms, result: QueueSendResult) => Promise<void>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<QueueRunSummary> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + options.budgetMs;
  const summary: QueueRunSummary = { sent: 0, failed: 0, retried: 0 };

  for (;;) {
    const claim = await claimNext(options.db, options.slotKey, options.gapMs, now);
    if (claim.kind === "empty") return summary;
    if (claim.kind === "wait") {
      if (now() + claim.ms > deadline) return summary;
      await sleep(claim.ms);
      continue;
    }

    const { item } = claim;
    const result = await options.send(item);
    const ref = options.db.collection(SMS_QUEUE_COLLECTION).doc(item.id);
    // Count the gap from the end of this send, so a slow claim or request cannot shorten it.
    await options.db
      .collection(SMS_QUEUE_STATE_COLLECTION)
      .doc(options.slotKey)
      // A skipped message never reached the phone, so it does not use up the gap.
      .set({ nextSlotAt: result.status === "skipped" ? now() : now() + options.gapMs });

    // 429 means the gateway queued nothing, so sending again cannot duplicate.
    if (result.httpStatus === 429 && item.attempts < MAX_ATTEMPTS) {
      await ref.update({
        status: "pending",
        statusDetail: result.statusDetail,
        availableAt: now() + RETRY_BASE_MS * 2 ** (item.attempts - 1),
      });
      summary.retried += 1;
      continue;
    }

    await ref.update({
      status: result.ok ? "sent" : "failed",
      statusDetail: result.statusDetail,
      finishedAt: now(),
    });
    summary[result.ok ? "sent" : "failed"] += 1;
    await options.onFinal(item, result);
  }
}
