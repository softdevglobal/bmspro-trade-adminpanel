import { requireCallCenterAgent } from "@/lib/callcenter/auth";
import { commandCentreBackendUrl } from "@/lib/commandCentreBackendUrl";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function proxy(request: Request, context: { params: Promise<{ path?: string[] }> }) {
  const access = await requireCallCenterAgent(request);
  if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
  if (!access.isSuperAdmin) return Response.json({ error: "Super-admin access required." }, { status: 403 });
  const { path = [] } = await context.params;
  // Paths: none (list or create), /:id (edit or delete), and /:id/<action>. Each action allows only the methods listed here.
  const ACTION_METHODS: Record<string, readonly string[]> = {
    timeline: ["GET"], brief: ["GET", "PUT"], "call-readiness": ["GET"], "dncr-check": ["POST"], suppress: ["POST"], unsuppress: ["POST"], handoff: ["GET", "POST"], "provision-request": ["POST"], memory: ["GET", "PUT", "DELETE"],
  };
  const action = path.length === 2 ? path[1] : "";
  const known = Object.hasOwn(ACTION_METHODS, action);
  if (path.length > 2 || (path.length === 2 && !known) || (path.length >= 1 && !/^[a-f0-9]{64}$/.test(path[0]))) return Response.json({ error: "Invalid lead path." }, { status: 400 });
  if (known ? !ACTION_METHODS[action]!.includes(request.method) : (["PATCH", "DELETE"].includes(request.method)) !== (path.length === 1)) return Response.json({ error: "Unsupported sales action." }, { status: 405 });
  try {
    const base = commandCentreBackendUrl(process.env.COMMAND_CENTRE_BACKEND_URL ?? process.env.NEXT_PUBLIC_COMMAND_CENTRE_BACKEND_URL, process.env.NODE_ENV !== "production");
    const url = new URL(`${base}/sales/trade/leads${path.length ? `/${path.join("/")}` : ""}`);
    const cursor = new URL(request.url).searchParams.get("cursor");
    if (cursor) url.searchParams.set("cursor", cursor);
    const response = await fetch(url, {
      method: request.method, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000),
      headers: { Authorization: request.headers.get("authorization")!, "Content-Type": "application/json" },
      ...(request.method !== "GET" ? { body: await request.text() } : {}),
    });
    // Do not relay upstream headers, credentials or non-JSON infrastructure error pages.
    const data = response.headers.get("content-type")?.includes("application/json") ? await response.json() as Record<string, unknown> : null;
    // A Sales 404 carries a code (for example a deleted lead); a bare 404 means the API is not deployed.
    if (response.status === 404 && typeof data?.code !== "string") return Response.json({ error: "The configured Command Center backend does not have the Trade sales API. Run the updated backend locally or deploy the sales routes, then restart Trade with the correct COMMAND_CENTRE_BACKEND_URL." }, { status: 503 });
    if (!data) return Response.json({ error: "Command Center returned an unexpected response. Check that COMMAND_CENTRE_BACKEND_URL points to its API base, including /api." }, { status: 503 });
    return Response.json(data, { status: response.status, headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Cannot reach Command Center. Start the backend (normally port 5050), check COMMAND_CENTRE_BACKEND_URL, then retry." }, { status: 503 });
  }
}
export const GET = proxy;
export const POST = proxy;
export const PATCH = proxy;
export const PUT = proxy;
export const DELETE = proxy;
