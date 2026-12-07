import { z } from "zod";

/**
 * Tasks the Super Agent sends to Trade (POST /api/ai/agent-link/tasks). Each task is done at most once per
 * action id, and only listed task types exist. The reply tells Command Center what happened:
 * - 200 done or duplicate: finished; nothing more to do.
 * - 429 or 503: try again later with the same action id.
 * - 400 or 422 rejected: a person needs to look at it (Command Center's exception queue).
 *
 * Task types:
 * - owner.notify_mailbox_reconnect: tells the business's owners and admins to reconnect their mailbox. The
 *   code says whether a phone push reached anyone as well as the stored notification: NOTIFIED (yes) or
 *   NOTIFIED_NO_PUSH (stored only: no phone registered, or the push failed).
 * - business.knowledge_search: read only. A super admin's question about an open incident, answered from
 *   this business's published knowledge only. The passages go back in the reply and are not stored here.
 */
export const AGENT_LINK_ACTIONS_COLLECTION = "ai_agent_link_actions";
export const AGENT_LINK_TASK_TYPES = ["owner.notify_mailbox_reconnect", "business.knowledge_search"] as const;
export type AgentLinkTaskType = (typeof AGENT_LINK_TASK_TYPES)[number];

const taskSchema = z.object({
  actionId: z.string().uuid(),
  type: z.string().min(1).max(80),
  product: z.literal("trade"),
  businessId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  incidentId: z.string().uuid(),
  payload: z.record(z.string(), z.string().max(300)).default({}),
  issuedAt: z.string().datetime({ offset: true }),
}).strict();

export type AgentLinkTask = z.infer<typeof taskSchema> & { type: AgentLinkTaskType };

export type KnowledgePassageReply = { title: string; text: string };

export type TaskReply = {
  httpStatus: 200 | 400 | 422 | 429 | 503;
  body: { status: "done" | "duplicate" | "rejected" | "busy" | "unavailable"; code: string; passages?: KnowledgePassageReply[] };
};

const knowledgeQuestion = z.object({ question: z.string().trim().min(3).max(300) }).strict();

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
  /** Notifies the business's owners and admins once for this action id. pushed: a phone push reached someone. */
  notifyOwnerToReconnect(input: { businessId: string; actionId: string }): Promise<{ pushed: boolean }>;
  /** Published knowledge of this one business, within the voice size budget. Null when search is not set up. */
  searchKnowledge(input: { businessId: string; question: string }): Promise<KnowledgePassageReply[] | null>;
}

const reply = (httpStatus: TaskReply["httpStatus"], status: TaskReply["body"]["status"], code: string): TaskReply => ({ httpStatus, body: { status, code } });

export async function handleAgentLinkTask(raw: unknown, deps: { store: TaskStore; effects: TaskEffects; now?: () => Date }): Promise<TaskReply> {
  const parsed = taskSchema.safeParse(raw);
  if (!parsed.success) return reply(400, "rejected", "INVALID_TASK");
  if (!(AGENT_LINK_TASK_TYPES as readonly string[]).includes(parsed.data.type)) return reply(422, "rejected", "UNKNOWN_TASK");
  const task = parsed.data as AgentLinkTask;
  const now = deps.now ?? (() => new Date());
  const question = task.type === "business.knowledge_search" ? knowledgeQuestion.safeParse(task.payload) : null;
  if (question && !question.success) return reply(400, "rejected", "INVALID_TASK");

  let claim: ClaimResult;
  try { claim = await deps.store.claim(task, now()); }
  catch { return reply(503, "unavailable", "STORE_UNAVAILABLE"); }
  if (claim.state === "conflict") return reply(422, "rejected", "ACTION_ID_REUSED");
  if (claim.state === "busy") return reply(429, "busy", "IN_PROGRESS");
  if (claim.state === "finished") {
    return claim.status === "done" ? reply(200, "duplicate", claim.code) : reply(422, "rejected", claim.code);
  }

  if (question?.success) return searchKnowledge(task, question.data.question, deps.store, deps.effects, now);

  try {
    // owner.notify_mailbox_reconnect
    const state = await deps.effects.mailboxState(task.businessId);
    if (state !== "needs_reconnect") {
      // Already reconnected (or removed) since the incident opened: nothing to tell the owner.
      await deps.store.finish(task.actionId, { status: "done", code: "NOT_NEEDED" }, now());
      return reply(200, "done", "NOT_NEEDED");
    }
    const { pushed } = await deps.effects.notifyOwnerToReconnect({ businessId: task.businessId, actionId: task.actionId });
    const code = pushed ? "NOTIFIED" : "NOTIFIED_NO_PUSH";
    await deps.store.finish(task.actionId, { status: "done", code }, now());
    return reply(200, "done", code);
  } catch {
    // The claim's lease runs out, so Command Center's retry with the same action id can finish it.
    return reply(503, "unavailable", "TASK_FAILED");
  }
}

async function searchKnowledge(task: AgentLinkTask, question: string, store: TaskStore, effects: TaskEffects, now: () => Date): Promise<TaskReply> {
  let passages: KnowledgePassageReply[] | null;
  try { passages = await effects.searchKnowledge({ businessId: task.businessId, question }); }
  catch { return reply(503, "unavailable", "SEARCH_FAILED"); }
  if (!passages) return reply(503, "unavailable", "KNOWLEDGE_NOT_CONFIGURED");
  const code = passages.length ? "FOUND" : "NO_MATCH";
  // Only the outcome is kept against the action id, never the question's answer.
  try { await store.finish(task.actionId, { status: "done", code }, now()); } catch { /* the answer is still correct */ }
  return { httpStatus: 200, body: { status: "done", code, passages } };
}
