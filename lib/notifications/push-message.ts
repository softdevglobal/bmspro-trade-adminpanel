import type { TokenMessage } from "firebase-admin/messaging";

/**
 * How a push to the mobile app is built (docs/mobile-sophie-email-decisions.md §8). Pure, so it can be
 * tested without Firebase; lib/notifications/push.ts looks up the token and sends it.
 */

/** Android channel every push used before the email channel existed. The app always creates it. */
export const DEFAULT_CHANNEL_ID = "appointments";
/** Android channel for Sophie's email pushes, so the owner can set them apart from bookings. */
export const EMAIL_CHANNEL_ID = "sophie_email";

/**
 * The app saves `users/{uid}.deviceInfo.pushVersion` with its token. From this version it creates the
 * email channel and handles the silent "card answered" push. Older apps keep the old channel, and get
 * no silent push: they would show it as a notification.
 */
export const EMAIL_PUSH_VERSION = 2;

/** The silent push that tells the owner's phone a card was answered, so it removes its notification. */
export const CARD_ANSWERED_TYPE = "email_card_done";

/** Sophie's email and complaint pushes: they use the email channel. */
const EMAIL_TYPES = new Set([
  "email_card", "email_waiting", "email_safety", "email_reschedule", "email_invoice", "email_summary", "email_digest",
  "complaint_overdue", "complaint_follow_up",
]);

/** Pushes about cards waiting for the owner: their iOS badge is the number of cards waiting. */
const BADGE_TYPES = new Set([
  "email_card", "email_waiting", "email_safety", "email_reschedule", "email_summary", "complaint_overdue", "complaint_follow_up",
]);

export const isEmailPushType = (type: string | undefined) => !!type && EMAIL_TYPES.has(type);
export const usesWaitingBadge = (type: string | undefined) => !!type && BADGE_TYPES.has(type);

const safeId = (value: string | undefined) => (value && /^[A-Za-z0-9_-]{1,50}$/.test(value) ? value : null);

/**
 * One notification per card, complaint or invoice: a repeat (a safety email's reminder, a second push for the
 * same card) replaces the one showing, and the app removes it by this name once it's answered. It is the
 * Android tag; iOS gets it as a number (notificationNumber). Null when the push has nothing to group by.
 */
export function pushTag(data: Record<string, string>): string | null {
  switch (data.type) {
    case "email_card":
    case "email_safety":
    case "email_reschedule": {
      const id = safeId(data.triageId);
      return id ? `email-${id}` : null;
    }
    case "complaint_overdue":
    case "complaint_follow_up": {
      const id = safeId(data.caseId);
      return id ? `complaint-${id}` : null;
    }
    case "email_invoice": {
      const id = safeId(data.invoiceId);
      return id ? `invoice-${id}` : null;
    }
    case "email_waiting":
      return "email-waiting";
    case "email_digest":
      return "email-digest";
    case "email_summary":
      return "email-summary";
    default:
      return null;
  }
}

/**
 * The tag as a positive 31-bit number (FNV-1a), sent as the iOS collapse id. iOS names a delivered
 * notification by its collapse id, and the app can only remove one by a number, so the app works out the same
 * number from the tag (lib/services/sophie_email_notifications.dart, notificationNumber). Never 0.
 */
export function notificationNumber(tag: string): number {
  let hash = 0x811c9dc5;
  for (const byte of Buffer.from(tag, "utf8")) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash & 0x7fffffff) || 1;
}

export type MobilePush = {
  token: string;
  title: string;
  body: string;
  data: Record<string, string>;
  /** `deviceInfo.pushVersion` from the user's profile; 1 when the app never saved one. */
  pushVersion: number;
  /** Cards waiting for the owner, for the iOS badge; null to keep the old fixed 1. */
  waiting: number | null;
};

export function mobilePushMessage(input: MobilePush): TokenMessage {
  const tag = pushTag(input.data);
  const email = isEmailPushType(input.data.type);
  const channelId = email && input.pushVersion >= EMAIL_PUSH_VERSION ? EMAIL_CHANNEL_ID : DEFAULT_CHANNEL_ID;
  const badge = input.waiting !== null && usesWaitingBadge(input.data.type) ? input.waiting : 1;
  return {
    token: input.token,
    notification: { title: input.title, body: input.body },
    data: { ...input.data, title: input.title, body: input.body, message: input.body },
    android: {
      priority: "high",
      notification: { channelId, priority: "high", sound: "default", ...(tag ? { tag } : {}) },
    },
    apns: {
      headers: { "apns-priority": "10", "apns-push-type": "alert", ...(tag ? { "apns-collapse-id": String(notificationNumber(tag)) } : {}) },
      payload: { aps: { alert: { title: input.title, body: input.body }, sound: "default", badge } },
    },
  };
}

/**
 * The silent push sent when a card is answered (on the web, by voice or on another phone). The app removes
 * that card's notification and sets its badge to `waiting`. Data only: nothing is shown.
 */
export function cardAnsweredMessage(token: string, triageId: string, waiting: number | null): TokenMessage {
  return {
    token,
    data: { type: CARD_ANSWERED_TYPE, triageId, ...(waiting !== null ? { waiting: String(waiting) } : {}) },
    android: { priority: "high" },
    apns: {
      headers: { "apns-push-type": "background", "apns-priority": "5" },
      payload: { aps: { contentAvailable: true } },
    },
  };
}
