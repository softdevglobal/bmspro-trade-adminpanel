import { requireCallCenterAgent } from "@/lib/callcenter/auth";
import { commandCentreBackendUrl } from "@/lib/commandCentreBackendUrl";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Pilot controls for Trade super admins (Command Center /sales/trade/...): the funnel numbers, stop conditions, release
 * readiness and sign-offs. Only the exact paths and methods below are passed on. Command Center checks the Firebase token again.
 */
const ID = "[A-Za-z0-9_-]{1,80}";
const ROUTES: { pattern: RegExp; methods: readonly string[]; query?: readonly string[] }[] = [
  { pattern: /^metrics$/, methods: ["GET"], query: ["from", "to"] },
  { pattern: /^stops$/, methods: ["GET", "POST"] },
  { pattern: new RegExp(`^stops/${ID}/clear$`), methods: ["POST"] },
  { pattern: /^release-readiness$/, methods: ["GET"] },
  { pattern: /^signoffs$/, methods: ["POST"] },
];

async function proxy(request: Request, context: { params: Promise<{ path?: string[] }> }) {
  const access = await requireCallCenterAgent(request);
  if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
  if (!access.isSuperAdmin) return Response.json({ error: "Super-admin access required." }, { status: 403 });
  const { path = [] } = await context.params;
  const joined = path.join("/");
  const route = ROUTES.find(item => item.pattern.test(joined));
  if (!route) return Response.json({ error: "Invalid pilot controls path." }, { status: 400 });
  if (!route.methods.includes(request.method)) return Response.json({ error: "Unsupported pilot controls action." }, { status: 405 });
  try {
    const base = commandCentreBackendUrl(process.env.COMMAND_CENTRE_BACKEND_URL ?? process.env.NEXT_PUBLIC_COMMAND_CENTRE_BACKEND_URL, process.env.NODE_ENV !== "production");
    const url = new URL(`${base}/sales/trade/${joined}`);
    const incoming = new URL(request.url).searchParams;
    for (const name of route.query ?? []) { const value = incoming.get(name); if (value) url.searchParams.set(name, value); }
    const response = await fetch(url, {
      method: request.method, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000),
      headers: { Authorization: request.headers.get("authorization")!, "Content-Type": "application/json" },
      ...(request.method === "POST" ? { body: await request.text() } : {}),
    });
    // Do not relay upstream headers, credentials or non-JSON infrastructure error pages.
    const data = response.headers.get("content-type")?.includes("application/json") ? await response.json() as Record<string, unknown> : null;
    if (!data) return Response.json({ error: "Command Center returned an unexpected response. Check that COMMAND_CENTRE_BACKEND_URL points to its API base, including /api." }, { status: 503 });
    if (response.status === 404 && typeof data.code !== "string") return Response.json({ error: "The configured Command Center does not have the pilot controls yet. Update and restart it." }, { status: 503 });
    return Response.json(data, { status: response.status, headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Cannot reach Command Center. Start the backend (normally port 5050), check COMMAND_CENTRE_BACKEND_URL, then retry." }, { status: 503 });
  }
}
export const GET = proxy;
export const POST = proxy;
