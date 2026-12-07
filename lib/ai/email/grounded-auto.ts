import "server-only";

import { Timestamp, type Firestore } from "firebase-admin/firestore";

import { actionsKey } from "./action-list";
import { EMAIL_DECISIONS_COLLECTION } from "./collections";
import type { ConfirmedDetails } from "./details";
import { EMAIL_SETTINGS_COLLECTION } from "./settings";
import type { EmailAction, EmailKind } from "./types";

/**
 * Sophie answers a general question herself (docs/sophie-email-learning-and-auto-reply.md §8.4): the
 * owner switched it on for the business, so the checked draft from published knowledge is sent with
 * no tap. It is NOT a learned rule: there is no rule row, it never counts towards one, and it is
 * recorded as its own kind of decision (`via: "grounded"`) so the activity list can say "done by Sophie".
 *
 * The send still passes everything a rule's reply passes (reply-gate.ts): not a system sender, not
 * opted out, nothing newer in the thread, one automatic reply per thread per day, the daily cap and
 * the email hours. When anything says no, the email goes back to the owner as an ordinary card.
 *
 * She also REGISTERS the sender as a customer on her own, when the sender is a stranger whose email passed
 * the mail provider's own authentication and the email gives a name and a phone number. No invite email
 * goes out, at most {@link AUTO_REGISTER_DAILY_CAP} a day. When she can't (no phone, a limit, an existing
 * customer with different details), the activity list says why, so the owner can add them under Customers.
 */
export const AUTO_REGISTER_DAILY_CAP = 20;

const BASE_ACTIONS: EmailAction[] = [{ kind: "reply", template: "grounded_answer" }];
const NOTIFY: EmailAction = { kind: "notify_owner", urgency: "routine" };

export const groundedAutoActions = (register: boolean): EmailAction[] => [...BASE_ACTIONS, ...(register ? [{ kind: "save_customer" } as EmailAction] : []), NOTIFY];
/** Kept for callers that only need the reply and the notice. */
export const GROUNDED_AUTO_ACTIONS: EmailAction[] = groundedAutoActions(false);

export type RegisterFacts = { fullName: string; phone: string };

const clean = (value: string | null | undefined, max: number) => (value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** A name worth saving: letters, not an email address. A phone worth saving: at least 8 digits. */
export function registerDetails(facts: { fullName?: string | null; phone?: string | null }): ConfirmedDetails | null {
  const fullName = clean(facts.fullName, 120);
  const phone = clean(facts.phone, 40);
  if (fullName.length < 2 || fullName.includes("@") || !/\p{L}/u.test(fullName)) return null;
  if (phone.replace(/\D/g, "").length < 8) return null;
  return { fullName, phone, address: { street: "", suburb: "", state: "", postcode: "" }, preferredSlots: [], title: "", description: "" };
}

/**
 * The decision Sophie makes alone, for the runner to carry out. One per email: a retry finds it already made.
 * `register` is set only for a stranger whose email passed authentication: then "save the sender as a customer"
 * joins the actions, with the details when the email gave a usable name and phone and today's limit allows.
 */
export async function recordGroundedDecision(
  db: Firestore,
  input: {
    businessId: string; triageId: string; messageId: string; senderKey: string | null; guessedKind: EmailKind;
    register?: { fullName?: string | null; phone?: string | null } | null;
    /** The name this customer is registered or known under in the thread, so the greeting matches every other reply. */
    customerName?: string | null;
  },
  now = Date.now(),
): Promise<{ created: boolean; autoRegister: "ready" | "incomplete" | "limit" | null }> {
  const ref = db.collection(EMAIL_DECISIONS_COLLECTION).doc(input.triageId);
  const settingsRef = db.collection(EMAIL_SETTINGS_COLLECTION).doc(input.businessId);
  const day = new Date(now).toISOString().slice(0, 10);
  return db.runTransaction(async (tx) => {
    const [existing, settings] = [await tx.get(ref), input.register ? await tx.get(settingsRef) : null];
    if (existing.exists) return { created: false, autoRegister: (existing.data()?.autoRegister ?? null) as "ready" | "incomplete" | "limit" | null };

    const wantsRegister = !!input.register;
    const details = wantsRegister ? registerDetails(input.register!) : null;
    const used = settings?.data()?.autoRegisterDay === day ? Number(settings.data()?.autoRegisterCount) || 0 : 0;
    const limited = !!details && used >= AUTO_REGISTER_DAILY_CAP;
    const ready = !!details && !limited;
    const autoRegister = !wantsRegister ? null : ready ? "ready" : limited ? "limit" : "incomplete";
    const actions = groundedAutoActions(wantsRegister);

    tx.set(ref, {
      businessId: input.businessId,
      triageId: input.triageId,
      messageId: input.messageId,
      confirmedKind: "customer_enquiry",
      guessedKind: input.guessedKind,
      actions,
      actionsKey: actionsKey(actions),
      replyEdited: false,
      matchedSuggestion: true,
      senderKey: input.senderKey,
      decidedBy: "sophie",
      via: "grounded",
      actionsStatus: "pending",
      spotCheck: false,
      ...(input.customerName ? { collected: { customerName: input.customerName } } : {}),
      ...(ready ? { details } : {}),
      ...(autoRegister ? { autoRegister } : {}),
      decidedAt: Timestamp.fromMillis(now),
    });
    if (ready) tx.set(settingsRef, { autoRegisterDay: day, autoRegisterCount: used + 1 }, { merge: true });
    return { created: true, autoRegister };
  });
}
