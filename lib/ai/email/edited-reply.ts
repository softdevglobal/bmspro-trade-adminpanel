import type { EmailAction } from "./types";

/**
 * The owner's own wording for a reply on a card ("Edit this reply"). Pure.
 *
 * Sophie's draft is only a draft: before tapping "Do this" the owner may change any word of it, and what they wrote is
 * what is sent, under the same checks as every reply (the reply gate: hours, one reply at a time, no links or
 * private data, STOP and "person" respected). It must belong to a reply the answer actually sends. An edited reply
 * is saved with the decision (so it is never counted towards a rule as "the same answer"), and is only ever sent when
 * the owner tapped; a rule or Sophie's own switch never uses it.
 */

export const EDITED_REPLY_MIN = 10;
export const EDITED_REPLY_MAX = 3_000;

export type EditedReply = { template: string; body: string };

/** Line breaks kept (at most one blank line between paragraphs), control characters and trailing spaces removed. */
export function tidyReplyText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁦-⁩]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseEditedReply(raw: unknown, actions: readonly EmailAction[]): { ok: true; value: EditedReply | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  const value = raw as { template?: unknown; body?: unknown };
  if (typeof value.template !== "string" || typeof value.body !== "string") return { ok: false, error: "Your edited reply couldn't be read. Edit it again." };
  const sends = actions.some((action) => action.kind === "reply" && action.template === value.template);
  if (!sends) return { ok: false, error: "That reply isn't one of the things you chose to do, so it can't be sent. Tick it again, or reset the reply." };
  const body = tidyReplyText(value.body);
  if (body.length < EDITED_REPLY_MIN) return { ok: false, error: "Your reply is too short. Write the full reply, or reset it to Sophie's." };
  if (body.length > EDITED_REPLY_MAX) return { ok: false, error: `Your reply is too long. Keep it under ${EDITED_REPLY_MAX.toLocaleString("en-AU")} characters.` };
  return { ok: true, value: { template: value.template, body } };
}
