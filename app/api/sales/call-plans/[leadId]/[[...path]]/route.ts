import { requireCallCenterAgent } from "@/lib/callcenter/auth";
import { commandCentreBackendUrl } from "@/lib/commandCentreBackendUrl";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function proxy(request: Request, context: { params: Promise<{ leadId: string; path?: string[] }> }) {
  const access = await requireCallCenterAgent(request);
  if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
  if (!access.isSuperAdmin) return Response.json({ error: "Super-admin access required." }, { status: 403 });
  const { leadId, path = [] } = await context.params;
  if (!/^[a-f0-9]{64}$/.test(leadId) || (path.length && !((path.length === 1 && request.method === "DELETE" && /^[a-f0-9]{64}$/.test(path[0])) || (path.length === 2 && /^[a-f0-9]{64}$/.test(path[0]) && ["cancel", "approve", "outcome", "call-result"].includes(path[1])))))
    return Response.json({ error: "Invalid call plan path." }, { status: 400 });
  if (request.method === "GET" && path.length || request.method === "POST" && path.length === 1 || request.method === "DELETE" && path.length !== 1)
    return Response.json({ error: "Unsupported call plan action." }, { status: 405 });
  try {
    const base = commandCentreBackendUrl(process.env.COMMAND_CENTRE_BACKEND_URL ?? process.env.NEXT_PUBLIC_COMMAND_CENTRE_BACKEND_URL, process.env.NODE_ENV !== "production");
    const url = `${base}/sales/trade/leads/${leadId}/call-plans${path.length ? `/${path.join("/")}` : ""}`;
    const response = await fetch(url, { method: request.method, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000),
      headers: { Authorization: request.headers.get("authorization")!, "Content-Type": "application/json" },
      ...(request.method === "POST" ? { body: path[1] === "cancel" ? "{}" : await request.text() } : {}) });
    if (!response.headers.get("content-type")?.includes("application/json")) return Response.json({ error: "Command Center returned an unexpected response." }, { status: 503 });
    return Response.json(await response.json(), { status: response.status, headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Cannot reach Command Center. Check its backend URL and retry." }, { status: 503 });
  }
}
export const GET = proxy;
export const POST = proxy;
export const DELETE = proxy;
