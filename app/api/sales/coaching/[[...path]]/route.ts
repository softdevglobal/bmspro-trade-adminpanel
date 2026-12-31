import { requireCallCenterAgent } from "@/lib/callcenter/auth";
import { commandCentreBackendUrl } from "@/lib/commandCentreBackendUrl";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function proxy(request: Request, context: { params: Promise<{ path?: string[] }> }) {
  const access = await requireCallCenterAgent(request);
  if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
  if (!access.isSuperAdmin) return Response.json({ error: "Super-admin access required." }, { status: 403 });

  const { path = [] } = await context.params;
  const list = path.length === 0 && request.method === "GET";
  const create = path.length === 1 && path[0] === "drafts" && request.method === "POST";
  const save = path.length === 2 && path[0] === "drafts" && UUID.test(path[1] ?? "") && request.method === "PUT";
  const deleteLesson = path.length === 2 && path[0] === "lessons" && UUID.test(path[1] ?? "") && request.method === "DELETE";
  const publish = path.length === 3 && path[0] === "drafts" && UUID.test(path[1] ?? "") && path[2] === "publish" && request.method === "POST";
  const newVersion = path.length === 3 && path[0] === "lessons" && UUID.test(path[1] ?? "") && path[2] === "new-version" && request.method === "POST";
  if (!list && !create && !save && !deleteLesson && !publish && !newVersion) return Response.json({ error: "Invalid Sales Coaching action." }, { status: 400 });

  try {
    const base = commandCentreBackendUrl(process.env.COMMAND_CENTRE_BACKEND_URL ?? process.env.NEXT_PUBLIC_COMMAND_CENTRE_BACKEND_URL, process.env.NODE_ENV !== "production");
    const suffix = path.map(segment => encodeURIComponent(segment)).join("/");
    const response = await fetch(`${base}/sales/trade/coaching${suffix ? `/${suffix}` : ""}`, {
      method: request.method,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(35_000),
      headers: { Authorization: request.headers.get("authorization")!, "Content-Type": "application/json" },
      ...(["POST", "PUT"].includes(request.method) ? { body: await request.text() } : {}),
    });
    const data = response.headers.get("content-type")?.includes("application/json") ? await response.json() as Record<string, unknown> : null;
    if (response.status === 404 && typeof data?.code !== "string") return Response.json({ error: "The configured Command Center backend does not have Sales Coaching yet. Update and restart it." }, { status: 503 });
    if (!data) return Response.json({ error: "Command Center returned an unexpected response. Check its API URL and retry." }, { status: 503 });
    return Response.json(data, { status: response.status, headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Cannot reach Command Center. Check its backend URL and retry." }, { status: 503 });
  }
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const DELETE = proxy;
