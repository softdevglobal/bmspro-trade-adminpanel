import { requireCallCenterAgent } from "@/lib/callcenter/auth";
import { searchBusinessesForLink } from "@/lib/sales/lead-links";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?search=<name or business id>: Trade businesses a super admin can link to a Sales lead. */
export async function GET(request: Request) {
  const access = await requireCallCenterAgent(request);
  if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
  if (!access.isSuperAdmin) return Response.json({ error: "Super-admin access required." }, { status: 403 });
  const search = (new URL(request.url).searchParams.get("search") ?? "").slice(0, 120);
  try {
    return Response.json({ businesses: await searchBusinessesForLink(search) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Could not search businesses. Try again." }, { status: 503 });
  }
}
