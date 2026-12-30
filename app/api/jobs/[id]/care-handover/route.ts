import { JOBS_COLLECTION } from "@/lib/bookings/types";
import { adminDb } from "@/lib/firebase/admin";
import { getCareplusIntegration } from "@/lib/integrations/careplus/mapping";
import { CareplusChannelError } from "@/lib/ndis/careplus-channel";
import {
  assertCareJob,
  assertCareVisit,
  careHandoverRequest,
  parseCareHandoverBody,
} from "@/lib/ndis/care-handover";
import { ndisErrorResponse, resolveNdisActor, type NdisActor } from "@/lib/ndis/server";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store, private" };
const MAX_BODY_BYTES = 200_000;

function respond(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}

function fail(error: unknown) {
  const { status, body } = ndisErrorResponse(error);
  return respond(body, status);
}

async function loadCareVisit(actor: NdisActor, jobId: string) {
  const [job, integration] = await Promise.all([
    /^[a-zA-Z0-9_-]{1,128}$/.test(jobId)
      ? adminDb.collection(JOBS_COLLECTION).doc(jobId).get()
      : Promise.resolve(null),
    getCareplusIntegration(actor.businessId),
  ]);
  return {
    visitActor: { uid: actor.uid, businessId: actor.businessId },
    job: job?.exists ? job.data() : undefined,
    integrationStatus: integration?.status ?? null,
  };
}

/**
 * Care handover for the signed-in worker's own NDIS visit. The business and
 * worker come from the verified identity; CarePlus decides what they may see.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const actor = await resolveNdisActor(request);
    const { id } = await context.params;
    const visit = await loadCareVisit(actor, id);
    assertCareJob(visit.visitActor, id, visit.job);
    // No CarePlus link: there is no handover to show, so the job page hides the card.
    if (visit.integrationStatus !== "active") return respond({ ok: true, applies: false });
    const result = await careHandoverRequest({
      businessId: actor.businessId,
      tradeUid: actor.uid,
      jobId: id,
      request: { action: "view" },
    });
    return respond({ ok: true, ...result });
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const actor = await resolveNdisActor(request);
    const { id } = await context.params;
    const text = await request.text();
    if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
      throw new CareplusChannelError(413, "This handover is too long to send. Shorten it and try again.");
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new CareplusChannelError(400, "Invalid request body.");
    }
    const forwarded = parseCareHandoverBody(body);
    const visit = await loadCareVisit(actor, id);
    assertCareVisit(visit.visitActor, id, visit.job, visit.integrationStatus);
    const result = await careHandoverRequest({
      businessId: actor.businessId,
      tradeUid: actor.uid,
      jobId: id,
      request: forwarded,
    });
    return respond({ ok: true, ...result });
  } catch (error) {
    return fail(error);
  }
}
