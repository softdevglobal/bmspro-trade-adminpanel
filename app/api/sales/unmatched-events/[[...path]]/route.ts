import { requireCallCenterAgent } from "@/lib/callcenter/auth";
import { commandCentreBackendUrl } from "@/lib/commandCentreBackendUrl";
import { businessesById } from "@/lib/sales/lead-links";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Sales events Command Center could not match to a lead (super admins only).
 * GET: the list, with each Trade business's name and current link. POST /:eventId/dismiss { reason? }.
 * Linking is done with PUT /api/sales/links/:leadId; Command Center then settles the business's events.
 */
type Context = { params: Promise<{ path?: string[] }> };
const EVENT_ID = /^[A-Za-z0-9_.:-]{8,100}$/;
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

type UnmatchedEvent = { eventId: string; type: string; businessRef: string; leadRef: string | null; occurredAt: string; receivedAt: string };

async function commandCenter(path: string, request: Request, init: { method: "GET" | "POST"; body?: string }) {
  const base = commandCentreBackendUrl(process.env.COMMAND_CENTRE_BACKEND_URL ?? process.env.NEXT_PUBLIC_COMMAND_CENTRE_BACKEND_URL, process.env.NODE_ENV !== "production");
  const response = await fetch(`${base}/sales/trade/events${path}`, {
    method: init.method, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000),
    headers: { Authorization: request.headers.get("authorization")!, "Content-Type": "application/json" },
    ...(init.body !== undefined ? { body: init.body } : {}),
  });
  const data = response.headers.get("content-type")?.includes("application/json") ? await response.json() as Record<string, unknown> : null;
  return { status: response.status, data };
}

async function handle(request: Request, context: Context) {
  const access = await requireCallCenterAgent(request);
  if (!access.ok) return json({ error: access.error }, access.status);
  if (!access.isSuperAdmin) return json({ error: "Super-admin access required." }, 403);
  const { path = [] } = await context.params;
  const list = request.method === "GET" && path.length === 0;
  const dismiss = request.method === "POST" && path.length === 2 && path[1] === "dismiss" && EVENT_ID.test(path[0]);
  if (!list && !dismiss) return json({ error: "Unsupported request." }, 405);
  try {
    const upstream = dismiss
      ? await commandCenter(`/${encodeURIComponent(path[0])}/dismiss`, request, { method: "POST", body: (await request.text()) || "{}" })
      : await commandCenter("/unmatched", request, { method: "GET" });
    if (upstream.status === 404 && typeof upstream.data?.code !== "string") return json({ error: "The configured Command Center does not have the unmatched events API yet. Deploy the updated backend." }, 503);
    if (!upstream.data) return json({ error: "Command Center returned an unexpected response. Check COMMAND_CENTRE_BACKEND_URL." }, 503);
    if (!list || upstream.status !== 200) return json(upstream.data, upstream.status);
    const events = Array.isArray(upstream.data.events) ? upstream.data.events as UnmatchedEvent[] : [];
    const names = await businessesById(events.map(event => event.businessRef));
    return json({
      events: events.map(event => ({
        ...event, businessName: names.get(event.businessRef)?.businessName ?? null, linkedLeadRef: names.get(event.businessRef)?.linkedLeadRef ?? null,
      })),
    });
  } catch {
    return json({ error: "Cannot reach Command Center. Check COMMAND_CENTRE_BACKEND_URL, then retry." }, 503);
  }
}

export const GET = handle;
export const POST = handle;
