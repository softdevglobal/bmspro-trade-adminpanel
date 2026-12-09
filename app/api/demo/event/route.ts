import { reportDemo } from "@/lib/sales/demo/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The demo reports that a session started or a task was completed. Needs the cookie that opening the link set. */
export async function POST(request: Request) {
  let body: unknown = null;
  try { body = await request.json(); } catch { /* handled as an unknown event */ }
  const result = await reportDemo({ body, cookie: request.headers.get("cookie"), userAgent: request.headers.get("user-agent") });
  return Response.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
}
