import "server-only";

import { Timestamp, type Firestore } from "firebase-admin/firestore";

import { actionsKey, defaultActions } from "./action-list";
import { EMAIL_DECISIONS_COLLECTION } from "./collections";
import type { EmailAction, EmailKind } from "./types";

/**
 * Routine mail Sophie files herself, when the owner switched it on (`routineMail`): promotions (moved to the Advertising
 * folder and marked read), other supplier notices (marked read) and automatic notices (nothing to do). None of it sends
 * anything to anyone, and none of it adds a customer, a request or a record. Never for an email carrying any risk flag.
 * It is not a learned rule and never counts towards one (`via: "routine"`).
 */
export const ROUTINE_KINDS: readonly EmailKind[] = ["promotion", "supplier_other", "system"];

export const isRoutineKind = (kind: string | null | undefined): boolean => !!kind && (ROUTINE_KINDS as readonly string[]).includes(kind);

export const routineActions = (kind: EmailKind): EmailAction[] => defaultActions(kind);

export async function recordRoutineDecision(
  db: Firestore,
  input: { businessId: string; triageId: string; messageId: string; senderKey: string | null; kind: EmailKind },
  now = Date.now(),
): Promise<{ created: boolean }> {
  const ref = db.collection(EMAIL_DECISIONS_COLLECTION).doc(input.triageId);
  const actions = routineActions(input.kind);
  return db.runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) return { created: false };
    tx.set(ref, {
      businessId: input.businessId, triageId: input.triageId, messageId: input.messageId,
      confirmedKind: input.kind, guessedKind: input.kind,
      actions, actionsKey: actionsKey(actions),
      replyEdited: false, matchedSuggestion: true, senderKey: input.senderKey,
      decidedBy: "sophie", via: "routine", actionsStatus: "pending", spotCheck: false,
      decidedAt: Timestamp.fromMillis(now),
    });
    return { created: true };
  });
}
