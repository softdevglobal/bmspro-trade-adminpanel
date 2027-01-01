import {receiptSummary} from '@/lib/integrations/careplus/receipt-summary';
import {
  listCareplusOutboxPage,
  processCareplusOutbox,
  retryCareplusOutboxEvent,
} from "@/lib/integrations/careplus/outbox";
import { requireSuperAdmin } from "@/lib/onboarding/server";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

/** Replies carry record details from every business: never cached (R01 page 30). */
function json(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, { status: init?.status ?? 200, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  const auth = await requireSuperAdmin(request);
  if (!auth.ok) {
    return json(
      { ok: false, error: auth.error },
      { status: auth.status },
    );
  }

  const url = new URL(request.url);
  const businessId = url.searchParams.get("businessId")?.trim() || undefined;
  const outbox = await listCareplusOutboxPage(businessId);
  return json({
    ok: true,
    outbox: outbox.rows.map(receiptSummary),
    outboxTotal: outbox.total,
    outboxComplete: outbox.complete,
  });
}

export async function POST(request: Request) {
  const auth = await requireSuperAdmin(request);
  if (!auth.ok) {
    return json(
      { ok: false, error: auth.error },
      { status: auth.status },
    );
  }

  let action: string | undefined;
  let businessId: string | undefined;
  let eventId: string | undefined;
  try {
    const body = (await request.json()) as {
      action?: unknown;
      businessId?: unknown;
      eventId?: unknown;
    };
    if (typeof body.action === "string") action = body.action.trim();
    if (typeof body.businessId === "string" && body.businessId.trim()) {
      businessId = body.businessId.trim();
    }
    if (typeof body.eventId === "string") eventId = body.eventId.trim();
  } catch {
    businessId = undefined;
  }

  try {
    if (action === "retry" && eventId) {
      const outbox = await retryCareplusOutboxEvent(eventId);
      const result = await processCareplusOutbox({
        eventId: outbox.eventId,
        ignoreBackoff: true,
      });
      return json({ ok: true, ...result, outbox: receiptSummary(outbox) });
    }
    const result = await processCareplusOutbox({
      businessId,
      ignoreBackoff: true,
    });
    return json({ ok: true, ...result });
  } catch (error) {
    console.error("[careplus] outbox POST failed", error instanceof Error ? error.name : "Error");
    return json(
      {
        ok: false,
        error:
          error instanceof Error
            ? error.message
            : "Could not process the CarePlus outbox.",
      },
      { status: 500 },
    );
  }
}
