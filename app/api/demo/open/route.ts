import { openDemo } from "@/lib/sales/demo/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The demo link is opened: the visitor says where it was sent, and Command Center accepts or refuses the link. */
export async function POST(request: Request) {
  let body: unknown = null;
  try { body = await request.json(); } catch { /* an empty or broken body is handled as a bad link */ }
  const result = await openDemo({ body, secure: new URL(request.url).protocol === "https:" || request.headers.get("x-forwarded-proto") === "https" });
  const response = Response.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
  if (result.setCookie) response.headers.append("Set-Cookie", result.setCookie);
  return response;
}
