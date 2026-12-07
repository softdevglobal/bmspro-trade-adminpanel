import { agentLinkConfig } from "@/lib/ai/agent-link/config";
import { firestoreOutboxStore } from "@/lib/ai/agent-link/firestore-outbox";
import { alertNewFailures, runOutbox } from "@/lib/ai/agent-link/outbox";
import { outboxAlertNotifier } from "@/lib/ai/agent-link/outbox-alert";
import { outboxSender } from "@/lib/ai/agent-link/outbox-sender";
import { salesEventsConfig } from "@/lib/sales/product-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  if (request.headers.get("authorization")?.trim() === `Bearer ${secret}`) return true;
  return request.headers.get("x-cron-secret")?.trim() === secret;
}

/**
 * Every 5 minutes: retries mailbox reports and sales events that could not reach Command Center
 * (lib/ai/agent-link/outbox.ts). Does nothing while AGENT_LINK_ENABLED and SALES_EVENTS_ENABLED are both off.
 * Then emails AGENT_LINK_ALERT_EMAIL (when set) once about messages that newly failed. Returns counts only.
 */
export async function GET(request: Request) {
  if (!isAuthorized(request)) return Response.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  if (!agentLinkConfig().enabled && !salesEventsConfig().enabled) return Response.json({ ok: true, skipped: "disabled" });
  try {
    const counts = await runOutbox({ store: firestoreOutboxStore, send: outboxSender });
    let alerted = 0;
    try { alerted = (await alertNewFailures({ store: firestoreOutboxStore, notify: outboxAlertNotifier() })).alerted; }
    catch { console.warn("[agent-link] Outbox alert failed; it is tried again on the next run"); }
    return Response.json({ ok: true, ...counts, alerted });
  } catch {
    console.warn("[agent-link] Outbox run failed");
    return Response.json({ ok: false, error: "Outbox run failed." }, { status: 500 });
  }
}
