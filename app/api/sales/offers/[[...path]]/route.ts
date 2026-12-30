import { requireCallCenterAgent } from "@/lib/callcenter/auth";
import { commandCentreBackendUrl } from "@/lib/commandCentreBackendUrl";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function proxy(request: Request, context: { params: Promise<{ path?: string[] }> }) {
  const access = await requireCallCenterAgent(request);
  if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
  if (!access.isSuperAdmin) return Response.json({ error: "Super-admin access required." }, { status: 403 });

  const { path = [] } = await context.params;
  const listOrCreate = path.length === 0 && ["GET", "POST"].includes(request.method);
  const approval = path.length === 2 && /^[A-Za-z0-9_-]{1,80}$/.test(path[0] ?? "") && path[1] === "approve" && request.method === "POST";
  if (!listOrCreate && !approval) return Response.json({ error: "Invalid Sales offer action." }, { status: 400 });

  try {
    const base = commandCentreBackendUrl(process.env.COMMAND_CENTRE_BACKEND_URL ?? process.env.NEXT_PUBLIC_COMMAND_CENTRE_BACKEND_URL, process.env.NODE_ENV !== "production");
    const suffix = path.map(segment => encodeURIComponent(segment)).join("/");
    const response = await fetch(`${base}/sales/trade/offers${suffix ? `/${suffix}` : ""}`, {
      method: request.method,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: request.headers.get("authorization")!, "Content-Type": "application/json" },
      ...(request.method === "POST" ? { body: await request.text() } : {}),
    });
    const data = response.headers.get("content-type")?.includes("application/json") ? await response.json() as Record<string, unknown> : null;
    if (response.status === 404 && typeof data?.code !== "string") {
      return Response.json({ error: "The configured Command Center backend does not have the Sales offers API yet. Update and restart it." }, { status: 503 });
    }
    if (!data) return Response.json({ error: "Command Center returned an unexpected response. Check its API URL and retry." }, { status: 503 });
    return Response.json(data, { status: response.status, headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Cannot reach Command Center. Check its backend URL and retry." }, { status: 503 });
  }
}

export const GET = proxy;
export const POST = proxy;
