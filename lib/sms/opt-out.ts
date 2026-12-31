import "server-only";

import { createHash } from "node:crypto";
import { adminDb } from "@/lib/firebase/admin";
import { FieldValue } from "firebase-admin/firestore";
import { toE164 } from "@/lib/sms/textbee";

const SUPPRESSIONS = "sms_global_suppressions";
const WEBHOOK_EVENTS = "textbee_webhook_events";

export function normalizeSmsPhone(value: string | null | undefined): string | null {
  const phone = toE164(value);
  return phone && /^\+[1-9]\d{7,14}$/.test(phone) ? phone : null;
}

function phoneKey(phone: string) {
  return createHash("sha256").update(phone).digest("hex");
}

export async function getSuppressedSmsPhones(values: Array<string | null | undefined>): Promise<Set<string>> {
  const phones = [...new Set(values.map(normalizeSmsPhone).filter((value): value is string => Boolean(value)))];
  const result = new Set<string>();
  for (let offset = 0; offset < phones.length; offset += 300) {
    const batch = phones.slice(offset, offset + 300);
    const refs = batch.map((phone) => adminDb.collection(SUPPRESSIONS).doc(phoneKey(phone)));
    const docs = await adminDb.getAll(...refs);
    docs.forEach((doc, index) => { if (doc.exists) result.add(batch[index]); });
  }
  return result;
}

export function isSmsOptOutMessage(value: string): boolean {
  const command = value.trim().toUpperCase().replace(/[.!]+$/g, "").trim();
  return new Set(["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "REVOKE", "OPTOUT", "OPT OUT"]).has(command);
}

export async function recordTextbeeOptOut(input: {
  phone: string;
  smsId: string;
  idempotencyKey: string;
  subscriptionId: string;
}): Promise<"recorded" | "duplicate"> {
  const phone = normalizeSmsPhone(input.phone);
  if (!phone) throw new Error("Webhook sender is not a valid phone number.");
  const eventKey = createHash("sha256").update(`${input.subscriptionId}:${input.idempotencyKey}`).digest("hex");
  const eventRef = adminDb.collection(WEBHOOK_EVENTS).doc(eventKey);
  const suppressionRef = adminDb.collection(SUPPRESSIONS).doc(phoneKey(phone));
  return adminDb.runTransaction(async (transaction) => {
    const event = await transaction.get(eventRef);
    if (event.exists) return "duplicate";
    transaction.create(eventRef, {
      provider: "textbee",
      event: "MESSAGE_RECEIVED_OPT_OUT",
      smsId: input.smsId.slice(0, 160),
      idempotencyKey: input.idempotencyKey.slice(0, 160),
      processedAt: FieldValue.serverTimestamp(),
    });
    transaction.set(suppressionRef, {
      phoneE164: phone,
      source: "textbee_inbound_stop",
      smsId: input.smsId.slice(0, 160),
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return "recorded";
  });
}
