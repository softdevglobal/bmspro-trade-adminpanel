import { dispatchSmsQueue } from "@/lib/sms/queue";
import { isSmsQueueEnabled } from "@/lib/sms/textbee";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;

  const authHeader = request.headers.get("authorization")?.trim() ?? "";
  if (authHeader === `Bearer ${secret}`) return true;

  const cronHeader = request.headers.get("x-cron-secret")?.trim() ?? "";
  return cronHeader === secret;
}

export async function GET(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  }
  // Nothing is queued while the switch is off; skip the database reads.
  if (!isSmsQueueEnabled()) {
    return NextResponse.json({ ok: true, enabled: false });
  }

  try {
    const result = await dispatchSmsQueue(50_000);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    console.error("[cron/sms-queue] failed", error);
    return NextResponse.json({ ok: false, error: "SMS queue run failed." }, { status: 500 });
  }
}
