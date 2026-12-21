import { requireSuperAdmin } from "@/lib/onboarding/server";
import {
  adminReviewGroup,
  adminSetLinkPaused,
  adminSetNdisPilot,
  getNdisAdminView,
  ndisErrorResponse,
  NdisError,
  refreshCareplusLink,
} from "@/lib/ndis/server";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

type Context = { params: Promise<{ businessId: string }> };
const noStore = { "Cache-Control": "no-store" };
const BUSINESS_ID = /^[a-zA-Z0-9_-]{1,128}$/;

function respond(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}

async function resolve(request: Request, context: Context) {
  const auth = await requireSuperAdmin(request);
  if (!auth.ok) throw new NdisError(auth.status, auth.error);
  const { businessId } = await context.params;
  if (!BUSINESS_ID.test(businessId)) throw new NdisError(400, "Invalid tenant reference.");
  return { admin: { uid: auth.uid, email: auth.email ?? null }, businessId };
}

/** Platform support view: status and redacted history only, no care details. */
export async function GET(request: Request, context: Context) {
  try {
    const { businessId } = await resolve(request, context);
    return respond({ ok: true, ...(await getNdisAdminView(businessId)) });
  } catch (error) {
    const { status, body } = ndisErrorResponse(error);
    return respond(body, status);
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const { admin, businessId } = await resolve(request, context);
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      throw new NdisError(400, "Invalid request body.");
    }
    switch (body?.action) {
      case "set_pilot":
        if (typeof body.enabled !== "boolean") throw new NdisError(400, "Choose whether pilot access is on.");
        await adminSetNdisPilot(admin, businessId, body.enabled);
        break;
      case "review_group":
        if (typeof body.code !== "string" || typeof body.reviewed !== "boolean") {
          throw new NdisError(400, "Choose a group and review state.");
        }
        await adminReviewGroup(admin, businessId, body.code, body.reviewed,
          typeof body.note === "string" ? body.note : "");
        break;
      case "pause_link":
        await adminSetLinkPaused(admin, businessId, true);
        break;
      case "resume_link":
        await adminSetLinkPaused(admin, businessId, false);
        break;
      case "refresh":
        await refreshCareplusLink({ uid: admin.uid, email: admin.email, businessId });
        break;
      default:
        throw new NdisError(400, "Unknown NDIS support action.");
    }
    return respond({ ok: true, ...(await getNdisAdminView(businessId)) });
  } catch (error) {
    const { status, body } = ndisErrorResponse(error);
    return respond(body, status);
  }
}
