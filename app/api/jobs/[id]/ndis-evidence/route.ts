import { NdisError, ndisErrorResponse, resolveNdisActor } from "@/lib/ndis/server";
import {
  approveVisitEvidence,
  getVisitEvidence,
  recordVisitEvidence,
  resendVisitEvidence,
  returnVisitEvidence,
  startEvidenceCorrection,
} from "@/lib/ndis/visit-evidence-server";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store" };

function respond(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}

function fail(error: unknown) {
  const { status, body } = ndisErrorResponse(error);
  return respond(body, status);
}

function revisionNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new NdisError(400, "Say which revision you are reviewing.");
  }
  return value;
}

/**
 * NDIS visit evidence for one job. The business and the caller's role come
 * from the verified identity; the same checks apply to web, mobile and direct
 * API calls.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const actor = await resolveNdisActor(request);
    const { id } = await context.params;
    return respond({ ok: true, ...(await getVisitEvidence(actor, id)) });
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const actor = await resolveNdisActor(request);
    const { id } = await context.params;
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      throw new NdisError(400, "Invalid request body.");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new NdisError(400, "Invalid request body.");
    }
    let view;
    switch (body.action) {
      case "save_draft":
        view = await recordVisitEvidence(actor, id, body.items, false);
        break;
      case "submit":
        view = await recordVisitEvidence(actor, id, body.items, true);
        break;
      case "return":
        view = await returnVisitEvidence(actor, id, revisionNumber(body.revision), body.items, body.note);
        break;
      case "approve":
        view = await approveVisitEvidence(actor, id, revisionNumber(body.revision));
        break;
      case "start_correction":
        view = await startEvidenceCorrection(actor, id, body.reason);
        break;
      case "resend":
        view = await resendVisitEvidence(actor, id);
        break;
      default:
        throw new NdisError(400, "Unknown visit evidence action.");
    }
    return respond({ ok: true, ...view });
  } catch (error) {
    return fail(error);
  }
}
