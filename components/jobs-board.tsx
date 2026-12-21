"use client";

import { CareplusCaptureShortcut } from "@/components/careplus-capture-shortcut";
import { bookingMinDateFromInspection, ConvertToBookingPanel } from "@/components/convert-to-booking-panel";
import { NdisVisitScopeCard, NdisVisitScopeChip } from "@/components/ndis/visit-scope-card";
import { NdisVisitEvidenceCard } from "@/components/ndis/visit-evidence-card";
import { useAuth } from "@/lib/auth/auth-context";
import { useBookings } from "@/lib/bookings/use-bookings";
import { useBusinessProfile } from "@/lib/business/use-business-profile";
import {
  BOOKING_STATUS_LABELS,
  BOOKING_STATUS_TONE,
} from "@/lib/bookings/types";
import type { BookingDetail, BookingStatus } from "@/lib/bookings/types";
import {
  bookingScheduleDays,
  sortBookingsBySchedule,
  uniqueJobsForBoard,
} from "@/lib/bookings/map-booking-doc";
import { estimateMinutesFromTimeRange } from "@/lib/bookings/job-estimate";
import { formatRecurrenceTimeLabel } from "@/lib/bookings/recurrence";
import {
  buildSeriesProgress,
  formatSeriesPatternLabel,
  formatSeriesProgressLabel,
  seriesEndDate,
  type SeriesProgress,
} from "@/lib/bookings/series-progress";
import { bookingForCalendar } from "@/lib/calendar/events";
import { useInspectionRequests } from "@/lib/inspection/use-inspection-requests";
import { subscribePendingCallJobs } from "@/lib/inspection/firestore-client";
import { usePageVisible } from "@/lib/notifications/use-page-visible";
import {
  formatAddressForDisplay,
  formatSlotDate,
  formatVisitWindow,
  isClockTime,
  TIME_RANGE_LABELS,
  TIME_RANGE_SHORT_LABELS,
  type InspectionRequestDetail,
} from "@/lib/inspection/types";
import { formatInPlatformTimeZone } from "@/lib/platform/timezone";
import { CancelConfirmModal } from "@/components/cancel-confirm-modal";
import { CopyDataModal } from "@/components/copy-data-modal";
import {
  businessTodayIso,
  defaultFollowUpDue,
  defaultFollowUpOwner,
  FollowUpFields,
  MissedFollowUpChip,
  MissedVisitSection,
  useFollowUpOwners,
} from "@/components/missed-follow-up";
import { followUpDueProblem, missedReasonProblem } from "@/lib/bookings/missed-follow-up";
import { DeleteConfirmModal } from "@/components/delete-confirm-modal";
import { InspectionRequestCode } from "@/components/inspection-request-code";
import { ADMIN_COPY } from "@/lib/copy/product-language";
import { AddInspectionModal } from "@/components/add-inspection-modal";
import { JobInstructionsDisplay, JobInstructionsGlance } from "@/components/job-instructions-display";
import { StaffMemberPicker } from "@/components/staff-member-picker";
import { ScheduleSlotsList } from "@/components/schedule-dates-display";
import { copyTextToClipboard } from "@/lib/copy-data/clipboard";
import {
  formatJobCopyText,
  jobCopySections,
} from "@/lib/copy-data/format";
import { displayBookingCode, displayQuotationCode } from "@/lib/reference-codes";
import { buildStaffAssignmentBlockMap } from "@/lib/team/staff-assign-blocks";
import { useLeaveRequests } from "@/lib/leave/leave-requests-context";
import {
  formatAuPhoneDisplay,
  formatAuPhoneTelHref,
} from "@/lib/phone/au-phone";
import {
  useBusinessStaffSummary,
} from "@/lib/team/use-business-staff-summary";
import type { StaffSummary } from "@/lib/team/staff-summary-cache";
import { staffAvatarUrl } from "@/lib/team/staff-avatar";
import { useRegisterRightDrawer } from "@/lib/ui/right-drawer-slot";
import { AnimatePresence, motion } from "framer-motion";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

type PreviewMode = "review" | "assign";
type JobsFilter = "active" | "completed" | "cancelled" | "missed";

const JOB_TABS: { id: JobsFilter; label: string }[] = [
  { id: "active", label: "Active" },
  { id: "completed", label: "Completed" },
  { id: "cancelled", label: "Cancelled" },
  { id: "missed", label: "Missed" },
];

/** A job can be cancelled while it is still open (not completed/cancelled/missed). */
function canCancelBooking(booking: BookingDetail): boolean {
  return (
    booking.status !== "completed" &&
    booking.status !== "cancelled" &&
    booking.status !== "missed"
  );
}

function canMarkMissed(booking: BookingDetail): boolean {
  return canCancelBooking(booking);
}

function formatEstimatedMinutes(minutes: number | null): string | null {
  if (minutes == null || minutes <= 0) return null;
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  if (rem === 0) return `${hours} hr`;
  return `${hours} hr ${rem} min`;
}

function formatWhen(timestamp: number | null, timeZone?: string | null): string {
  if (!timestamp) return "—";
  return formatInPlatformTimeZone(timestamp, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }, timeZone);
}

function formatAud(value: number | null): string {
  if (value == null) return "—";
  return `Aus $${value.toFixed(2)}`;
}

function bookingTitle(booking: BookingDetail): string {
  if (booking.requestType === "existing_service") {
    return booking.serviceName ?? "Existing service";
  }
  return booking.customRequest?.title ?? "Custom quotation request";
}

function RecurringVisitPills({
  booking,
  progress,
}: {
  booking: BookingDetail;
  progress?: SeriesProgress | null;
}) {
  if (!booking.seriesId && !booking.recurrence) return null;
  const visitCount = progress?.totalCount ?? booking.seriesCount ?? 0;
  const position = booking.seriesIndex;

  return (
    <>
      <span className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider text-sky-800">
        Repeats
        {visitCount > 1 ? ` · ${visitCount} visits` : ""}
      </span>
      {position && visitCount > 1 ? (
        <span className="inline-flex rounded-full border border-sky-200 bg-white px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider text-sky-800">
          Visit {position} of {visitCount}
        </span>
      ) : null}
      {progress && progress.completedCount > 0 ? (
        <span className="inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider text-emerald-800">
          {formatSeriesProgressLabel(progress)}
        </span>
      ) : null}
      {booking.seriesException ? (
        <span className="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider text-amber-800">
          Exception
        </span>
      ) : null}
    </>
  );
}

/** Full repeat breakdown for the preview drawer: pattern, progress, next, end. */
function SeriesDetailsPanel({
  booking,
  progress,
  timeZone,
}: {
  booking: BookingDetail;
  progress?: SeriesProgress | null;
  timeZone?: string | null;
}) {
  if (!booking.seriesId && !booking.recurrence) return null;

  const pattern = formatSeriesPatternLabel(booking);
  const endDate = seriesEndDate(booking, progress);
  const total = progress?.totalCount ?? booking.seriesCount ?? 0;
  const done = progress?.completedCount ?? 0;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;

  const rows: { label: string; value: string }[] = [];
  if (pattern) rows.push({ label: "Repeats", value: pattern });
  if (booking.recurrence) {
    rows.push({
      label: "On-site time",
      value: formatRecurrenceTimeLabel(booking.recurrence),
    });
  }
  if (booking.seriesIndex && total > 0) {
    rows.push({
      label: "This visit",
      value: `Visit ${booking.seriesIndex} of ${total}`,
    });
  }
  if (progress) {
    rows.push({
      label: "Completed",
      value: `${progress.completedCount} of ${total} visit${total === 1 ? "" : "s"}`,
    });
    rows.push({
      label: "Remaining",
      value: `${progress.remainingCount} visit${progress.remainingCount === 1 ? "" : "s"}`,
    });
    if (progress.cancelledCount > 0) {
      rows.push({
        label: "Cancelled",
        value: `${progress.cancelledCount} visit${progress.cancelledCount === 1 ? "" : "s"}`,
      });
    }
    rows.push({
      label: "Next visit",
      value: progress.nextVisitDate
        ? formatSlotDate(progress.nextVisitDate, timeZone)
        : "No visits left",
    });
  }
  rows.push({
    label: "Series ends",
    value: endDate ? formatSlotDate(endDate, timeZone) : "No end date",
  });

  return (
    <section className="rounded-xl border border-sky-200 bg-sky-50/60 p-4">
      <div className="flex items-center gap-2">
        <span className="material-symbols-outlined text-[18px] text-sky-700">
          event_repeat
        </span>
        <h4 className="font-display text-[14px] font-semibold text-on-surface">
          Repeating job
        </h4>
      </div>

      {total > 0 ? (
        <div className="mt-3">
          <div
            className="h-2 w-full overflow-hidden rounded-full bg-sky-200/70"
            role="progressbar"
            aria-valuenow={done}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-label="Visits completed"
          >
            <div
              className="h-full rounded-full bg-emerald-500 transition-[width]"
              style={{ width: `${percent}%` }}
            />
          </div>
          <p className="mt-1.5 font-body text-[11px] font-semibold text-on-surface-variant">
            {done} of {total} done
            {progress?.partial
              ? " · counted from the visits loaded on this board"
              : ""}
          </p>
        </div>
      ) : null}

      <dl className="mt-3 grid gap-x-4 gap-y-2 sm:grid-cols-2">
        {rows.map((row) => (
          <div key={row.label} className="min-w-0">
            <dt className="font-body text-[10px] font-bold uppercase tracking-wider text-on-surface-variant">
              {row.label}
            </dt>
            <dd className="mt-0.5 font-body text-[13px] text-on-surface">
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function BookingStatusPill({ status }: { status: BookingStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider ${BOOKING_STATUS_TONE[status]}`}
    >
      {BOOKING_STATUS_LABELS[status]}
    </span>
  );
}

function BookingCardMenu({
  editHref,
  deleteLabel,
  onDelete,
  onCancel,
  onMarkMissed,
  onUndoCancel,
}: {
  editHref?: string | null;
  deleteLabel: string;
  onDelete: () => void;
  onCancel?: () => void;
  onMarkMissed?: () => void;
  onUndoCancel?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [open]);

  const menuItemClass =
    "flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left font-body text-[13px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low";

  return (
    <div
      ref={rootRef}
      className="relative shrink-0"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        aria-label="Job actions"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="inline-flex h-8 w-8 items-center justify-center rounded-full text-on-surface-variant transition-colors hover:bg-surface-container-high hover:text-on-surface"
      >
        <span className="material-symbols-outlined text-[20px]">more_vert</span>
      </button>
      {open ? (
        <div
          role="menu"
          className="absolute right-0 top-full z-30 mt-1 min-w-[196px] overflow-hidden rounded-xl border border-outline-variant/80 bg-surface-container-lowest py-1 shadow-[0_12px_32px_-12px_rgba(15,23,42,0.28)]"
        >
          {editHref ? (
            <Link
              href={editHref}
              role="menuitem"
              className={menuItemClass}
              onClick={() => setOpen(false)}
            >
              <span className="material-symbols-outlined text-[18px] text-primary">
                edit_square
              </span>
              Edit job
            </Link>
          ) : null}
          {onCancel ? (
            <button
              type="button"
              role="menuitem"
              className={menuItemClass}
              onClick={() => {
                setOpen(false);
                onCancel();
              }}
            >
              <span className="material-symbols-outlined text-[18px] text-amber-600">
                cancel
              </span>
              Cancel job
            </button>
          ) : null}
          {onMarkMissed ? (
            <button
              type="button"
              role="menuitem"
              className={menuItemClass}
              onClick={() => {
                setOpen(false);
                onMarkMissed();
              }}
            >
              <span className="material-symbols-outlined text-[18px] text-rose-600">
                event_busy
              </span>
              Mark missed
            </button>
          ) : null}
          {onUndoCancel ? (
            <button
              type="button"
              role="menuitem"
              className={menuItemClass}
              onClick={() => {
                setOpen(false);
                onUndoCancel();
              }}
            >
              <span className="material-symbols-outlined text-[18px] text-emerald-600">
                undo
              </span>
              Undo cancellation
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className={`${menuItemClass} text-rose-700 hover:bg-rose-50`}
            onClick={() => {
              setOpen(false);
              onDelete();
            }}
          >
            <span className="material-symbols-outlined text-[18px] text-rose-600">
              delete
            </span>
            {deleteLabel}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function BookingCard({
  booking,
  isPreviewOpen,
  onOpen,
  onDelete,
  onCancel,
  onMarkMissed,
  onUndoCancel,
  timeZone,
  seriesProgress,
}: {
  booking: BookingDetail;
  isPreviewOpen: boolean;
  onOpen: () => void;
  onDelete: () => void;
  onCancel: () => void;
  onMarkMissed: () => void;
  onUndoCancel: () => void;
  timeZone?: string | null;
  seriesProgress?: SeriesProgress | null;
}) {
  const title = bookingTitle(booking);
  const visitWindow = formatVisitWindow(
    booking.scheduledStartTime,
    booking.scheduledEndTime,
  );
  const estimate = formatEstimatedMinutes(booking.estimatedDurationMinutes);
  const displayPhone = formatAuPhoneDisplay(booking.customer.phone);

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      className={`group flex w-full min-w-0 cursor-pointer flex-col gap-3 rounded-xl border bg-surface-container-lowest p-4 text-left shadow-sm transition-all sm:p-5 ${
        isPreviewOpen
          ? "border-primary/40 ring-2 ring-primary/15"
          : "border-primary/20 hover:border-primary/30 hover:shadow-md"
      }`}
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider text-primary">
              {displayBookingCode(booking)}
            </span>
            <BookingStatusPill status={booking.status} />
            <RecurringVisitPills booking={booking} progress={seriesProgress} />
            <NdisVisitScopeChip scope={booking.ndisScope} />
            <MissedFollowUpChip booking={booking} timeZone={timeZone} />
            {booking.status === "scheduled" && !booking.assignedTo ? (
              <span className="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider text-amber-800">
                Unassigned
              </span>
            ) : null}
          </div>
          <h4 className="mt-2 font-display text-[16px] font-semibold text-on-surface">
            {booking.customer.fullName || "Customer"}
          </h4>
          <p className="mt-1 font-body text-[11px] text-on-surface-variant">
            {ADMIN_COPY.fromInspectionRequest}{" "}
            <InspectionRequestCode
              request={{
                id: booking.inspectionRequestId,
                requestCode: booking.inspectionRequestCode,
              }}
              className="font-mono text-[11px] font-semibold text-on-surface-variant"
            />
          </p>
          <p className="mt-0.5 font-body text-[13px] text-on-surface-variant">
            Service: {title}
          </p>
          <p className="font-body text-[13px] text-on-surface-variant">
            {displayPhone}
          </p>
          <p className="font-body text-[12px] text-on-surface-variant">
            {formatAddressForDisplay(booking.address)}
          </p>
        </div>
        <BookingCardMenu
          deleteLabel={booking.seriesId || booking.recurrence ? "Delete series" : "Delete job"}
          editHref={
            canCancelBooking(booking)
              ? `/dashboard/jobs?edit=${encodeURIComponent(booking.id)}`
              : null
          }
          onDelete={onDelete}
          onCancel={canCancelBooking(booking) ? onCancel : undefined}
          onMarkMissed={canMarkMissed(booking) ? onMarkMissed : undefined}
          onUndoCancel={
            booking.status === "cancelled" ? onUndoCancel : undefined
          }
        />
      </div>

      {booking.scheduledSlot ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-outline-variant/40 pt-3">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-1 font-body text-[11px] font-semibold text-primary ring-1 ring-primary/15">
            <span className="material-symbols-outlined text-[14px]">
              event
            </span>
            {formatSlotDate(booking.scheduledSlot.date, timeZone)} ·{" "}
            {TIME_RANGE_SHORT_LABELS[booking.scheduledSlot.timeRange]}
            {visitWindow ? ` · ${visitWindow}` : null}
          </span>
          {estimate ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-outline-variant/60 bg-surface-container-low px-2.5 py-1 font-body text-[11px] font-semibold text-on-surface-variant">
              <span className="material-symbols-outlined text-[14px] text-primary">
                schedule
              </span>
              Est. {estimate} on site
            </span>
          ) : null}
          {booking.requiredSkill ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-outline-variant/60 bg-surface-container-low px-2.5 py-1 font-body text-[11px] font-semibold text-on-surface-variant">
              <span className="material-symbols-outlined text-[14px] text-primary">
                verified
              </span>
              {booking.requiredSkill}
            </span>
          ) : null}
          {booking.assignedTo ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-container-low px-2.5 py-1 font-body text-[11px] font-semibold text-on-surface-variant sm:ml-auto">
              <span className="material-symbols-outlined text-[14px] text-primary">
                person
              </span>
              {booking.assignedTo.name}
            </span>
          ) : null}
          <JobInstructionsGlance booking={booking} />
        </div>
      ) : null}
    </div>
  );
}

function BookingPreviewDrawer({
  booking,
  staff,
  staffLoading,
  onReloadStaff,
  onClose,
  onUpdated,
  onDelete,
  onCancel,
  onMarkMissed,
  onUndoCancel,
  timeZone,
  requestsById,
  seriesProgress,
}: {
  booking: BookingDetail | null;
  staff: StaffSummary[];
  staffLoading: boolean;
  onReloadStaff: () => Promise<void>;
  onClose: () => void;
  onUpdated: (next: BookingDetail) => void;
  onDelete: () => void;
  onCancel: () => void;
  onMarkMissed: () => void;
  onUndoCancel: () => void;
  seriesProgress?: SeriesProgress | null;
  timeZone?: string | null;
  requestsById: ReadonlyMap<string, InspectionRequestDetail>;
}) {
  const open = booking !== null;
  useRegisterRightDrawer(open, "lg");

  return (
    <AnimatePresence>
      {open && booking ? (
        <motion.div
          key="booking-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-40 overflow-hidden bg-black/40 backdrop-blur-sm"
          onClick={onClose}
        >
          <motion.aside
            key="booking-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={`Job preview: ${displayBookingCode(booking)}`}
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "tween", duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-y-0 right-0 flex h-full w-[calc(100%-1.25rem)] max-w-full flex-col overflow-hidden rounded-l-2xl border border-y-0 border-r-0 border-l border-outline-variant bg-surface-container-lowest shadow-2xl will-change-transform sm:w-full sm:max-w-[720px] sm:rounded-none sm:border-y-0 sm:border-r-0"
          >
            <BookingPreviewContent
              key={booking.id}
              booking={booking}
              staff={staff}
              staffLoading={staffLoading}
              onReloadStaff={onReloadStaff}
              onClose={onClose}
              onUpdated={onUpdated}
              onDelete={onDelete}
              onCancel={onCancel}
              onMarkMissed={onMarkMissed}
              onUndoCancel={onUndoCancel}
              timeZone={timeZone}
              requestsById={requestsById}
              seriesProgress={seriesProgress}
            />
          </motion.aside>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

function BookingAssignForm({
  staff,
  staffLoading = false,
  assignTo,
  staffId,
  disabled,
  assignmentDate,
  startTime,
  endTime,
  timeZone,
  onAssignToChange,
  onStaffIdChange,
  onCancel,
  onSubmit,
}: {
  staff: StaffSummary[];
  staffLoading?: boolean;
  assignTo: "owner" | "staff" | null;
  staffId: string;
  disabled: boolean;
  assignmentDate: string | null;
  startTime: string | null;
  endTime: string | null;
  timeZone?: string | null;
  onAssignToChange: (value: "owner" | "staff") => void;
  onStaffIdChange: (value: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const { user } = useAuth();
  const { leaveRequests } = useLeaveRequests();
  const ownerAvatar = staffAvatarUrl({
    id: user?.uid ?? "owner",
    fullName: user?.displayName ?? "Business owner",
    email: user?.email ?? "",
  });

  const blockedLabels = useMemo(() => {
    return buildStaffAssignmentBlockMap(
      staff,
      leaveRequests,
      assignmentDate,
      startTime,
      endTime,
      timeZone,
    );
  }, [leaveRequests, staff, assignmentDate, startTime, endTime, timeZone]);

  useEffect(() => {
    if (staffId && blockedLabels[staffId]) onStaffIdChange("");
  }, [staffId, blockedLabels, onStaffIdChange]);

  return (
    <section className="rounded-xl border border-primary/30 bg-primary/5 p-4">
      <p className="font-display text-[14px] font-semibold text-on-surface">
        Assign this job
      </p>
      <p className="mt-1 font-body text-[12px] text-on-surface-variant">
        Choose who will run the booked work. This is separate from the
        inspection and quotation.
      </p>

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => onAssignToChange("owner")}
          className={`flex items-center gap-3 rounded-lg border p-3 text-left transition-colors ${
            assignTo === "owner"
              ? "border-primary bg-white ring-1 ring-primary/30"
              : "border-outline-variant/60 bg-surface-container-lowest hover:border-primary/40"
          }`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={ownerAvatar}
            alt=""
            className="h-11 w-11 shrink-0 rounded-full border-2 border-white bg-surface-container-low object-cover shadow-sm ring-1 ring-outline-variant/30"
          />
          <span className="min-w-0 flex-1">
            <span className="block font-body text-[13px] font-semibold text-on-surface">
              Assign to me
            </span>
            <span className="block truncate font-body text-[11px] text-on-surface-variant">
              {user?.displayName ?? user?.email ?? "Business owner"}
            </span>
          </span>
          <span
            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 ${
              assignTo === "owner"
                ? "border-primary bg-primary text-on-primary"
                : "border-stone-300 bg-transparent"
            }`}
            aria-hidden
          >
            {assignTo === "owner" ? (
              <span className="material-symbols-outlined text-[14px]">check</span>
            ) : null}
          </span>
        </button>
        <button
          type="button"
          onClick={() => onAssignToChange("staff")}
          className={`flex items-start gap-3 rounded-lg border p-3 text-left transition-colors ${
            assignTo === "staff"
              ? "border-primary bg-white ring-1 ring-primary/30"
              : "border-outline-variant/60 bg-surface-container-lowest hover:border-primary/40"
          }`}
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <span className="material-symbols-outlined text-[20px]">
              groups
            </span>
          </span>
          <span>
            <span className="block font-body text-[13px] font-semibold text-on-surface">
              Assign a team member
            </span>
            <span className="block font-body text-[11px] text-on-surface-variant">
              Pick from your active team.
            </span>
          </span>
        </button>
      </div>

      {assignTo === "staff" ? (
        <div className="mt-3">
          <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
            Choose a team member
          </p>
          {staffLoading ? (
            <p className="mt-2 flex items-center gap-2 rounded-lg border border-outline-variant/60 bg-surface-container-low px-3 py-2 font-body text-[13px] text-on-surface-variant">
              <span className="material-symbols-outlined animate-spin text-[18px] text-primary">
                progress_activity
              </span>
              Loading team members…
            </p>
          ) : staff.length === 0 ? (
            <p className="mt-2 rounded-lg border border-dashed border-outline-variant/60 bg-surface-container-low px-3 py-2 font-body text-[13px] text-on-surface-variant">
              No active staff members yet. Add team members from the Team
              page.
            </p>
          ) : (
            <div className="mt-2">
              <StaffMemberPicker
                staff={staff}
                value={staffId}
                disabled={disabled}
                blockedLabels={blockedLabels}
                onChange={onStaffIdChange}
              />
            </div>
          )}
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={disabled}
          className="rounded-lg border border-outline-variant px-4 py-2 font-body text-[13px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low disabled:cursor-not-allowed disabled:opacity-60"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onSubmit}
          disabled={disabled}
          className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 font-body text-[13px] font-semibold text-on-primary transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span className="material-symbols-outlined text-[18px]">person_add</span>
          Assign member
        </button>
      </div>
    </section>
  );
}

function BookingPreviewContent({
  booking,
  staff,
  staffLoading,
  onReloadStaff,
  onClose,
  onUpdated,
  onDelete,
  onCancel,
  onMarkMissed,
  onUndoCancel,
  timeZone,
  requestsById,
  seriesProgress,
}: {
  booking: BookingDetail;
  staff: StaffSummary[];
  staffLoading: boolean;
  onReloadStaff: () => Promise<void>;
  onClose: () => void;
  onUpdated: (next: BookingDetail) => void;
  onDelete: () => void;
  onCancel: () => void;
  onMarkMissed: () => void;
  onUndoCancel: () => void;
  seriesProgress?: SeriesProgress | null;
  timeZone?: string | null;
  requestsById: ReadonlyMap<string, InspectionRequestDetail>;
}) {
  const displayBooking = useMemo(
    () => bookingForCalendar(booking, requestsById),
    [booking, requestsById],
  );
  const scheduleDays = useMemo(
    () => bookingScheduleDays(displayBooking),
    [displayBooking],
  );
  const requestedTimes = requestsById.get(booking.inspectionRequestId)?.jobPreferredSlots ?? [];
  const { user } = useAuth();
  const [mode, setMode] = useState<PreviewMode>("review");
  const [assignTo, setAssignTo] = useState<"owner" | "staff" | null>(null);
  const [staffId, setStaffId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copyDataOpen, setCopyDataOpen] = useState(false);
  const copySections = useMemo(() => jobCopySections(booking), [booking]);

  useEffect(() => {
    if (mode === "assign") {
      void onReloadStaff();
    }
  }, [mode, onReloadStaff]);

  const title = bookingTitle(booking);
  const displayPhone = formatAuPhoneDisplay(booking.customer.phone);
  const phoneHref = formatAuPhoneTelHref(booking.customer.phone);
  const emailHref = booking.customer.email
    ? `mailto:${booking.customer.email}`
    : null;
  const canAssign = booking.status === "scheduled";
  const invoiceHref = booking.quotation?.id
    ? `/dashboard/invoices?quotation=${encodeURIComponent(booking.quotation.id)}`
    : null;
  const canCreateInvoice =
    booking.status === "scheduled" &&
    Boolean(invoiceHref) &&
    booking.quotation?.status === "sent" &&
    booking.quotation.customerDecision !== "rejected";
  const canEdit =
    booking.status !== "cancelled" &&
    booking.status !== "completed" &&
    booking.status !== "missed";

  async function submitAssign() {
    if (!user) return;
    if (!assignTo) {
      setActionError("Pick who should run this job.");
      return;
    }
    if (assignTo === "staff" && !staffId) {
      setActionError("Choose a team member to assign.");
      return;
    }

    setSubmitting(true);
    setActionError(null);
    try {
      const token = await user.getIdToken();
      const response = await fetch(`/api/jobs/${booking.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: "assign",
          assignTo,
          staffId: assignTo === "staff" ? staffId : undefined,
        }),
      });
      const data = (await response.json()) as {
        ok?: boolean;
        error?: string;
        booking?: BookingDetail;
      };
      if (!response.ok || !data.ok || !data.booking) {
        throw new Error(data.error ?? "Could not assign this booking.");
      }
      onUpdated(data.booking);
      setMode("review");
      setAssignTo(null);
      setStaffId("");
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Could not assign this booking.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-outline-variant/60 px-4 py-4 sm:px-5">
        <div className="min-w-0 flex-1">
          <p className="font-body text-[12px] font-bold uppercase tracking-wider text-on-surface-variant">
            Job preview
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-1 font-mono text-[11px] font-semibold text-primary">
              {displayBookingCode(booking)}
            </span>
            <BookingStatusPill status={booking.status} />
            <RecurringVisitPills booking={booking} progress={seriesProgress} />
            <NdisVisitScopeChip scope={booking.ndisScope} />
          </div>
          <h3 className="mt-2 font-display text-[20px] font-semibold text-on-surface">
            {title}
          </h3>
          <p className="mt-1 font-body text-[12px] text-on-surface-variant">
            Created {formatWhen(booking.createdAt, timeZone)}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close preview"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-on-surface-variant transition-colors hover:bg-surface-container-high hover:text-on-surface"
        >
          <span className="material-symbols-outlined text-[22px]">close</span>
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-4 py-3 sm:space-y-3 sm:px-5">
        {mode === "assign" ? (
          <BookingAssignForm
            staff={staff}
            staffLoading={staffLoading}
            assignTo={assignTo}
            staffId={staffId}
            disabled={submitting}
            assignmentDate={booking.scheduledSlot?.date ?? null}
            startTime={booking.scheduledStartTime}
            endTime={booking.scheduledEndTime}
            timeZone={timeZone}
            onAssignToChange={setAssignTo}
            onStaffIdChange={setStaffId}
            onCancel={() => {
              setMode("review");
              setActionError(null);
            }}
            onSubmit={() => void submitAssign()}
          />
        ) : (
          <>
        <SeriesDetailsPanel
          booking={booking}
          progress={seriesProgress}
          timeZone={timeZone}
        />
        <section className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest p-3">
          <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
            Customer
          </p>
          <p className="mt-0.5 font-display text-[15px] font-semibold text-on-surface">
            {booking.customer.fullName}
          </p>
          <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
            <a
              href={phoneHref ?? "#"}
              className="inline-flex items-center gap-1.5 rounded-lg border border-outline-variant/60 bg-surface-container-low px-2.5 py-1.5 font-body text-[13px] text-on-surface transition-colors hover:bg-surface-container"
            >
              <span className="material-symbols-outlined text-[16px] text-primary">
                call
              </span>
              {displayPhone || "—"}
            </a>
            <a
              href={emailHref ?? "#"}
              className="inline-flex items-center gap-1.5 rounded-lg border border-outline-variant/60 bg-surface-container-low px-2.5 py-1.5 font-body text-[13px] text-on-surface transition-colors hover:bg-surface-container"
            >
              <span className="material-symbols-outlined text-[16px] text-primary">
                mail
              </span>
              <span className="truncate">{booking.customer.email || "—"}</span>
            </a>
          </div>
          <p className="mt-2 inline-flex items-start gap-1.5 font-body text-[13px] leading-snug text-on-surface">
            <span className="material-symbols-outlined material-symbols-filled mt-0.5 text-[16px] text-primary">
              location_on
            </span>
            {formatAddressForDisplay(booking.address)}
          </p>
        </section>

        {booking.requestType === "existing_service" ? (
          <section className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest p-3">
            <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
              Service
            </p>
            <p className="mt-0.5 font-display text-[15px] font-semibold text-on-surface">
              {booking.serviceName ?? "—"}
            </p>
            {booking.serviceBusinessType ? (
              <p className="mt-0.5 font-body text-[12px] text-on-surface-variant">
                {booking.serviceBusinessType}
              </p>
            ) : null}
          </section>
        ) : (
          <section className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest p-3">
            <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
              Custom quote request
            </p>
            <p className="mt-0.5 font-display text-[15px] font-semibold text-on-surface">
              {booking.customRequest?.title ?? "—"}
            </p>
            {booking.customRequest?.description ? (
              <p className="mt-1.5 whitespace-pre-line font-body text-[13px] leading-relaxed text-on-surface-variant">
                {booking.customRequest.description}
              </p>
            ) : null}
          </section>
        )}

        {requestedTimes.some((slot) => slot.startTime || slot.endTime) ? (
          <section className="space-y-2 rounded-xl border border-outline-variant/60 p-3">
            <h3 className="text-sm font-semibold">Customer preferred times</h3>
            <ScheduleSlotsList slots={requestedTimes} category="job" timeZone={timeZone} />
          </section>
        ) : null}
        <NdisVisitScopeCard booking={booking} onUpdated={onUpdated} />
        <NdisVisitEvidenceCard key={booking.id} booking={booking} />

        {scheduleDays.length > 0 ? (
          <section className="rounded-xl border border-primary/25 bg-primary/5 p-3">
            <p className="font-body text-[11px] font-bold uppercase tracking-wider text-primary">
              Schedule
              {scheduleDays.length > 1
                ? ` · ${scheduleDays.length} days`
                : null}
            </p>
            <div
              className={
                scheduleDays.length > 1
                  ? "mt-2 max-h-56 space-y-2 overflow-y-auto overscroll-contain pr-1 [scrollbar-gutter:stable]"
                  : "mt-2 space-y-2"
              }
            >
              {scheduleDays.map((day, index) => {
                const dayWindow = formatVisitWindow(day.startTime, day.endTime);
                const dayEstimate =
                  isClockTime(day.startTime) && isClockTime(day.endTime)
                    ? formatEstimatedMinutes(
                        estimateMinutesFromTimeRange(
                          day.startTime,
                          day.endTime,
                        ),
                      )
                    : index === 0
                      ? formatEstimatedMinutes(
                          booking.estimatedDurationMinutes,
                        )
                      : null;

                return (
                  <div
                    key={day.date}
                    className="rounded-xl border border-primary/20 bg-surface-container-lowest p-3"
                  >
                    {scheduleDays.length > 1 ? (
                      <p className="font-body text-[10px] font-bold uppercase tracking-wider text-primary">
                        Day {index + 1}
                      </p>
                    ) : null}
                    <p
                      className={`flex items-center gap-1.5 font-body text-[13px] font-semibold text-on-surface ${
                        scheduleDays.length > 1 ? "mt-1" : ""
                      }`}
                    >
                      <span className="material-symbols-outlined text-[16px] text-primary">
                        event
                      </span>
                      {formatSlotDate(day.date, timeZone)}
                      {dayWindow ? null : (
                        <>
                          {" · "}
                          {TIME_RANGE_LABELS[day.slot.timeRange]}
                        </>
                      )}
                    </p>
                    {dayWindow ? (
                      <p className="mt-2 flex items-center gap-1.5 font-body text-[12px] font-semibold text-emerald-800">
                        <span className="material-symbols-outlined text-[14px] text-emerald-700">
                          schedule
                        </span>
                        {dayWindow}
                      </p>
                    ) : null}
                    {dayEstimate ? (
                      <p className="mt-2 flex items-center gap-1.5 font-body text-[12px] text-on-surface-variant">
                        <span className="material-symbols-outlined text-[14px] text-primary">
                          timelapse
                        </span>
                        Estimated {dayEstimate} on site
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        <JobInstructionsDisplay
          description={booking.jobInstructionsDescription}
          tasks={booking.jobInstructionsTasks}
        />

        {canAssign ? (
          <section className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
                  Assigned member
                </p>
                {booking.assignedTo ? (
                  <>
                    <p className="mt-1 flex items-center gap-2 font-body text-[14px] font-semibold text-on-surface">
                      <span className="material-symbols-outlined text-[18px] text-primary">
                        person
                      </span>
                      {booking.assignedTo.name}
                    </p>
                    {booking.assignedTo.email ? (
                      <p className="mt-0.5 font-body text-[12px] text-on-surface-variant">
                        {booking.assignedTo.email}
                      </p>
                    ) : null}
                  </>
                ) : (
                  <p className="mt-1 flex items-center gap-2 font-body text-[13px] font-semibold text-amber-800">
                    <span className="material-symbols-outlined text-[18px]">
                      person_off
                    </span>
                    No one assigned yet
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setActionError(null);
                  setMode("assign");
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-primary/30 bg-primary/10 px-3 py-1.5 font-body text-[12px] font-semibold text-primary transition-colors hover:bg-primary/15"
              >
                <span className="material-symbols-outlined text-[16px]">
                  {booking.assignedTo ? "swap_horiz" : "person_add"}
                </span>
                {booking.assignedTo ? "Change" : "Assign"}
              </button>
            </div>
          </section>
        ) : booking.assignedTo ? (
          <section className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest p-3">
            <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
              Assigned to
            </p>
            <p className="mt-1 flex items-center gap-2 font-body text-[14px] font-semibold text-on-surface">
              <span className="material-symbols-outlined text-[18px] text-primary">
                person
              </span>
              {booking.assignedTo.name}
            </p>
            {booking.assignedTo.email ? (
              <p className="mt-0.5 font-body text-[12px] text-on-surface-variant">
                {booking.assignedTo.email}
              </p>
            ) : null}
          </section>
        ) : null}

        {booking.status === "missed" ? (
          <MissedVisitSection
            key={booking.id}
            booking={booking}
            timeZone={timeZone}
            onUpdated={onUpdated}
          />
        ) : null}

        {booking.quotation ? (
          <section className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest p-3">
            <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
              Quotation
            </p>
            <div className="mt-2 rounded-xl border border-outline-variant/60 bg-surface-container-low p-3">
              <p className="font-mono text-[11px] font-semibold tracking-wide text-primary">
                {displayQuotationCode(booking.quotation)}
              </p>
              <p className="mt-1 font-numeric text-[15px] font-semibold text-on-surface">
                {formatAud(booking.quotation.finalPriceAud)}
              </p>
              {booking.quotation.pdfUrl ? (
                <a
                  href={booking.quotation.pdfUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-flex items-center gap-1.5 font-body text-[12px] font-semibold text-primary transition-colors hover:text-primary/80"
                >
                  <span className="material-symbols-outlined text-[16px]">
                    picture_as_pdf
                  </span>
                  View PDF
                </a>
              ) : null}
              {canCreateInvoice && invoiceHref ? (
                <Link
                  href={invoiceHref}
                  onClick={onClose}
                  className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2.5 font-body text-[13px] font-semibold text-on-primary transition-colors hover:bg-primary/90"
                >
                  <span className="material-symbols-outlined text-[18px]">
                    receipt_long
                  </span>
                  Create invoice
                </Link>
              ) : null}
            </div>
          </section>
        ) : null}

        {booking.beforeImageUrls.length > 0 ||
        booking.afterImageUrls.length > 0 ? (
          <section className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest p-3">
            <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
              Completion photos
            </p>
            {booking.beforeImageUrls.length > 0 ? (
              <div className="mt-3">
                <p className="font-body text-[12px] font-semibold text-on-surface">
                  Before
                </p>
                <ul className="mt-2 flex flex-wrap gap-2">
                  {booking.beforeImageUrls.map((url) => (
                    <li key={url}>
                      <a
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block overflow-hidden rounded-lg border border-outline-variant/60"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={url}
                          alt="Before work"
                          className="h-20 w-20 object-cover"
                        />
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {booking.afterImageUrls.length > 0 ? (
              <div className="mt-3">
                <p className="font-body text-[12px] font-semibold text-on-surface">
                  After
                </p>
                <ul className="mt-2 flex flex-wrap gap-2">
                  {booking.afterImageUrls.map((url) => (
                    <li key={url}>
                      <a
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block overflow-hidden rounded-lg border border-outline-variant/60"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={url}
                          alt="After work"
                          className="h-20 w-20 object-cover"
                        />
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        ) : null}

        {booking.ownerNote ? (
          <section className="rounded-xl border border-outline-variant/40 bg-surface-container-low px-3 py-2.5">
            <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
              Note for customer
            </p>
            <p className="mt-1 font-body text-body-md text-on-surface">
              {booking.ownerNote}
            </p>
          </section>
        ) : null}

        <section className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest p-3">
          <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
            Linked visit
          </p>
          <Link
            href={`/dashboard/requests?request=${booking.inspectionRequestId}`}
            onClick={onClose}
            className="mt-2 flex items-center gap-2 rounded-lg border border-outline-variant/60 bg-surface-container-low px-3 py-2.5 font-body text-[13px] font-semibold text-primary transition-colors hover:bg-surface-container"
          >
            <span className="material-symbols-outlined text-[18px]">
              event_available
            </span>
            <InspectionRequestCode
              request={{
                id: booking.inspectionRequestId,
                requestCode: booking.inspectionRequestCode,
              }}
              className="font-mono text-[13px] font-semibold text-primary"
            />
          </Link>
        </section>
          </>
        )}

        {actionError ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 font-body text-[13px] text-rose-700"
          >
            {actionError}
          </div>
        ) : null}

        {mode === "review" ? (
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => setCopyDataOpen(true)}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-outline-variant/60 bg-white px-4 py-3 font-body text-[14px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low"
            >
              <span className="material-symbols-outlined text-[20px]">
                content_copy
              </span>
              Copy data
            </button>
            {canEdit ? (
              <Link
                href={`/dashboard/jobs?edit=${encodeURIComponent(booking.id)}`}
                onClick={onClose}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 font-body text-[14px] font-semibold text-primary transition-colors hover:bg-primary/10"
              >
                <span className="material-symbols-outlined text-[20px]">
                  edit_calendar
                </span>
                Edit job
              </Link>
            ) : null}
            {booking.status === "cancelled" ? (
              <button
                type="button"
                onClick={onUndoCancel}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 font-body text-[14px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-100"
              >
                <span className="material-symbols-outlined text-[20px]">undo</span>
                Undo cancellation
              </button>
            ) : canCancelBooking(booking) ? (
              <>
                <button
                  type="button"
                  onClick={onCancel}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 font-body text-[14px] font-semibold text-amber-800 transition-colors hover:bg-amber-100"
                >
                  <span className="material-symbols-outlined text-[20px]">
                    cancel
                  </span>
                  Cancel job
                </button>
                {canMarkMissed(booking) ? (
                  <button
                    type="button"
                    onClick={onMarkMissed}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 font-body text-[14px] font-semibold text-rose-800 transition-colors hover:bg-rose-100"
                  >
                    <span className="material-symbols-outlined text-[20px]">
                      event_busy
                    </span>
                    Mark missed
                  </button>
                ) : null}
              </>
            ) : null}
            <button
              type="button"
              onClick={onDelete}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 font-body text-[14px] font-semibold text-rose-700 transition-colors hover:bg-rose-100"
            >
              <span className="material-symbols-outlined text-[20px]">delete</span>
              {booking.seriesId || booking.recurrence ? "Delete series" : "Delete job"}
            </button>
          </div>
        ) : null}
      </div>
      <CopyDataModal
        open={copyDataOpen}
        title="Copy job data"
        sections={copySections}
        onClose={() => setCopyDataOpen(false)}
        onCopy={async (selectedIds) => {
          const text = formatJobCopyText(booking, selectedIds, timeZone);
          if (!text.trim()) {
            throw new Error("Nothing to copy for the selected sections.");
          }
          await copyTextToClipboard(text);
        }}
      />
    </div>
  );
}

export function JobsBoard({
  initialJobId = null,
  initialCallRequestId = null,
}: {
  initialJobId?: string | null;
  initialCallRequestId?: string | null;
}) {
  const { status: authStatus, user, role, businessId } = useAuth();
  const profile = useBusinessProfile();
  const { bookings, loading, error } = useBookings();
  const { requests } = useInspectionRequests();
  const { staff, loading: staffLoading, reload: reloadStaff } =
    useBusinessStaffSummary();
  const requestsById = useMemo(
    () => new Map(requests.map((request) => [request.id, request])),
    [requests],
  );
  const [selectedId, setSelectedId] = useState<string | null>(initialJobId);
  const [pendingJobId, setPendingJobId] = useState<string | null>(initialCallRequestId);
  const [callJobsFeed, setCallJobsFeed] = useState<{
    businessId: string;
    requests: InspectionRequestDetail[];
    error?: boolean;
  } | null>(null);
  const pageVisible = usePageVisible();
  useEffect(() => {
    if (!user || role !== "business_owner" || !businessId || !pageVisible) return;
    return subscribePendingCallJobs(
      businessId,
      (requests) => setCallJobsFeed({ businessId, requests }),
      () => setCallJobsFeed({ businessId, requests: [], error: true }),
    );
  }, [user, role, businessId, pageVisible]);
  const [resolvedCallJobIds, setResolvedCallJobIds] = useState<string[]>([]);
  const [filter, setFilter] = useState<JobsFilter>("active");
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<BookingDetail | null>(null);
  const deleteSeries = Boolean(deleteTarget?.seriesId || deleteTarget?.recurrence);
  const [deleteCallJobTarget, setDeleteCallJobTarget] = useState<InspectionRequestDetail | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<BookingDetail | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [missedTarget, setMissedTarget] = useState<BookingDetail | null>(null);
  const [missedReason, setMissedReason] = useState("");
  const [missedFollowUp, setMissedFollowUp] = useState("");
  const [missedOwnerUid, setMissedOwnerUid] = useState("");
  const [missedDue, setMissedDue] = useState("");
  const [missing, setMissing] = useState(false);
  const [missedError, setMissedError] = useState<string | null>(null);
  const [localBookingState, setLocalBookingState] = useState<{
    source: BookingDetail[];
    bookings: BookingDetail[];
  } | null>(
    null,
  );

  const displayBookings =
    localBookingState?.source === bookings
      ? localBookingState.bookings
      : bookings;
  const callJobs = callJobsFeed?.businessId === businessId ? callJobsFeed : null;
  const pendingCallJobs = (callJobs?.requests ?? []).filter((request) =>
    request.status === "completed" &&
    request.bookingStatus === "awaiting" &&
    !request.bookingId &&
    !resolvedCallJobIds.includes(request.id) &&
    !displayBookings.some((booking) => booking.inspectionRequestId === request.id),
  );
  const groupedBookings = useMemo(() => {
    const groups = displayBookings.reduce(
      (groups, booking) => {
        if (booking.status === "completed") {
          groups.completed.push(booking);
        } else if (booking.status === "cancelled") {
          groups.cancelled.push(booking);
        } else if (booking.status === "missed") {
          groups.missed.push(booking);
        } else {
          groups.active.push(booking);
        }
        return groups;
      },
      {
        active: [] as BookingDetail[],
        completed: [] as BookingDetail[],
        cancelled: [] as BookingDetail[],
        missed: [] as BookingDetail[],
      },
    );
    return {
      active: uniqueJobsForBoard(sortBookingsBySchedule(groups.active)),
      completed: uniqueJobsForBoard(sortBookingsBySchedule(groups.completed)),
      cancelled: uniqueJobsForBoard(sortBookingsBySchedule(groups.cancelled)),
      missed: uniqueJobsForBoard(sortBookingsBySchedule(groups.missed)),
    };
  }, [displayBookings]);
  const timeZone = profile?.timezone;

  // Built from the unfiltered list so completed and cancelled visits count
  // toward a series' progress even while the Active tab is showing.
  const seriesProgressById = useMemo(
    () => buildSeriesProgress(displayBookings, timeZone),
    [displayBookings, timeZone],
  );

  const selected = useMemo(
    () => displayBookings.find((booking) => booking.id === selectedId) ?? null,
    [displayBookings, selectedId],
  );
  const activeFilter: JobsFilter =
    selectedId === initialJobId && selected
      ? selected.status === "completed"
        ? "completed"
        : selected.status === "cancelled"
          ? "cancelled"
          : selected.status === "missed"
            ? "missed"
            : filter
      : filter;
  const visibleBookings = groupedBookings[activeFilter];

  function handleBookingUpdated(next: BookingDetail) {
    setLocalBookingState((current) => {
      const base =
        current?.source === bookings ? current.bookings : bookings;
      return {
        source: bookings,
        bookings: base.map((booking) =>
          booking.id === next.id ? next : booking,
        ),
      };
    });
  }

  function handleFilterChange(nextFilter: JobsFilter) {
    setFilter(nextFilter);
    setSelectedId(null);
  }

  async function confirmDeleteJob() {
    const target = deleteCallJobTarget ?? deleteTarget;
    if (!user || !target || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const token = await user.getIdToken();
      const id = encodeURIComponent(target.id);
      const response = await fetch(
        deleteCallJobTarget
          ? `/api/requests/${id}?kind=pending-call-job`
          : `/api/jobs/${id}${deleteSeries ? "?scope=series" : ""}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      const data = (await response.json()) as { ok?: boolean; error?: string; deletedIds?: string[] };
      if (!response.ok || !data.ok) {
        throw new Error(data.error ?? "Could not delete job.");
      }
      if (deleteCallJobTarget) {
        setResolvedCallJobIds((ids) => [...ids, target.id]);
        if (pendingJobId === target.id) setPendingJobId(null);
        setDeleteCallJobTarget(null);
        return;
      }
      const deletedIds = new Set(data.deletedIds ?? [target.id]);
      setLocalBookingState((current) => {
        const base =
          current?.source === bookings ? current.bookings : bookings;
        return {
          source: bookings,
          bookings: base.filter((entry) => !deletedIds.has(entry.id)),
        };
      });
      if (selectedId && deletedIds.has(selectedId)) {
        setSelectedId(null);
      }
      setDeleteTarget(null);
    } catch (deleteErr) {
      if (deleteCallJobTarget) setDeleteCallJobTarget(null);
      setDeleteError(
        deleteErr instanceof Error ? deleteErr.message : "Could not delete job.",
      );
    } finally {
      setDeleting(false);
    }
  }

  async function confirmCancelJob() {
    if (!user || !cancelTarget) return;
    setCancelling(true);
    setCancelError(null);
    try {
      const token = await user.getIdToken();
      const response = await fetch(
        `/api/jobs/${encodeURIComponent(cancelTarget.id)}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ action: "cancel" }),
        },
      );
      const data = (await response.json()) as {
        ok?: boolean;
        error?: string;
        booking?: BookingDetail;
      };
      if (!response.ok || !data.ok || !data.booking) {
        throw new Error(data.error ?? "Could not cancel job.");
      }
      handleBookingUpdated(data.booking);
      setCancelTarget(null);
    } catch (cancelErr) {
      setCancelError(
        cancelErr instanceof Error ? cancelErr.message : "Could not cancel job.",
      );
    } finally {
      setCancelling(false);
    }
  }

  const missedOwners = useFollowUpOwners(Boolean(missedTarget));
  const missedToday = businessTodayIso(timeZone);
  const suggestedOwner = defaultFollowUpOwner(missedOwners.owners, missedOwners.currentUid);
  // Until someone picks, suggest the person recording it (or the owner).
  const chosenMissedOwner = missedOwnerUid || suggestedOwner;
  const missedProblem = missedTarget
    ? missedReasonProblem(missedReason) ??
      (chosenMissedOwner ? null : "Choose who follows up.") ??
      followUpDueProblem(missedDue, missedToday)
    : null;

  function openMissedDialog(booking: BookingDetail) {
    setMissedTarget(booking);
    setMissedReason("");
    setMissedFollowUp("");
    setMissedOwnerUid("");
    setMissedDue(defaultFollowUpDue(timeZone));
    setMissedError(null);
  }

  async function confirmMissedJob() {
    if (!user || !missedTarget) return;
    setMissing(true);
    setMissedError(null);
    try {
      const token = await user.getIdToken();
      const response = await fetch(
        `/api/jobs/${encodeURIComponent(missedTarget.id)}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: "mark_missed",
            reason: missedReason,
            followUp: missedFollowUp,
            followUpOwnerUid: chosenMissedOwner,
            followUpDue: missedDue,
          }),
        },
      );
      const data = (await response.json()) as {
        ok?: boolean;
        error?: string;
        booking?: BookingDetail;
      };
      if (!response.ok || !data.ok || !data.booking) {
        throw new Error(data.error ?? "Could not mark the visit missed.");
      }
      handleBookingUpdated(data.booking);
      setMissedTarget(null);
    } catch (missedErr) {
      setMissedError(
        missedErr instanceof Error
          ? missedErr.message
          : "Could not mark the visit missed.",
      );
    } finally {
      setMissing(false);
    }
  }

  async function undoCancelJob(booking: BookingDetail) {
    if (!user) return;
    setCancelError(null);
    try {
      const token = await user.getIdToken();
      const response = await fetch(
        `/api/jobs/${encodeURIComponent(booking.id)}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ action: "undo_cancel" }),
        },
      );
      const data = (await response.json()) as {
        ok?: boolean;
        error?: string;
        booking?: BookingDetail;
      };
      if (!response.ok || !data.ok || !data.booking) {
        throw new Error(data.error ?? "Could not restore job.");
      }
      handleBookingUpdated(data.booking);
    } catch (undoErr) {
      setCancelError(
        undoErr instanceof Error ? undoErr.message : "Could not restore job.",
      );
    }
  }

  const addJobModal = (
    <AddInspectionModal
      open={addModalOpen}
      variant="job"
      onClose={() => setAddModalOpen(false)}
      onCreated={(jobId) => {
        setAddModalOpen(false);
        if (jobId) setSelectedId(jobId);
      }}
    />
  );

  if (authStatus === "loading" || loading ||
      (pageVisible && user && role === "business_owner" && businessId && !callJobs)) {
    return (
      <>
        <div className="space-y-3">
          {[0, 1].map((idx) => (
            <div
              key={idx}
              className="h-28 animate-pulse rounded-xl border border-outline-variant/40 bg-surface-container-lowest"
            />
          ))}
        </div>
        {addJobModal}
      </>
    );
  }

  if (error) {
    return (
      <>
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 font-body text-[13px] text-rose-700"
        >
          {error}
        </div>
        {addJobModal}
      </>
    );
  }

  if (displayBookings.length === 0 && pendingCallJobs.length === 0 && !callJobs?.error) {
    return (
      <>
        <div className="mb-4 flex justify-end">
          <button
            type="button"
            onClick={() => setAddModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2.5 font-body text-[13px] font-semibold text-on-primary shadow-sm transition-colors hover:bg-primary/90"
          >
            <span className="material-symbols-outlined text-[14px] leading-none">
              add
            </span>
            Add job
          </button>
        </div>
        <div className="rounded-xl border border-dashed border-outline-variant/60 bg-surface-container-lowest px-6 py-14 text-center sm:rounded-2xl sm:py-16">
          <span className="material-symbols-outlined text-[40px] text-outline-variant">
            assignment
          </span>
          <p className="mt-4 font-display text-[20px] font-semibold text-on-surface">
            No jobs yet
          </p>
          <p className="mx-auto mt-2 max-w-md font-body text-[14px] leading-relaxed text-on-surface-variant">
            Add a job directly when work is already agreed, or create one from a
            completed request and quotation.
          </p>
          <button
            type="button"
            onClick={() => setAddModalOpen(true)}
            className="mt-6 inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 font-body text-[14px] font-semibold text-on-primary transition-colors hover:bg-primary/90"
          >
            <span className="material-symbols-outlined text-[20px]">
              handyman
            </span>
            Add job
          </button>
        </div>
        {addJobModal}
      </>
    );
  }

  return (
    <>
      <div className="mb-3">
        <CareplusCaptureShortcut context="Use when a visit raises a safety or quality issue" />
      </div>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="font-body text-[12px] text-on-surface-variant sm:flex-1">
          {groupedBookings.active.length} active ·{" "}
          {pendingCallJobs.length > 0 ? `${pendingCallJobs.length} awaiting scheduling · ` : ""}
          {groupedBookings.completed.length} completed ·{" "}
          {groupedBookings.cancelled.length} cancelled · tap a card to open the
          side preview
        </p>
        <div className="flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:flex-row">
          <button
            type="button"
            onClick={() => setAddModalOpen(true)}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-2.5 font-body text-[13px] font-semibold text-on-primary shadow-sm transition-colors hover:bg-primary/90 sm:w-auto"
          >
            <span className="material-symbols-outlined text-[14px] leading-none">
              add
            </span>
            Add job
          </button>
        </div>
      </div>

      <div
        role="tablist"
        aria-label="Filter jobs"
        className="mb-4 flex gap-1 overflow-x-auto rounded-xl border border-outline-variant/60 bg-surface-container-low p-1"
      >
        {JOB_TABS.map((tab) => {
          const selectedTab = activeFilter === tab.id;
          const count = groupedBookings[tab.id].length;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selectedTab}
              onClick={() => handleFilterChange(tab.id)}
              className={`inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 font-body text-[12px] font-bold transition-colors ${
                selectedTab
                  ? "bg-primary text-on-primary shadow-sm"
                  : "text-on-surface-variant hover:bg-surface-container-lowest hover:text-on-surface"
              }`}
            >
              {tab.label}
              <span
                className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] ${
                  selectedTab
                    ? "bg-on-primary/15 text-on-primary"
                    : "bg-surface-container-lowest text-on-surface-variant"
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {deleteError ? (
        <div
          role="alert"
          className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 font-body text-[13px] text-rose-700"
        >
          {deleteError}
        </div>
      ) : null}

      {cancelError ? (
        <div
          role="alert"
          className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 font-body text-[13px] text-amber-800"
        >
          {cancelError}
        </div>
      ) : null}

      {missedError ? (
        <div
          role="alert"
          className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 font-body text-[13px] text-rose-800"
        >
          {missedError}
        </div>
      ) : null}

      {callJobs?.error ? <p role="alert" className="mb-4">Could not load call jobs awaiting scheduling.</p> : null}
      {activeFilter === "active" && pendingCallJobs.length > 0 ? (
        <section className="mb-4 space-y-3" aria-label="Call jobs awaiting scheduling">
          <h2 className="font-semibold text-on-surface">Call jobs awaiting scheduling</h2>
          {pendingCallJobs.map((request) => (
            <div key={request.id} className="space-y-2 rounded-xl border border-outline-variant/60 p-4">
              <p className="font-semibold">{request.serviceName} · {request.customer.fullName}</p>
              <p className="text-sm text-on-surface-variant">{formatAddressForDisplay(request.address)}</p>
              <ul className="text-sm text-on-surface-variant" aria-label="Customer preferred times">
                {request.jobPreferredSlots.map((slot) => (
                  <li key={`${slot.date}-${slot.timeRange}-${slot.startTime ?? ""}`}>
                    {formatSlotDate(slot.date, timeZone)} · {formatVisitWindow(slot.startTime, slot.endTime) ?? TIME_RANGE_LABELS[slot.timeRange]}
                  </li>
                ))}
              </ul>
              {pendingJobId === request.id ? (
                <ConvertToBookingPanel
                  inspectionRequestId={request.id}
                  minBookingDate={bookingMinDateFromInspection(request, timeZone)}
                  customerJobPreferredSlots={request.jobPreferredSlots}
                  onSuccess={(updated) => {
                    setResolvedCallJobIds((ids) => [...ids, request.id]);
                    setPendingJobId(null);
                    setSelectedId(updated.bookingId);
                  }}
                  onCancel={() => setPendingJobId(null)}
                />
              ) : (
                <div className="flex items-center gap-4">
                  <button type="button" className="font-semibold text-primary" onClick={() => setPendingJobId(request.id)}>
                    Schedule job
                  </button>
                  <button type="button" className="font-semibold text-error" onClick={() => setDeleteCallJobTarget(request)}>
                    Delete
                  </button>
                </div>
              )}
            </div>
          ))}
        </section>
      ) : null}

      {visibleBookings.length > 0 ? (
        <ul className="space-y-3">
          {visibleBookings.map((booking) => (
            <li key={booking.id}>
              <BookingCard
                booking={booking}
                isPreviewOpen={selectedId === booking.id}
                onOpen={() => setSelectedId(booking.id)}
                onDelete={() => setDeleteTarget(booking)}
                onCancel={() => setCancelTarget(booking)}
                onMarkMissed={() => openMissedDialog(booking)}
                onUndoCancel={() => void undoCancelJob(booking)}
                timeZone={timeZone}
                seriesProgress={
                  booking.seriesId
                    ? seriesProgressById.get(booking.seriesId)
                    : null
                }
              />
            </li>
          ))}
        </ul>
      ) : activeFilter === "active" && pendingCallJobs.length > 0 ? null : (
        <section className="rounded-xl border border-dashed border-outline-variant/60 bg-surface-container-lowest px-5 py-8 text-center">
          <p className="font-display text-[17px] font-semibold text-on-surface">
            No {activeFilter} jobs
          </p>
          <p className="mt-1 font-body text-[13px] text-on-surface-variant">
            Jobs for this tab will appear here.
          </p>
        </section>
      )}

      <BookingPreviewDrawer
        booking={selected}
        staff={staff}
        staffLoading={staffLoading}
        onReloadStaff={reloadStaff}
        onClose={() => setSelectedId(null)}
        onUpdated={handleBookingUpdated}
        onDelete={() => {
          if (selected) setDeleteTarget(selected);
        }}
        onCancel={() => {
          if (selected) setCancelTarget(selected);
        }}
        onMarkMissed={() => {
          if (selected) openMissedDialog(selected);
        }}
        onUndoCancel={() => {
          if (selected) void undoCancelJob(selected);
        }}
        timeZone={timeZone}
        requestsById={requestsById}
        seriesProgress={
          selected?.seriesId
            ? seriesProgressById.get(selected.seriesId)
            : null
        }
      />

      <DeleteConfirmModal
        open={deleteTarget !== null || deleteCallJobTarget !== null}
        title={deleteCallJobTarget ? "Delete this call job request?" : deleteSeries ? "Delete this recurring series?" : "Delete this job?"}
        description={
          deleteCallJobTarget
            ? `The call job request for ${deleteCallJobTarget.customer.fullName || "this customer"} and its generated quotation will be permanently removed.`
            : deleteSeries
              ? "Every visit in this recurring series will be permanently removed. Linked requests and quotations will be kept."
            : deleteTarget
            ? `Only ${displayBookingCode(deleteTarget)} for ${
                deleteTarget.customer.fullName || "this customer"
              } will be permanently removed. Any linked request and quotation will be kept. This cannot be undone.`
            : ""
        }
        confirmLabel={deleteCallJobTarget ? "Yes, delete request" : deleteSeries ? "Yes, delete series" : "Yes, delete job"}
        cancelLabel="Keep job"
        onCancel={() => {
          if (!deleting) {
            setDeleteTarget(null);
            setDeleteCallJobTarget(null);
          }
        }}
        onConfirm={() => void confirmDeleteJob()}
        isLoading={deleting}
      />

      <CancelConfirmModal
        open={cancelTarget !== null}
        title="Cancel this job?"
        description={
          cancelTarget ? (
            <>
              <p>
                {displayBookingCode(cancelTarget)} for{" "}
                <span className="font-semibold text-on-surface">
                  {cancelTarget.customer.fullName || "this customer"}
                </span>{" "}
                will move to the Cancelled tab.
              </p>
              <p>
                It stays on record for reference, but can no longer be scheduled
                or completed.
              </p>
            </>
          ) : (
            ""
          )
        }
        confirmLabel="Yes, cancel job"
        cancelLabel="Keep job"
        loadingLabel="Cancelling..."
        onCancel={() => {
          if (!cancelling) setCancelTarget(null);
        }}
        onConfirm={() => void confirmCancelJob()}
        isLoading={cancelling}
      />

      {missedTarget ? (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
          <button
            type="button"
            aria-label="Close dialog"
            onClick={() => {
              if (!missing) setMissedTarget(null);
            }}
            className="absolute inset-0 bg-on-background/50 backdrop-blur-sm"
          />
          <div
            role="dialog"
            aria-modal="true"
            className="relative w-full max-w-[440px] rounded-2xl border border-outline-variant bg-surface-container-lowest p-6 shadow-2xl"
          >
            <h2 className="font-display text-[20px] font-semibold text-on-surface">
              Mark this visit missed?
            </h2>
            <p className="mt-2 font-body text-[13px] text-on-surface-variant">
              {displayBookingCode(missedTarget)} will move to the Missed tab and
              CarePlus will receive a missed-visit record. Choose who follows it up
              and by when.
            </p>
            <label className="mt-4 block font-body text-[12px] text-on-surface-variant">
              Reason
              <textarea
                className="mt-1 min-h-[80px] w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 font-body text-[14px] text-on-surface"
                value={missedReason}
                onChange={(event) => setMissedReason(event.target.value)}
              />
            </label>
            <FollowUpFields
              owners={missedOwners.owners}
              ownersError={missedOwners.error}
              ownerUid={chosenMissedOwner}
              due={missedDue}
              note={missedFollowUp}
              today={missedToday}
              disabled={missing}
              onOwnerChange={setMissedOwnerUid}
              onDueChange={setMissedDue}
              onNoteChange={setMissedFollowUp}
            />
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={missing}
                onClick={() => setMissedTarget(null)}
                className="rounded-lg border border-outline-variant px-4 py-2 font-body text-[13px] font-semibold"
              >
                Keep job
              </button>
              <button
                type="button"
                disabled={missing || Boolean(missedProblem)}
                title={missedProblem ?? undefined}
                onClick={() => void confirmMissedJob()}
                className="rounded-lg bg-rose-600 px-4 py-2 font-body text-[13px] font-semibold text-white disabled:opacity-50"
              >
                {missing ? "Saving…" : "Mark missed"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {addJobModal}
    </>
  );
}
