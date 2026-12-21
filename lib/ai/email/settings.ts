import { aiCancellationEffective } from "@/lib/ai/package-access";
import "server-only";

import { Timestamp, type DocumentData, type Firestore } from "firebase-admin/firestore";

import { agentFlags } from "@/lib/ai/agent/config";

import { KINDS_ALWAYS_ON } from "./labels";
import { mapIdentity, tidyIdentity, type EmailIdentity } from "./appearance";
import { checkStyleLine, mapStyle, type EmailStyle } from "./style";

/**
 * Sophie's email settings for one business (`ai_email_settings/{businessId}`) and the platform
 * switches (docs/sophie-email-learning-and-auto-reply.md §14.4, §16). Later steps add the style
 * guide, the summary time and folder names to the same document.
 */

export const EMAIL_SETTINGS_COLLECTION = "ai_email_settings";

/** `AI_EMAIL_TRIAGE_ENABLED`, under the platform switch `AI_AGENT_ENABLED`. Both default to off. */
export function emailTriageAvailable(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return agentFlags(env).enabled && env.AI_EMAIL_TRIAGE_ENABLED?.trim() === "true";
}

/** `AI_EMAIL_AUTO_ENABLED`: approved rules may act alone (not replies). Off by default (§14.4). */
export function emailAutoEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return emailTriageAvailable(env) && env.AI_EMAIL_AUTO_ENABLED?.trim() === "true";
}

/** `AI_EMAIL_AUTO_REPLY_ENABLED`: an approved rule may also send template replies (step 8 pilot). Off by default. */
export function emailAutoReplyEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return emailAutoEnabled(env) && env.AI_EMAIL_AUTO_REPLY_ENABLED?.trim() === "true";
}

/**
 * `AI_EMAIL_GROUNDED_DRAFTS_ENABLED`: for a general question, Sophie writes an answer from the owner's
 * published knowledge and puts it on the card (§8.3a). The owner sends it; nothing is sent alone. Off by default.
 */
export function emailGroundedDraftsEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return emailTriageAvailable(env) && env.AI_EMAIL_GROUNDED_DRAFTS_ENABLED?.trim() === "true";
}

/**
 * `AI_EMAIL_COMPOSE_ENABLED`: every customer reply is written by the AI from the template's approved message,
 * the conversation and this business's published knowledge (compose.ts), and falls back to the template's own
 * words whenever a check fails. Off by default.
 */
export function emailComposeEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return emailTriageAvailable(env) && env.AI_EMAIL_COMPOSE_ENABLED?.trim() === "true";
}

/**
 * `AI_EMAIL_GROUNDED_AUTO_SEND_ENABLED`: the platform allows Sophie to send a checked, knowledge-based answer
 * herself (§8.4). Needs drafts and automatic replies on. Each business also has to switch it on
 * (`groundedAutoSend` below). Off by default.
 */
export function emailGroundedAutoSendEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return emailGroundedDraftsEnabled(env) && emailAutoReplyEnabled(env) && env.AI_EMAIL_GROUNDED_AUTO_SEND_ENABLED?.trim() === "true";
}

/**
 * `AI_EMAIL_OFFER_TIMES_IN_REPLY`: the "request received" reply also lists the first free times from the
 * business's calendar, for the customer to choose from. Nothing is booked: the owner confirms. Off by default.
 */
export function emailOfferTimesInReply(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return emailTriageAvailable(env) && env.AI_EMAIL_OFFER_TIMES_IN_REPLY?.trim() === "true";
}

/** `AI_EMAIL_COMPLAINTS_ENABLED`: Sophie may open complaint cases from the owner's answers (step 9). Off by default. */
export function emailComplaintsEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return emailTriageAvailable(env) && env.AI_EMAIL_COMPLAINTS_ENABLED?.trim() === "true";
}

/** `AI_STAFF_QUESTIONS_ENABLED`: Sophie may ask the technician what happened, in the staff app (step 9). Off by default. */
export function staffQuestionsEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return emailComplaintsEnabled(env) && env.AI_STAFF_QUESTIONS_ENABLED?.trim() === "true";
}

/**
 * `AI_EMAIL_TRIAGE_DRY_RUN`: shadow mode. Sophie sorts and logs, and cards say "Here's what I would
 * have done", but nothing is acted on. On unless set to exactly "false".
 */
export function emailTriageDryRun(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.AI_EMAIL_TRIAGE_DRY_RUN?.trim() !== "false";
}

export type EmailSettings = {
  /** "Sophie sorts new email". Off by default. */
  enabled: boolean;
  /** When it was last switched on. Only mail that arrives after this is sorted (§4.1, T01). */
  enabledAt: number | null;
  /** Pause stops every action not yet done, at once. Sorting carries on; the policy check blocks acting. */
  paused: boolean;
  pausedAt: number | null;
  /** Local hour (0–23) of the daily summary, in the business time zone. Default 5 pm (§16). */
  summaryHour: number;
  /** The local date (YYYY-MM-DD) of the last daily summary, so it goes once a day (T18). */
  lastSummaryDate: string | null;
  lastSummaryAt: number | null;
  /** Types the owner switched off (§5.1, §16): Sophie leaves them in the inbox and never asks. */
  kindsOff: string[];
  /** Sophie's greeting and sign-off in replies (§8.5). */
  style: EmailStyle;
  /** The owner's own safety reply (§10.5): their words, their emergency number. Null until they write one. */
  safetyReplyBody: string | null;
  /** Goes up by one each time the owner changes the safety reply, so an approval is for exact words. */
  safetyReplyBodyVersion: number;
  /** The safety reply version the owner approved (§10.5); null until they do. */
  safetyReplyVersion: number | null;
  /** The owner lets Sophie send a checked answer from published knowledge herself (§8.4). Off by default. */
  groundedAutoSend: boolean;
  /** The owner lets Sophie collect the details in a conversation and add a pending request herself (conversation.ts). Off by default. */
  conversationBooking: boolean;
  /** The owner lets Sophie acknowledge a complaint about timing, unfinished work, quality or no update herself (complaint-ack.ts). Off by default. */
  complaintAcknowledge: boolean;
  /** The owner lets Sophie file promotions, supplier notices and automatic notices herself (routine-auto.ts). Off by default. */
  routineMail: boolean;
  /** The trading name, sender name and phone number replies use (appearance.ts). Empty: the business profile. */
  identity: EmailIdentity;
};

export const DEFAULT_SUMMARY_HOUR = 17;

/** Line breaks kept (at most one blank line), spaces tidied, nothing else changed. Empty is null. */
export function tidySafetyBody(value: string): string | null {
  const text = value
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text ? text : null;
}

/** Sophie sends the safety reply only when the owner wrote one and approved those exact words. */
export const safetyReplyApproved = (settings: Pick<EmailSettings, "safetyReplyBody" | "safetyReplyBodyVersion" | "safetyReplyVersion">) =>
  !!settings.safetyReplyBody && settings.safetyReplyVersion === settings.safetyReplyBodyVersion;

export const canTurnKindOff = (kind: string) =>
  !KINDS_ALWAYS_ON.includes(kind) && (/^[a-z_]{2,40}$/.test(kind) || /^custom:[a-z0-9_]{1,40}$/.test(kind));

const toMillis = (value: unknown): number | null => (value instanceof Timestamp ? value.toMillis() : null);

export function mapEmailSettings(data: DocumentData | undefined): EmailSettings {
  const enabledAt = toMillis(data?.enabledAt);
  const hour = data?.summaryHour;
  return {
    enabled: data?.enabled === true && enabledAt !== null,
    enabledAt,
    paused: data?.paused === true,
    pausedAt: toMillis(data?.pausedAt),
    summaryHour: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_SUMMARY_HOUR,
    lastSummaryDate: typeof data?.lastSummaryDate === "string" ? data.lastSummaryDate : null,
    lastSummaryAt: toMillis(data?.lastSummaryAt),
    style: mapStyle(data?.style),
    safetyReplyBody: typeof data?.safetyReplyBody === "string" && data.safetyReplyBody.trim() ? data.safetyReplyBody : null,
    safetyReplyBodyVersion: Number.isInteger(data?.safetyReplyBodyVersion) ? data!.safetyReplyBodyVersion : 0,
    safetyReplyVersion: Number.isInteger(data?.safetyReplyVersion) ? data!.safetyReplyVersion : null,
    groundedAutoSend: data?.groundedAutoSend === true,
    conversationBooking: data?.conversationBooking === true,
    complaintAcknowledge: data?.complaintAcknowledge === true,
    routineMail: data?.routineMail === true,
    identity: mapIdentity(data),
    kindsOff: Array.isArray(data?.kindsOff) ? data.kindsOff.filter((kind: unknown): kind is string => typeof kind === "string").slice(0, 50) : [],
  };
}

export async function getEmailSettings(db: Firestore, businessId: string): Promise<EmailSettings> {
  if (await aiCancellationEffective(db, businessId)) return { ...mapEmailSettings(undefined), enabled: false, paused: true };
  return mapEmailSettings((await db.collection(EMAIL_SETTINGS_COLLECTION).doc(businessId).get()).data());
}

/** New mail received at or after this time is sorted. Null when sorting is off for this business. */
export function triageCutoff(settings: EmailSettings): number | null {
  return settings.enabled ? settings.enabledAt : null;
}

/** The cutoff for one business, or null without a read when the platform switches are off. */
export async function emailTriageCutoff(
  db: Firestore,
  businessId: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<number | null> {
  if (!emailTriageAvailable(env)) return null;
  return triageCutoff(await getEmailSettings(db, businessId));
}

/**
 * Turns sorting on or off, or pauses. Switching on stamps `enabledAt`; switching on again while it
 * is already on keeps the old stamp, so a double tap never moves the cutoff. Switching off and on
 * again starts a new cutoff: mail that arrived while it was off is never sorted.
 */
export async function updateEmailSettings(
  db: Firestore,
  businessId: string,
  patch: {
    enabled?: boolean;
    paused?: boolean;
    summaryHour?: number;
    kindOff?: { kind: string; off: boolean };
    /** Checked with checkStyleLine first; a bad line is ignored here. */
    style?: { greeting: string; greetingUnknown: string; signOff: string };
    /** Approve the exact safety reply shown (its version), or withdraw it with null. */
    safetyReplyVersion?: number | null;
    /** The owner's own safety reply. Changing it withdraws the approval: the new words need approving. */
    safetyReplyBody?: string | null;
    /** Let Sophie send checked answers from published knowledge herself, or stop. */
    groundedAutoSend?: boolean;
    /** Let Sophie collect the details in a conversation and add a pending request herself, or stop. */
    conversationBooking?: boolean;
    /** Let Sophie acknowledge a complaint herself (complaint-ack.ts), or stop. */
    complaintAcknowledge?: boolean;
    /** Let Sophie file routine mail herself (routine-auto.ts), or stop. */
    routineMail?: boolean;
    /** The trading name, sender name and reply phone. Saving them is the owner's approval; checked with tidyIdentity first. */
    identity?: { tradingName: unknown; senderName: unknown; replyPhone: unknown };
  },
  actorUid: string,
  now = Date.now(),
): Promise<EmailSettings> {
  const ref = db.collection(EMAIL_SETTINGS_COLLECTION).doc(businessId);
  return db.runTransaction(async (tx) => {
    const current = mapEmailSettings((await tx.get(ref)).data());
    const next: EmailSettings = { ...current };
    if (patch.enabled === true && !current.enabled) {
      next.enabled = true;
      next.enabledAt = now;
    } else if (patch.enabled === false) {
      next.enabled = false;
    }
    if (patch.paused === true && !current.paused) {
      next.paused = true;
      next.pausedAt = now;
    } else if (patch.paused === false) {
      next.paused = false;
      next.pausedAt = null;
    }
    if (patch.summaryHour !== undefined && Number.isInteger(patch.summaryHour) && patch.summaryHour >= 0 && patch.summaryHour <= 23) {
      next.summaryHour = patch.summaryHour;
    }
    if (patch.kindOff && (canTurnKindOff(patch.kindOff.kind) || !patch.kindOff.off)) {
      const others = next.kindsOff.filter((kind) => kind !== patch.kindOff!.kind);
      next.kindsOff = patch.kindOff.off ? [...others, patch.kindOff.kind] : others;
    }
    if (patch.style && (["greeting", "greetingUnknown", "signOff"] as const).every((key) => checkStyleLine(key, patch.style![key]) === null)) {
      const tidy = (value: string) => value.replace(/\s+/g, " ").trim();
      next.style = {
        greeting: tidy(patch.style.greeting),
        greetingUnknown: tidy(patch.style.greetingUnknown),
        signOff: tidy(patch.style.signOff),
        version: current.style.version + 1,
        ownerApproved: true,
        updatedAt: now,
      };
    }
    if (patch.safetyReplyBody !== undefined) {
      const body = typeof patch.safetyReplyBody === "string" ? tidySafetyBody(patch.safetyReplyBody) : null;
      if (body !== current.safetyReplyBody) {
        next.safetyReplyBody = body;
        next.safetyReplyBodyVersion = current.safetyReplyBodyVersion + 1;
        next.safetyReplyVersion = null;
      }
    }
    if (patch.safetyReplyVersion !== undefined && patch.safetyReplyBody === undefined) {
      next.safetyReplyVersion = patch.safetyReplyVersion === null || Number.isInteger(patch.safetyReplyVersion) ? patch.safetyReplyVersion : current.safetyReplyVersion;
    }
    if (typeof patch.groundedAutoSend === "boolean") next.groundedAutoSend = patch.groundedAutoSend;
    if (typeof patch.conversationBooking === "boolean") next.conversationBooking = patch.conversationBooking;
    if (typeof patch.complaintAcknowledge === "boolean") next.complaintAcknowledge = patch.complaintAcknowledge;
    if (typeof patch.routineMail === "boolean") next.routineMail = patch.routineMail;
    if (patch.identity) {
      const tidy = tidyIdentity(patch.identity);
      if (tidy.ok) next.identity = { ...tidy.identity, approvedAt: tidy.identity.tradingName || tidy.identity.senderName || tidy.identity.replyPhone ? now : null };
    }
    const stamp = (value: number | null) => (value === null ? null : Timestamp.fromMillis(value));
    tx.set(ref, {
      businessId,
      enabled: next.enabled,
      enabledAt: stamp(next.enabledAt),
      paused: next.paused,
      pausedAt: stamp(next.pausedAt),
      summaryHour: next.summaryHour,
      kindsOff: next.kindsOff,
      groundedAutoSend: next.groundedAutoSend,
      conversationBooking: next.conversationBooking,
      complaintAcknowledge: next.complaintAcknowledge,
      routineMail: next.routineMail,
      ...(next.identity !== current.identity
        ? { identity: { ...next.identity, approvedAt: next.identity.approvedAt === null ? null : Timestamp.fromMillis(next.identity.approvedAt), approvedBy: actorUid } }
        : {}),
      ...(next.style !== current.style ? { style: next.style } : {}),
      ...(next.safetyReplyBodyVersion !== current.safetyReplyBodyVersion
        ? { safetyReplyBody: next.safetyReplyBody, safetyReplyBodyVersion: next.safetyReplyBodyVersion }
        : {}),
      ...(next.safetyReplyVersion !== current.safetyReplyVersion
        ? { safetyReplyVersion: next.safetyReplyVersion, safetyReplyApprovedAt: next.safetyReplyVersion === null ? null : Timestamp.fromMillis(now), safetyReplyApprovedBy: actorUid }
        : {}),
      updatedBy: actorUid,
      updatedAt: Timestamp.fromMillis(now),
    }, { merge: true });
    return next;
  });
}
