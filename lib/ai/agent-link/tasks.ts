import { z } from "zod";

/**
 * Tasks the Super Agent sends to Trade (POST /api/ai/agent-link/tasks). Each task is done at most once per
 * action id, and only listed task types exist. The reply tells Command Center what happened:
 * - 200 done or duplicate: finished; nothing more to do.
 * - 429 or 503: try again later with the same action id.
 * - 400 or 422 rejected: a person needs to look at it (Command Center's exception queue).
 */
export const AGENT_LINK_ACTIONS_COLLECTION = "ai_agent_link_actions";
export const AGENT_LINK_TASK_TYPES = ["owner.notify_mailbox_reconnect"] as const;
export type AgentLinkTaskType = (typeof AGENT_LINK_TASK_TYPES)[number];

const taskSchema = z.object({
  actionId: z.string().uuid(),
  type: z.string().min(1).max(80),
  product: z.literal("trade"),
  businessId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  incidentId: z.string().uuid(),
  payload: z.record(z.string(), z.string().max(200)).default({}),
  issuedAt: z.string().datetime({ offset: true }),
}).strict();

export type AgentLinkTask = z.infer<typeof taskSchema> & { type: AgentLinkTaskType };

export type TaskReply = {
  httpStatus: 200 | 400 | 422 | 429 | 503;
  body: { status: "done" | "duplicate" | "rejected" | "busy" | "unavailable"; code: string };
};

export type ClaimResult =
  | { state: "claimed" }
  | { state: "finished"; status: "done" | "rejected"; code: string }
  | { state: "busy" }
  | { state: "conflict" };

/** Where action ids are kept so a repeated task does nothing. */
export interface TaskStore {
  /** "conflict" when the action id was already used for a different business or task type. */
  claim(task: AgentLinkTask, now: Date): Promise<ClaimResult>;
  finish(actionId: string, result: { status: "done" | "rejected"; code: string }, now: Date): Promise<void>;
}

export interface TaskEffects {
  mailboxState(businessId: string): Promise<"needs_reconnect" | "connected" | "none">;
  /** Notifies the business's owners and admins once for this action id. */
  notifyOwnerToReconnect(input: { businessId: string; actionId: string }): Promise<void>;
}

const reply = (httpStatus: TaskReply["httpStatus"], status: TaskReply["body"]["status"], code: string): TaskReply => ({ httpStatus, body: { status, code } });

export async function handleAgentLinkTask(raw: unknown, deps: { store: TaskStore; effects: TaskEffects; now?: () => Date }): Promise<TaskReply> {
  const parsed = taskSchema.safeParse(raw);
  if (!parsed.success) return reply(400, "rejected", "INVALID_TASK");
  if (!(AGENT_LINK_TASK_TYPES as readonly string[]).includes(parsed.data.type)) return reply(422, "rejected", "UNKNOWN_TASK");
  const task = parsed.data as AgentLinkTask;
  const now = deps.now ?? (() => new Date());

  let claim: ClaimResult;
  try { claim = await deps.store.claim(task, now()); }
  catch { return reply(503, "unavailable", "STORE_UNAVAILABLE"); }
  if (claim.state === "conflict") return reply(422, "rejected", "ACTION_ID_REUSED");
  if (claim.state === "busy") return reply(429, "busy", "IN_PROGRESS");
  if (claim.state === "finished") {
    return claim.status === "done" ? reply(200, "duplicate", claim.code) : reply(422, "rejected", claim.code);
  }

  try {
    // owner.notify_mailbox_reconnect is the only task type today.
    const state = await deps.effects.mailboxState(task.businessId);
    if (state !== "needs_reconnect") {
      // Already reconnected (or removed) since the incident opened: nothing to tell the owner.
      await deps.store.finish(task.actionId, { status: "done", code: "NOT_NEEDED" }, now());
      return reply(200, "done", "NOT_NEEDED");
    }
    await deps.effects.notifyOwnerToReconnect({ businessId: task.businessId, actionId: task.actionId });
    await deps.store.finish(task.actionId, { status: "done", code: "NOTIFIED" }, now());
    return reply(200, "done", "NOTIFIED");
  } catch {
    // The claim's lease runs out, so Command Center's retry with the same action id can finish it.
    return reply(503, "unavailable", "TASK_FAILED");
  }
}
