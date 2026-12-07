import { agentLinkConfig } from "@/lib/ai/agent-link/config";
import { LINK_MAX_BODY_BYTES, LINK_PRODUCT_HEADER, LINK_SIGNATURE_HEADER, LINK_TIMESTAMP_HEADER, verifyLinkRequest } from "@/lib/ai/agent-link/signing";
import { handleAgentLinkTask } from "@/lib/ai/agent-link/tasks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Tasks from Command Center's Super Agent, signed with AGENT_LINK_TRADE_TASKS_SECRET.
 * Off unless AGENT_LINK_ENABLED=true. The body is never logged.
 */
export async function POST(request: Request) {
  const config = agentLinkConfig();
  if (!config.enabled) return json({ error: "Not found." }, 404);
  if (!config.tasksSecret) return json({ status: "unavailable", code: "NOT_CONFIGURED" }, 503);
  if (request.headers.get(LINK_PRODUCT_HEADER) !== "command-center") return json({ status: "rejected", code: "UNKNOWN_SENDER" }, 403);
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > LINK_MAX_BODY_BYTES) return json({ status: "rejected", code: "TOO_LARGE" }, 413);
  const raw = await request.text();
  if (!raw || Buffer.byteLength(raw) > LINK_MAX_BODY_BYTES) return json({ status: "rejected", code: "INVALID_BODY" }, 400);
  const verified = verifyLinkRequest({
    secret: config.tasksSecret, rawBody: raw,
    timestamp: request.headers.get(LINK_TIMESTAMP_HEADER), signature: request.headers.get(LINK_SIGNATURE_HEADER),
  });
  if (!verified) return json({ status: "rejected", code: "BAD_SIGNATURE" }, 401);
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return json({ status: "rejected", code: "INVALID_JSON" }, 400); }

  const { firestoreTaskEffects, firestoreTaskStore } = await import("@/lib/ai/agent-link/firestore-tasks");
  const result = await handleAgentLinkTask(body, { store: firestoreTaskStore, effects: firestoreTaskEffects });
  if (result.httpStatus >= 400) console.warn("[agent-link] Task not completed", { code: result.body.code });
  return json(result.body, result.httpStatus);
}
