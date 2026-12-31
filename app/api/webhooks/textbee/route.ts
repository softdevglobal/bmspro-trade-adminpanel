import { createHmac, timingSafeEqual } from "node:crypto";
import { isSmsOptOutMessage, recordTextbeeOptOut } from "@/lib/sms/opt-out";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const MAX_BODY_BYTES = 16_384;
const MAX_SIGNATURE_SKEW_SECONDS = 300;

function verifySignature(rawBody: Buffer, header: string | null, secret: string): boolean {
  if (!header) return false;
  const parts = new Map<string, string>();
  for (const item of header.split(",")) {
    const separator = item.indexOf("=");
    if (separator < 1) continue;
    parts.set(item.slice(0, separator).trim(), item.slice(separator + 1).trim());
  }
  const timestamp = parts.get("t") ?? "";
  const suppliedHex = parts.get("v1") ?? "";
  if (!/^\d{1,12}$/.test(timestamp) || !/^[a-f0-9]{64}$/i.test(suppliedHex)) return false;
  const seconds = Number(timestamp);
  if (!Number.isSafeInteger(seconds) || Math.abs(Date.now() / 1000 - seconds) > MAX_SIGNATURE_SKEW_SECONDS) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest();
  const supplied = Buffer.from(suppliedHex, "hex");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function textField(value: unknown, max = 200): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export async function POST(request: Request) {
  const secret = (process.env.TEXTBEE_WEBHOOK_SIGNING_SECRET ?? "").trim();
  if (secret.length < 20) {
    return NextResponse.json({ error: "TextBee webhook is not configured." }, { status: 503 });
  }

  const rawBody = Buffer.from(await request.arrayBuffer());
  if (rawBody.length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Webhook body is too large." }, { status: 413 });
  }
  if (!verifySignature(rawBody, request.headers.get("x-textbee-signature"), secret)) {
    return NextResponse.json({ error: "Invalid webhook signature." }, { status: 401 });
  }

  let payload: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(rawBody.toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid");
    payload = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid webhook payload." }, { status: 400 });
  }

  if (payload.webhookEvent !== "MESSAGE_RECEIVED") {
    return NextResponse.json({ received: true });
  }

  const message = textField(payload.message, 2_000);
  if (!isSmsOptOutMessage(message)) return NextResponse.json({ received: true });

  const phone = textField(payload.sender || payload.contactNumber, 80);
  const smsId = textField(payload.smsId, 160);
  const idempotencyKey = textField(payload.idempotencyKey, 160);
  const subscriptionId = textField(payload.webhookSubscriptionId, 160);
  const expectedSubscriptionId = (process.env.TEXTBEE_WEBHOOK_SUBSCRIPTION_ID ?? "").trim();
  if (!phone || !smsId || !idempotencyKey || !subscriptionId || (expectedSubscriptionId && expectedSubscriptionId !== subscriptionId)) {
    return NextResponse.json({ error: "Incomplete or unexpected TextBee event." }, { status: 400 });
  }

  try {
    await recordTextbeeOptOut({ phone, smsId, idempotencyKey, subscriptionId });
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error("[textbee-webhook] opt-out processing failed:", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ error: "Webhook processing failed." }, { status: 500 });
  }
}
