import { requireCallCenterAgent } from "@/lib/callcenter/auth";
import { commandCentreBackendUrl } from "@/lib/commandCentreBackendUrl";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Demo times for the Sales Agent's internal calendar (Command Center /sales/trade/demo-slots), for Trade super admins only.
 * Paths: none (GET lists, POST adds) and /:id (DELETE cancels). Command Center checks the Firebase token again.
 */
async function proxy(request: Request, context: { params: Promise<{ path?: string[] }> }) {
  const access = await requireCallCenterAgent(request);
  if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
  if (!access.isSuperAdmin) return Response.json({ error: "Super-admin access required." }, { status: 403 });
  const { path = [] } = await context.params;
  const idOk = path.length === 1 && /^[A-Za-z0-9_-]{1,64}$/.test(path[0]!);
  const valid = path.length === 0 ? ["GET", "POST"].includes(request.method) : idOk && request.method === "DELETE";
  if (!valid) return Response.json({ error: "Invalid demo times request." }, { status: 400 });
  try {
    const base = commandCentreBackendUrl(process.env.COMMAND_CENTRE_BACKEND_URL ?? process.env.NEXT_PUBLIC_COMMAND_CENTRE_BACKEND_URL, process.env.NODE_ENV !== "production");
    const response = await fetch(`${base}/sales/trade/demo-slots${path.length ? `/${path[0]}` : ""}`, {
      method: request.method, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000),
      headers: { Authorization: request.headers.get("authorization")!, "Content-Type": "application/json" },
      ...(request.method === "POST" ? { body: await request.text() } : {}),
    });
    // Do not relay upstream headers, credentials or non-JSON infrastructure error pages.
    const data = response.headers.get("content-type")?.includes("application/json") ? await response.json() as Record<string, unknown> : null;
    if (!data) return Response.json({ error: "Command Center returned an unexpected response. Check that COMMAND_CENTRE_BACKEND_URL points to its API base, including /api." }, { status: 503 });
    if (response.status === 404 && typeof data.code !== "string") return Response.json({ error: "The configured Command Center does not have demo times yet. Update and restart it." }, { status: 503 });
    return Response.json(data, { status: response.status, headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Cannot reach Command Center. Start the backend (normally port 5050), check COMMAND_CENTRE_BACKEND_URL, then retry." }, { status: 503 });
  }
}
export const GET = proxy;
export const POST = proxy;
export const DELETE = proxy;
