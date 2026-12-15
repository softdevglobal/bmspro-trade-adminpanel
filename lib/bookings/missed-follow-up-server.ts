import "server-only";

import { FieldValue } from "firebase-admin/firestore";

import { mapBookingDoc } from "@/lib/bookings/map-booking-doc";
import {
  followUpDueProblem,
  followUpNoteProblem,
  followUpOutcomeProblem,
  followUpOwnerFromUser,
  sortFollowUpOwners,
  type MissedFollowUpActor,
  type MissedFollowUpOwner,
} from "@/lib/bookings/missed-follow-up";
import type { BookingDetail } from "@/lib/bookings/types";
import { adminDb } from "@/lib/firebase/admin";
import { enqueueCareplusActivitySafe } from "@/lib/integrations/careplus/enqueue";
import { platformTodayIso } from "@/lib/platform/timezone";

const JOBS = "jobs";

type Result =
  | { ok: true; booking: BookingDetail }
  | { ok: false; status: number; error: string };

async function businessRecord(businessId: string): Promise<{ ownerUid: string | null; timezone: string | null }> {
  const data = (await adminDb.collection("businesses").doc(businessId).get()).data() ?? {};
  return {
    ownerUid: typeof data.ownerUid === "string" && data.ownerUid.trim() ? data.ownerUid.trim() : null,
    timezone: typeof data.timezone === "string" && data.timezone.trim() ? data.timezone.trim() : null,
  };
}

/** Today's date where the business is, YYYY-MM-DD. */
export async function businessToday(businessId: string, now = new Date()): Promise<string> {
  const { timezone } = await businessRecord(businessId);
  return platformTodayIso(now, timezone);
}

/** The business owner and its active admins, owner first. */
export async function listFollowUpOwners(businessId: string): Promise<MissedFollowUpOwner[]> {
  const [{ ownerUid }, members] = await Promise.all([
    businessRecord(businessId),
    adminDb.collection("users").where("businessId", "==", businessId).get(),
  ]);
  const owners: MissedFollowUpOwner[] = [];
  let ownerSeen = false;
  for (const doc of members.docs) {
    const owner = followUpOwnerFromUser(businessId, ownerUid, doc.id, doc.data());
    if (!owner) continue;
    if (owner.role === "owner") ownerSeen = true;
    owners.push(owner);
  }
  // An owner whose profile isn't tagged with the business still owns it.
  if (ownerUid && !ownerSeen) {
    const data = (await adminDb.collection("users").doc(ownerUid).get()).data();
    const owner = followUpOwnerFromUser(businessId, ownerUid, ownerUid, data);
    if (owner) owners.push(owner);
  }
  return sortFollowUpOwners(owners);
}

/** The chosen follow-up owner, checked against the business. */
export async function resolveFollowUpOwner(
  businessId: string,
  uid: string,
): Promise<MissedFollowUpOwner | null> {
  const id = uid.trim();
  if (!id) return null;
  const [{ ownerUid }, user] = await Promise.all([
    businessRecord(businessId),
    adminDb.collection("users").doc(id).get(),
  ]);
  return followUpOwnerFromUser(businessId, ownerUid, id, user.data());
}

/** Who is acting, by name from their profile (never their email). */
export async function followUpActor(uid: string): Promise<MissedFollowUpActor> {
  const data = uid ? (await adminDb.collection("users").doc(uid).get()).data() : undefined;
  const name = typeof data?.fullName === "string" && data.fullName.trim() ? data.fullName.trim() : null;
  return { uid, name };
}

/** Checks an owner and due date for a new or changed follow-up. */
export async function checkFollowUpChoice(
  businessId: string,
  input: { ownerUid: string; due: string; note?: string },
): Promise<{ ok: true; owner: MissedFollowUpOwner; due: string } | { ok: false; status: number; error: string }> {
  if (!input.ownerUid.trim()) {
    return { ok: false, status: 400, error: "Choose who follows up: the owner or an admin." };
  }
  const dueProblem = followUpDueProblem(input.due, await businessToday(businessId));
  if (dueProblem) return { ok: false, status: 400, error: dueProblem };
  const noteProblem = input.note === undefined ? null : followUpNoteProblem(input.note);
  if (noteProblem) return { ok: false, status: 400, error: noteProblem };
  const owner = await resolveFollowUpOwner(businessId, input.ownerUid);
  if (!owner) {
    return {
      ok: false,
      status: 400,
      error: "Choose the business owner or an active admin to follow up.",
    };
  }
  return { ok: true, owner, due: input.due.trim() };
}

/** Firestore value for a new open plan. */
export function openPlanFields(owner: MissedFollowUpOwner, due: string, setBy: MissedFollowUpActor) {
  return {
    owner: { uid: owner.uid, name: owner.name, role: owner.role },
    due,
    setAt: FieldValue.serverTimestamp(),
    setBy: { uid: setBy.uid, name: setBy.name },
    doneAt: null,
    doneBy: null,
    outcome: null,
  };
}

async function sendToCareplus(booking: BookingDetail, reason: string): Promise<void> {
  await enqueueCareplusActivitySafe({ ...booking, amendmentReason: reason }, "activity.amended");
}

/**
 * Sets, changes or reopens the follow-up of a missed visit. Used for visits
 * missed before follow-ups had an owner, to hand it to someone else, or to
 * reopen one that was closed too early.
 */
export async function updateMissedFollowUp(
  businessId: string,
  bookingId: string,
  input: { ownerUid: string; due: string; note?: string; actorUid: string },
): Promise<Result> {
  const id = bookingId.trim();
  if (!id) return { ok: false, status: 400, error: "Job is required." };
  const choice = await checkFollowUpChoice(businessId, input);
  if (!choice.ok) return choice;
  const setBy = await followUpActor(input.actorUid);
  const ref = adminDb.collection(JOBS).doc(id);
  const outcome = await adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data()?.businessId !== businessId) {
      return { ok: false as const, status: 404, error: "Job not found." };
    }
    if (snap.data()?.status !== "missed") {
      return { ok: false as const, status: 400, error: "Only missed visits have a follow-up." };
    }
    tx.update(ref, {
      missedFollowUpPlan: openPlanFields(choice.owner, choice.due, setBy),
      ...(input.note === undefined ? {} : { missedFollowUp: input.note.trim() || null }),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { ok: true as const };
  });
  if (!outcome.ok) return outcome;
  const saved = await ref.get();
  const booking = mapBookingDoc(saved.id, saved.data() ?? {});
  await sendToCareplus(booking, "Missed-visit follow-up updated in BMS.");
  return { ok: true, booking };
}

/** Marks the follow-up of a missed visit done, with an optional outcome. */
export async function completeMissedFollowUp(
  businessId: string,
  bookingId: string,
  input: { outcome: string; actorUid: string },
): Promise<Result> {
  const id = bookingId.trim();
  if (!id) return { ok: false, status: 400, error: "Job is required." };
  const outcomeProblem = followUpOutcomeProblem(input.outcome);
  if (outcomeProblem) return { ok: false, status: 400, error: outcomeProblem };
  const doneBy = await followUpActor(input.actorUid);
  const ref = adminDb.collection(JOBS).doc(id);
  const outcome = await adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data()?.businessId !== businessId) {
      return { ok: false as const, status: 404, error: "Job not found." };
    }
    const current = mapBookingDoc(snap.id, snap.data() ?? {});
    if (current.status !== "missed") {
      return { ok: false as const, status: 400, error: "Only missed visits have a follow-up." };
    }
    if (!current.missedFollowUpPlan) {
      return { ok: false as const, status: 400, error: "Set who follows up and by when first." };
    }
    // Already done: nothing changes, so a double tap is harmless.
    if (current.missedFollowUpPlan.doneAt !== null) return { ok: true as const, changed: false };
    tx.update(ref, {
      "missedFollowUpPlan.doneAt": FieldValue.serverTimestamp(),
      "missedFollowUpPlan.doneBy": { uid: doneBy.uid, name: doneBy.name },
      "missedFollowUpPlan.outcome": input.outcome.trim() || null,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { ok: true as const, changed: true };
  });
  if (!outcome.ok) return outcome;
  const saved = await ref.get();
  const booking = mapBookingDoc(saved.id, saved.data() ?? {});
  if (outcome.changed) await sendToCareplus(booking, "Missed-visit follow-up completed in BMS.");
  return { ok: true, booking };
}
