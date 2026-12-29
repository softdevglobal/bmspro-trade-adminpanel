import {updateVisitVersioned, visitVersion} from "@/lib/scheduling/visit-version";
import "server-only";

import { mapBookingDoc } from "@/lib/bookings/map-booking-doc";
import { mapInspectionDoc } from "@/lib/inspection/map-inspection-doc";
import {
  JOBS_COLLECTION,
  type BookingDetail,
} from "@/lib/bookings/types";
import {
  REQUESTS_COLLECTION,
  timeRangeFromStartTime,
  type InspectionAddress,
  type InspectionAssignment,
  type InspectionCustomer,
  type InspectionRequestDetail,
  type InspectionRequestType,
  type InspectionSlot,
} from "@/lib/inspection/types";
import { logAuditEvent } from "@/lib/audit/server";
import type { AuditActor, AuditSource } from "@/lib/audit/types";
import {
  computeDaySlotOccupancy,
  loadBusinessWorkingHours,
  rangeOverlapsFullSlots,
} from "@/lib/calendar/slot-occupancy";
import { validateCalendarVisitWindow } from "@/lib/calendar/visit-window";
import { isBusinessClosedOnDate } from "@/lib/calendar/business-closures/server";
import { BUSINESS_CLOSURES_COLLECTION } from "@/lib/calendar/business-closures/types";
import { validateStaffAssignmentForSchedule } from "@/lib/bookings/resolve-job-assignment";
import {
  allocateBookingCode,
  allocateInspectionRequestCode,
  allocateQuotationCode,
} from "@/lib/reference-codes.server";
import { getRequestDocumentRef } from "@/lib/inspection/request-document";
import { COLLECTIONS } from "@/lib/onboarding/services/collections";
import { enqueueCareplusActivitySafe, enqueueCareplusJobCompletedSafe } from "@/lib/integrations/careplus/enqueue";
import { missedReasonProblem } from "@/lib/bookings/missed-follow-up";
import {
  checkFollowUpChoice,
  followUpActor,
  openPlanFields,
} from "@/lib/bookings/missed-follow-up-server";
import {
  QUOTATION_COLLECTION,
  serializeLineItemsForFirestore,
} from "@/lib/quotations/server";
import type { QuotationLineItem } from "@/lib/quotations/types";
import { ensureCustomerAccount } from "@/lib/customer/server";
import { adminDb } from "@/lib/firebase/admin";
import { getIndexedQuery } from "@/lib/firebase/indexed-query";
import {
  notifyCustomerOfBookingOnTheWay,
  notifyCustomerOfJobCompleted,
  notifyCustomerOfJobScheduled,
  notifyCustomerOfJobRescheduled,
} from "@/lib/notifications/server";
import {
  resolveBusinessOwnerUid,
  sendStaffMobilePush,
} from "@/lib/notifications/push";
import { FieldPath, FieldValue, Timestamp, type Transaction } from "firebase-admin/firestore";
import { sortBookingsNewestFirst } from "@/lib/bookings/map-booking-doc";
import type { BookingStatus } from "@/lib/bookings/types";
import {
  expandRecurrenceDates,
  formatRecurrenceSentence,
  recurrenceFirestorePayload,
  recurrenceWindowForDate,
  type JobRecurrenceRule,
} from "@/lib/bookings/recurrence";
import { isIsoDateBeforeToday, PLATFORM_TIME_ZONE } from "@/lib/platform/timezone";
import { recheckVisitNdisScopeSafe } from "@/lib/ndis/visit-scope-server";

export const BOOKING_LIST_LIMIT = 80;

/** Best-effort FCM push to a staff member freshly assigned to a job. */
export async function notifyStaffOfJobAssignment(booking: BookingDetail): Promise<void> {
  const assigned = booking.assignedTo;
  if (assigned?.type !== "staff" || !assigned.uid) return;

  const headline =
    booking.serviceName ??
    booking.customRequest?.title ??
    booking.bookingCode ??
    "a job";
  const slot = booking.scheduledSlot;
  const when = slot
    ? `${slot.date}${booking.scheduledStartTime ? ` · ${booking.scheduledStartTime}` : ""}`
    : null;

  const base = when
    ? `You are scheduled for ${headline} on ${when}.`
    : `You have been assigned to ${headline}.`;
  const repeats = booking.recurrence
    ? ` Repeats: ${formatRecurrenceSentence(booking.recurrence, PLATFORM_TIME_ZONE)}.`
    : "";
  const position =
    booking.seriesId && booking.seriesIndex
      ? booking.seriesCount
        ? ` Visit ${booking.seriesIndex} of ${booking.seriesCount}.`
        : ` Visit ${booking.seriesIndex}.`
      : "";

  await sendStaffMobilePush({
    uid: assigned.uid,
    title: booking.recurrence ? "Repeating job assigned to you" : "Job assigned to you",
    body: `${base}${position}${repeats}`,
    data: {
      type: "booking_assigned",
      bookingId: booking.id,
      audience: "staff",
    },
  });
}

export type CreateBookingInput = {
  inspectionRequestId: string;
  businessId: string;
  slot: InspectionSlot;
  startTime: string;
  endTime: string;
  estimatedDurationMinutes: number;
  note?: string;
  instructionDescription?: string;
  instructionTasks?: string[];
  assignedTo?: InspectionAssignment | null;
};

export async function getBusinessBooking(
  businessId: string,
  bookingId: string,
): Promise<BookingDetail | null> {
  const snap = await adminDb.collection(JOBS_COLLECTION).doc(bookingId).get();
  if (!snap.exists) return null;
  const booking = mapBookingDoc(snap.id, snap.data() ?? {});
  if (booking.businessId !== businessId) return null;
  return booking;
}

export async function listBusinessBookings(
  businessId: string,
): Promise<BookingDetail[]> {
  const jobs = adminDb
    .collection(JOBS_COLLECTION)
    .where("businessId", "==", businessId);
  // Order before limiting, or Firestore returns any 80 jobs rather than the newest.
  const snapshot = await getIndexedQuery(
    "business-jobs",
    jobs.orderBy("createdAt", "desc").limit(BOOKING_LIST_LIMIT),
    jobs.limit(BOOKING_LIST_LIMIT),
  );

  const bookings = snapshot.docs.map((doc) =>
    mapBookingDoc(doc.id, doc.data() ?? {}),
  );
  return sortBookingsNewestFirst(bookings);
}

export async function listBusinessBookingPage(
  businessId: string,
  cursor?: string | null,
  pageSize = 25,
): Promise<{ jobs: BookingDetail[]; nextCursor: string | null }> {
  const size = Math.max(1, Math.min(100, Math.floor(pageSize)));
  let query = adminDb.collection(JOBS_COLLECTION)
    .where("businessId", "==", businessId)
    .orderBy("createdAt", "desc")
    .orderBy(FieldPath.documentId(), "desc");
  if (cursor) {
    const snap = await adminDb.collection(JOBS_COLLECTION).doc(cursor).get();
    if (!snap.exists || snap.get("businessId") !== businessId) throw new Error("Invalid job cursor");
    query = query.startAfter(snap);
  }
  const page = await query.limit(size + 1).get();
  const docs = page.docs.slice(0, size);
  return {
    jobs: sortBookingsNewestFirst(docs.map((doc) => mapBookingDoc(doc.id, doc.data() ?? {}))),
    nextCursor: page.size > size ? docs.at(-1)?.id ?? null : null,
  };
}

export async function createBookingFromInspection(
  input: CreateBookingInput,
): Promise<
  | { ok: true; booking: BookingDetail; request: InspectionRequestDetail }
  | { ok: false; status: number; error: string }
> {
  const inspectionRef = adminDb
    .collection(REQUESTS_COLLECTION)
    .doc(input.inspectionRequestId);
  const inspectionSnap = await inspectionRef.get();
  if (!inspectionSnap.exists) {
    return { ok: false, status: 404, error: "Request not found." };
  }

  const current = mapInspectionDoc(
    inspectionSnap.id,
    inspectionSnap.data() ?? {},
  );

  if (current.businessId !== input.businessId) {
    return { ok: false, status: 403, error: "Request not found." };
  }

  if (
    current.status !== "completed" &&
    current.status !== "awaiting_decision"
  ) {
    return {
      ok: false,
      status: 400,
      error:
        "Only completed visits (or those awaiting decision) with a quotation can become a booking.",
    };
  }

  if (!current.quotation) {
    return {
      ok: false,
      status: 400,
      error: "Send a quotation before creating a booking.",
    };
  }

  if (current.quotation.customerDecision !== "accepted") {
    return {
      ok: false,
      status: 400,
      error:
        current.quotation.customerDecision === "rejected"
          ? "The customer rejected this quotation, so it cannot become a job."
          : "Wait for the customer to accept the quotation before creating a job.",
    };
  }

  if (current.bookingId) {
    return {
      ok: false,
      status: 400,
      error: "A booking already exists for this request.",
    };
  }

  if (await isBusinessClosedOnDate(input.businessId, input.slot.date)) {
    return {
      ok: false,
      status: 400,
      error:
        "This business is closed on the selected date. Reactivate the day on the calendar to schedule work.",
    };
  }

  const occupancy = await computeDaySlotOccupancy(
    input.businessId,
    input.slot.date,
  );
  if (
    rangeOverlapsFullSlots(
      occupancy.slots,
      input.startTime,
      input.endTime,
      "job",
    )
  ) {
    return {
      ok: false,
      status: 400,
      error:
        "One or more time slots in that range are full for jobs. Choose another time or update capacity in Settings.",
    };
  }

  const bookingCode = await allocateBookingCode();
  const bookingRef = adminDb.collection(JOBS_COLLECTION).doc();
  const now = FieldValue.serverTimestamp();
  const ownerUid = await resolveBusinessOwnerUid(current.businessId);

  const bookingPayload: Record<string, unknown> = {
    businessId: current.businessId,
    ownerUid: ownerUid ?? null,
    bookingCode,
    inspectionRequestId: current.id,
    inspectionRequestCode: current.requestCode,
    quotationId: current.quotation.id,
    status: "scheduled",
    requestType: current.requestType,
    serviceId: current.serviceId,
    serviceName: current.serviceName,
    serviceBusinessType: current.serviceBusinessType,
    customRequest: current.customRequest,
    customer: current.customer,
    customerId: current.customerId,
    address: current.address,
    scheduledSlot: input.slot,
    scheduledStartTime: input.startTime,
    scheduledEndTime: input.endTime,
    estimatedDurationMinutes: input.estimatedDurationMinutes,
    assignedTo: input.assignedTo ?? null,
    ownerNote: typeof input.note === "string" ? input.note : null,
    jobInstructionsDescription:
      typeof input.instructionDescription === "string"
        ? input.instructionDescription
        : null,
    jobInstructionsTasks: input.instructionTasks ?? [],
    quotation: current.quotation,
    createdAt: now,
    updatedAt: now,
  };

  const inspectionUpdates: Record<string, unknown> = {
    bookingId: bookingRef.id,
    bookingCode,
    bookingStatus: "scheduled",
    bookingStatusAt: now,
    bookingConfirmedAt: now,
    updatedAt: now,
  };

  if (current.status === "awaiting_decision") {
    inspectionUpdates.status = "completed";
  }

  if (typeof input.note === "string") {
    inspectionUpdates.ownerNote = input.note;
  }

  try {
    await adminDb.runTransaction(async (transaction) => {
      const lockRef = jobCapacityLockRef(input.businessId, input.slot.date);
      await transaction.get(lockRef);
      if ((await transaction.get(businessClosureRef(input.businessId, input.slot.date))).exists) {
        throw new Error(`BUSINESS_CLOSED:${input.slot.date}`);
      }
      const occupancy = await computeDaySlotOccupancy(input.businessId, input.slot.date);
      if (rangeOverlapsFullSlots(occupancy.slots, input.startTime, input.endTime, "job")) {
        throw new Error(`CAPACITY_CONFLICT:${input.slot.date}`);
      }
      if (input.assignedTo?.type === "staff") {
        const staffCheck = await validateStaffAssignmentForSchedule(
          input.businessId,
          input.assignedTo,
          input.slot.date,
          input.startTime,
          input.endTime,
          { excludeBookingId: bookingRef.id },
        );
        if (!staffCheck.ok) throw new Error(`STAFF_CONFLICT:${staffCheck.error}`);
      }
      transaction.set(lockRef, { updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      transaction.set(bookingRef, bookingPayload);
      transaction.update(inspectionRef, inspectionUpdates);
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("CAPACITY_CONFLICT:")) {
      return {
        ok: false,
        status: 409,
        error: `Job capacity is full on ${input.slot.date}. Choose another time.`,
      };
    }
    if (error instanceof Error && error.message.startsWith("BUSINESS_CLOSED:")) {
      return {
        ok: false,
        status: 409,
        error: `The business is closed on ${input.slot.date}. Choose another date.`,
      };
    }
    if (error instanceof Error && error.message.startsWith("STAFF_CONFLICT:")) {
      return { ok: false, status: 409, error: error.message.slice("STAFF_CONFLICT:".length) };
    }
    throw error;
  }

  const [bookingSnap, requestSnap] = await Promise.all([
    bookingRef.get(),
    inspectionRef.get(),
  ]);

  await mirrorBookingToQuotations(current.id, {
    bookingId: bookingRef.id,
    bookingCode,
    bookingStatus: "scheduled",
    bookingStatusAt: now,
  });

  const booking = mapBookingDoc(bookingRef.id, bookingSnap.data() ?? {});
  try {
    await notifyStaffOfJobAssignment(booking);
  } catch (error) {
    console.error("[booking] staff assignment push failed:", error);
  }
  if (booking.ndisScope?.serviceScope === 'ndis') {
    const { enqueueNdisVisitStatus } = await import('@/lib/ndis/careplus-visit-status');
    await enqueueNdisVisitStatus(booking, 'scheduled');
  } else await enqueueCareplusActivitySafe(booking, "activity.scheduled");

  return {
    ok: true,
    booking,
    request: mapInspectionDoc(requestSnap.id, requestSnap.data() ?? {}),
  };
}

/** Mirrors booking fields onto all quotations for an request. */
export async function mirrorBookingToQuotations(
  inspectionRequestId: string,
  fields: {
    bookingStatus: BookingStatus;
    bookingStatusAt?: ReturnType<typeof FieldValue.serverTimestamp>;
    bookingId?: string | null;
    bookingCode?: string | null;
  },
): Promise<void> {
  const snap = await adminDb
    .collection(QUOTATION_COLLECTION)
    .where("inspectionRequestId", "==", inspectionRequestId)
    .get();
  if (snap.empty) return;

  const statusAt =
    fields.bookingStatusAt ?? FieldValue.serverTimestamp();

  const update: Record<string, unknown> = {
    bookingStatus: fields.bookingStatus,
    bookingStatusAt: statusAt,
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (fields.bookingId) update.bookingId = fields.bookingId;
  if (fields.bookingCode) update.bookingCode = fields.bookingCode;

  const batch = adminDb.batch();
  for (const doc of snap.docs) {
    batch.update(doc.ref, update);
  }
  await batch.commit();
}

async function mirrorBookingStatusToInspection(
  inspectionRequestId: string,
  bookingStatus: BookingStatus,
  fields: {
    bookingId?: string | null;
    bookingCode?: string | null;
  } = {},
): Promise<void> {
  const ref = adminDb.collection(REQUESTS_COLLECTION).doc(inspectionRequestId);
  const snap = await ref.get();
  if (!snap.exists) return;

  const update: Record<string, unknown> = {
    bookingStatus,
    bookingStatusAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (fields.bookingId) update.bookingId = fields.bookingId;
  if (fields.bookingCode) update.bookingCode = fields.bookingCode;
  await ref.update(update);
}

export async function assignBusinessBooking(
  businessId: string,
  bookingId: string,
  assignment: InspectionAssignment,
  expectedVersion?: string,
): Promise<
  | { ok: true; booking: BookingDetail }
  | { ok: false; status: number; error: string }
> {
  const ref = adminDb.collection(JOBS_COLLECTION).doc(bookingId);
  const snap = await ref.get();
  if (!snap.exists) {
    return { ok: false, status: 404, error: "Job not found." };
  }

  const current = mapBookingDoc(snap.id, snap.data() ?? {});
  if (current.businessId !== businessId) {
    return { ok: false, status: 403, error: "Job not found." };
  }

  if (current.status !== "scheduled" && !(expectedVersion && current.status === "awaiting")) {
    return {
      ok: false,
      status: 400,
      error: "Only scheduled bookings can be assigned.",
    };
  }

  if (!await updateVisitVersioned(ref, snap, {
    assignedTo: assignment,
    updatedAt: FieldValue.serverTimestamp(),
  }, expectedVersion)) return { ok: false, status: 409, error: "This job changed. Prepare it again before confirming." };
  // A visit scoped as NDIS work is checked again for its new worker.
  if (current.ndisScope?.serviceScope === "ndis") {
    await recheckVisitNdisScopeSafe(businessId, bookingId, "assignment");
  }

  const updated = await ref.get();
  const booking = mapBookingDoc(updated.id, updated.data() ?? {});
  if (booking.ndisScope?.serviceScope === 'ndis') {
    const { enqueueNdisVisitStatus } = await import('@/lib/ndis/careplus-visit-status');
    await enqueueNdisVisitStatus(booking, 'scheduled');
  } else await enqueueCareplusActivitySafe(
    { ...booking, amendmentReason: `Assigned to ${assignment.name || assignment.uid}.` },
    "activity.amended",
  );
  return {
    ok: true,
    booking,
  };
}

/**
 * Reschedules a scheduled/ongoing job to a new date + time window. Re-checks
 * business closures and per-hour job capacity so the move respects the same
 * rules as creating a job. The schedule reminder cron reads the updated
 * `scheduledStartTime`, so reminders automatically follow the new time.
 */
export async function validateBusinessBookingSchedule(
  businessId: string,
  bookingId: string,
  input: {
    slot: InspectionSlot;
    startTime: string;
    endTime: string;
    notifyCustomer?: boolean;
    skipCareplus?: boolean;
    expectedVersion?: string;
  },
): Promise<
  | { ok: true; booking: BookingDetail }
  | { ok: false; status: number; error: string }
> {
  const dateParts = input.slot.date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const dateValues = dateParts?.slice(1).map(Number);
  const parsedDate = dateValues
    ? new Date(Date.UTC(dateValues[0]!, dateValues[1]! - 1, dateValues[2]!))
    : null;
  if (
    !dateValues ||
    !parsedDate ||
    parsedDate.getUTCFullYear() !== dateValues[0] ||
    parsedDate.getUTCMonth() + 1 !== dateValues[1] ||
    parsedDate.getUTCDate() !== dateValues[2]
  ) {
    return { ok: false, status: 400, error: "Choose a real calendar date." };
  }

  const ref = adminDb.collection(JOBS_COLLECTION).doc(bookingId);
  const snap = await ref.get();
  if (!snap.exists) {
    return { ok: false, status: 404, error: "Job not found." };
  }

  const current = mapBookingDoc(snap.id, snap.data() ?? {});
  if (current.businessId !== businessId) {
    return { ok: false, status: 403, error: "Job not found." };
  }

  if (
    current.status !== "awaiting" &&
    current.status !== "scheduled" &&
    current.status !== "ongoing"
  ) {
    return {
      ok: false,
      status: 400,
      error: "Only active jobs can be rescheduled.",
    };
  }

  const businessSnap = await adminDb.collection("businesses").doc(businessId).get();
  const timeZone =
    typeof businessSnap.data()?.timezone === "string" && businessSnap.data()?.timezone.trim()
      ? String(businessSnap.data()?.timezone).trim()
      : PLATFORM_TIME_ZONE;
  if (isIsoDateBeforeToday(input.slot.date, timeZone)) {
    return { ok: false, status: 400, error: "Past dates cannot be used for a rescheduled job." };
  }

  const hoursError = validateCalendarVisitWindow(
    input.startTime,
    input.endTime,
    await loadBusinessWorkingHours(businessId),
  );
  if (hoursError) {
    return { ok: false, status: 400, error: hoursError };
  }

  if (current.assignedTo?.type === "staff") {
    const staffCheck = await validateStaffAssignmentForSchedule(
      businessId,
      current.assignedTo,
      input.slot.date,
      input.startTime,
      input.endTime,
      {
        excludeBookingId: bookingId,
        excludeSeriesId: current.seriesId,
      },
    );
    if (!staffCheck.ok) return staffCheck;
  }

  if (await isBusinessClosedOnDate(businessId, input.slot.date)) {
    return {
      ok: false,
      status: 400,
      error:
        "This business is closed on the selected date. Reactivate the day on the calendar to schedule work.",
    };
  }

  const occupancy = await computeDaySlotOccupancy(businessId, input.slot.date, {
    excludeBookingId: bookingId,
  });
  if (
    rangeOverlapsFullSlots(occupancy.slots, input.startTime, input.endTime, "job")
  ) {
    return {
      ok: false,
      status: 400,
      error:
        "One or more time slots in that range are full for jobs. Choose another time or update capacity in Settings.",
    };
  }

  return { ok: true, booking: current };
}

export async function notifyBusinessBookingRescheduled(booking: BookingDetail): Promise<void> {
  const summary = await loadBusinessSummary(booking.businessId);
  await notifyCustomerOfJobRescheduled(booking, summary);
}

export async function updateBusinessBookingSchedule(
  businessId: string,
  bookingId: string,
  input: {
    slot: InspectionSlot;
    startTime: string;
    endTime: string;
    notifyCustomer?: boolean;
    skipCareplus?: boolean;
    expectedVersion?: string;
  },
): Promise<
  | { ok: true; booking: BookingDetail }
  | { ok: false; status: number; error: string }
> {
  const validation = await validateBusinessBookingSchedule(businessId, bookingId, input);
  if (!validation.ok) return validation;
  const ref = adminDb.collection(JOBS_COLLECTION).doc(bookingId);

  try {
    await adminDb.runTransaction(async (transaction) => {
      const currentSnap = await transaction.get(ref);
      if (!currentSnap.exists) throw new Error("BOOKING_CHANGED");
      const currentBooking = mapBookingDoc(currentSnap.id, currentSnap.data() ?? {});
      if (
        currentBooking.businessId !== businessId ||
        !["awaiting", "scheduled", "ongoing"].includes(currentBooking.status)
      ) {
        throw new Error("BOOKING_CHANGED");
      }
      if (input.expectedVersion && visitVersion(currentSnap) !== input.expectedVersion) {
        throw new Error("VERSION_CHANGED");
      }
      const lockRef = jobCapacityLockRef(businessId, input.slot.date);
      await transaction.get(lockRef);
      if ((await transaction.get(businessClosureRef(businessId, input.slot.date))).exists) {
        throw new Error(`BUSINESS_CLOSED:${input.slot.date}`);
      }
      const occupancy = await computeDaySlotOccupancy(businessId, input.slot.date, {
        excludeBookingId: bookingId,
      });
      if (rangeOverlapsFullSlots(occupancy.slots, input.startTime, input.endTime, "job")) {
        throw new Error(`CAPACITY_CONFLICT:${input.slot.date}`);
      }
      if (currentBooking.assignedTo?.type === "staff") {
        const staffCheck = await validateStaffAssignmentForSchedule(
          businessId,
          currentBooking.assignedTo,
          input.slot.date,
          input.startTime,
          input.endTime,
          {
            excludeBookingId: bookingId,
            excludeSeriesId: currentBooking.seriesId,
          },
        );
        if (!staffCheck.ok) throw new Error(`STAFF_CONFLICT:${staffCheck.error}`);
      }
      transaction.set(lockRef, { updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      transaction.update(ref, {
        ...(input.expectedVersion && currentBooking.status === "awaiting" ? { status: "scheduled" } : {}),
        scheduledSlot: input.slot,
        scheduledStartTime: input.startTime,
        scheduledEndTime: input.endTime,
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("CAPACITY_CONFLICT:")) {
      return {
        ok: false,
        status: 409,
        error: `Job capacity is full on ${input.slot.date}. Choose another time.`,
      };
    }
    if (error instanceof Error && error.message.startsWith("BUSINESS_CLOSED:")) {
      return {
        ok: false,
        status: 409,
        error: `The business is closed on ${input.slot.date}. Choose another date.`,
      };
    }
    if (error instanceof Error && error.message.startsWith("STAFF_CONFLICT:")) {
      return { ok: false, status: 409, error: error.message.slice("STAFF_CONFLICT:".length) };
    }
    if (error instanceof Error && error.message === "VERSION_CHANGED") {
      return { ok: false, status: 409, error: "This job changed. Prepare it again before confirming." };
    }
    if (error instanceof Error && error.message === "BOOKING_CHANGED") {
      return { ok: false, status: 409, error: "This job changed while it was being rescheduled. Reload and try again." };
    }
    throw error;
  }

  // A visit scoped as NDIS work is checked again at its new time.
  await recheckVisitNdisScopeSafe(businessId, bookingId, "reschedule");

  const updated = await ref.get();
  const booking = mapBookingDoc(updated.id, updated.data() ?? {});

  if (input.notifyCustomer !== false) {
    await notifyBusinessBookingRescheduled(booking);
  }
  if (!input.skipCareplus) {
    if (booking.ndisScope?.serviceScope === 'ndis') {
      const { enqueueNdisVisitStatus } = await import('@/lib/ndis/careplus-visit-status');
      await enqueueNdisVisitStatus(booking, 'scheduled');
    } else await enqueueCareplusActivitySafe(
      { ...booking, amendmentReason: `Rescheduled to ${input.slot.date} ${input.startTime}–${input.endTime}.` },
      "activity.scheduled",
    );
  }

  return {
    ok: true,
    booking,
  };
}

/**
 * Side effects after Sophie moves a job inside her own transaction: the same customer
 * notice and CarePlus update as an owner reschedule, plus a staff push when reassigned.
 */
export async function finishAiJobReschedule(
  businessId: string,
  bookingId: string,
  reassigned: boolean,
): Promise<BookingDetail | null> {
  const booking = await getBusinessBooking(businessId, bookingId);
  if (!booking) return null;
  const summary = await loadBusinessSummary(businessId);
  await notifyCustomerOfJobRescheduled(booking, summary);
  await enqueueCareplusActivitySafe(
    {
      ...booking,
      amendmentReason: `Rescheduled by Sophie to ${booking.scheduledSlot?.date ?? ""} ${booking.scheduledStartTime ?? ""}–${booking.scheduledEndTime ?? ""}.`,
    },
    "activity.scheduled",
  );
  if (reassigned) await notifyStaffOfJobAssignment(booking);
  return booking;
}

async function loadBusinessSummary(businessId: string): Promise<{
  businessName: string | null;
  bookingSlug: string | null;
  logoUrl: string | null;
  timezone: string;
}> {
  try {
    const snap = await adminDb.collection("businesses").doc(businessId).get();
    const data = snap.exists ? snap.data() ?? {} : {};
    return {
      businessName:
        typeof data.businessName === "string" ? data.businessName : null,
      bookingSlug:
        typeof data.bookingSlug === "string" ? data.bookingSlug : null,
      logoUrl: typeof data.logoUrl === "string" ? data.logoUrl : null,
      timezone:
        typeof data.timezone === "string" && data.timezone.trim()
          ? data.timezone.trim()
          : PLATFORM_TIME_ZONE,
    };
  } catch {
    return {
      businessName: null,
      bookingSlug: null,
      logoUrl: null,
      timezone: PLATFORM_TIME_ZONE,
    };
  }
}

export async function startBusinessBookingVisit(
  bookingId: string,
  businessId: string,
  operatorUid: string,
): Promise<
  | { ok: true; booking: BookingDetail }
  | { ok: false; status: number; error: string }
> {
  const ref = adminDb.collection(JOBS_COLLECTION).doc(bookingId);
  const snap = await ref.get();
  if (!snap.exists) {
    return { ok: false, status: 404, error: "Job not found." };
  }

  const current = mapBookingDoc(snap.id, snap.data() ?? {});
  if (current.businessId !== businessId) {
    return { ok: false, status: 404, error: "Job not found." };
  }

  if (current.status !== "scheduled") {
    return {
      ok: false,
      status: 400,
      error: "Only scheduled bookings can be started.",
    };
  }

  const assignedUid = current.assignedTo?.uid;
  if (!assignedUid || assignedUid !== operatorUid) {
    return {
      ok: false,
      status: 403,
      error: "This job is not assigned to you.",
    };
  }

  if (current.visitStartedAt) {
    return { ok: true, booking: current };
  }

  await ref.update({
    visitStartedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  const updated = await ref.get();
  const booking = mapBookingDoc(updated.id, updated.data() ?? {});
  const summary = await loadBusinessSummary(businessId);
  await notifyCustomerOfBookingOnTheWay(booking, summary);

  return { ok: true, booking };
}

export async function startBusinessBookingJob(
  bookingId: string,
  businessId: string,
  operatorUid: string,
): Promise<
  | { ok: true; booking: BookingDetail }
  | { ok: false; status: number; error: string }
> {
  const ref = adminDb.collection(JOBS_COLLECTION).doc(bookingId);
  const snap = await ref.get();
  if (!snap.exists) {
    return { ok: false, status: 404, error: "Job not found." };
  }

  const current = mapBookingDoc(snap.id, snap.data() ?? {});
  if (current.businessId !== businessId) {
    return { ok: false, status: 404, error: "Job not found." };
  }

  if (current.status === "ongoing") {
    return { ok: true, booking: current };
  }

  if (current.status !== "scheduled") {
    return {
      ok: false,
      status: 400,
      error: "Only scheduled bookings can be started.",
    };
  }

  const assignedUid = current.assignedTo?.uid;
  if (!assignedUid || assignedUid !== operatorUid) {
    return {
      ok: false,
      status: 403,
      error: "This job is not assigned to you.",
    };
  }

  if (!current.visitStartedAt) {
    return {
      ok: false,
      status: 400,
      error: "Start the visit before starting the booking.",
    };
  }

  await ref.update({
    visitEndedAt:
      current.visitEndedAt ?? FieldValue.serverTimestamp(),
    bookingStartedAt:
      current.bookingStartedAt ?? FieldValue.serverTimestamp(),
    status: "ongoing",
    updatedAt: FieldValue.serverTimestamp(),
  });

  if (current.inspectionRequestId) {
    await Promise.all([
      mirrorBookingToQuotations(current.inspectionRequestId, {
        bookingStatus: "ongoing",
        bookingId: current.id,
        bookingCode: current.bookingCode,
      }),
      mirrorBookingStatusToInspection(current.inspectionRequestId, "ongoing", {
        bookingId: current.id,
        bookingCode: current.bookingCode,
      }),
    ]);
  }

  const updated = await ref.get();
  return {
    ok: true,
    booking: mapBookingDoc(updated.id, updated.data() ?? {}),
  };
}

async function resolveBookingProgressBackfill(
  current: BookingDetail,
  inspectionRequestId?: string | null,
): Promise<Record<string, unknown>> {
  const updates: Record<string, unknown> = {};
  let visitStartedAt = current.visitStartedAt;
  let visitEndedAt = current.visitEndedAt;
  const bookingStartedAt = current.bookingStartedAt;

  const requestId = inspectionRequestId ?? current.inspectionRequestId;
  if ((!visitStartedAt || !visitEndedAt) && requestId) {
    const inspectionSnap = await adminDb
      .collection(REQUESTS_COLLECTION)
      .doc(requestId)
      .get();
    if (inspectionSnap.exists) {
      const inspection = mapInspectionDoc(
        inspectionSnap.id,
        inspectionSnap.data() ?? {},
      );
      visitStartedAt = visitStartedAt ?? inspection.visitStartedAt;
      visitEndedAt = visitEndedAt ?? inspection.visitEndedAt;
    }
  }

  if (!visitStartedAt) {
    updates.visitStartedAt = FieldValue.serverTimestamp();
  } else if (!current.visitStartedAt) {
    updates.visitStartedAt = Timestamp.fromMillis(visitStartedAt);
  }

  if (!visitEndedAt) {
    updates.visitEndedAt = FieldValue.serverTimestamp();
  } else if (!current.visitEndedAt) {
    updates.visitEndedAt = Timestamp.fromMillis(visitEndedAt);
  }

  if (!bookingStartedAt) {
    updates.bookingStartedAt = FieldValue.serverTimestamp();
  } else if (!current.bookingStartedAt) {
    updates.bookingStartedAt = Timestamp.fromMillis(bookingStartedAt);
  }

  return updates;
}

export type InvoicedBookingAudit = {
  actor: AuditActor;
  source: AuditSource;
  invoiceCode?: string | null;
  quotationCode?: string | null;
};

/**
 * Marks the booking for an request as completed when an invoice is
 * issued. If no booking exists yet, a completed booking is created so the job
 * still shows in the bookings table. Mirrors the status to the quotation and
 * request.
 */
export async function completeBookingForInvoicedQuotation(input: {
  businessId: string;
  inspectionRequestId: string;
  quotation: {
    id: string;
    quotationCode: string | null;
    serviceTitle: string;
    customer: InspectionCustomer;
    address: InspectionAddress;
    finalPriceAud: number;
    subtotalAud: number;
    balanceDueAud: number;
    status: string | null;
  };
  audit?: InvoicedBookingAudit;
}): Promise<{
  bookingId: string;
  bookingCode: string | null;
  bookingStatus: BookingStatus;
} | null> {
  const { businessId, inspectionRequestId, quotation } = input;
  const now = FieldValue.serverTimestamp();

  // 1) Existing booking linked to this request → mark completed.
  if (inspectionRequestId) {
    const existing = await adminDb
      .collection(JOBS_COLLECTION)
      .where("businessId", "==", businessId)
      .where("inspectionRequestId", "==", inspectionRequestId)
      .limit(1)
      .get();

    if (!existing.empty) {
      const doc = existing.docs[0]!;
      const current = mapBookingDoc(doc.id, doc.data() ?? {});
      const completedNow = current.status !== "completed";
      if (completedNow) {
        const progressUpdates = await resolveBookingProgressBackfill(
          current,
          inspectionRequestId,
        );
        await doc.ref.update({
          status: "completed",
          updatedAt: now,
          ...progressUpdates,
        });
      }
      await Promise.all([
        mirrorBookingToQuotations(inspectionRequestId, {
          bookingStatus: "completed",
          bookingId: current.id,
          bookingCode: current.bookingCode,
        }),
        mirrorBookingStatusToInspection(inspectionRequestId, "completed", {
          bookingId: current.id,
          bookingCode: current.bookingCode,
        }),
      ]);
      if (completedNow && input.audit) {
        const bookingLabel = current.bookingCode ?? current.id;
        const invoiceLabel = input.audit.invoiceCode?.trim();
        await logAuditEvent({
          businessId,
          category: "invoice",
          action: "invoice.booking_completed",
          actor: input.audit.actor,
          source: input.audit.source,
          summary: invoiceLabel
            ? `Booking ${bookingLabel} completed when invoice ${invoiceLabel} was issued`
            : `Booking ${bookingLabel} completed when an invoice was issued`,
          targetId: current.id,
          targetLabel: invoiceLabel || current.bookingCode || null,
          metadata: {
            origin: "invoice",
            invoiceCode: input.audit.invoiceCode ?? null,
            bookingCode: current.bookingCode ?? null,
            bookingId: current.id,
            quotationCode: input.audit.quotationCode ?? null,
            inspectionRequestId,
          },
        });
      }
      if (completedNow) {
        if (current.ndisScope?.serviceScope === 'ndis') {
          const { enqueueNdisVisitStatus } = await import('@/lib/ndis/careplus-visit-status');
          await enqueueNdisVisitStatus(current, 'completed');
        } else await enqueueCareplusActivitySafe({ ...current, status: "completed" }, "activity.completed");
        await enqueueCareplusJobCompletedSafe(current);
      }
      return {
        bookingId: current.id,
        bookingCode: current.bookingCode,
        bookingStatus: "completed",
      };
    }
  }

  // 2) No booking yet → create a completed one from the quotation data.
  let requestType: InspectionRequestDetail["requestType"] = "custom_quote";
  let serviceId: string | null = null;
  let serviceName: string | null = null;
  let serviceBusinessType: string | null = null;
  let customRequest: { title: string; description: string } | null = null;
  let customerId: string | null = null;
  let inspectionRequestCode: string | null = null;
  let inspectionVisitStartedAt: number | null = null;
  let inspectionVisitEndedAt: number | null = null;

  if (inspectionRequestId) {
    const inspectionSnap = await adminDb
      .collection(REQUESTS_COLLECTION)
      .doc(inspectionRequestId)
      .get();
    if (inspectionSnap.exists) {
      const inspection = mapInspectionDoc(
        inspectionSnap.id,
        inspectionSnap.data() ?? {},
      );
      requestType = inspection.requestType;
      serviceId = inspection.serviceId;
      serviceName = inspection.serviceName;
      serviceBusinessType = inspection.serviceBusinessType;
      customRequest = inspection.customRequest;
      customerId = inspection.customerId;
      inspectionRequestCode = inspection.requestCode;
      inspectionVisitStartedAt = inspection.visitStartedAt;
      inspectionVisitEndedAt = inspection.visitEndedAt;
    }
  }

  const bookingCode = await allocateBookingCode();
  const bookingRef = adminDb.collection(JOBS_COLLECTION).doc();
  const ownerUid = await resolveBusinessOwnerUid(businessId);

  const bookingPayload: Record<string, unknown> = {
    businessId,
    ownerUid: ownerUid ?? null,
    bookingCode,
    inspectionRequestId: inspectionRequestId || null,
    inspectionRequestCode,
    quotationId: quotation.id,
    status: "completed",
    requestType,
    serviceId,
    serviceName: serviceName ?? quotation.serviceTitle,
    serviceBusinessType,
    customRequest,
    customer: quotation.customer,
    customerId,
    address: quotation.address,
    scheduledSlot: null,
    scheduledStartTime: null,
    scheduledEndTime: null,
    estimatedDurationMinutes: null,
    assignedTo: null,
    ownerNote: null,
    quotation: {
      id: quotation.id,
      quotationCode: quotation.quotationCode,
      pdfUrl: null,
      finalPriceAud: quotation.finalPriceAud,
      subtotalAud: quotation.subtotalAud,
      balanceDueAud: quotation.balanceDueAud,
      status: quotation.status,
      createdAt: null,
    },
    completedFromInvoice: true,
    visitStartedAt:
      inspectionVisitStartedAt != null
        ? Timestamp.fromMillis(inspectionVisitStartedAt)
        : now,
    visitEndedAt:
      inspectionVisitEndedAt != null
        ? Timestamp.fromMillis(inspectionVisitEndedAt)
        : now,
    bookingStartedAt: now,
    createdAt: now,
    updatedAt: now,
  };

  await bookingRef.set(bookingPayload);

  if (inspectionRequestId) {
    await Promise.all([
      mirrorBookingToQuotations(inspectionRequestId, {
        bookingStatus: "completed",
        bookingId: bookingRef.id,
        bookingCode,
      }),
      mirrorBookingStatusToInspection(inspectionRequestId, "completed", {
        bookingId: bookingRef.id,
        bookingCode,
      }),
    ]);
  }

  if (input.audit) {
    const invoiceLabel = input.audit.invoiceCode?.trim();
    await logAuditEvent({
      businessId,
      category: "invoice",
      action: "invoice.booking_created",
      actor: input.audit.actor,
      source: input.audit.source,
      summary: invoiceLabel
        ? `Booking ${bookingCode} created when invoice ${invoiceLabel} was issued`
        : `Booking ${bookingCode} created when an invoice was issued`,
      targetId: bookingRef.id,
      targetLabel: invoiceLabel || bookingCode || null,
      metadata: {
        origin: "invoice",
        completedFromInvoice: true,
        invoiceCode: input.audit.invoiceCode ?? null,
        bookingCode,
        bookingId: bookingRef.id,
        quotationCode: input.audit.quotationCode ?? null,
        inspectionRequestId: inspectionRequestId || null,
        quotationId: quotation.id,
      },
    });
  }

  await enqueueCareplusJobCompletedSafe({
    id: bookingRef.id,
    businessId,
    bookingCode,
    serviceName: serviceName ?? quotation.serviceTitle,
    customRequest,
    customerId,
    assignedTo: null,
  });

  return {
    bookingId: bookingRef.id,
    bookingCode,
    bookingStatus: "completed",
  };
}

export async function completeBusinessBooking(
  bookingId: string,
  businessId: string,
  operatorUid: string,
  options?: {
    beforeImageUrls?: string[];
    afterImageUrls?: string[];
  },
): Promise<
  | { ok: true; booking: BookingDetail }
  | { ok: false; status: number; error: string }
> {
  const ref = adminDb.collection(JOBS_COLLECTION).doc(bookingId);
  const snap = await ref.get();
  if (!snap.exists) {
    return { ok: false, status: 404, error: "Job not found." };
  }

  const current = mapBookingDoc(snap.id, snap.data() ?? {});
  if (current.businessId !== businessId) {
    return { ok: false, status: 404, error: "Job not found." };
  }

  if (current.status === "completed") {
    return { ok: true, booking: current };
  }
  if (current.status === "missed" || current.status === "cancelled") {
    return {
      ok: false,
      status: 400,
      error: "This job can no longer be completed.",
    };
  }

  const canComplete =
    current.status === "ongoing" ||
    (current.status === "scheduled" && current.bookingStartedAt);
  if (!canComplete) {
    return {
      ok: false,
      status: 400,
      error: "Only ongoing bookings can be completed.",
    };
  }

  const assignedUid = current.assignedTo?.uid;
  if (!assignedUid || assignedUid !== operatorUid) {
    return {
      ok: false,
      status: 403,
      error: "This job is not assigned to you.",
    };
  }

  const progressUpdates = await resolveBookingProgressBackfill(current);

  await ref.update({
    status: "completed",
    ...progressUpdates,
    ...(options?.beforeImageUrls?.length
      ? { beforeImageUrls: options.beforeImageUrls.slice(0, 5) }
      : {}),
    ...(options?.afterImageUrls?.length
      ? { afterImageUrls: options.afterImageUrls.slice(0, 5) }
      : {}),
    updatedAt: FieldValue.serverTimestamp(),
  });

  if (current.inspectionRequestId) {
    await Promise.all([
      mirrorBookingToQuotations(current.inspectionRequestId, {
        bookingStatus: "completed",
        bookingId: current.id,
        bookingCode: current.bookingCode,
      }),
      mirrorBookingStatusToInspection(
        current.inspectionRequestId,
        "completed",
        {
          bookingId: current.id,
          bookingCode: current.bookingCode,
        },
      ),
    ]);
  }

  const updated = await ref.get();
  const booking = mapBookingDoc(updated.id, updated.data() ?? {});
  const summary = await loadBusinessSummary(businessId);
  await notifyCustomerOfJobCompleted(booking, summary);
  await enqueueCareplusJobCompletedSafe(booking);
  // A return visit for a complaint: its case moves to follow-up and the owner is told (Sophie email, step 9).
  if (updated.data()?.returnVisit === true) {
    await noteReturnVisitCompletedSafe(businessId, booking.id);
  }

  return {
    ok: true,
    booking,
  };
}

/** Best effort: the job is already completed, so a failure here is only logged. */
async function noteReturnVisitCompletedSafe(businessId: string, jobId: string): Promise<void> {
  try {
    const [{ noteReturnVisitCompleted }, push] = await Promise.all([
      import("@/lib/ai/email/complaints/follow-up"),
      import("@/lib/notifications/push"),
    ]);
    await noteReturnVisitCompleted(adminDb, { businessId, jobId }, async (id, message) => {
      const ownerUid = await push.resolveBusinessOwnerUid(id);
      if (ownerUid) await push.sendOwnerMobilePush({ ownerUid, ...message });
    });
  } catch (error) {
    console.error("[bookings] return visit follow-up failed", (error as Error)?.name);
  }
}

function normalizeCompletionPhotoUrls(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((url): url is string => typeof url === "string" && url.trim().length > 0)
    .map((url) => url.trim())
    .slice(0, 5);
}

export async function updateBookingCompletionPhotos(
  bookingId: string,
  businessId: string,
  operatorUid: string,
  input: {
    beforeImageUrls?: unknown;
    afterImageUrls?: unknown;
  },
): Promise<
  | { ok: true; booking: BookingDetail }
  | { ok: false; status: number; error: string }
> {
  const ref = adminDb.collection(JOBS_COLLECTION).doc(bookingId);
  const snap = await ref.get();
  if (!snap.exists) {
    return { ok: false, status: 404, error: "Job not found." };
  }

  const current = mapBookingDoc(snap.id, snap.data() ?? {});
  if (current.businessId !== businessId) {
    return { ok: false, status: 404, error: "Job not found." };
  }

  if (current.status !== "ongoing" && current.status !== "completed") {
    return {
      ok: false,
      status: 400,
      error: "Photos can only be added while the job is in progress or completed.",
    };
  }

  const assignedUid = current.assignedTo?.uid;
  if (!assignedUid || assignedUid !== operatorUid) {
    return {
      ok: false,
      status: 403,
      error: "This job is not assigned to you.",
    };
  }

  const update: Record<string, unknown> = {
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (input.beforeImageUrls !== undefined) {
    update.beforeImageUrls = normalizeCompletionPhotoUrls(input.beforeImageUrls);
  }
  if (input.afterImageUrls !== undefined) {
    update.afterImageUrls = normalizeCompletionPhotoUrls(input.afterImageUrls);
  }

  await ref.update(update);

  const updated = await ref.get();
  return {
    ok: true,
    booking: mapBookingDoc(updated.id, updated.data() ?? {}),
  };
}

export type CreateDirectJobInput = {
  requestType: InspectionRequestType;
  serviceId: string | null;
  customRequest: { title: string; description: string } | null;
  customer: InspectionCustomer;
  address: InspectionAddress;
  customerNotes: string | null;
  budgetAud: number | null;
  slot: InspectionSlot;
  startTime: string;
  endTime: string;
  estimatedDurationMinutes: number;
  additionalJobDays?: InspectionSlot[];
  jobPreferredSlots?: InspectionSlot[];
  note?: string | null;
  instructionDescription?: string | null;
  instructionTasks?: string[];
  assignedTo?: InspectionAssignment | null;
  requiredSkill?: string | null;
  series?: {
    seriesId?: string | null;
    seriesIndex: number;
    seriesCount: number;
    recurrence: JobRecurrenceRule;
    seriesException?: boolean;
  };
  skipCustomerNotify?: boolean;
  skipStaffNotify?: boolean;
  /** Voice intake: never create an account without consent; use this verified reference or none. */
  skipCustomerAccount?: boolean;
  customerId?: string | null;
  /** Runs first inside the write transaction; throw to abort when the plan is no longer valid. */
  verifyInTransaction?: (transaction: Transaction) => Promise<void>;
};

type DirectJobSeriesOccurrence = {
  date: string;
  startTime: string;
  endTime: string;
  index: number;
  count: number;
  seriesId: string;
  recurrence: JobRecurrenceRule;
};

function jobCapacityLockRef(businessId: string, date: string) {
  return adminDb
    .collection("job_capacity_locks")
    .doc(`${businessId}__${date}`);
}

function businessClosureRef(businessId: string, date: string) {
  return adminDb
    .collection(BUSINESS_CLOSURES_COLLECTION)
    .doc(`${businessId}__${date}`);
}

async function lookupBusinessServiceForJob(
  businessId: string,
  serviceId: string,
): Promise<{ name: string; businessType: string; requiredSkill: string | null } | null> {
  const snap = await adminDb.collection(COLLECTIONS.SERVICES).doc(serviceId).get();
  if (!snap.exists) return null;
  const data = snap.data();
  if (!data || data.businessId !== businessId) return null;
  const name = typeof data.name === "string" ? data.name.trim() : "";
  const businessType =
    typeof data.businessType === "string"
      ? data.businessType
      : typeof data.category === "string"
        ? data.category
        : "";
  const requiredSkill =
    typeof data.requiredSkill === "string" && data.requiredSkill.trim()
      ? data.requiredSkill.trim()
      : null;
  return name ? { name, businessType, requiredSkill } : null;
}

/**
 * Creates a scheduled job directly (no prior inspection/quote flow). A
 * completed request (`job_direct`), sent + accepted quotation, and scheduled
 * booking are created so downstream steps (invoice, completion) work normally.
 */
export async function createDirectJob(
  businessId: string,
  createdBy: string,
  input: CreateDirectJobInput,
  audit?: { actor: AuditActor; source: AuditSource },
  seriesOccurrences?: DirectJobSeriesOccurrence[],
): Promise<
  | { ok: true; booking: BookingDetail; request: InspectionRequestDetail }
  | { ok: false; status: number; error: string }
> {
  const occurrences = seriesOccurrences?.length
    ? seriesOccurrences
    : [{
        date: input.slot.date,
        startTime: input.startTime,
        endTime: input.endTime,
        index: input.series?.seriesIndex ?? 1,
        count: input.series?.seriesCount ?? 1,
        seriesId: input.series?.seriesId?.trim() || "",
        recurrence: input.series?.recurrence as JobRecurrenceRule,
      }];

  const workingHours = await loadBusinessWorkingHours(businessId);
  for (const occurrence of occurrences) {
    const hoursError = validateCalendarVisitWindow(
      occurrence.startTime,
      occurrence.endTime,
      workingHours,
    );
    if (hoursError) {
      return {
        ok: false,
        status: 400,
        error: `${hoursError} The visit on ${occurrence.date} is outside business hours. No visits in the series were created.`,
      };
    }
    if (await isBusinessClosedOnDate(businessId, occurrence.date)) {
      return {
        ok: false,
        status: 400,
        error: `The business is closed on ${occurrence.date}. No visits in the series were created.`,
      };
    }
  }

  let serviceName: string | null = null;
  let serviceBusinessType: string | null = null;
  let serviceId: string | null = input.serviceId;
  let customRequest = input.customRequest;
  let quotationTitle = "";

  if (input.requestType === "existing_service") {
    const sid = input.serviceId?.trim() ?? "";
    if (!sid) {
      return { ok: false, status: 400, error: "Select a service from the list." };
    }
    const service = await lookupBusinessServiceForJob(businessId, sid);
    if (!service) {
      return {
        ok: false,
        status: 400,
        error: "Selected service is no longer available.",
      };
    }
    serviceName = service.name;
    serviceBusinessType = service.businessType;
    quotationTitle = service.name;
    if (!input.requiredSkill) {
      input.requiredSkill = service.requiredSkill;
    }
  } else {
    const title = customRequest?.title?.trim() ?? "";
    const description = customRequest?.description?.trim() ?? "";
    if (title.length < 3) {
      return {
        ok: false,
        status: 400,
        error: "Add a scope of work (at least 3 characters).",
      };
    }
    customRequest = { title, description };
    serviceId = null;
    quotationTitle = title;
  }

  const priceAud =
    typeof input.budgetAud === "number" &&
    Number.isFinite(input.budgetAud) &&
    input.budgetAud >= 0
      ? input.budgetAud
      : 0;
  const lineItems: QuotationLineItem[] = [
    {
      name: quotationTitle,
      priceAud,
      quantity: 1,
      description:
        input.requestType === "custom_quote"
          ? (customRequest?.description ?? "Agreed work")
          : "Agreed work",
    },
  ];
  const subtotalAud = priceAud;
  const finalPriceAud = priceAud;
  const balanceDueAud = finalPriceAud;

  let customerId: string | null = input.skipCustomerAccount ? input.customerId ?? null : null;
  if (!input.skipCustomerAccount) try {
    const businessSnap = await adminDb.collection("businesses").doc(businessId).get();
    const businessData = businessSnap.data() ?? {};
    const account = await ensureCustomerAccount({
      email: input.customer.email,
      fullName: input.customer.fullName,
      phone: input.customer.phone,
      businessId,
      businessName:
        typeof businessData.businessName === "string"
          ? businessData.businessName
          : null,
      bookingSlug:
        typeof businessData.bookingSlug === "string"
          ? businessData.bookingSlug
          : null,
      logoUrl:
        typeof businessData.logoUrl === "string" ? businessData.logoUrl : null,
      context: "inspection",
    });
    customerId = account.uid;
  } catch (error) {
    console.error("[direct-job] customer account creation failed:", error);
  }

  const now = FieldValue.serverTimestamp();
  const inspectionRef = adminDb.collection(REQUESTS_COLLECTION).doc();
  const quotationRef = adminDb.collection(QUOTATION_COLLECTION).doc();
  const bookingRef = adminDb.collection(JOBS_COLLECTION).doc();
  const requestCode = await allocateInspectionRequestCode();
  const quotationCode = await allocateQuotationCode(businessId);
  const bookingCode = await allocateBookingCode();
  const ownerUid = await resolveBusinessOwnerUid(businessId);

  const quotationSummary = {
    id: quotationRef.id,
    quotationCode,
    finalPriceAud,
    subtotalAud,
    balanceDueAud,
    pdfUrl: null,
    status: "sent",
    customerDecision: "accepted",
    customerDecisionAt: now,
    createdAt: now,
  };

  const inspectionPayload: Record<string, unknown> = {
    id: inspectionRef.id,
    businessId,
    requestCode,
    status: "completed",
    requestType: input.requestType,
    serviceId,
    serviceName,
    serviceBusinessType,
    customRequest,
    customer: input.customer,
    customerId,
    createdSource: "job_direct",
    address: input.address,
    preferredSlots: [],
    ownerProposedSlots: [],
    ...(input.jobPreferredSlots ? { jobPreferredSlots: input.jobPreferredSlots } : {}),
    adminJobPreferredSlots: input.additionalJobDays ?? [],
    jobProposedSlots: input.additionalJobDays ?? [],
    scheduledSlot: input.slot,
    scheduledStartTime: input.startTime,
    scheduledEndTime: input.endTime,
    assignedTo: input.assignedTo ?? null,
    ownerNote: typeof input.note === "string" ? input.note : null,
    customerNotes: input.customerNotes,
    budgetAud: input.budgetAud,
    quotation: quotationSummary,
    bookingId: bookingRef.id,
    bookingCode,
    bookingStatus: "scheduled",
    bookingStatusAt: now,
    bookingConfirmedAt: now,
    visitStartedAt: now,
    visitEndedAt: now,
    createdAt: now,
    updatedAt: now,
  };

  const quotationPayload: Record<string, unknown> = {
    quotationCode,
    businessId,
    inspectionRequestId: inspectionRef.id,
    serviceTitle: quotationTitle,
    serviceDescription:
      input.requestType === "custom_quote"
        ? (customRequest?.description ?? null)
        : null,
    customer: input.customer,
    address: input.address,
    lineItems: serializeLineItemsForFirestore(lineItems),
    subtotalAud,
    finalPriceAud,
    balanceDueAud,
    imageUrls: [],
    notes: input.customerNotes,
    paymentInstructions: null,
    termsAndConditions: null,
    discountAud: 0,
    depositRequest: null,
    validUntil: null,
    status: "sent",
    customerDecision: "accepted",
    customerDecisionAt: now,
    bookingId: bookingRef.id,
    bookingCode,
    bookingStatus: "scheduled",
    bookingStatusAt: now,
    createdBy,
    createdAt: now,
    updatedAt: now,
  };

  const bookingPayload: Record<string, unknown> = {
    businessId,
    ownerUid: ownerUid ?? null,
    bookingCode,
    inspectionRequestId: inspectionRef.id,
    inspectionRequestCode: requestCode,
    quotationId: quotationRef.id,
    status: "scheduled",
    requestType: input.requestType,
    serviceId,
    serviceName,
    serviceBusinessType,
    customRequest,
    customer: input.customer,
    customerId,
    address: input.address,
    scheduledSlot: input.slot,
    scheduledStartTime: input.startTime,
    scheduledEndTime: input.endTime,
    additionalJobDays: input.additionalJobDays ?? [],
    estimatedDurationMinutes: input.estimatedDurationMinutes,
    assignedTo: input.assignedTo ?? null,
    ownerNote: typeof input.note === "string" ? input.note : null,
    jobInstructionsDescription:
      typeof input.instructionDescription === "string"
        ? input.instructionDescription
        : null,
    jobInstructionsTasks: input.instructionTasks ?? [],
    quotation: quotationSummary,
    requiredSkill: input.requiredSkill ?? null,
    seriesId: input.series ? input.series.seriesId?.trim() || bookingRef.id : null,
    seriesIndex: input.series?.seriesIndex ?? null,
    seriesCount: input.series?.seriesCount ?? null,
    recurrence: input.series
      ? recurrenceFirestorePayload(input.series.recurrence)
      : null,
    seriesException: input.series?.seriesException === true,
    createdAt: now,
    updatedAt: now,
  };

  const additionalRecords: Array<{
    inspectionRef: FirebaseFirestore.DocumentReference;
    quotationRef: FirebaseFirestore.DocumentReference;
    bookingRef: FirebaseFirestore.DocumentReference;
    inspectionPayload: Record<string, unknown>;
    quotationPayload: Record<string, unknown>;
    bookingPayload: Record<string, unknown>;
  }> = [];

  const seriesId = input.series
    ? input.series.seriesId?.trim() || bookingRef.id
    : null;
  for (const occurrence of occurrences.slice(1)) {
    const visitInspectionRef = adminDb.collection(REQUESTS_COLLECTION).doc();
    const visitQuotationRef = adminDb.collection(QUOTATION_COLLECTION).doc();
    const visitBookingRef = adminDb.collection(JOBS_COLLECTION).doc();
    const [visitRequestCode, visitQuotationCode, visitBookingCode] =
      await Promise.all([
        allocateInspectionRequestCode(),
        allocateQuotationCode(businessId),
        allocateBookingCode(),
      ]);
    const visitNow = FieldValue.serverTimestamp();
    const visitQuotationSummary = {
      ...quotationSummary,
      id: visitQuotationRef.id,
      quotationCode: visitQuotationCode,
      createdAt: visitNow,
    };
    const visitSlot = {
      date: occurrence.date,
      timeRange: timeRangeFromStartTime(occurrence.startTime),
      startTime: occurrence.startTime,
      endTime: occurrence.endTime,
    };
    additionalRecords.push({
      inspectionRef: visitInspectionRef,
      quotationRef: visitQuotationRef,
      bookingRef: visitBookingRef,
      inspectionPayload: {
        ...inspectionPayload,
        id: visitInspectionRef.id,
        requestCode: visitRequestCode,
        scheduledSlot: visitSlot,
        scheduledStartTime: occurrence.startTime,
        scheduledEndTime: occurrence.endTime,
        quotation: visitQuotationSummary,
        bookingId: visitBookingRef.id,
        bookingCode: visitBookingCode,
        createdAt: visitNow,
        updatedAt: visitNow,
      },
      quotationPayload: {
        ...quotationPayload,
        quotationCode: visitQuotationCode,
        inspectionRequestId: visitInspectionRef.id,
        bookingId: visitBookingRef.id,
        bookingCode: visitBookingCode,
        createdAt: visitNow,
        updatedAt: visitNow,
      },
      bookingPayload: {
        ...bookingPayload,
        bookingCode: visitBookingCode,
        inspectionRequestId: visitInspectionRef.id,
        inspectionRequestCode: visitRequestCode,
        quotationId: visitQuotationRef.id,
        scheduledSlot: visitSlot,
        scheduledStartTime: occurrence.startTime,
        scheduledEndTime: occurrence.endTime,
        quotation: visitQuotationSummary,
        seriesId,
        seriesIndex: occurrence.index,
        seriesCount: occurrence.count,
        recurrence: recurrenceFirestorePayload(occurrence.recurrence),
        createdAt: visitNow,
        updatedAt: visitNow,
      },
    });
  }

  const lockRefs = [...new Set(occurrences.map((occurrence) => occurrence.date))]
    .map((date) => jobCapacityLockRef(businessId, date));
  try {
    await adminDb.runTransaction(async (transaction) => {
      await input.verifyInTransaction?.(transaction);
      // Every job writer reads and updates this date lock. Firestore retries a
      // competing transaction, which then sees the newly committed job before
      // checking capacity again.
      for (const lockRef of lockRefs) await transaction.get(lockRef);
      const closureSnapshots = await Promise.all(
        occurrences.map((occurrence) =>
          transaction.get(businessClosureRef(businessId, occurrence.date)),
        ),
      );
      const closedIndex = closureSnapshots.findIndex((closure) => closure.exists);
      if (closedIndex >= 0) {
        throw new Error(`BUSINESS_CLOSED:${occurrences[closedIndex]?.date ?? ""}`);
      }
      const occupancies = await Promise.all(
        occurrences.map((occurrence) =>
          computeDaySlotOccupancy(businessId, occurrence.date),
        ),
      );
      for (const [index, occurrence] of occurrences.entries()) {
        const occupancy = occupancies[index];
        if (
          occupancy &&
          rangeOverlapsFullSlots(
            occupancy.slots,
            occurrence.startTime,
            occurrence.endTime,
            "job",
          )
        ) {
          throw new Error(`CAPACITY_CONFLICT:${occurrence.date}`);
        }
        if (input.assignedTo?.type === "staff") {
          const staffCheck = await validateStaffAssignmentForSchedule(
            businessId,
            input.assignedTo,
            occurrence.date,
            occurrence.startTime,
            occurrence.endTime,
            { excludeBookingId: bookingRef.id },
          );
          if (!staffCheck.ok) {
            throw new Error(`STAFF_CONFLICT:${occurrence.date}:${staffCheck.error}`);
          }
        }
      }
      for (const lockRef of lockRefs) {
        transaction.set(lockRef, { updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      }
      transaction.set(inspectionRef, inspectionPayload);
      transaction.set(quotationRef, quotationPayload);
      transaction.set(bookingRef, bookingPayload);
      for (const record of additionalRecords) {
        transaction.set(record.inspectionRef, record.inspectionPayload);
        transaction.set(record.quotationRef, record.quotationPayload);
        transaction.set(record.bookingRef, record.bookingPayload);
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("CAPACITY_CONFLICT:")) {
      const conflictDate = message.slice("CAPACITY_CONFLICT:".length);
      return {
        ok: false,
        status: 409,
        error: `Job capacity is full on ${conflictDate}. No visits in the series were created.`,
      };
    }
    if (message.startsWith("BUSINESS_CLOSED:")) {
      const conflictDate = message.slice("BUSINESS_CLOSED:".length);
      return {
        ok: false,
        status: 409,
        error: `The business is closed on ${conflictDate}. No visits in the series were created.`,
      };
    }
    if (message.startsWith("STAFF_CONFLICT:")) {
      const [, conflictDate, ...detail] = message.split(":");
      return {
        ok: false,
        status: 409,
        error: `${detail.join(":")} No visits in the series were created${conflictDate ? ` (conflict on ${conflictDate})` : ""}.`,
      };
    }
    throw error;
  }

  const [bookingSnap, requestSnap] = await Promise.all([
    bookingRef.get(),
    inspectionRef.get(),
  ]);

  const booking = mapBookingDoc(bookingRef.id, bookingSnap.data() ?? {});
  const request = mapInspectionDoc(requestSnap.id, requestSnap.data() ?? {});

  if (!input.skipCustomerNotify) {
    const summary = await loadBusinessSummary(businessId);
    try {
      await notifyCustomerOfJobScheduled(booking, summary);
    } catch (error) {
      console.error("[direct-job] customer notification failed:", error);
    }
  }
  if (!input.skipStaffNotify) {
    try {
      await notifyStaffOfJobAssignment(booking);
    } catch (error) {
      console.error("[direct-job] staff assignment push failed:", error);
    }
  }
  if (seriesOccurrences?.length && seriesOccurrences.length > 1) {
    const createdSeries = await listBookingsInSeries(
      businessId,
      input.series?.seriesId?.trim() || booking.id,
    );
    for (const visit of createdSeries) {
      if (visit.id === booking.id) continue;
      if (!input.skipCustomerNotify) {
        try {
          await notifyCustomerOfJobScheduled(visit, await loadBusinessSummary(businessId));
        } catch (error) {
          console.error("[direct-job] customer notification failed:", error);
        }
      }
      if (!input.skipStaffNotify) {
        try {
          await notifyStaffOfJobAssignment(visit);
        } catch (error) {
          console.error("[direct-job] staff assignment push failed:", error);
        }
      }
    }
  }
  if (booking.ndisScope?.serviceScope === 'ndis') {
    const { enqueueNdisVisitStatus } = await import('@/lib/ndis/careplus-visit-status');
    await enqueueNdisVisitStatus(booking, 'scheduled');
  } else await enqueueCareplusActivitySafe(booking, "activity.scheduled");

  if (audit) {
    await logAuditEvent({
      businessId,
      category: "booking",
      action: "booking.created",
      actor: audit.actor,
      source: audit.source,
      summary: `Job ${booking.bookingCode ?? booking.id} created directly (inspection and quotation marked complete)`,
      targetId: booking.id,
      targetLabel:
        booking.bookingCode ||
        booking.serviceName ||
        booking.customer.fullName ||
        null,
      metadata: {
        origin: "direct",
        inspectionId: request.id,
        bookingCode: booking.bookingCode ?? null,
        requestCode: request.requestCode ?? null,
      },
    });
  }

  return { ok: true, booking, request };
}

/**
 * A voice job Sophie could not confirm: a completed request plus an accepted
 * quotation awaiting a job, holding the caller's preferred job days. It appears
 * on the owner's request drawer under "Create job", like an accepted quote,
 * so the owner schedules it with the existing flow. No booking is created.
 */
export async function createPendingJobRequest(
  businessId: string,
  input: {
    serviceId: string;
    customer: InspectionCustomer;
    customerId: string | null;
    address: InspectionAddress;
    customerNotes: string | null;
    preferredSlots: InspectionSlot[];
    reason: string;
  },
): Promise<
  | { ok: true; request: InspectionRequestDetail }
  | { ok: false; error: string }
> {
  const service = await lookupBusinessServiceForJob(businessId, input.serviceId);
  if (!service) return { ok: false, error: "Selected service is no longer available." };
  const now = FieldValue.serverTimestamp();
  const inspectionRef = adminDb.collection(REQUESTS_COLLECTION).doc();
  const quotationRef = adminDb.collection(QUOTATION_COLLECTION).doc();
  const [requestCode, quotationCode] = await Promise.all([
    allocateInspectionRequestCode(),
    allocateQuotationCode(businessId),
  ]);
  const lineItems: QuotationLineItem[] = [
    { name: service.name, priceAud: 0, quantity: 1, description: "Agreed work" },
  ];
  const quotationSummary = {
    id: quotationRef.id,
    quotationCode,
    finalPriceAud: 0,
    subtotalAud: 0,
    balanceDueAud: 0,
    pdfUrl: null,
    status: "sent",
    customerDecision: "accepted",
    customerDecisionAt: now,
    createdAt: now,
  };
  await adminDb.runTransaction(async (transaction) => {
    transaction.set(inspectionRef, {
      id: inspectionRef.id,
      businessId,
      requestCode,
      status: "completed",
      requestType: "existing_service",
      serviceId: input.serviceId,
      serviceName: service.name,
      serviceBusinessType: service.businessType,
      customRequest: null,
      customer: input.customer,
      customerId: input.customerId,
      createdSource: "call_center",
      sophieJobRequest: true,
      sophieJobReviewReason: input.reason,
      address: input.address,
      preferredSlots: [],
      ownerProposedSlots: [],
      jobPreferredSlots: input.preferredSlots,
      adminJobPreferredSlots: [],
      jobProposedSlots: [],
      scheduledSlot: null,
      assignedTo: null,
      customerNotes: input.customerNotes,
      budgetAud: null,
      quotation: quotationSummary,
      bookingStatus: "awaiting",
      bookingStatusAt: now,
      createdAt: now,
      updatedAt: now,
    });
    transaction.set(quotationRef, {
      quotationCode,
      businessId,
      inspectionRequestId: inspectionRef.id,
      serviceTitle: service.name,
      serviceDescription: null,
      customer: input.customer,
      address: input.address,
      lineItems: serializeLineItemsForFirestore(lineItems),
      subtotalAud: 0,
      finalPriceAud: 0,
      balanceDueAud: 0,
      imageUrls: [],
      notes: input.customerNotes,
      paymentInstructions: null,
      termsAndConditions: null,
      discountAud: 0,
      depositRequest: null,
      validUntil: null,
      status: "sent",
      customerDecision: "accepted",
      customerDecisionAt: now,
      bookingStatus: "awaiting",
      bookingStatusAt: now,
      createdBy: "sophie",
      createdAt: now,
      updatedAt: now,
    });
  });
  const snap = await inspectionRef.get();
  return { ok: true, request: mapInspectionDoc(snap.id, snap.data() ?? {}) };
}

function seriesSortKey(booking: BookingDetail): string {
  return `${booking.scheduledSlot?.date ?? ""}T${booking.scheduledStartTime ?? ""}`;
}

export async function listBookingsInSeries(
  businessId: string,
  seriesId: string,
): Promise<BookingDetail[]> {
  const id = seriesId.trim();
  if (!id) return [];
  const snapshot = await adminDb
    .collection(JOBS_COLLECTION)
    .where("seriesId", "==", id)
    .get();
  return snapshot.docs
    .map((doc) => mapBookingDoc(doc.id, doc.data() ?? {}))
    .filter((booking) => booking.businessId === businessId)
    .sort((a, b) => seriesSortKey(a).localeCompare(seriesSortKey(b)));
}

async function rewriteSeriesIndexes(bookings: BookingDetail[]): Promise<void> {
  const active = bookings.filter((booking) => booking.status !== "cancelled");
  const count = active.length;
  await Promise.all(
    active.map((booking, index) =>
      adminDb
        .collection(JOBS_COLLECTION)
        .doc(booking.id)
        .update({
          seriesIndex: index + 1,
          seriesCount: count,
          updatedAt: FieldValue.serverTimestamp(),
        }),
    ),
  );
}

export function isSeriesScheduleLocked(booking: BookingDetail): boolean {
  return (
    booking.status === "completed" ||
    booking.status === "cancelled" ||
    booking.status === "missed" ||
    booking.status === "ongoing"
  );
}

export async function createDirectJobSeries(
  businessId: string,
  createdBy: string,
  input: Omit<CreateDirectJobInput, "slot" | "startTime" | "endTime" | "series">,
  rule: JobRecurrenceRule,
  audit?: { actor: AuditActor; source: AuditSource },
): Promise<
  | {
      ok: true;
      booking: BookingDetail;
      request: InspectionRequestDetail;
      createdCount: number;
      skippedDates: string[];
    }
  | { ok: false; status: number; error: string }
> {
  const dates = expandRecurrenceDates(rule);
  if (dates.length === 0) {
    return {
      ok: false,
      status: 400,
      error: "That recurrence does not produce any visits. Check the start date and end rule.",
    };
  }

  const firstDate = dates[0];
  if (!firstDate) {
    return {
      ok: false,
      status: 400,
      error: "That recurrence does not produce any visits. Check the start date and end rule.",
    };
  }

  const firstWindow = recurrenceWindowForDate(rule, firstDate);
  const seriesId = adminDb.collection(JOBS_COLLECTION).doc().id;
  const occurrences = dates.map((date, index) => {
    const window = recurrenceWindowForDate(rule, date);
    return {
      date,
      startTime: window.startTime,
      endTime: window.endTime,
      index: index + 1,
      count: dates.length,
      seriesId,
      recurrence: rule,
    };
  });

  const result = await createDirectJob(
    businessId,
    createdBy,
    {
      ...input,
      slot: {
        date: firstDate,
        timeRange: timeRangeFromStartTime(firstWindow.startTime),
        startTime: firstWindow.startTime,
        endTime: firstWindow.endTime,
      },
      startTime: firstWindow.startTime,
      endTime: firstWindow.endTime,
      additionalJobDays: [],
      series: {
        seriesId,
        seriesIndex: 1,
        seriesCount: dates.length,
        recurrence: rule,
      },
    },
    audit,
    occurrences,
  );

  if (!result.ok) return result;

  return {
    ok: true,
    booking: result.booking,
    request: result.request,
    createdCount: dates.length,
    skippedDates: [],
  };
}

export async function realignSeriesVisits(
  businessId: string,
  createdBy: string,
  seriesId: string,
  targets: BookingDetail[],
  rule: JobRecurrenceRule,
  template: Omit<
    CreateDirectJobInput,
    "slot" | "startTime" | "endTime" | "series" | "skipCustomerNotify" | "skipStaffNotify"
  >,
): Promise<{ ok: true; skippedDates: string[] } | { ok: false; status: number; error: string }> {
  const dates = expandRecurrenceDates(rule);
  if (dates.length === 0) {
    return {
      ok: false,
      status: 400,
      error: "That recurrence does not produce any visits. Check the start date and end rule.",
    };
  }

  const skippedDates: string[] = [];
  const sorted = [...targets].sort((a, b) =>
    seriesSortKey(a).localeCompare(seriesSortKey(b)),
  );
  const keep = Math.min(sorted.length, dates.length);

  for (let i = 0; i < keep; i++) {
    const booking = sorted[i];
    const date = dates[i];
    if (!date) continue;
    const window = recurrenceWindowForDate(rule, date);
    const result = await updateBusinessBookingSchedule(
      businessId,
      booking.id,
      {
        slot: {
          date,
          timeRange: timeRangeFromStartTime(window.startTime),
          startTime: window.startTime,
          endTime: window.endTime,
        },
        startTime: window.startTime,
        endTime: window.endTime,
        notifyCustomer: false,
      },
    );
    if (!result.ok) {
      skippedDates.push(date);
      continue;
    }
    await adminDb.collection(JOBS_COLLECTION).doc(booking.id).update({
      recurrence: recurrenceFirestorePayload(rule),
      seriesId,
      seriesException: false,
      additionalJobDays: [],
      updatedAt: FieldValue.serverTimestamp(),
    });
  }

  for (let i = keep; i < sorted.length; i++) {
    const cancelResult = await cancelBusinessBooking(businessId, sorted[i].id);
    if (!cancelResult.ok && cancelResult.status !== 400) {
      return cancelResult;
    }
  }

  for (let i = keep; i < dates.length; i++) {
    const date = dates[i];
    if (!date) continue;
    if (await isBusinessClosedOnDate(businessId, date)) {
      skippedDates.push(date);
      continue;
    }
    const window = recurrenceWindowForDate(rule, date);
    const created = await createDirectJob(businessId, createdBy, {
      ...template,
      slot: {
        date,
        timeRange: timeRangeFromStartTime(window.startTime),
        startTime: window.startTime,
        endTime: window.endTime,
      },
      startTime: window.startTime,
      endTime: window.endTime,
      additionalJobDays: [],
      series: {
        seriesId,
        seriesIndex: i + 1,
        seriesCount: dates.length,
        recurrence: rule,
      },
      skipCustomerNotify: true,
      skipStaffNotify: true,
    });
    if (!created.ok) skippedDates.push(date);
  }

  const refreshed = await listBookingsInSeries(businessId, seriesId);
  await rewriteSeriesIndexes(refreshed);
  return { ok: true, skippedDates };
}

async function clearBookingMirrors(
  businessId: string,
  inspectionRequestId: string,
  bookingId: string,
): Promise<void> {
  const requestRef = await getRequestDocumentRef(inspectionRequestId);
  if (requestRef) {
    const requestSnap = await requestRef.get();
    if (requestSnap.exists) {
      const requestData = requestSnap.data() ?? {};
      if (
        requestData.businessId === businessId &&
        requestData.bookingId === bookingId
      ) {
        await requestRef.update({
          bookingId: FieldValue.delete(),
          bookingCode: FieldValue.delete(),
          bookingStatus: FieldValue.delete(),
          bookingStatusAt: FieldValue.delete(),
          bookingConfirmedAt: FieldValue.delete(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
    }
  }

  const quotationSnap = await adminDb
    .collection(QUOTATION_COLLECTION)
    .where("inspectionRequestId", "==", inspectionRequestId)
    .get();
  if (quotationSnap.empty) return;

  const batch = adminDb.batch();
  for (const doc of quotationSnap.docs) {
    const quotationData = doc.data();
    if (
      quotationData.businessId === businessId &&
      quotationData.bookingId === bookingId
    ) {
      batch.update(doc.ref, {
        bookingId: FieldValue.delete(),
        bookingCode: FieldValue.delete(),
        bookingStatus: FieldValue.delete(),
        bookingStatusAt: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
  }
  await batch.commit();
}

/** Permanently removes a job or its series and clears the linked booking mirrors. */
export async function deleteBusinessBooking(
  businessId: string,
  bookingId: string,
  deleteSeries = false,
): Promise<
  | { ok: true; booking: BookingDetail; deletedIds: string[] }
  | { ok: false; status: number; error: string }
> {
  const id = bookingId.trim();
  if (!id) {
    return { ok: false, status: 400, error: "Job is required." };
  }

  const jobs = adminDb.collection(JOBS_COLLECTION);
  const result = await adminDb.runTransaction(async (transaction) => {
    const snap = await transaction.get(jobs.doc(id));
    const data = snap.data();
    if (data?.businessId !== businessId) {
      return { ok: false as const, status: 404, error: "Job not found." };
    }
    const booking = mapBookingDoc(snap.id, data);
    if (deleteSeries && !booking.seriesId && !booking.recurrence) {
      return { ok: false as const, status: 409, error: "This job is no longer part of a recurring series." };
    }
    const series = deleteSeries && booking.seriesId
      ? await transaction.get(jobs.where("businessId", "==", businessId).where("seriesId", "==", booking.seriesId))
      : null;
    const visits = series?.docs ?? [snap];
    for (const visit of visits) transaction.delete(visit.ref);
    return {
      ok: true as const,
      booking,
      deleted: visits.map((visit) => ({ id: visit.id, requestId: visit.get("inspectionRequestId") as unknown, visit: mapBookingDoc(visit.id, visit.data() ?? {}) })),
    };
  });
  if (!result.ok) return result;

  // Each deleted visit scoped as NDIS work tells CarePlus it was deleted.
  for (const { visit } of result.deleted) {
    if (visit.ndisScope?.serviceScope === 'ndis') {
      const { enqueueNdisVisitStatus } = await import('@/lib/ndis/careplus-visit-status');
      await enqueueNdisVisitStatus(visit, 'deleted');
    }
  }

  await Promise.all(result.deleted.map(async ({ id, requestId }) => {
    if (typeof requestId !== "string" || !requestId.trim()) return;
    try {
      await clearBookingMirrors(businessId, requestId.trim(), id);
    } catch (error) {
      console.error("[booking] request cleanup failed:", error);
    }
  }));

  return { ok: true, booking: result.booking, deletedIds: result.deleted.map((visit) => visit.id) };
}

/**
 * Cancels a job (booking) without deleting it. The record is kept for
 * reference and its `cancelled` status is mirrored onto the linked request
 * and quotations. Completed jobs cannot be cancelled.
 */
export async function cancelBusinessBooking(
  businessId: string,
  bookingId: string,
  expectedVersion?: string,
): Promise<
  | { ok: true; booking: BookingDetail }
  | { ok: false; status: number; error: string }
> {
  const id = bookingId.trim();
  if (!id) {
    return { ok: false, status: 400, error: "Job is required." };
  }

  const ref = adminDb.collection(JOBS_COLLECTION).doc(id);
  const snap = await ref.get();
  if (!snap.exists) {
    return { ok: false, status: 404, error: "Job not found." };
  }

  const current = mapBookingDoc(snap.id, snap.data() ?? {});
  if (current.businessId !== businessId) {
    return { ok: false, status: 404, error: "Job not found." };
  }

  if (current.status === "cancelled") {
    const { enqueueNdisVisitStatus } = await import('@/lib/ndis/careplus-visit-status');
    await enqueueNdisVisitStatus(current, 'cancelled');
    return { ok: true, booking: current };
  }
  if (current.status === "completed" || current.status === "missed") {
    return {
      ok: false,
      status: 400,
      error:
        current.status === "missed"
          ? "Missed jobs cannot be cancelled."
          : "Completed jobs cannot be cancelled.",
    };
  }

  if (!await updateVisitVersioned(ref, snap, {
    status: "cancelled",
    // Remember the pre-cancellation status so it can be restored on undo.
    cancelledFromStatus: current.status,
    cancelledAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  }, expectedVersion)) return { ok: false, status: 409, error: "This job changed. Prepare it again before confirming." };

  if (current.inspectionRequestId) {
    await Promise.all([
      mirrorBookingToQuotations(current.inspectionRequestId, {
        bookingStatus: "cancelled",
        bookingId: current.id,
        bookingCode: current.bookingCode,
      }),
      mirrorBookingStatusToInspection(current.inspectionRequestId, "cancelled", {
        bookingId: current.id,
        bookingCode: current.bookingCode,
      }),
    ]);
  }

  const updated = await ref.get();
  const booking = mapBookingDoc(updated.id, updated.data() ?? {});
  if (booking.ndisScope?.serviceScope !== 'ndis') await enqueueCareplusActivitySafe(booking, "activity.cancelled");
  const { enqueueNdisVisitStatus } = await import('@/lib/ndis/careplus-visit-status');
  await enqueueNdisVisitStatus(booking, 'cancelled');
  return {
    ok: true,
    booking,
  };
}

export async function markBusinessBookingMissed(
  businessId: string,
  bookingId: string,
  input: {
    reason: string;
    followUp?: string;
    followUpOwnerUid: string;
    followUpDue: string;
    actorUid: string;
  },
): Promise<
  | { ok: true; booking: BookingDetail }
  | { ok: false; status: number; error: string }
> {
  const id = bookingId.trim();
  const reason = input.reason.trim();
  if (!id) {
    return { ok: false, status: 400, error: "Job is required." };
  }
  const reasonProblem = missedReasonProblem(reason);
  if (reasonProblem) {
    return { ok: false, status: 400, error: reasonProblem };
  }

  const ref = adminDb.collection(JOBS_COLLECTION).doc(id);
  const snap = await ref.get();
  if (!snap.exists) {
    return { ok: false, status: 404, error: "Job not found." };
  }

  const current = mapBookingDoc(snap.id, snap.data() ?? {});
  if (current.businessId !== businessId) {
    return { ok: false, status: 404, error: "Job not found." };
  }
  if (current.status === "missed") {
    const { enqueueNdisVisitStatus } = await import('@/lib/ndis/careplus-visit-status');
    await enqueueNdisVisitStatus(current, 'missed');
    return { ok: true, booking: current };
  }
  if (
    current.status === "completed" ||
    current.status === "cancelled"
  ) {
    return {
      ok: false,
      status: 400,
      error: "Only active jobs can be marked missed.",
    };
  }

  // Every missed visit gets someone to follow it up, and a date to do it by.
  const followUp = input.followUp?.trim() || "";
  const choice = await checkFollowUpChoice(businessId, {
    ownerUid: input.followUpOwnerUid,
    due: input.followUpDue,
    note: followUp,
  });
  if (!choice.ok) {
    return { ok: false, status: choice.status, error: choice.error };
  }
  const setBy = await followUpActor(input.actorUid);

  await ref.update({
    status: "missed",
    missedReason: reason,
    missedFollowUp: followUp || null,
    missedFollowUpPlan: openPlanFields(choice.owner, choice.due, setBy),
    missedAt: FieldValue.serverTimestamp(),
    missedFromStatus: current.status,
    updatedAt: FieldValue.serverTimestamp(),
  });

  if (current.inspectionRequestId) {
    await Promise.all([
      mirrorBookingToQuotations(current.inspectionRequestId, {
        bookingStatus: "missed",
        bookingId: current.id,
        bookingCode: current.bookingCode,
      }),
      mirrorBookingStatusToInspection(current.inspectionRequestId, "missed", {
        bookingId: current.id,
        bookingCode: current.bookingCode,
      }),
    ]);
  }

  const updated = await ref.get();
  const booking = mapBookingDoc(updated.id, updated.data() ?? {});
  if (booking.ndisScope?.serviceScope !== 'ndis') await enqueueCareplusActivitySafe(
    { ...booking, missedReason: reason },
    "activity.missed",
  );
  const { enqueueNdisVisitStatus } = await import('@/lib/ndis/careplus-visit-status');
  await enqueueNdisVisitStatus(booking, 'missed');
  return { ok: true, booking };
}

const RESTORABLE_BOOKING_STATUSES: BookingStatus[] = [
  "awaiting",
  "scheduled",
  "ongoing",
];

/** Chooses the status a cancelled job returns to when its cancellation is undone. */
function resolveRestoredBookingStatus(
  data: Record<string, unknown>,
): BookingStatus {
  const from = data.cancelledFromStatus;
  if (
    typeof from === "string" &&
    RESTORABLE_BOOKING_STATUSES.includes(from as BookingStatus)
  ) {
    return from as BookingStatus;
  }
  return "scheduled";
}

/**
 * Restores a cancelled job to its pre-cancellation status and re-mirrors that
 * status onto the linked request and quotations.
 */
export async function undoCancelBusinessBooking(
  businessId: string,
  bookingId: string,
): Promise<
  | { ok: true; booking: BookingDetail }
  | { ok: false; status: number; error: string }
> {
  const id = bookingId.trim();
  if (!id) {
    return { ok: false, status: 400, error: "Job is required." };
  }

  const ref = adminDb.collection(JOBS_COLLECTION).doc(id);
  const snap = await ref.get();
  if (!snap.exists) {
    return { ok: false, status: 404, error: "Job not found." };
  }

  const data = snap.data() ?? {};
  const current = mapBookingDoc(snap.id, data);
  if (current.businessId !== businessId) {
    return { ok: false, status: 404, error: "Job not found." };
  }

  if (current.status !== "cancelled") {
    return {
      ok: false,
      status: 400,
      error: "Only cancelled jobs can be restored.",
    };
  }

  const restoredStatus = resolveRestoredBookingStatus(data);

  await ref.update({
    status: restoredStatus,
    cancelledAt: FieldValue.delete(),
    cancelledFromStatus: FieldValue.delete(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  if (current.inspectionRequestId) {
    await Promise.all([
      mirrorBookingToQuotations(current.inspectionRequestId, {
        bookingStatus: restoredStatus,
        bookingId: current.id,
        bookingCode: current.bookingCode,
      }),
      mirrorBookingStatusToInspection(
        current.inspectionRequestId,
        restoredStatus,
        {
          bookingId: current.id,
          bookingCode: current.bookingCode,
        },
      ),
    ]);
  }

  const updated = await ref.get();
  return {
    ok: true,
    booking: mapBookingDoc(updated.id, updated.data() ?? {}),
  };
}
