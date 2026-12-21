import { verifyAccountIdToken } from "@/lib/auth/account-access";
import { logAuditEvent } from "@/lib/audit/server";
import { actorRoleFromClaim } from "@/lib/audit/types";
import {
  assignBusinessBooking,
  cancelBusinessBooking,
  completeBusinessBooking,
  markBusinessBookingMissed,
  deleteBusinessBooking,
  isSeriesScheduleLocked,
  listBookingsInSeries,
  notifyStaffOfJobAssignment,
  undoCancelBusinessBooking,
  updateBookingCompletionPhotos,
  updateBusinessBookingSchedule,
  validateBusinessBookingSchedule,
  notifyBusinessBookingRescheduled,
  getBusinessBooking,
  startBusinessBookingJob,
  startBusinessBookingVisit,
} from "@/lib/bookings/server";
import {
  expandRecurrenceDates,
  parseJobRecurrenceRule,
  parseSeriesUpdateMode,
  recurrenceFirestorePayload,
} from "@/lib/bookings/recurrence";
import { adminDb } from "@/lib/firebase/admin";
import {
  computeDaySlotOccupancy,
  rangeOverlapsFullSlots,
} from "@/lib/calendar/slot-occupancy";
import { BUSINESS_CLOSURES_COLLECTION } from "@/lib/calendar/business-closures/types";
import { validateStaffAssignmentForSchedule } from "@/lib/bookings/resolve-job-assignment";
import { mapBookingDoc } from "@/lib/bookings/map-booking-doc";
import {
  completeMissedFollowUp,
  updateMissedFollowUp,
} from "@/lib/bookings/missed-follow-up-server";
import {
  findApprovedLeaveBlocking,
  findLeaveBlockingAssignment,
} from "@/lib/leave/server";
import {
  isClockTime,
  isIsoDate,
  parseOptionalInspectionAddress,
  type InspectionAssignment,
} from "@/lib/inspection/types";
import {
  extractBearerToken,
  requireBusinessOwnerFromToken,
} from "@/lib/notifications/auth-token";
import {
  notifyBusinessOfStaffOffDayAssignment,
  notifyBusinessOfStaffOnLeaveAssignment,
} from "@/lib/notifications/server";
import { enqueueCareplusActivitySafe } from "@/lib/integrations/careplus/enqueue";
import { recheckVisitNdisScopeSafe } from "@/lib/ndis/visit-scope-server";
import { staffIsOffOnDate } from "@/lib/team/staff-off-day-server";
import { getRequestDocumentRef } from "@/lib/inspection/request-document";
import { COLLECTIONS } from "@/lib/onboarding/services/collections";
import { FieldValue, type DocumentReference } from "firebase-admin/firestore";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

function clockToMinutes(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const parts = raw.split(":");
  const h = Number.parseInt(parts[0] ?? "", 10);
  const m = parts.length > 1 ? Number.parseInt(parts[1] ?? "", 10) : 0;
  if (Number.isNaN(h)) return null;
  return h * 60 + (Number.isNaN(m) ? 0 : m);
}

function sanitizeJobInstructionTasks(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
    .filter((entry) => entry.length > 0)
    .slice(0, 20);
}

async function lookupBusinessService(
  businessId: string,
  serviceId: string,
): Promise<{ name: string; businessType: string; requiredSkill: string | null } | null> {
  const snap = await adminDb
    .collection(COLLECTIONS.SERVICES)
    .doc(serviceId)
    .get();
  if (!snap.exists) return null;
  const data = snap.data();
  if (!data || data.businessId !== businessId || data.isActive === false) return null;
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

async function resolveStaffAssignment(
  businessId: string,
  staffId: string,
): Promise<InspectionAssignment | null> {
  const snap = await adminDb.collection("users").doc(staffId).get();
  if (!snap.exists) return null;
  const data = snap.data();
  if (!data || data.businessId !== businessId || data.role !== "staff") {
    return null;
  }
  return {
    type: "staff",
    uid: snap.id,
    name: typeof data.fullName === "string" ? data.fullName : "Staff member",
    email: typeof data.email === "string" ? data.email : null,
  };
}

async function resolveOwnerAssignment(
  uid: string,
  email: string | undefined,
): Promise<InspectionAssignment> {
  const snap = await adminDb.collection("users").doc(uid).get();
  const data = snap.exists ? snap.data() : null;
  return {
    type: "owner",
    uid,
    name:
      data && typeof data.fullName === "string" && data.fullName.trim()
        ? data.fullName
        : email ?? "Business owner",
    email: email ?? null,
  };
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
  
) {
  const token =
    request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] ??
    extractBearerToken(request);
  const auth = await requireBusinessOwnerFromToken(token);
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error },
      { status: auth.status },
    );
  }

  const { id } = await context.params;
  const booking = await getBusinessBooking(auth.businessId, id);
  if (!booking) {
    return NextResponse.json(
      { ok: false, error: "Job not found." },
      { status: 404 },
    );
  }

  return NextResponse.json({ ok: true, booking });
}

async function requireAssignedBookingOperator(
  request: Request,
  bookingId: string,
) {
  const authHeader = request.headers.get("authorization") ?? "";
  const match = authHeader.match(/^Bearer (.+)$/);
  if (!match) {
    return {
      ok: false as const,
      status: 401,
      error: "Missing authorization header.",
    };
  }

  try {
    const decoded = await verifyAccountIdToken(match[1]);
    const businessId =
      typeof decoded.businessId === "string" ? decoded.businessId : null;
    const role = decoded.role;
    if (
      !businessId ||
      (role !== "staff" && role !== "owner" && role !== "admin")
    ) {
      return {
        ok: false as const,
        status: 403,
        error: "You do not have permission to start this visit.",
      };
    }

    const snap = await adminDb.collection("jobs").doc(bookingId).get();
    if (!snap.exists) {
      return {
        ok: false as const,
        status: 404,
        error: "Job not found.",
      };
    }

    const data = snap.data();
    const assigned = data?.assignedTo as { uid?: string } | null;
    if (
      !data ||
      data.businessId !== businessId ||
      assigned?.uid !== decoded.uid
    ) {
      return {
        ok: false as const,
        status: 403,
        error: "This job is not assigned to you.",
      };
    }

    const userSnap = await adminDb.collection("users").doc(decoded.uid).get();
    const userData = userSnap.exists ? userSnap.data() : null;

    return {
      ok: true as const,
      uid: decoded.uid,
      businessId,
      role: actorRoleFromClaim(role),
      name:
        userData && typeof userData.fullName === "string"
          ? userData.fullName
          : decoded.email ?? null,
      email: decoded.email ?? null,
    };
  } catch {
    return {
      ok: false as const,
      status: 401,
      error: "Invalid or expired session.",
    };
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  let payload: Record<string, unknown>;
  try {
    payload = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid request body." },
      { status: 400 },
    );
  }

  const action = typeof payload.action === "string" ? payload.action : "";
  const expectedVersion = typeof payload.expectedVersion === "string" ? payload.expectedVersion : undefined;
  const { id } = await context.params;

  if (action === "start") {
    const operatorAuth = await requireAssignedBookingOperator(request, id);
    if (!operatorAuth.ok) {
      return NextResponse.json(
        { ok: false, error: operatorAuth.error },
        { status: operatorAuth.status },
      );
    }

    const result = await startBusinessBookingVisit(
      id,
      operatorAuth.businessId,
      operatorAuth.uid,
    );
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: result.status },
      );
    }

    await logAuditEvent({
      businessId: operatorAuth.businessId,
      category: "booking",
      action: "booking.visit_started",
      actor: {
        uid: operatorAuth.uid,
        role: operatorAuth.role,
        name: operatorAuth.name,
        email: operatorAuth.email,
      },
      source: "mobile_app",
      summary: `Visit started for job ${result.booking.bookingCode ?? id}`,
      targetId: id,
      targetLabel: result.booking.bookingCode ?? null,
    });

    return NextResponse.json({ ok: true, booking: result.booking });
  }

  if (action === "start_booking") {
    const operatorAuth = await requireAssignedBookingOperator(request, id);
    if (!operatorAuth.ok) {
      return NextResponse.json(
        { ok: false, error: operatorAuth.error },
        { status: operatorAuth.status },
      );
    }

    const result = await startBusinessBookingJob(
      id,
      operatorAuth.businessId,
      operatorAuth.uid,
    );
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: result.status },
      );
    }

    await logAuditEvent({
      businessId: operatorAuth.businessId,
      category: "booking",
      action: "booking.job_started",
      actor: {
        uid: operatorAuth.uid,
        role: operatorAuth.role,
        name: operatorAuth.name,
        email: operatorAuth.email,
      },
      source: "mobile_app",
      summary: `Job started for ${result.booking.bookingCode ?? id}`,
      targetId: id,
      targetLabel: result.booking.bookingCode ?? null,
    });

    return NextResponse.json({ ok: true, booking: result.booking });
  }

  if (action === "complete") {
    const operatorAuth = await requireAssignedBookingOperator(request, id);
    if (!operatorAuth.ok) {
      return NextResponse.json(
        { ok: false, error: operatorAuth.error },
        { status: operatorAuth.status },
      );
    }

    const result = await completeBusinessBooking(
      id,
      operatorAuth.businessId,
      operatorAuth.uid,
      {
        beforeImageUrls: Array.isArray(payload.beforeImageUrls)
          ? payload.beforeImageUrls.filter(
              (url): url is string => typeof url === "string",
            )
          : undefined,
        afterImageUrls: Array.isArray(payload.afterImageUrls)
          ? payload.afterImageUrls.filter(
              (url): url is string => typeof url === "string",
            )
          : undefined,
      },
    );
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: result.status },
      );
    }

    await logAuditEvent({
      businessId: operatorAuth.businessId,
      category: "booking",
      action: "booking.completed",
      actor: {
        uid: operatorAuth.uid,
        role: operatorAuth.role,
        name: operatorAuth.name,
        email: operatorAuth.email,
      },
      source: "mobile_app",
      summary: `Job ${result.booking.bookingCode ?? id} completed`,
      targetId: id,
      targetLabel: result.booking.bookingCode ?? null,
    });

    return NextResponse.json({ ok: true, booking: result.booking });
  }

  if (action === "update_completion_photos") {
    const operatorAuth = await requireAssignedBookingOperator(request, id);
    if (!operatorAuth.ok) {
      return NextResponse.json(
        { ok: false, error: operatorAuth.error },
        { status: operatorAuth.status },
      );
    }

    const result = await updateBookingCompletionPhotos(
      id,
      operatorAuth.businessId,
      operatorAuth.uid,
      {
        ...(payload.beforeImageUrls !== undefined
          ? { beforeImageUrls: payload.beforeImageUrls }
          : {}),
        ...(payload.afterImageUrls !== undefined
          ? { afterImageUrls: payload.afterImageUrls }
          : {}),
      },
    );
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: result.status },
      );
    }

    return NextResponse.json({ ok: true, booking: result.booking });
  }

  const token =
    request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] ??
    extractBearerToken(request);
  const auth = await requireBusinessOwnerFromToken(token);
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error },
      { status: auth.status },
    );
  }

  if (action === "assign") {
    const authHeader = request.headers.get("authorization") ?? "";
    const match = authHeader.match(/^Bearer (.+)$/);
    if (!match) {
      return NextResponse.json(
        { ok: false, error: "Missing authorization header." },
        { status: 401 },
      );
    }

    let ownerUid: string;
    let ownerEmail: string | undefined;
    try {
      const decoded = await verifyAccountIdToken(match[1]);
      ownerUid = decoded.uid;
      ownerEmail = decoded.email;
    } catch {
      return NextResponse.json(
        { ok: false, error: "Invalid or expired session." },
        { status: 401 },
      );
    }

    const assignTo =
      typeof payload.assignTo === "string" ? payload.assignTo : "";
    let assignment: InspectionAssignment | null = null;

    if (assignTo === "owner") {
      assignment = await resolveOwnerAssignment(ownerUid, ownerEmail);
    } else if (assignTo === "staff") {
      const staffId =
        typeof payload.staffId === "string" ? payload.staffId : "";
      if (!staffId) {
        return NextResponse.json(
          { ok: false, error: "Choose a team member to assign." },
          { status: 400 },
        );
      }
      assignment = await resolveStaffAssignment(auth.businessId, staffId);
      if (!assignment) {
        return NextResponse.json(
          { ok: false, error: "Selected team member is unavailable." },
          { status: 400 },
        );
      }
    }

    if (!assignment) {
      return NextResponse.json(
        { ok: false, error: "Choose who should run this job." },
        { status: 400 },
      );
    }

    if (assignment.type === "staff") {
      const booking = await getBusinessBooking(auth.businessId, id);
      const scheduledDate = booking?.scheduledSlot?.date ?? null;
      if (scheduledDate) {
        const startMin = clockToMinutes(booking?.scheduledStartTime) ?? undefined;
        const endMin = clockToMinutes(booking?.scheduledEndTime) ?? undefined;
        const blocking = await findApprovedLeaveBlocking(
          auth.businessId,
          assignment.uid,
          scheduledDate,
          startMin,
          endMin,
        );
        if (blocking) {
          void notifyBusinessOfStaffOnLeaveAssignment(
            auth.businessId,
            assignment.name,
            scheduledDate,
            "approved",
            "job",
            id,
          );
          return NextResponse.json(
            {
              ok: false,
              error: `${assignment.name} has approved time off on ${scheduledDate} and cannot be assigned that day.`,
            },
            { status: 409 },
          );
        }

        const pending = await findLeaveBlockingAssignment(
          auth.businessId,
          assignment.uid,
          scheduledDate,
          startMin,
          endMin,
        );
        if (pending?.status === "pending") {
          void notifyBusinessOfStaffOnLeaveAssignment(
            auth.businessId,
            assignment.name,
            scheduledDate,
            "pending",
            "job",
            id,
          );
          return NextResponse.json(
            {
              ok: false,
              error: `${assignment.name} has a pending leave request on ${scheduledDate} and cannot be assigned that day.`,
            },
            { status: 409 },
          );
        }

        const offDay = await staffIsOffOnDate(
          assignment.uid,
          scheduledDate,
          auth.businessId,
        );
        if (offDay) {
          void notifyBusinessOfStaffOffDayAssignment(
            auth.businessId,
            assignment.name,
            scheduledDate,
            "job",
            id,
          );
          return NextResponse.json(
            {
              ok: false,
              error: `${assignment.name} is not scheduled to work on ${scheduledDate} and cannot be assigned that day.`,
            },
            { status: 409 },
          );
        }
      }
    }

    const result = await assignBusinessBooking(
      auth.businessId,
      id,
      assignment,
      expectedVersion,
    );
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: result.status },
      );
    }

    await logAuditEvent({
      businessId: auth.businessId,
      category: "booking",
      action: "booking.assigned",
      actor: {
        uid: ownerUid,
        role: "owner",
        name: ownerEmail ?? null,
        email: ownerEmail ?? null,
      },
      source: "admin_panel",
      summary: `Job assigned to ${assignment.name}`,
      targetId: id,
      targetLabel: assignment.name,
      metadata: { assignedToUid: assignment.uid, assignedToType: assignment.type },
    });

    try {
      await notifyStaffOfJobAssignment(result.booking);
    } catch (error) {
      console.error("[jobs] staff assignment push failed:", error);
    }

    return NextResponse.json({ ok: true, booking: result.booking });
  }

  if (action === "reschedule") {
    const slotRaw =
      payload.slot && typeof payload.slot === "object"
        ? (payload.slot as Record<string, unknown>)
        : null;
    const date =
      typeof slotRaw?.date === "string" ? slotRaw.date.trim() : "";
    const timeRangeRaw =
      typeof slotRaw?.timeRange === "string" ? slotRaw.timeRange.trim() : "";
    const timeRange =
      timeRangeRaw === "morning" || timeRangeRaw === "afternoon"
        ? timeRangeRaw
        : "";
    const startTime =
      typeof payload.startTime === "string" ? payload.startTime.trim() : "";
    const endTime =
      typeof payload.endTime === "string" ? payload.endTime.trim() : "";

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !timeRange) {
      return NextResponse.json(
        { ok: false, error: "Choose a valid date and time of day." },
        { status: 400 },
      );
    }
    const startMin = clockToMinutes(startTime);
    const endMin = clockToMinutes(endTime);
    if (startMin == null || endMin == null || endMin <= startMin) {
      return NextResponse.json(
        { ok: false, error: "Choose a valid time window." },
        { status: 400 },
      );
    }

    const result = await updateBusinessBookingSchedule(auth.businessId, id, {
      expectedVersion,
      slot: { date, timeRange },
      startTime,
      endTime,
    });
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: result.status },
      );
    }

    let actorUid = "";
    let actorEmail: string | undefined;
    let actorRole = "";
    try {
      const decoded = await verifyAccountIdToken(token ?? "");
      actorUid = decoded.uid;
      actorEmail = decoded.email;
      actorRole = typeof decoded.role === "string" ? decoded.role : "";
    } catch {
      // Best-effort actor metadata; the reschedule already succeeded.
    }

    await logAuditEvent({
      businessId: auth.businessId,
      category: "booking",
      action: "booking.rescheduled",
      actor: {
        uid: actorUid,
        role: actorRoleFromClaim(actorRole),
        name: actorEmail ?? null,
        email: actorEmail ?? null,
      },
      source: "admin_panel",
      summary: `Job rescheduled to ${date} ${startTime}–${endTime}`,
      targetId: id,
      targetLabel: result.booking.bookingCode ?? null,
      metadata: { date, startTime, endTime },
    });

    return NextResponse.json({ ok: true, booking: result.booking });
  }

  if (action === "update_details") {
    const bookingRef = adminDb.collection("jobs").doc(id);
    const original = await bookingRef.get();
    if (!original.exists || original.data()?.businessId !== auth.businessId) {
      return NextResponse.json(
        { ok: false, error: "Job not found." },
        { status: 404 },
      );
    }
    const booking = mapBookingDoc(original.id, original.data() ?? {});
    if (
      booking.status === "cancelled" ||
      booking.status === "completed" ||
      booking.status === "missed"
    ) {
      return NextResponse.json(
        { ok: false, error: "Only active jobs can be edited." },
        { status: 400 },
      );
    }

    if (
      (payload.customer !== undefined && (!payload.customer || typeof payload.customer !== "object" || Array.isArray(payload.customer))) ||
      (payload.address !== undefined && (!payload.address || typeof payload.address !== "object" || Array.isArray(payload.address))) ||
      (payload.customRequest !== undefined && payload.customRequest !== null &&
        (typeof payload.customRequest !== "object" || Array.isArray(payload.customRequest)))
    ) {
      return NextResponse.json({ ok: false, error: "Check the customer, address and scope fields." }, { status: 400 });
    }

    const customerRaw =
      payload.customer && typeof payload.customer === "object"
        ? (payload.customer as Record<string, unknown>)
        : null;
    const addressRaw =
      payload.address && typeof payload.address === "object"
        ? (payload.address as Record<string, unknown>)
        : null;
    const customRequestRaw =
      payload.customRequest && typeof payload.customRequest === "object"
        ? (payload.customRequest as Record<string, unknown>)
        : null;
    const slotRaw =
      payload.slot && typeof payload.slot === "object"
        ? (payload.slot as Record<string, unknown>)
        : null;
    const date =
      typeof slotRaw?.date === "string" ? slotRaw.date.trim() : "";
    const timeRangeRaw =
      typeof slotRaw?.timeRange === "string" ? slotRaw.timeRange.trim() : "";
    const timeRange =
      timeRangeRaw === "morning" || timeRangeRaw === "afternoon"
        ? timeRangeRaw
        : "";
    const startTime =
      typeof payload.startTime === "string" ? payload.startTime.trim() : "";
    const endTime =
      typeof payload.endTime === "string" ? payload.endTime.trim() : "";

    if (!isIsoDate(date) || !timeRange) {
      return NextResponse.json(
        { ok: false, error: "Choose a valid date and time of day." },
        { status: 400 },
      );
    }
    const startMin = clockToMinutes(startTime);
    const endMin = clockToMinutes(endTime);
    if (!isClockTime(startTime) || !isClockTime(endTime) || startMin == null || endMin == null || endMin <= startMin) {
      return NextResponse.json(
        { ok: false, error: "Choose a valid time window." },
        { status: 400 },
      );
    }

    const customer = {
      fullName:
        typeof customerRaw?.fullName === "string"
          ? customerRaw.fullName.trim()
          : booking.customer.fullName,
      email:
        typeof customerRaw?.email === "string"
          ? customerRaw.email.trim()
          : booking.customer.email,
      phone:
        typeof customerRaw?.phone === "string"
          ? customerRaw.phone.trim()
          : booking.customer.phone,
    };
    const address = {
      street:
        typeof addressRaw?.street === "string"
          ? addressRaw.street.trim()
          : booking.address.street,
      suburb:
        typeof addressRaw?.suburb === "string"
          ? addressRaw.suburb.trim()
          : booking.address.suburb,
      state:
        typeof addressRaw?.state === "string"
          ? addressRaw.state.trim()
          : booking.address.state,
      postcode:
        typeof addressRaw?.postcode === "string"
          ? addressRaw.postcode.trim()
          : booking.address.postcode,
    };
    if (
      ["fullName", "email", "phone"].some((key) => customerRaw?.[key] !== undefined && typeof customerRaw[key] !== "string") ||
      ["street", "suburb", "state", "postcode"].some((key) => addressRaw?.[key] !== undefined && typeof addressRaw[key] !== "string") ||
      !customer.fullName || customer.fullName.length > 200 ||
      customer.email.length > 254 || (customer.email !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) ||
      customer.phone.length > 50 || (customer.phone !== "" && !/^[+\d()\s.-]+$/.test(customer.phone))
    ) {
      return NextResponse.json({ ok: false, error: "Enter valid customer contact details." }, { status: 400 });
    }
    const parsedAddress = parseOptionalInspectionAddress(address);
    if (!parsedAddress.ok) {
      return NextResponse.json({ ok: false, error: parsedAddress.error }, { status: 400 });
    }
    Object.assign(address, parsedAddress.value);
    if (["title", "description"].some((key) => customRequestRaw?.[key] !== undefined && typeof customRequestRaw[key] !== "string")) {
      return NextResponse.json({ ok: false, error: "Enter a valid scope of work." }, { status: 400 });
    }
    const requestTypeRaw =
      typeof payload.requestType === "string" ? payload.requestType.trim() : "";
    const requestType =
      requestTypeRaw === "existing_service" || requestTypeRaw === "custom_quote"
        ? requestTypeRaw
        : booking.requestType;

    let serviceId = booking.serviceId;
    let serviceName = booking.serviceName;
    let serviceBusinessType = booking.serviceBusinessType;
    let customRequest = booking.customRequest;
    let requiredSkillFromService = booking.requiredSkill;

    if (requestType === "existing_service") {
      const requestedServiceId =
        typeof payload.serviceId === "string" ? payload.serviceId.trim() : "";
      if (!requestedServiceId) {
        return NextResponse.json(
          { ok: false, error: "Select a service from the list." },
          { status: 400 },
        );
      }
      const service = await lookupBusinessService(
        auth.businessId,
        requestedServiceId,
      );
      if (!service) {
        return NextResponse.json(
          { ok: false, error: "Selected service is no longer available." },
          { status: 400 },
        );
      }
      serviceId = requestedServiceId;
      serviceName = service.name;
      serviceBusinessType = service.businessType || null;
      customRequest = null;
      requiredSkillFromService = service.requiredSkill;
    } else {
      const title =
        typeof customRequestRaw?.title === "string"
          ? customRequestRaw.title.trim()
          : booking.customRequest?.title ?? "";
      const description =
        typeof customRequestRaw?.description === "string"
          ? customRequestRaw.description.trim()
          : booking.customRequest?.description ?? "";
      if (title.length < 3) {
        return NextResponse.json(
          { ok: false, error: "Scope of Work must be at least 3 characters." },
          { status: 400 },
        );
      }
      serviceId = null;
      serviceName =
        typeof payload.serviceName === "string" && payload.serviceName.trim()
          ? payload.serviceName.trim()
          : title;
      serviceBusinessType = null;
      customRequest = { title, description };
      if (typeof payload.requiredSkill === "string") {
        requiredSkillFromService = payload.requiredSkill.trim() || null;
      }
    }

    const ownerNote =
      typeof payload.ownerNote === "string"
        ? payload.ownerNote.trim()
        : booking.ownerNote;
    const instructionDescription =
      typeof payload.jobInstructionsDescription === "string"
        ? payload.jobInstructionsDescription.trim()
        : booking.jobInstructionsDescription;
    const instructionTasks =
      payload.jobInstructionsTasks !== undefined
        ? sanitizeJobInstructionTasks(payload.jobInstructionsTasks)
        : booking.jobInstructionsTasks;
    const requiredSkill =
      typeof payload.requiredSkill === "string" && payload.requiredSkill.trim()
        ? payload.requiredSkill.trim()
        : requiredSkillFromService;

    const wantsRecurrence = payload.recurrence != null && payload.recurrence !== false;
    const parsedRecurrence = wantsRecurrence
      ? parseJobRecurrenceRule({
          ...(typeof payload.recurrence === "object" && payload.recurrence
            ? (payload.recurrence as Record<string, unknown>)
            : {}),
          startDate:
            typeof (payload.recurrence as { startDate?: unknown } | null)?.startDate ===
            "string"
              ? (payload.recurrence as { startDate: string }).startDate
              : date,
          startTime,
          endTime,
        })
      : null;
    if (wantsRecurrence && !parsedRecurrence) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Check the repeat rule — interval, days, and end condition are required.",
        },
        { status: 400 },
      );
    }

    const seriesMode = parseSeriesUpdateMode(payload.seriesUpdateMode);
    const cutoffDate = booking.scheduledSlot?.date ?? date;
    const scheduleChanged =
      date !== (booking.scheduledSlot?.date ?? "") ||
      timeRange !== booking.scheduledSlot?.timeRange ||
      startTime !== (booking.scheduledStartTime ?? "") ||
      endTime !== (booking.scheduledEndTime ?? "");

    const detailUpdates: Record<string, unknown> = {
      customer,
      address,
      requestType,
      serviceId,
      serviceName,
      serviceBusinessType,
      customRequest,
      ownerNote: ownerNote || null,
      jobInstructionsDescription: instructionDescription || null,
      jobInstructionsTasks: instructionTasks,
      requiredSkill: requiredSkill || null,
      updatedAt: FieldValue.serverTimestamp(),
    };

    if (scheduleChanged) {
      const validation = await validateBusinessBookingSchedule(auth.businessId, id, {
        slot: { date, timeRange }, startTime, endTime,
      });
      if (!validation.ok) {
        return NextResponse.json({ ok: false, error: validation.error }, { status: validation.status });
      }
      if (booking.assignedTo?.type === "staff") {
        const staff = await adminDb.collection("users").doc(booking.assignedTo.uid).get();
        const profile = staff.data();
        if (!profile || profile.businessId !== auth.businessId || profile.role !== "staff" ||
            profile.isActive === false || profile.disabled === true || profile.suspended === true ||
            ["inactive", "disabled", "suspended"].includes(profile.status)) {
          return NextResponse.json({ ok: false, error: "The assigned staff member is unavailable." }, { status: 409 });
        }
        const leave = await findLeaveBlockingAssignment(auth.businessId, staff.id, date, startMin, endMin);
        const offDay = await staffIsOffOnDate(staff.id, date, auth.businessId);
        if (leave || offDay) {
          return NextResponse.json({ ok: false, error: "The assigned staff member is unavailable on the selected date." }, { status: 409 });
        }
      }
      Object.assign(detailUpdates, {
        scheduledSlot: { date, timeRange }, scheduledStartTime: startTime, scheduledEndTime: endTime,
      });
    }

    const seriesMembers = booking.seriesId
      ? await listBookingsInSeries(auth.businessId, booking.seriesId)
      : [];
    const cancelsSiblings = seriesMode !== "this_visit" || !wantsRecurrence;
    const cancelledMembers = cancelsSiblings ? seriesMembers.filter((member) =>
      member.id !== id && !isSeriesScheduleLocked(member),
    ) : [];
    const updates = new Map<string, { ref: DocumentReference; fields: Record<string, unknown> }>();
    function planUpdate(ref: DocumentReference, fields: Record<string, unknown>) {
      updates.set(ref.path, { ref, fields: { ...updates.get(ref.path)?.fields, ...fields } });
    }

    if (seriesMode === "this_visit") {
      if ((booking.seriesId || booking.recurrence) && scheduleChanged) {
        detailUpdates.seriesException = true;
      }
    } else if (wantsRecurrence && parsedRecurrence) {
      const rule = seriesMode === "this_and_future"
        ? { ...parsedRecurrence, startDate: cutoffDate } : parsedRecurrence;
      const visitCount = expandRecurrenceDates(rule).length;
      if (visitCount === 0) {
        return NextResponse.json({ ok: false, error: "The repeat rule must include at least one visit." }, { status: 400 });
      }
      Object.assign(detailUpdates, {
        recurrence: recurrenceFirestorePayload(rule), seriesId: booking.seriesId || id,
        seriesIndex: 1, seriesCount: visitCount, seriesException: false, additionalJobDays: [],
      });
    }
    if (!wantsRecurrence && (booking.seriesId || booking.recurrence)) {
      Object.assign(detailUpdates, {
        seriesId: FieldValue.delete(), seriesIndex: FieldValue.delete(),
        seriesCount: FieldValue.delete(), recurrence: FieldValue.delete(), seriesException: false,
      });
    }

    try {
      for (const member of cancelledMembers) {
        planUpdate(adminDb.collection("jobs").doc(member.id), {
          status: "cancelled", cancelledFromStatus: member.status,
          cancelledAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        });
        if (!member.inspectionRequestId) continue;
        const cancellationMirror = {
          bookingStatus: "cancelled", bookingId: member.id, bookingCode: member.bookingCode,
          bookingStatusAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        };
        const requestRef = await getRequestDocumentRef(member.inspectionRequestId);
        if (requestRef) planUpdate(requestRef, cancellationMirror);
        const quotations = await adminDb.collection("quotations")
          .where("businessId", "==", auth.businessId)
          .where("inspectionRequestId", "==", member.inspectionRequestId).get();
        for (const quotation of quotations.docs) planUpdate(quotation.ref, cancellationMirror);
      }
      planUpdate(bookingRef, detailUpdates);
      if (booking.inspectionRequestId) {
        const requestRef = await getRequestDocumentRef(booking.inspectionRequestId);
        if (requestRef) planUpdate(requestRef, {
          requestType, serviceId, serviceName, serviceBusinessType, customRequest, customer, address,
          bookingId: id, bookingCode: booking.bookingCode, bookingStatus: booking.status,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      if (booking.quotationId) {
        const quotationRef = adminDb.collection("quotations").doc(booking.quotationId);
        if ((await quotationRef.get()).exists) planUpdate(quotationRef, {
          serviceTitle: requestType === "custom_quote" ? (customRequest?.title ?? serviceName) : serviceName,
          serviceDescription: requestType === "custom_quote" ? (customRequest?.description ?? null) : null,
          customer, address, bookingId: id, bookingCode: booking.bookingCode, bookingStatus: booking.status,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      const committed = await adminDb.runTransaction(async (tx) => {
        let capacityLockRef: DocumentReference | null = null;
        if (scheduleChanged) {
          capacityLockRef = adminDb
            .collection("job_capacity_locks")
            .doc(`${auth.businessId}__${date}`);
          await tx.get(capacityLockRef);
          const closure = await tx.get(
            adminDb
              .collection(BUSINESS_CLOSURES_COLLECTION)
              .doc(`${auth.businessId}__${date}`),
          );
          if (closure.exists) return "closed" as const;
        }
        const planned = [...updates.values()];
        const snapshots = await tx.getAll(...planned.map((update) => update.ref));
        if (serviceId) {
          const service = await tx.get(adminDb.collection(COLLECTIONS.SERVICES).doc(serviceId));
          if (!service.exists || service.data()?.businessId !== auth.businessId || service.data()?.isActive === false) return false;
        }
        if (scheduleChanged && booking.assignedTo?.type === "staff") {
          const staff = await tx.get(adminDb.collection("users").doc(booking.assignedTo.uid));
          const profile = staff.data();
          if (!profile || profile.businessId !== auth.businessId || profile.role !== "staff" ||
              profile.isActive === false || profile.disabled === true || profile.suspended === true ||
              ["inactive", "disabled", "suspended"].includes(profile.status)) return false;
        }
        const main = snapshots.find((snapshot) => snapshot.ref.path === bookingRef.path)!;
        if (!main.exists || !original.updateTime!.isEqual(main.updateTime!)) return false;
        for (const snapshot of snapshots) {
          if (!snapshot.exists || snapshot.data()?.businessId !== auth.businessId) return false;
          const member = snapshot.ref.parent.id === "jobs"
            ? cancelledMembers.find((job) => job.id === snapshot.id) : undefined;
          if (member && (snapshot.data()?.status !== member.status ||
              mapBookingDoc(snapshot.id, snapshot.data() ?? {}).updatedAt !== member.updatedAt)) return false;
        }
        if (scheduleChanged) {
          if (booking.assignedTo?.type === "staff") {
            const staffCheck = await validateStaffAssignmentForSchedule(
              auth.businessId,
              booking.assignedTo,
              date,
              startTime,
              endTime,
              { excludeBookingId: id, excludeSeriesId: booking.seriesId },
            );
            if (!staffCheck.ok) return `staff:${staffCheck.error}` as const;
          }
          const occupancy = await computeDaySlotOccupancy(auth.businessId, date, {
            excludeBookingId: id,
          });
          if (rangeOverlapsFullSlots(occupancy.slots, startTime, endTime, "job")) {
            return "capacity" as const;
          }
          if (capacityLockRef) {
            tx.set(capacityLockRef, { updatedAt: FieldValue.serverTimestamp() }, { merge: true });
          }
        }
        for (const update of planned) tx.update(update.ref, update.fields);
        return true;
      });
      if (committed === "closed") {
        return NextResponse.json({ ok: false, error: `The business is closed on ${date}.` }, { status: 409 });
      }
      if (committed === "capacity") {
        return NextResponse.json({ ok: false, error: `Job capacity is full on ${date}. Choose another time.` }, { status: 409 });
      }
      if (typeof committed === "string" && committed.startsWith("staff:")) {
        return NextResponse.json({ ok: false, error: committed.slice("staff:".length) }, { status: 409 });
      }
      if (!committed) {
        return NextResponse.json({ ok: false, error: "This job or a linked record changed. Reload and try again." }, { status: 409 });
      }
    } catch (error) {
      console.error("[jobs] job edit commit failed:", error);
      return NextResponse.json({ ok: false, error: "Could not save the job. Please try again." }, { status: 500 });
    }

    if (scheduleChanged && booking.ndisScope?.serviceScope === "ndis") {
      await recheckVisitNdisScopeSafe(auth.businessId, id, "reschedule");
    }
    const updated = await getBusinessBooking(auth.businessId, id);
    if (!updated) {
      return NextResponse.json({ ok: false, error: "Job not found." }, { status: 404 });
    }
    if (
      scheduleChanged && seriesMode === "this_visit" &&
      ["awaiting", "scheduled", "ongoing"].includes(updated.status) &&
      updated.scheduledSlot?.date === date &&
      updated.scheduledStartTime === startTime && updated.scheduledEndTime === endTime
    ) {
      try {
        await notifyBusinessBookingRescheduled(updated);
      } catch (error) {
        console.error("[jobs] reschedule notification failed:", error);
      }
    }
    for (const member of cancelledMembers) {
      await enqueueCareplusActivitySafe(member, "activity.cancelled");
    }
    await enqueueCareplusActivitySafe({ ...updated, amendmentReason: "Job details updated in BMS." }, "activity.amended");
    return NextResponse.json({ ok: true, booking: updated });
  }

  if (
    action === "mark_missed" ||
    action === "update_missed_follow_up" ||
    action === "complete_missed_follow_up"
  ) {
    let actorUid = "";
    let actorEmail: string | undefined;
    let actorRole = "";
    try {
      const decoded = await verifyAccountIdToken(token ?? "");
      actorUid = decoded.uid;
      actorEmail = decoded.email;
      actorRole = typeof decoded.role === "string" ? decoded.role : "";
    } catch {
      return NextResponse.json(
        { ok: false, error: "Invalid or expired session." },
        { status: 401 },
      );
    }
    const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
    const followUpNote =
      typeof payload.followUp === "string" ? payload.followUp.trim() : undefined;

    const result =
      action === "mark_missed"
        ? await markBusinessBookingMissed(auth.businessId, id, {
            reason: text(payload.reason),
            followUp: followUpNote ?? "",
            followUpOwnerUid: text(payload.followUpOwnerUid),
            followUpDue: text(payload.followUpDue),
            actorUid,
          })
        : action === "update_missed_follow_up"
          ? await updateMissedFollowUp(auth.businessId, id, {
              ownerUid: text(payload.followUpOwnerUid),
              due: text(payload.followUpDue),
              note: followUpNote,
              actorUid,
            })
          : await completeMissedFollowUp(auth.businessId, id, {
              outcome: text(payload.outcome),
              actorUid,
            });
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: result.status },
      );
    }

    const plan = result.booking.missedFollowUpPlan;
    const code = result.booking.bookingCode ?? id;
    await logAuditEvent({
      businessId: auth.businessId,
      category: "booking",
      action:
        action === "mark_missed"
          ? "booking.missed"
          : action === "update_missed_follow_up"
            ? "booking.missed_follow_up_updated"
            : "booking.missed_follow_up_completed",
      actor: {
        uid: actorUid,
        role: actorRoleFromClaim(actorRole),
        name: actorEmail ?? null,
        email: actorEmail ?? null,
      },
      source: "admin_panel",
      summary:
        action === "mark_missed"
          ? `Job ${code} marked missed`
          : action === "update_missed_follow_up"
            ? `Missed-visit follow-up for job ${code} given to ${plan?.owner.name ?? "a team member"}`
            : `Missed-visit follow-up for job ${code} marked done`,
      targetId: id,
      targetLabel: result.booking.bookingCode ?? null,
      metadata: {
        bookingCode: result.booking.bookingCode,
        ...(action === "mark_missed"
          ? { reason: text(payload.reason), followUp: followUpNote || null }
          : {}),
        followUpOwnerUid: plan?.owner.uid ?? null,
        followUpDue: plan?.due ?? null,
        followUpDone: plan ? plan.doneAt !== null : null,
      },
    });

    return NextResponse.json({ ok: true, booking: result.booking });
  }

  if (action === "cancel") {
    const result = await cancelBusinessBooking(auth.businessId, id, expectedVersion);
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: result.status },
      );
    }

    let actorUid = "";
    let actorEmail: string | undefined;
    let actorRole = "";
    try {
      const decoded = await verifyAccountIdToken(token ?? "");
      actorUid = decoded.uid;
      actorEmail = decoded.email;
      actorRole = typeof decoded.role === "string" ? decoded.role : "";
    } catch {
      // Best-effort actor metadata; the cancel already succeeded.
    }

    await logAuditEvent({
      businessId: auth.businessId,
      category: "booking",
      action: "booking.cancelled",
      actor: {
        uid: actorUid,
        role: actorRoleFromClaim(actorRole),
        name: actorEmail ?? null,
        email: actorEmail ?? null,
      },
      source: "admin_panel",
      summary: `Job ${result.booking.bookingCode ?? id} cancelled`,
      targetId: id,
      targetLabel: result.booking.bookingCode ?? null,
      metadata: {
        bookingCode: result.booking.bookingCode,
        inspectionRequestId: result.booking.inspectionRequestId,
      },
    });

    return NextResponse.json({ ok: true, booking: result.booking });
  }

  if (action === "undo_cancel") {
    const result = await undoCancelBusinessBooking(auth.businessId, id);
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: result.status },
      );
    }

    let actorUid = "";
    let actorEmail: string | undefined;
    let actorRole = "";
    try {
      const decoded = await verifyAccountIdToken(token ?? "");
      actorUid = decoded.uid;
      actorEmail = decoded.email;
      actorRole = typeof decoded.role === "string" ? decoded.role : "";
    } catch {
      // Best-effort actor metadata; the restore already succeeded.
    }

    await logAuditEvent({
      businessId: auth.businessId,
      category: "booking",
      action: "booking.cancel_undone",
      actor: {
        uid: actorUid,
        role: actorRoleFromClaim(actorRole),
        name: actorEmail ?? null,
        email: actorEmail ?? null,
      },
      source: "admin_panel",
      summary: `Job ${result.booking.bookingCode ?? id} cancellation undone`,
      targetId: id,
      targetLabel: result.booking.bookingCode ?? null,
      metadata: {
        bookingCode: result.booking.bookingCode,
        inspectionRequestId: result.booking.inspectionRequestId,
        status: result.booking.status,
      },
    });

    return NextResponse.json({ ok: true, booking: result.booking });
  }

  return NextResponse.json(
    { ok: false, error: "Unsupported action." },
    { status: 400 },
  );
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const token =
    request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] ??
    extractBearerToken(request);
  const auth = await requireBusinessOwnerFromToken(token);
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error },
      { status: auth.status },
    );
  }

  const { id } = await context.params;
  const deleteSeries = new URL(request.url).searchParams.get("scope") === "series";
  const result = await deleteBusinessBooking(auth.businessId, id, deleteSeries);
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, error: result.error },
      { status: result.status },
    );
  }

  let actorUid = "";
  let actorEmail: string | undefined;
  let actorRole = "";
  try {
    const decoded = await verifyAccountIdToken(token ?? "");
    actorUid = decoded.uid;
    actorEmail = decoded.email;
    actorRole = typeof decoded.role === "string" ? decoded.role : "";
  } catch {
    // Best-effort actor metadata; the delete already succeeded.
  }

  await logAuditEvent({
    businessId: auth.businessId,
    category: "booking",
    action: "booking.deleted",
    actor: {
      uid: actorUid,
      role: actorRoleFromClaim(actorRole),
      name: actorEmail ?? null,
      email: actorEmail ?? null,
    },
    source: "admin_panel",
    summary: deleteSeries
      ? `Recurring job ${result.booking.bookingCode ?? id} deleted with ${result.deletedIds.length} stored visits`
      : `Job ${result.booking.bookingCode ?? id} deleted`,
    targetId: result.booking.id,
    targetLabel: result.booking.bookingCode || null,
    metadata: {
      bookingCode: result.booking.bookingCode,
      inspectionRequestId: result.booking.inspectionRequestId,
      ...(deleteSeries ? { deletedJobIds: result.deletedIds } : {}),
    },
  });

  return NextResponse.json({ ok: true, deletedIds: result.deletedIds });
}
