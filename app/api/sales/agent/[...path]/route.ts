import { requireCallCenterAgent } from "@/lib/callcenter/auth";
import { commandCentreBackendUrl } from "@/lib/commandCentreBackendUrl";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Sales Agent controls for Trade super admins, forwarded to Command Center's /sales/trade API:
 * GET settings, POST settings/pause, GET tasks (due follow-ups), POST tasks/:taskId/done, GET suppressions (do not call list).
 */
function upstreamPath(method: string, path: string[]): string | null {
  const [first, second, third] = path;
  if (method === "GET" && path.length === 1 && (first === "settings" || first === "tasks" || first === "suppressions")) return `/${first}`;
  if (method === "POST" && path.length === 2 && first === "settings" && second === "pause") return "/settings/pause";
  if (method === "POST" && path.length === 3 && first === "tasks" && third === "done" && /^[0-9a-f-]{36}$/.test(second ?? "")) return `/tasks/${second}/done`;
  return null;
}

async function proxy(request: Request, context: { params: Promise<{ path: string[] }> }) {
  const access = await requireCallCenterAgent(request);
  if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
  if (!access.isSuperAdmin) return Response.json({ error: "Super-admin access required." }, { status: 403 });
  const { path } = await context.params;
  const target = upstreamPath(request.method, path);
  if (!target) return Response.json({ error: "Unsupported Sales Agent action." }, { status: 404 });
  try {
    const base = commandCentreBackendUrl(process.env.COMMAND_CENTRE_BACKEND_URL ?? process.env.NEXT_PUBLIC_COMMAND_CENTRE_BACKEND_URL, process.env.NODE_ENV !== "production");
    const response = await fetch(`${base}/sales/trade${target}`, {
      method: request.method, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000),
      headers: { Authorization: request.headers.get("authorization")!, "Content-Type": "application/json" },
      ...(request.method === "POST" ? { body: target === "/settings/pause" ? await request.text() : "{}" } : {}),
    });
    const data = response.headers.get("content-type")?.includes("application/json") ? await response.json() as Record<string, unknown> : null;
    // A Sales 404 carries a code (for example a task already done); a bare 404 means the API is not deployed.
    if (response.status === 404 && typeof data?.code !== "string") return Response.json({ error: "The configured Command Center backend does not have the Sales Agent API yet." }, { status: 503 });
    if (!data) return Response.json({ error: "Command Center returned an unexpected response." }, { status: 503 });
    return Response.json(data, { status: response.status, headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Cannot reach Command Center. Check its backend URL and retry." }, { status: 503 });
  }
}

export const GET = proxy;
export const POST = proxy;
