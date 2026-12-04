import { agentLinkConfig } from "@/lib/ai/agent-link/config";
import { firestoreOutboxStore } from "@/lib/ai/agent-link/firestore-outbox";
import { runOutbox, type OutboxSender } from "@/lib/ai/agent-link/outbox";
import { sendAgentLinkEvent } from "@/lib/ai/agent-link/report";
import { salesEventsConfig, sendSalesEvent } from "@/lib/sales/product-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  if (request.headers.get("authorization")?.trim() === `Bearer ${secret}`) return true;
  return request.headers.get("x-cron-secret")?.trim() === secret;
}

const send: OutboxSender = (kind, body) => (kind === "sales-event" ? sendSalesEvent(body) : sendAgentLinkEvent(body));

/**
 * Every 5 minutes: retries mailbox reports and sales events that could not reach Command Center
 * (lib/ai/agent-link/outbox.ts). Does nothing while AGENT_LINK_ENABLED and SALES_EVENTS_ENABLED are both off.
 * Returns counts only.
 */
export async function GET(request: Request) {
  if (!isAuthorized(request)) return Response.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  if (!agentLinkConfig().enabled && !salesEventsConfig().enabled) return Response.json({ ok: true, skipped: "disabled" });
  try {
    return Response.json({ ok: true, ...(await runOutbox({ store: firestoreOutboxStore, send })) });
  } catch {
    console.warn("[agent-link] Outbox run failed");
    return Response.json({ ok: false, error: "Outbox run failed." }, { status: 500 });
  }
}
