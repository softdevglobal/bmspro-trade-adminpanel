import "server-only";

import { createHash } from "node:crypto";
import { adminDb } from "@/lib/firebase/admin";
import { getSuppressedSmsPhones } from "@/lib/sms/opt-out";
import {
  enqueueSms,
  failStaleSends,
  runSmsQueue,
  type NewQueuedSms,
  type QueuedSms,
  type QueueRunSummary,
  type QueueSendResult,
} from "@/lib/sms/queue-core";
import { appendSmsLog } from "@/lib/sms/sms-log-server";
import { postSmsToGateway } from "@/lib/sms/textbee";
import { releaseSmsCredits } from "@/lib/sms/usage";

function gapMs(): number {
  const seconds = Number(process.env.SMS_QUEUE_GAP_SECONDS || 30);
  return (Number.isFinite(seconds) && seconds >= 0 ? seconds : 30) * 1000;
}

async function deliver(item: QueuedSms): Promise<QueueSendResult> {
  try {
    // A campaign can wait a long time, so a STOP reply received meanwhile must still count.
    if (item.source === "custom_message" && (await getSuppressedSmsPhones([item.recipient])).size > 0) {
      return { ok: false, status: "skipped", statusDetail: "opted_out" };
    }
    const { ok, httpStatus } = await postSmsToGateway([item.recipient], item.message);
    return ok
      ? { ok, status: "sent", statusDetail: "accepted_by_gateway" }
      : { ok, status: "failed", statusDetail: "gateway_rejected", httpStatus };
  } catch (error) {
    console.error("[sms queue] send FAILED", { to: item.recipient, error });
    return { ok: false, status: "failed", statusDetail: "gateway_error" };
  }
}

async function recordOutcome(item: QueuedSms, result: QueueSendResult): Promise<void> {
  if (!result.ok && item.creditsReserved && item.businessId) {
    await releaseSmsCredits(item.businessId, 1);
  }
  await appendSmsLog({
    businessId: item.businessId,
    senderName: item.senderName,
    receiverPhone: item.recipient,
    receiverName: item.receiverName,
    message: item.message,
    source: item.source,
    status: result.status,
    statusDetail: result.statusDetail,
  });
}

/** Sends due messages for up to `budgetMs`, keeping the gap between sends. */
export async function dispatchSmsQueue(budgetMs: number): Promise<QueueRunSummary> {
  await failStaleSends(adminDb, recordOutcome);
  return runSmsQueue({
    db: adminDb,
    // One slot per phone, so the gap follows the device.
    slotKey: createHash("sha256").update(process.env.TEXTBEE_DEVICE_ID?.trim() ?? "").digest("hex").slice(0, 16),
    gapMs: gapMs(),
    budgetMs,
    send: deliver,
    onFinal: recordOutcome,
  });
}

/** Stores messages, then sends the next one straight away if the phone is free. */
export async function queueSmsMessages(messages: NewQueuedSms[]): Promise<number> {
  const written = await enqueueSms(adminDb, messages);
  try {
    await dispatchSmsQueue(0);
  } catch (error) {
    // Already stored: the cron run will pick them up.
    console.error("[sms queue] immediate dispatch failed", error);
  }
  return written;
}
