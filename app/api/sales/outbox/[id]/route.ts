import { firestoreOutboxStore } from "@/lib/ai/agent-link/firestore-outbox";
import { isOutboxId, retryOutboxEntry } from "@/lib/ai/agent-link/outbox";
import { outboxSender } from "@/lib/ai/agent-link/outbox-sender";
import { requireCallCenterAgent } from "@/lib/callcenter/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * One failed message to Command Center (super admins only).
 * POST: send it again now. DELETE: dismiss it (Command Center never gets it).
 */
type Context = { params: Promise<{ id: string }> };

async function authorise(request: Request, context: Context) {
  const access = await requireCallCenterAgent(request);
  if (!access.ok) return { error: Response.json({ error: access.error }, { status: access.status }) };
  if (!access.isSuperAdmin) return { error: Response.json({ error: "Super-admin access required." }, { status: 403 }) };
  const { id } = await context.params;
  if (!isOutboxId(id)) return { error: Response.json({ error: "Invalid message id." }, { status: 400 }) };
  return { id };
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request, context: Context) {
  const auth = await authorise(request, context);
  if ("error" in auth) return auth.error;
  try {
    const result = await retryOutboxEntry(auth.id, { store: firestoreOutboxStore, send: outboxSender });
    if (result.result === "not_found") return json({ error: "This message is no longer waiting for a person.", code: "NOT_FOUND" }, 404);
    if (result.result === "failed") console.warn("[agent-link] Manual retry not delivered", { code: result.code });
    return json(result);
  } catch {
    return json({ error: "Could not send the message. Try again." }, 503);
  }
}

export async function DELETE(request: Request, context: Context) {
  const auth = await authorise(request, context);
  if ("error" in auth) return auth.error;
  try {
    if (!(await firestoreOutboxStore.removeFailed(auth.id))) return json({ error: "This message is no longer waiting for a person.", code: "NOT_FOUND" }, 404);
    console.info("[agent-link] Failed message dismissed by a super admin");
    return json({ dismissed: true });
  } catch {
    return json({ error: "Could not dismiss the message. Try again." }, 503);
  }
}
