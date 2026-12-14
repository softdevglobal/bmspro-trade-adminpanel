import { NdisError, ndisErrorResponse, resolveNdisActor } from "@/lib/ndis/server";
import { isNdisGroupCode } from "@/lib/ndis/catalogue";
import { setVisitNdisScope } from "@/lib/ndis/visit-scope-server";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store" };

/**
 * Sets one visit to an Active NDIS group ({ groupCode: "0120" }) or back to
 * Standard Trade ({ groupCode: null }). Owner or admin only.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await resolveNdisActor(request);
    const { id } = await context.params;
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      throw new NdisError(400, "Invalid request body.");
    }
    if (!body || typeof body !== "object" || Array.isArray(body) || !("groupCode" in body)) {
      throw new NdisError(400, "Choose Standard Trade or an NDIS service for this visit.");
    }
    const groupCode = body.groupCode === null ? null : body.groupCode;
    if (groupCode !== null && !isNdisGroupCode(groupCode)) {
      throw new NdisError(400, "Choose an NDIS service from the list.");
    }
    const booking = await setVisitNdisScope(actor, id, groupCode);
    return NextResponse.json({ ok: true, booking }, { headers: noStore });
  } catch (error) {
    const { status, body } = ndisErrorResponse(error);
    return NextResponse.json(body, { status, headers: noStore });
  }
}
