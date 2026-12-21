import "server-only";

import type { Firestore } from "firebase-admin/firestore";

import { EMAIL_DECISIONS_COLLECTION } from "./collections";
import type { EmailAction, ActionResult } from "./types";

/**
 * The trial before Sophie may answer general questions herself (docs/sophie-email-learning-and-auto-reply.md
 * §8.4). For a while the owner reads each answer written from published knowledge and sends it with a
 * tap. When the last N answers they decided were all sent as written, the owner may switch on
 * "Sophie answers general questions herself". One answer they didn't send starts the count again,
 * the same "N in a row" idea as a learned rule (§5.3).
 *
 * Counted from the owner's own decisions only: the answers Sophie sent herself never count, and an
 * answer still waiting to be sent, held or failed counts as neither.
 */
export const DEFAULT_TRIAL_ANSWERS = 10;
const LOOK_AT = 60;

/** `AI_EMAIL_GROUNDED_TRIAL_ANSWERS`: how many answers in a row (1 to 100). Lower it to test. */
export function trialAnswersNeeded(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const value = Number(env.AI_EMAIL_GROUNDED_TRIAL_ANSWERS?.trim());
  return Number.isInteger(value) && value >= 1 && value <= 100 ? value : DEFAULT_TRIAL_ANSWERS;
}

export type GroundedTrial = {
  needed: number;
  /** Answers sent as written in a row, newest first, up to `needed`. */
  sent: number;
  eligible: boolean;
};

type Verdict = "sent" | "rejected" | "skip";

/** What the owner did with one answer that Sophie had written. */
function verdict(data: Record<string, unknown>): Verdict {
  if (data.groundedDraft !== "ready" || data.undone === true) return "skip";
  if (data.via === "grounded" || data.via === "rule") return "skip";
  const actions = (Array.isArray(data.actions) ? data.actions : []) as EmailAction[];
  const sends = actions.some((action) => action.kind === "reply" && action.template === "grounded_answer");
  // Not run (practice mode) is not a send, and not a rejection either.
  if (data.actionsStatus === "not_run") return "skip";
  if (!sends) return "rejected";
  const reply = (data.results as Record<string, ActionResult> | undefined)?.reply;
  return reply?.status === "done" ? "sent" : "skip";
}

export async function groundedTrial(db: Firestore, businessId: string, env: Readonly<Record<string, string | undefined>> = process.env): Promise<GroundedTrial> {
  const needed = trialAnswersNeeded(env);
  const snap = await db.collection(EMAIL_DECISIONS_COLLECTION)
    .where("businessId", "==", businessId)
    .where("confirmedKind", "==", "customer_enquiry")
    .orderBy("decidedAt", "desc")
    .limit(LOOK_AT)
    .get();
  let sent = 0;
  for (const doc of snap.docs) {
    const data = doc.data();
    if (data.businessId !== businessId) continue;
    const outcome = verdict(data);
    if (outcome === "rejected") break;
    if (outcome === "sent" && ++sent >= needed) break;
  }
  return { needed, sent, eligible: sent >= needed };
}
