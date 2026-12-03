/**
 * Approving by voice (docs/owner-voice-sophie-email.md): Sophie's offered rules, saved replies, the
 * return-visit rule, "How should I handle these?" and the wording of a reply on a card. These give
 * Sophie more authority, so they are off unless AI_OWNER_VOICE_EMAIL_APPROVALS_ENABLED=true, are read
 * back word for word and need the owner's yes. Pure: both the browser and the server tools use it.
 */

export const ownerEmailApprovalsEnabled = (env: Readonly<Record<string, string | undefined>> = process.env) =>
  env.AI_OWNER_VOICE_EMAIL_APPROVALS_ENABLED === "true";

/** Page requests made by voice carry this header, so the route can refuse them while the switch is off. */
export const VOICE_HEADER = "x-bms-voice";
export const voiceApprovalBlocked = (request: Request, env?: Readonly<Record<string, string | undefined>>) =>
  request.headers.get(VOICE_HEADER) !== null && !ownerEmailApprovalsEnabled(env);
export const VOICE_APPROVALS_OFF = "Approving by voice is switched off. Use the buttons in Trade.";

type OfferedRule = { sentence: string; minConfidence: number; reviewDays: number; actions: { action: { kind: string } }[] };

export function ruleReadBack(rule: OfferedRule): string {
  const sends = rule.actions.some((item) => item.action.kind === "reply" || item.action.kind === "resend_document");
  return `Approve this rule: ${rule.sentence} From now on Sophie does this herself without asking, when she is at least ` +
    `${Math.round(rule.minConfidence * 100)}% sure, and asks again after ${rule.reviewDays} days.` +
    (sends ? " It emails customers automatically, and a sent email can't be unsent." : "");
}

export const templateReadBack = (title: string, body: string) =>
  `Save this exact reply as a template (${title}): "${body}" Sophie suggests it from now on.`;

export const policyReadBack = (text: string) =>
  `Approve this return-visit rule: ${text} Sophie then finds free times by it, for you to offer.`;

export function groupReadBack(input: { label: string; count: number; kindLabel: string; actions: string[]; newKind?: { name: string; description: string } }): string {
  const type = input.newKind
    ? `Make a new type called "${input.newKind.name}" (${input.newKind.description}), which stays on your list, and treat`
    : "Treat";
  return `${type} the ${input.count} email${input.count === 1 ? "" : "s"} "${input.label}" as ${input.kindLabel}, and for each one: ${input.actions.join("; ")}.`;
}

/** Reply wording made by voice on this page: it is sent with the voice header, whoever taps "Do this". */
export const voiceWrittenReplies = new Set<string>();

/** What Sophie hears instead of an address or phone number. It must never end up in an email. */
const PLACEHOLDER = /\((phone number|email address)\)/i;

/**
 * The owner's change to a reply, applied to the real draft (never to the copy that was read out with
 * contacts hidden). With `replaceThis`, only that phrase changes; without it, `text` is the whole reply.
 */
export function applyReplyEdit(draft: string, text: string, replaceThis?: string): { ok: true; body: string } | { ok: false; error: string } {
  if (PLACEHOLDER.test(text) || PLACEHOLDER.test(replaceThis ?? "")) {
    return { ok: false, error: "Leave out \"(phone number)\" or \"(email address)\": change a different part of the reply." };
  }
  if (!replaceThis) {
    const whole = text.trim();
    if (whole.length < 10) return { ok: false, error: "Say the whole reply, or which words to replace." };
    // A whole new reply must keep the draft's last line (the sign-off), or the customer can't tell who wrote.
    const signOff = draft.trim().split("\n").pop()!.trim();
    return whole.includes(signOff) ? { ok: true, body: whole } : { ok: false, error: `Keep the sign-off: end with "${signOff}", or change only some words.` };
  }
  const at = draft.indexOf(replaceThis);
  if (at < 0) return { ok: false, error: "Those words aren't in the reply. Read it again and quote them exactly." };
  if (draft.indexOf(replaceThis, at + 1) >= 0) return { ok: false, error: "Those words appear more than once. Quote a longer part." };
  return { ok: true, body: draft.slice(0, at) + text + draft.slice(at + replaceThis.length) };
}
