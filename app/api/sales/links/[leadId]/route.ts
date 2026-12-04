import { requireCallCenterAgent } from "@/lib/callcenter/auth";
import { catchUpSalesEvents } from "@/lib/sales/business-events";
import { assertLeadExists, findLinkedBusiness, isBusinessId, LeadLinkError, linkLeadToBusiness, unlinkLead } from "@/lib/sales/lead-links";
import { LEAD_REF_PATTERN, salesEventsConfig } from "@/lib/sales/product-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The Trade business linked to a Sales lead (super admins only).
 * GET: the linked business, if any. PUT { businessId, replace? }: link and send what already happened.
 * `replace: true` moves a business that is linked to another lead (the person confirmed it).
 * DELETE: unlink. Events already sent stay in Sales.
 */
type Context = { params: Promise<{ leadId: string }> };

async function authorise(request: Request, context: Context) {
  const access = await requireCallCenterAgent(request);
  if (!access.ok) return { error: Response.json({ error: access.error }, { status: access.status }) };
  if (!access.isSuperAdmin) return { error: Response.json({ error: "Super-admin access required." }, { status: 403 }) };
  const { leadId } = await context.params;
  if (!LEAD_REF_PATTERN.test(leadId)) return { error: Response.json({ error: "Invalid lead id." }, { status: 400 }) };
  return { leadId, uid: access.uid };
}

function failure(error: unknown, fallback: string) {
  if (error instanceof LeadLinkError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
  return Response.json({ error: fallback }, { status: 503 });
}

export async function GET(request: Request, context: Context) {
  const auth = await authorise(request, context);
  if ("error" in auth) return auth.error;
  try {
    return Response.json({ business: await findLinkedBusiness(auth.leadId), eventsEnabled: salesEventsConfig().enabled }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return failure(error, "Could not load the linked business. Try again.");
  }
}

export async function PUT(request: Request, context: Context) {
  const auth = await authorise(request, context);
  if ("error" in auth) return auth.error;
  let businessId: unknown;
  let replace = false;
  try {
    const body = await request.json() as Record<string, unknown>;
    if (!body || typeof body !== "object" || Object.keys(body).some(key => key !== "businessId" && key !== "replace")) throw new Error("fields");
    if (body.replace !== undefined && typeof body.replace !== "boolean") throw new Error("replace");
    businessId = typeof body.businessId === "string" ? body.businessId.trim() : null;
    replace = body.replace === true;
  } catch {
    return Response.json({ error: "Send { businessId } and optionally { replace: true }." }, { status: 400 });
  }
  if (!isBusinessId(businessId)) return Response.json({ error: "Enter a valid Trade business id." }, { status: 400 });
  try {
    await assertLeadExists(auth.leadId, request.headers.get("authorization")!);
    const linked = await linkLeadToBusiness(auth.leadId, businessId, auth.uid, { replace });
    if (linked.replacedLeadRef) console.info("[sales] A business was moved to another lead by a super admin");
    // Tell Sales what the business has already done: trial, first payment, first renewal. The link stands
    // even when this fails; linking again sends whatever is still missing.
    const events = await catchUpSalesEvents(businessId).catch(() => null);
    return Response.json({ business: (await findLinkedBusiness(auth.leadId)) ?? linked.business, changed: linked.changed, events }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return failure(error, "Could not link the business. Try again.");
  }
}

export async function DELETE(request: Request, context: Context) {
  const auth = await authorise(request, context);
  if ("error" in auth) return auth.error;
  try {
    return Response.json({ unlinked: await unlinkLead(auth.leadId) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return failure(error, "Could not unlink the business. Try again.");
  }
}
