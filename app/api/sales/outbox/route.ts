import { agentLinkConfig } from "@/lib/ai/agent-link/config";
import { firestoreOutboxStore } from "@/lib/ai/agent-link/firestore-outbox";
import { outboxOverview } from "@/lib/ai/agent-link/outbox";
import { requireCallCenterAgent } from "@/lib/callcenter/auth";
import { salesEventsConfig } from "@/lib/sales/product-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET: messages from Trade to Command Center (sales events and mailbox reports) that wait for a retry, and
 * the ones that failed every retry (super admins only). Types, business ids, codes and times only.
 */
export async function GET(request: Request) {
  const access = await requireCallCenterAgent(request);
  if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
  if (!access.isSuperAdmin) return Response.json({ error: "Super-admin access required." }, { status: 403 });
  try {
    const overview = await outboxOverview(firestoreOutboxStore);
    return Response.json(
      { ...overview, salesEventsEnabled: salesEventsConfig().enabled, agentLinkEnabled: agentLinkConfig().enabled },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json({ error: "Could not load messages to Command Center. Try again." }, { status: 503 });
  }
}
