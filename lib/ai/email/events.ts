import "server-only";

import { Timestamp, type Firestore } from "firebase-admin/firestore";

import { writeAgentEvent } from "@/lib/ai/agent/events";
import { EMAIL_MESSAGES_COLLECTION } from "@/lib/email-integration/config";
import { messageDocId } from "@/lib/email-integration/mailbox/ids";
import type { MailboxMetadata } from "@/lib/email-integration/mailbox/provider";

/**
 * New Inbox mail that arrived at or after the cutoff (docs/sophie-email-learning-and-auto-reply.md §4.1).
 * Gmail and Outlook date a message by when it arrived; IMAP by its Date header, which is why the
 * caller only passes mail from the incremental sync and never from the history import.
 */
export function isSortableNewMail(message: Pick<MailboxMetadata, "folder" | "date">, cutoff: number): boolean {
  return message.folder === "inbox" && message.date !== null && message.date >= cutoff;
}

/**
 * Writes `email.received` for each new Inbox message the incremental sync just stored (§14.1).
 * The event id is the stored message's id, so the same message synced twice is one event (T02).
 * Best effort per message: one failed write is logged and the rest still go.
 */
export async function queueReceivedMail(
  db: Firestore,
  input: {
    businessId: string;
    connectionId: string;
    messages: Pick<MailboxMetadata, "id" | "folder" | "date">[];
    /** From emailTriageCutoff(); null when sorting is off. */
    cutoff: number | null;
  },
  now = Date.now(),
): Promise<number> {
  const { cutoff } = input;
  if (cutoff === null) return 0;
  let queued = 0;
  for (const message of input.messages) {
    if (!isSortableNewMail(message, cutoff)) continue;
    try {
      const event = await writeAgentEvent(db, {
        businessId: input.businessId,
        type: "email.received",
        entityId: messageDocId(input.connectionId, message.id),
      }, now);
      if (event.written) queued++;
    } catch (error) {
      console.error("[ai/email] received event failed", (error as Error)?.name);
    }
  }
  return queued;
}

/** How far back stored Inbox mail is checked for a missing event. Longer than the slowest mail job (5 minutes). */
export const MISSED_MAIL_WINDOW_MS = 30 * 60_000;
const MISSED_MAIL_LIMIT = 25;

/**
 * Queues recent Inbox mail that was stored without its event: another job on the same data saved it first
 * (one with sorting off), or a mailbox search imported it. Only mail since the cutoff and from the last
 * 30 minutes, so old mail is never answered late. Queueing mail that already has its event does nothing.
 */
export async function queueMissedMail(
  db: Firestore,
  input: { businessId: string; connectionId: string; cutoff: number | null },
  now = Date.now(),
): Promise<number> {
  if (input.cutoff === null) return 0;
  const since = Math.max(input.cutoff, now - MISSED_MAIL_WINDOW_MS);
  const snap = await db.collection(EMAIL_MESSAGES_COLLECTION)
    .where("connectionId", "==", input.connectionId)
    .where("folder", "==", "inbox")
    .where("sentAt", ">", Timestamp.fromMillis(since - 1))
    .orderBy("sentAt", "desc")
    .limit(MISSED_MAIL_LIMIT)
    .get();
  let queued = 0;
  for (const doc of snap.docs) {
    const data = doc.data();
    if (data.businessId !== input.businessId) continue;
    try {
      const event = await writeAgentEvent(db, { businessId: input.businessId, type: "email.received", entityId: doc.id }, now);
      if (event.written) queued++;
    } catch (error) {
      console.error("[ai/email] missed event failed", (error as Error)?.name);
    }
  }
  return queued;
}
