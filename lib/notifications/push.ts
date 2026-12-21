import "server-only";

import type { DocumentData } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";

import { EMAIL_TRIAGE_COLLECTION } from "@/lib/ai/email/collections";
import { adminApp, adminDb } from "@/lib/firebase/admin";
import { cardAnsweredMessage, EMAIL_PUSH_VERSION, mobilePushMessage, usesWaitingBadge } from "@/lib/notifications/push-message";

const OWNER_ROLES = new Set(["owner", "admin", "business_owner"]);

/** Resolves the Firebase Auth UID of the business owner. */
export async function resolveBusinessOwnerUid(
  businessId: string,
): Promise<string | null> {
  try {
    const snap = await adminDb.collection("businesses").doc(businessId).get();
    if (!snap.exists) return null;
    const ownerUid = snap.data()?.ownerUid;
    return typeof ownerUid === "string" && ownerUid.trim()
      ? ownerUid.trim()
      : null;
  } catch {
    return null;
  }
}

/** UIDs of business owners/admins who should receive platform alerts (not staff). */
export async function resolveBusinessAdminUids(
  businessId: string,
): Promise<string[]> {
  const uids = new Set<string>();
  try {
    const ownerUid = await resolveBusinessOwnerUid(businessId);
    if (ownerUid) uids.add(ownerUid);

    const members = await adminDb
      .collection("users")
      .where("businessId", "==", businessId)
      .get();
    for (const doc of members.docs) {
      const role = doc.data()?.role;
      if (typeof role === "string" && OWNER_ROLES.has(role)) {
        uids.add(doc.id);
      }
    }
  } catch (error) {
    console.error("[push] resolveBusinessAdminUids failed:", error);
  }
  return Array.from(uids);
}

type OwnerPushInput = {
  ownerUid: string;
  title: string;
  body: string;
  data: Record<string, string>;
};

type UserPushInput = {
  uid: string;
  title: string;
  body: string;
  data: Record<string, string>;
};

/** The app version on the user's phone that the push is built for (lib/notifications/push-message.ts). */
const pushVersionOf = (user: DocumentData) => {
  const value = Number((user.deviceInfo as { pushVersion?: unknown } | undefined)?.pushVersion);
  return Number.isInteger(value) && value > 0 ? value : 1;
};

/** Emails waiting for the owner's decision, as on Emails → Sophie: the app's badge. Null if it can't be read. */
async function waitingCardCount(businessId: unknown): Promise<number | null> {
  if (typeof businessId !== "string" || !businessId) return null;
  try {
    const snap = await adminDb.collection(EMAIL_TRIAGE_COLLECTION)
      .where("businessId", "==", businessId)
      .where("status", "==", "new")
      .orderBy("createdAt", "desc")
      .limit(99)
      .select("precheck")
      .get();
    // Blocked senders are filed, not asked about (cards.ts waitingRows).
    return snap.docs.filter((doc) => doc.get("precheck") !== "blocked").length;
  } catch {
    return null;
  }
}

/** What happened to one push: sent to Firebase, no phone registered for the user, or an error. */
export type PushOutcome = "sent" | "no_device" | "failed";

async function sendUserMobilePush(input: UserPushInput): Promise<PushOutcome> {
  try {
    const userSnap = await adminDb.collection("users").doc(input.uid).get();
    const user = userSnap.data() ?? {};
    const fcmToken = user.fcmToken;
    if (typeof fcmToken !== "string" || !fcmToken.trim()) {
      console.warn("[push] No FCM token for user", input.uid);
      return "no_device";
    }

    await getMessaging(adminApp).send(mobilePushMessage({
      token: fcmToken.trim(),
      title: input.title,
      body: input.body,
      data: input.data,
      pushVersion: pushVersionOf(user),
      waiting: usesWaitingBadge(input.data.type) ? await waitingCardCount(user.businessId) : null,
    }));
    return "sent";
  } catch (error) {
    console.error("[push] Mobile push failed for", input.uid, error);
    return "failed";
  }
}

/**
 * Silent push after the owner answers a card: their phone removes that card's notification and updates its
 * badge (docs/mobile-sophie-email-decisions.md §8.4). Only to apps that handle it; older ones would show it.
 */
export async function sendCardAnsweredPush(uid: string, triageId: string): Promise<void> {
  try {
    const user = (await adminDb.collection("users").doc(uid).get()).data() ?? {};
    const fcmToken = user.fcmToken;
    if (typeof fcmToken !== "string" || !fcmToken.trim() || pushVersionOf(user) < EMAIL_PUSH_VERSION) return;
    await getMessaging(adminApp).send(cardAnsweredMessage(fcmToken.trim(), triageId, await waitingCardCount(user.businessId)));
  } catch (error) {
    console.error("[push] Card answered push failed for", uid, (error as Error)?.name);
  }
}

/**
 * Best-effort FCM push to the owner's mobile device.
 *
 * Includes a notification payload so Android/iOS show a system tray alert when
 * the app is backgrounded or closed. Data fields are included for tap navigation.
 * Foreground UI is handled separately by the mobile app's SSE/Firestore listeners.
 */
export async function sendOwnerMobilePush(
  input: OwnerPushInput,
): Promise<void> {
  await sendUserMobilePush({
    uid: input.ownerUid,
    title: input.title,
    body: input.body,
    data: input.data,
  });
}

/** Push an owner/admin alert to every business admin — never to staff. */
/** Counts of one push to a business's admins. Callers that only need it sent can ignore it. */
export type PushReceipt = { admins: number; sent: number; noDevice: number; failed: number };

export async function sendBusinessAdminMobilePush(
  businessId: string,
  input: Omit<OwnerPushInput, "ownerUid">,
): Promise<PushReceipt> {
  const uids = await resolveBusinessAdminUids(businessId);
  const outcomes = await Promise.all(
    uids.map((uid) =>
      sendUserMobilePush({
        uid,
        title: input.title,
        body: input.body,
        data: input.data,
      }),
    ),
  );
  const count = (outcome: PushOutcome) => outcomes.filter((value) => value === outcome).length;
  return { admins: uids.length, sent: count("sent"), noDevice: count("no_device"), failed: count("failed") };
}

/** Push to a single staff member (assignments, leave decisions, etc.). */
export async function sendStaffMobilePush(
  input: UserPushInput,
): Promise<void> {
  await sendUserMobilePush(input);
}
