import "server-only";

import { Timestamp, type Firestore } from "firebase-admin/firestore";

import { actionsKey } from "./action-list";
import { EMAIL_DECISIONS_COLLECTION } from "./collections";
import type { ComplaintType, EmailAction, EmailKind } from "./types";

/**
 * Sophie acknowledges a complaint herself, when the owner switched that on (`complaintAcknowledge`). Only the safe part:
 * the fixed "sorry to hear that, I've passed it on, we'll get back to you by ..." reply, a complaint case with the facts
 * from the owner's records, and a notice to the owner. Never an apology for fault, an offer, money or a time.
 *
 * Only complaints about timing, unfinished or repeated work, quality, or no update. Damage, conduct, billing and safety
 * always wait for the owner (owner-only types), and so does everything the reply gate refuses (it goes back to a card).
 * It is not a learned rule: it never counts towards one, and is recorded as its own kind of decision (`via: "acknowledge"`).
 */
export const ACKNOWLEDGE_COMPLAINT_TYPES: readonly ComplaintType[] = ["late_arrival", "missed_visit", "work_unfinished", "repeat_fault", "quality", "no_update"];

export const complaintAckActions = (useGuide = false): EmailAction[] => [
  { kind: "open_complaint_case" },
  { kind: "reply", template: useGuide ? "grounded_answer" : "complaint_received" },
  { kind: "notify_owner", urgency: "now" },
];

/**
 * The owner's own complaint guide, when it is in their published knowledge: Sophie's answer is then written from it (the
 * same checked answer as for a general question: every sentence backed by a passage, no figures the passage doesn't
 * state, a second AI check). Used only when a passage it drew on is about complaints, and only when the words say nothing
 * about money or fault, which stay the owner's to decide. Otherwise the fixed "passed on" reply goes.
 */
const COMPLAINT_SOURCE = /complain|unhappy|dissatisf|apolog|dispute|feedback|problem|issue|resolution/i;
const MONEY_OR_FAULT = /(\$|\brefund|\bdiscount|\bcredit\b|\bcompensat|\bfree of charge|\bno charge|\bwaive|\bour fault|\bwe were wrong|\bwe admit|\bliab|\bguarantee|\bpromise)/i;
export function complaintGuideDraftUsable(draft: { status: string; text?: string; sources?: { title: string }[] } | null | undefined): boolean {
  if (!draft || draft.status !== "ready" || !draft.text) return false;
  if (!(draft.sources ?? []).some((source) => COMPLAINT_SOURCE.test(source.title))) return false;
  return !MONEY_OR_FAULT.test(draft.text);
}

/**
 * A complaint is always flagged "complaint" by the AI, so that flag alone is normal. Any other flag (legal, safety,
 * hardship, a bank change, "asks to change rules", personal, a payment claim) means a person must read it first.
 */
export const onlyComplaintFlag = (flags: readonly string[]): boolean => flags.every((flag) => flag === "complaint");

/**
 * Why Sophie did NOT acknowledge a complaint herself, in a sentence for the card, or null when she may. The first thing
 * that says no wins. Shown on the card so the owner never has to guess why a complaint came to them.
 */
export function acknowledgeBlockedReason(input: {
  complaintType: ComplaintType | null | undefined;
  switchedOn: boolean; paused: boolean; practiceMode: boolean;
  platformAllows: boolean; automaticSender: boolean; stopCommand: boolean;
  flags: readonly string[]; senderTrusted: boolean;
}): string | null {
  if (!input.complaintType || !ACKNOWLEDGE_COMPLAINT_TYPES.includes(input.complaintType)) {
    return "This kind of complaint (damage, conduct, billing, safety or unclear) always comes to you, so I haven't answered it myself.";
  }
  if (!input.switchedOn) return "I didn't acknowledge this myself: \"Sophie acknowledges complaints herself\" is switched off in Settings → Sophie.";
  if (input.paused) return "I didn't acknowledge this myself: you paused me.";
  if (input.practiceMode) return "I didn't acknowledge this myself: email sorting is in practice mode.";
  if (!input.platformAllows) return "I didn't acknowledge this myself: automatic replies or complaint cases are switched off on this platform.";
  if (input.automaticSender) return "I didn't acknowledge this myself: it came from an automatic sender.";
  if (input.stopCommand) return "I didn't acknowledge this myself: the customer asked me to stop or to pass them to a person.";
  const other = input.flags.filter((flag) => flag !== "complaint");
  if (other.length > 0) return `I didn't acknowledge this myself: it also looks like ${other.join(", ").replace(/_/g, " ")}, so you should read it first.`;
  if (!input.senderTrusted) return "I didn't acknowledge this myself: I couldn't confirm the email really came from the customer.";
  return null;
}

export const canAcknowledge = (type: ComplaintType | null | undefined): boolean => !!type && ACKNOWLEDGE_COMPLAINT_TYPES.includes(type);

/** The decision Sophie makes alone, for the runner to carry out. One per email: a retry finds it already made. */
export async function recordAcknowledgeDecision(
  db: Firestore,
  input: { businessId: string; triageId: string; messageId: string; senderKey: string | null; guessedKind: EmailKind; useGuide?: boolean },
  now = Date.now(),
): Promise<{ created: boolean }> {
  const ref = db.collection(EMAIL_DECISIONS_COLLECTION).doc(input.triageId);
  const actions = complaintAckActions(input.useGuide === true);
  return db.runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) return { created: false };
    tx.set(ref, {
      businessId: input.businessId,
      triageId: input.triageId,
      messageId: input.messageId,
      confirmedKind: "complaint",
      guessedKind: input.guessedKind,
      actions,
      actionsKey: actionsKey(actions),
      replyEdited: false,
      matchedSuggestion: true,
      senderKey: input.senderKey,
      decidedBy: "sophie",
      via: "acknowledge",
      actionsStatus: "pending",
      spotCheck: false,
      decidedAt: Timestamp.fromMillis(now),
    });
    return { created: true };
  });
}
