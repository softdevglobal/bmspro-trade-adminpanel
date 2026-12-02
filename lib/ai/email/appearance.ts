import type { DocumentData } from "firebase-admin/firestore";

/**
 * How a business appears in Sophie's replies (docs/sophie-email-improvements/06). Pure.
 *
 * The owner sets, from their own settings:
 *  - the trading name (signature and wording),
 *  - the sender name customers see in their inbox (the connected mailbox's own name, such as the account holder's,
 *    is never shown),
 *  - the phone number replies may quote.
 * Saving them is the owner's approval. Anything not set falls back to the business profile, with one safeguard: a
 * profile phone number that can't be a local number (for an Australian business, anything that isn't an Australian
 * number) is left out rather than quoted. Sophie never writes a number the owner didn't give her.
 */

export type EmailIdentity = {
  tradingName: string | null;
  senderName: string | null;
  replyPhone: string | null;
  /** When the owner saved these (their approval). Null until then. */
  approvedAt: number | null;
};

export const NO_IDENTITY: EmailIdentity = { tradingName: null, senderName: null, replyPhone: null, approvedAt: null };

const text = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

export function mapIdentity(data: DocumentData | undefined): EmailIdentity {
  const stored = (data?.identity ?? null) as Record<string, unknown> | null;
  if (!stored) return NO_IDENTITY;
  const approved = stored.approvedAt;
  const approvedAt = typeof approved === "number" ? approved
    : approved && typeof (approved as { toMillis?: unknown }).toMillis === "function" ? (approved as { toMillis: () => number }).toMillis() : null;
  return {
    tradingName: text(stored.tradingName) || null,
    senderName: text(stored.senderName) || null,
    replyPhone: text(stored.replyPhone) || null,
    approvedAt,
  };
}

const NAME = /^[\p{L}\p{N} &'’.,()/-]+$/u;
const PHONE = /^\+?[\d ()-]{6,30}$/;

/** The owner's three lines, checked. An empty line means "use the business profile". */
export function tidyIdentity(raw: { tradingName?: unknown; senderName?: unknown; replyPhone?: unknown }): { ok: true; identity: Omit<EmailIdentity, "approvedAt"> } | { ok: false; field: "tradingName" | "senderName" | "replyPhone"; error: string } {
  const tradingName = text(raw.tradingName);
  const senderName = text(raw.senderName);
  const replyPhone = text(raw.replyPhone);
  if (tradingName && (tradingName.length < 2 || tradingName.length > 80 || !NAME.test(tradingName))) {
    return { ok: false, field: "tradingName", error: "Use 2 to 80 letters or numbers for the trading name, with no links, email addresses or symbols." };
  }
  if (senderName && (senderName.length < 2 || senderName.length > 60 || !NAME.test(senderName))) {
    return { ok: false, field: "senderName", error: "Use 2 to 60 letters or numbers for the sender name, with no links, email addresses or symbols." };
  }
  if (replyPhone && (!PHONE.test(replyPhone) || replyPhone.replace(/\D/g, "").length < 6)) {
    return { ok: false, field: "replyPhone", error: "Enter the phone number as customers should dial it, for example (02) 9000 0000." };
  }
  return { ok: true, identity: { tradingName: tradingName || null, senderName: senderName || null, replyPhone: replyPhone || null } };
}

/** An Australian number: 0 and nine digits, +61, 13 xx xx, 1300 or 1800. */
function australian(phone: string): boolean {
  const digits = phone.replace(/[^\d+]/g, "");
  return /^(\+61|0061)\d{9}$/.test(digits) || /^0\d{9}$/.test(digits) || /^13\d{4}$/.test(digits) || /^1[38]00\d{6}$/.test(digits);
}

/** The profile's phone, only when it can be a local number for this business. Null otherwise. */
export function plausiblePhone(phone: string | null | undefined, timeZone: string): string | null {
  const value = text(phone);
  if (!value) return null;
  return timeZone.startsWith("Australia/") && !australian(value) ? null : value;
}

export type Appearance = { businessName: string | null; businessPhone: string | null; senderName: string | null };

/** What a reply shows: the owner's own words first, then the business profile. */
export function effectiveIdentity(profile: { name: string | null; phone: string | null }, identity: EmailIdentity, timeZone: string): Appearance {
  const businessName = identity.tradingName ?? (text(profile.name) || null);
  return {
    businessName,
    businessPhone: identity.replyPhone ?? plausiblePhone(profile.phone, timeZone),
    // Never the connected mailbox's own name: the trading name when no sender name was chosen.
    senderName: identity.senderName ?? businessName,
  };
}
