import { allowResetCodeRequest } from "@/lib/auth/reset-codes";
import {
  cancelPairingRequest,
  careplusSessionUrl,
  createCareplusWorkspace,
  createPairingRequest,
  disconnectCareplus,
  getNdisSetupView,
  isNdisSetupEnabled,
  ndisErrorResponse,
  NdisError,
  refreshCareplusLink,
  resolveNdisActor,
} from "@/lib/ndis/server";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store" };

function respond(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}

/** Owner-only CarePlus connection actions. The business comes from the session. */
export async function POST(request: Request) {
  try {
    if (!isNdisSetupEnabled()) throw new NdisError(404, "NDIS setup is not available yet.");
    const actor = await resolveNdisActor(request);
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      throw new NdisError(400, "Invalid request body.");
    }
    const action = body?.action;
    if (action === "create_pairing" || action === "create_workspace") {
      // Shared limiter: at most a few pairing/workspace attempts per business per window.
      if (!(await allowResetCodeRequest("ndis-careplus", actor.businessId, request))) {
        throw new NdisError(429, "Please wait a moment before trying again.");
      }
    }
    switch (action) {
      case "create_pairing": {
        const { code, expiresAt } = await createPairingRequest(actor);
        return respond({ ok: true, code, expiresAt, ...(await getNdisSetupView(actor)) });
      }
      case "cancel_pairing":
        await cancelPairingRequest(actor);
        break;
      case "create_workspace":
        if (body.confirm !== true) {
          throw new NdisError(400, "Confirm that CarePlus should create a new workspace administered by you.");
        }
        await createCareplusWorkspace(actor);
        break;
      case "refresh":
        if (!actor.isOwner) throw new NdisError(403, "Only the business owner can check the connection.");
        await refreshCareplusLink(actor);
        break;
      case "disconnect":
        if (body.confirm !== true) throw new NdisError(400, "Confirm the disconnect.");
        await disconnectCareplus(actor);
        break;
      case "open_careplus":
        return respond({ ok: true, url: await careplusSessionUrl(actor) });
      default:
        throw new NdisError(400, "Unknown CarePlus action.");
    }
    return respond({ ok: true, ...(await getNdisSetupView(actor)) });
  } catch (error) {
    const { status, body } = ndisErrorResponse(error);
    return respond(body, status);
  }
}
