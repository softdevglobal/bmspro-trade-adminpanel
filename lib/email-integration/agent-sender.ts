/**
 * Sophie as a named, audited sender (docs/sophie-email-learning-and-auto-reply.md §8.2, §8.4). Pure, so it
 * is tested without Firebase; the outbox (outbox.ts) uses it at the moment of sending.
 *
 * A decision Sophie makes alone (a learned rule's reply, or an answer from knowledge she sends herself) is
 * recorded with the actor "sophie". That is not a person, so the outbox's "may this account send email for
 * the business?" check used to hold her mail as "permission_revoked" until the owner resumed it by hand.
 * Instead of pretending the owner sent it, her mail is allowed in her own name, the log still says
 * "sophie", and only while her switches are on.
 */

/** The actor on mail Sophie sends on her own. Logged as "sophie", never as a person. */
export const AGENT_SENDER = "sophie";

/**
 * May Sophie send this business's mail right now? Her platform switch is on, "Sophie sorts new email" is on
 * for the business, and Pause is off. Checked again at the moment of sending, so Pause also stops mail that
 * is already queued.
 */
export function agentMaySend(facts: { agentEnabled: boolean; sortingOn: boolean; paused: boolean }): boolean {
  return facts.agentEnabled && facts.sortingOn && !facts.paused;
}

/**
 * Whether an outbox item names Sophie as its sender. Only mail Sophie herself queued (`origin: "agent"`) can:
 * anyone else writing "sophie" as the actor is refused.
 */
export function isAgentMail(item: { actorId?: unknown; origin?: unknown }): boolean {
  return item.actorId === AGENT_SENDER && item.origin === "agent";
}
