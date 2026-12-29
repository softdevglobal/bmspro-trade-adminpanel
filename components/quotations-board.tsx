"use client";

import {
  bookingMinDateFromInspection,
  canConvertQuotationToBooking,
  ConvertToBookingPanel,
} from "@/components/convert-to-booking-panel";
import { CopyDataModal } from "@/components/copy-data-modal";
import { DeleteConfirmModal } from "@/components/delete-confirm-modal";
import { DocumentEmailPanel } from "@/components/document-email-panel";
import { FollowUpActionButtons } from "@/components/follow-up-action-buttons";
import { QuotationOwnerDecisionButtons } from "@/components/quotation-owner-decision-buttons";
import { PaymentLinkButton } from "@/components/payment-link-button";
import { InspectionRequestCode } from "@/components/inspection-request-code";
import { QuotationPdfViewerModal } from "@/components/quotation-pdf-viewer-modal";
import { useAuth } from "@/lib/auth/auth-context";
import { useBookings } from "@/lib/bookings/use-bookings";
import {
  repeatingVisitCountForBookingId,
  seriesKeyForBookingId,
  uniqueQuotationsForBoard,
} from "@/lib/bookings/board-grouping";
import { useBusinessModuleSettings } from "@/lib/business/use-business-module-settings";
import { useBusinessProfile } from "@/lib/business/use-business-profile";
import { copyTextToClipboard } from "@/lib/copy-data/clipboard";
import {
  formatQuotationCopyText,
  quotationCopySections,
} from "@/lib/copy-data/format";
import { formatInPlatformTimeZone } from "@/lib/platform/timezone";
import {
  BOOKING_STATUS_LABELS,
  BOOKING_STATUS_TONE,
  type BookingStatus,
} from "@/lib/bookings/types";
import { useInspectionRequests } from "@/lib/inspection/use-inspection-requests";
import type { InspectionRequestDetail } from "@/lib/inspection/types";
import {
  CREATED_SOURCE_LABELS,
  formatAddressForDisplay,
  canAdminProposeJobDates,
  needsAdminJobDateProposal,
  type InspectionRequestCreatedSource,
} from "@/lib/inspection/types";
import { ScheduleSlotsList } from "@/components/schedule-dates-display";
import {
  canCancelQuotation,
  quotationAwaitingCustomerAcceptance,
  quotationHasInvoice,
  quotationJobActionsLocked,
} from "@/lib/quotations/actions";
import { formatAuPhoneDisplay } from "@/lib/phone/au-phone";
import {
  fetchAdminInvoicePdfBytes,
  fetchAdminQuotationPdfBytes,
} from "@/lib/pdf/fetch-admin-document-pdf";
import { pdfBytesToObjectUrl, printPdfBytes } from "@/lib/pdf/print-pdf";
import type { QuotationDetail, QuotationListSummary } from "@/lib/quotations/types";
import { displayBookingCode, displayQuotationCode } from "@/lib/reference-codes";
import { useRegisterRightDrawer } from "@/lib/ui/right-drawer-slot";
import { useOpenFromViewParam } from "@/lib/ui/use-view-param";
import { AnimatePresence, motion } from "framer-motion";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { withAgentName } from "@/lib/ai/agent-identity";
import { useAgentName } from "@/lib/business/use-agent-name";
import { ValueSummaryCards } from "@/components/value-summary-cards";
import {
  isApprovedQuotation,
  isPendingValueQuotation,
  summarizeQuotationValues,
  type QuotationValueSummary,
} from "@/lib/quotations/summary";

function formatAud(value: number | null): string {
  if (value == null) return "—";
  return `Aus $${value.toFixed(2)}`;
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

function jobBoardHref(bookingId: string): string {
  return `/dashboard/jobs?job=${encodeURIComponent(bookingId)}`;
}

type QuotationPreviewMode = "review" | "convert_booking";
type QuotationFilter =
  | "pending"
  | "completed"
  | "all"
  | QuotationDetail["status"];

const QUOTATION_TABS: { id: QuotationFilter; label: string }[] = [
  { id: "pending", label: "Pending" },
  { id: "draft", label: "Draft" },
  { id: "sent", label: "Sent" },
  { id: "completed", label: "Completed" },
  { id: "cancelled", label: "Cancelled" },
  { id: "all", label: "All" },
];
const QUOTATION_SUMMARY_PAGE_SIZE = 25;

function quotationFromListSummary(summary: QuotationListSummary): QuotationDetail {
  return {
    ...summary,
    lineItems: [],
    subtotalAud: summary.finalPriceAud,
    balanceDueAud: summary.finalPriceAud,
    notes: null,
    paymentInstructions: null,
    termsAndConditions: null,
    discountAud: 0,
    gstPricing: "exclusive",
    depositRequest: null,
    depositPayment: null,
    validUntil: null,
    imageUrls: [],
    pdfUrl: null,
    cancelledFromStatus: null,
    customerDecisionAt: null,
  };
}

function isCompletedQuotation(quotation: QuotationDetail): boolean {
  return quotationHasInvoice(quotation);
}

function isPendingQuotation(quotation: QuotationDetail): boolean {
  return quotation.status !== "cancelled" && !isCompletedQuotation(quotation);
}

function quotationFilterLabel(filter: QuotationFilter): string {
  if (filter === "all") return "";
  return QUOTATION_TABS.find((tab) => tab.id === filter)?.label ?? "Quotation";
}

const disabledActionClass =
  "flex w-full cursor-not-allowed items-center justify-center gap-2 rounded-xl border border-outline-variant/40 bg-surface-container-low/80 px-4 py-3 font-body text-[14px] font-semibold text-on-surface-variant opacity-50";

const disabledMenuItemClass =
  "flex w-full cursor-not-allowed items-center gap-2.5 px-3.5 py-2.5 text-left font-body text-[13px] font-semibold text-on-surface-variant opacity-50";

function StatusPill({ status }: { status: QuotationDetail["status"] }) {
  const tone =
    status === "sent"
      ? "border-sky-200 bg-sky-50 text-sky-700"
      : status === "cancelled"
        ? "border-rose-200 bg-rose-50 text-rose-700"
        : "border-amber-200 bg-amber-50 text-amber-700";
  return (
    <span
      className={`inline-flex rounded-full border px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider ${tone}`}
    >
      {status}
    </span>
  );
}

function CompletedPill() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider text-emerald-700">
      <span className="material-symbols-outlined text-[13px] leading-none">
        task_alt
      </span>
      Completed
    </span>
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

function CreatedSourcePill({
  source,
}: {
  source: InspectionRequestCreatedSource | null | undefined;
}) {
  const agentLabel = useAgentName();
  if (!source) return null;
  const label = withAgentName(CREATED_SOURCE_LABELS[source], agentLabel);
  const icon =
    source === "booking_engine"
      ? "language"
      : source === "owner_mobile"
        ? "smartphone"
        : source === "quotation_direct"
          ? "request_quote"
          : source === "job_direct"
            ? "handyman"
            : source === "invoice_direct"
              ? "receipt_long"
              : "dashboard";
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-outline-variant/60 bg-surface-container-low px-2.5 py-1 font-body text-[11px] font-semibold text-on-surface-variant">
      <span className="material-symbols-outlined text-[12px] leading-none text-primary">
        {icon}
      </span>
      {label}
    </span>
  );
}

function CustomerDecisionPill({
  quotation,
}: {
  quotation: Pick<
    QuotationDetail,
    "status" | "bookingId" | "customerDecision" | "createdSource"
  >;
}) {
  if (quotation.status !== "sent") return null;
  // A direct invoice auto-accepts its own generated quotation, so the customer
  // never actually made a decision - do not claim they accepted one.
  if (quotation.createdSource === "invoice_direct") return null;
  if (quotation.customerDecision === "accepted") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider text-emerald-700">
        <span className="material-symbols-outlined text-[13px] leading-none">
          check_circle
        </span>
        Customer accepted
      </span>
    );
  }
  if (quotation.customerDecision === "rejected") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider text-rose-700">
        <span className="material-symbols-outlined text-[13px] leading-none">
          cancel
        </span>
        Customer rejected
      </span>
    );
  }
  if (quotation.bookingId) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider text-amber-700">
      <span className="material-symbols-outlined text-[13px] leading-none">
        hourglass_top
      </span>
      Awaiting customer
    </span>
  );
}

function QuotationCardMenu({
  quotation,
  open,
  onOpenChange,
  onScheduleBooking,
  onCancelQuotation,
  onUndoCancel,
  onDeleteQuotation,
}: {
  quotation: QuotationDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onScheduleBooking: () => void;
  onCancelQuotation: () => void;
  onUndoCancel: () => void;
  onDeleteQuotation: () => void;
}) {
  const setOpen = onOpenChange;
  const rootRef = useRef<HTMLDivElement>(null);
  const { canUseModule } = useBusinessModuleSettings();
  const jobsModuleEnabled = canUseModule("jobs");
  const invoicesModuleEnabled = canUseModule("invoices");
  const canSchedule =
    jobsModuleEnabled && canConvertQuotationToBooking(quotation);
  const hasBooking = Boolean(quotation.bookingId);
  const hasInvoice = quotationHasInvoice(quotation);
  const jobLocked = quotationJobActionsLocked(quotation);
  const awaitingCustomer = quotationAwaitingCustomerAcceptance(quotation);
  const canCancel = canCancelQuotation(quotation);
  const awaitingCustomerTitle =
    quotation.customerDecision === "rejected"
      ? "The customer rejected this quotation"
      : "Waiting for the customer to accept this quotation";
  const invoiceHref = `/dashboard/invoices?quotation=${encodeURIComponent(quotation.id)}`;
  const editHref = `/dashboard/quotations/new?quotationId=${encodeURIComponent(quotation.id)}`;
  const canEdit =
    quotation.status === "draft" ||
    (quotation.status === "sent" && quotation.invoiceStatus !== "paid");
  const isCancelled = quotation.status === "cancelled";
  const canIssueInvoice =
    invoicesModuleEnabled &&
    quotation.status === "sent" &&
    !hasInvoice &&
    !awaitingCustomer;

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [open, setOpen]);

  const menuItemClass =
    "flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left font-body text-[13px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low disabled:cursor-not-allowed disabled:opacity-45";

  return (
    <div
      ref={rootRef}
      className="relative shrink-0"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        aria-label="Quotation actions"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="inline-flex h-8 w-8 items-center justify-center rounded-full text-on-surface-variant transition-colors hover:bg-surface-container-high hover:text-on-surface"
      >
        <span className="material-symbols-outlined text-[20px]">more_vert</span>
      </button>
      {open ? (
        <div
          role="menu"
          className="absolute right-0 top-full z-30 mt-1 min-w-[196px] overflow-hidden rounded-xl border border-outline-variant/80 bg-surface-container-lowest py-1 shadow-[0_12px_32px_-12px_rgba(15,23,42,0.28)]"
        >
          {canEdit ? (
            <Link
              href={editHref}
              role="menuitem"
              className={menuItemClass}
              onClick={() => setOpen(false)}
            >
              <span className="material-symbols-outlined text-[18px] text-primary">
                edit_square
              </span>
              {quotation.status === "draft" ? "Edit & send draft" : "Edit quotation"}
            </Link>
          ) : null}
          {canSchedule ? (
            <button
              type="button"
              role="menuitem"
              disabled={jobLocked || awaitingCustomer}
              className={menuItemClass}
              title={
                jobLocked
                  ? "Job completed and invoice already issued"
                  : awaitingCustomer
                    ? awaitingCustomerTitle
                    : undefined
              }
              onClick={() => {
                if (jobLocked || awaitingCustomer) return;
                setOpen(false);
                onScheduleBooking();
              }}
            >
              <span className="material-symbols-outlined text-[18px] text-primary">
                event
              </span>
              Schedule job
            </button>
          ) : hasBooking ? (
            jobLocked ? (
              <span
                role="menuitem"
                className={disabledMenuItemClass}
                title="Job completed and invoice already issued"
              >
                <span className="material-symbols-outlined text-[18px] text-outline">
                  assignment
                </span>
                Schedule job
              </span>
            ) : (
              <Link
                href={jobBoardHref(quotation.bookingId!)}
                role="menuitem"
                className={menuItemClass}
                onClick={() => setOpen(false)}
              >
                <span className="material-symbols-outlined text-[18px] text-primary">
                  assignment
                </span>
                Schedule job
              </Link>
            )
          ) : isCancelled ? (
            <span
              role="menuitem"
              className={disabledMenuItemClass}
              title="Cancelled quotations cannot be scheduled"
            >
              <span className="material-symbols-outlined text-[18px] text-outline">
                event_busy
              </span>
              Schedule job
            </span>
          ) : (
            <button
              type="button"
              role="menuitem"
              disabled
              className={menuItemClass}
              title="Complete the request before scheduling"
            >
              <span className="material-symbols-outlined text-[18px] text-outline">
                event
              </span>
              Schedule job
            </button>
          )}
          {!canIssueInvoice ? (
            <span
              role="menuitem"
              className={disabledMenuItemClass}
              title={
                isCancelled
                  ? "Cancelled quotations cannot be invoiced"
                  : hasInvoice
                    ? "Invoice already issued for this quotation"
                    : quotation.status !== "sent"
                      ? "Send the quotation before issuing an invoice"
                      : awaitingCustomerTitle
              }
            >
              <span className="material-symbols-outlined text-[18px] text-outline">
                receipt_long
              </span>
              Issue invoice
            </span>
          ) : (
            <Link
              href={invoiceHref}
              role="menuitem"
              className={menuItemClass}
              onClick={() => setOpen(false)}
            >
              <span className="material-symbols-outlined text-[18px] text-primary">
                receipt_long
              </span>
              Issue invoice
            </Link>
          )}
          {canCancel ? (
            <button
              type="button"
              role="menuitem"
              className={`${menuItemClass} text-rose-700 hover:bg-rose-50`}
              onClick={() => {
                setOpen(false);
                onCancelQuotation();
              }}
            >
              <span className="material-symbols-outlined text-[18px] text-rose-600">
                cancel
              </span>
              Cancel quotation
            </button>
          ) : null}
          {isCancelled ? (
            <button
              type="button"
              role="menuitem"
              className={`${menuItemClass} text-primary hover:bg-primary/5`}
              onClick={() => {
                setOpen(false);
                onUndoCancel();
              }}
            >
              <span className="material-symbols-outlined text-[18px] text-primary">
                undo
              </span>
              Undo cancel
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className={`${menuItemClass} text-rose-700 hover:bg-rose-50`}
            onClick={() => {
              setOpen(false);
              onDeleteQuotation();
            }}
          >
            <span className="material-symbols-outlined text-[18px] text-rose-600">
              delete
            </span>
            Delete quotation
          </button>
        </div>
      ) : null}
    </div>
  );
}

function QuotationCard({
  quotation,
  isPreviewOpen,
  onOpen,
  onBook,
  onCancel,
  onUndoCancel,
  onDelete,
  timeZone,
  repeatCount = 0,
}: {
  quotation: QuotationDetail;
  isPreviewOpen: boolean;
  onOpen: () => void;
  onBook: () => void;
  onCancel: () => void;
  onUndoCancel: () => void;
  onDelete: () => void;
  timeZone?: string | null;
  repeatCount?: number;
}) {
  const { canUseModule } = useBusinessModuleSettings();
  const jobsModuleEnabled = canUseModule("jobs");
  const awaitingCustomer = quotationAwaitingCustomerAcceptance(quotation);
  const hasInvoice = quotationHasInvoice(quotation);
  const showFollowUpActions =
    jobsModuleEnabled &&
    canConvertQuotationToBooking(quotation) &&
    !awaitingCustomer;
  const waitHref = `/dashboard/requests?request=${encodeURIComponent(quotation.inspectionRequestId)}&action=awaiting-decision`;
  const displayPhone = formatAuPhoneDisplay(quotation.customer.phone);
  const [menuOpen, setMenuOpen] = useState(false);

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
      className={`group relative flex w-full min-w-0 cursor-pointer flex-col gap-3 rounded-xl border bg-surface-container-lowest p-4 text-left shadow-sm transition-all sm:p-5 sm:hover:-translate-y-0.5 ${
        menuOpen ? "z-30" : "z-0 hover:z-10"
      } ${
        isPreviewOpen
          ? "border-primary/40 ring-2 ring-primary/15"
          : "border-outline-variant/60 hover:border-primary/30 hover:shadow-md"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-1 font-mono text-[11px] font-semibold text-primary">
            {displayQuotationCode(quotation)}
          </span>
          <StatusPill status={quotation.status} />
          {hasInvoice ? <CompletedPill /> : null}
          {quotation.bookingStatus && !quotation.bookingId ? (
            <BookingStatusPill status={quotation.bookingStatus} />
          ) : null}
          <CustomerDecisionPill quotation={quotation} />
          <CreatedSourcePill source={quotation.createdSource} />
          {repeatCount > 1 ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider text-sky-800">
              Repeats · {repeatCount} visits
            </span>
          ) : null}
        </div>
        <QuotationCardMenu
          quotation={quotation}
          open={menuOpen}
          onOpenChange={setMenuOpen}
          onScheduleBooking={onBook}
          onCancelQuotation={onCancel}
          onUndoCancel={onUndoCancel}
          onDeleteQuotation={onDelete}
        />
      </div>
      <h4 className="font-display text-[16px] font-semibold text-on-surface">
        {quotation.customer.fullName || "Customer"}
      </h4>
      <p className="font-body text-[13px] text-on-surface-variant">
        Service: {quotation.serviceTitle || "Quotation"}
      </p>
      {quotation.serviceDescription ? (
        <p className="line-clamp-2 font-body text-[12px] text-on-surface-variant">
          {quotation.serviceDescription}
        </p>
      ) : null}
      <p className="font-body text-[13px] text-on-surface-variant">
        {displayPhone || "—"}
      </p>
      <p className="font-body text-[12px] text-on-surface-variant">
        {formatAddressForDisplay(quotation.address)}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-2 border-t border-outline-variant/40 pt-3">
        <span className="font-numeric text-[15px] font-semibold text-primary">
          {formatAud(quotation.finalPriceAud)}
        </span>
        <span className="font-body text-[11px] text-on-surface-variant">
          {formatWhen(quotation.createdAt, timeZone)}
        </span>
        {showFollowUpActions ? (
          <FollowUpActionButtons
            className="sm:ml-auto"
            onBook={onBook}
            waitHref={waitHref}
          />
        ) : quotation.bookingId ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 font-body text-[11px] font-semibold text-primary sm:ml-auto">
            <span className="material-symbols-outlined text-[12px] leading-none">
              assignment
            </span>
            {displayBookingCode({
              id: quotation.bookingId,
              bookingCode: quotation.bookingCode,
            })}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function QuotationPreviewDrawer({
  quotation,
  previewMode,
  linkedInspection,
  onClose,
  onPreviewModeChange,
  onBookingCreated,
  onQuotationDecided,
  onCancelQuotation,
  onUndoCancel,
  timeZone,
  isLoading,
  loadError,
}: {
  quotation: QuotationDetail | null;
  previewMode: QuotationPreviewMode;
  linkedInspection: InspectionRequestDetail | null;
  onClose: () => void;
  onPreviewModeChange: (mode: QuotationPreviewMode) => void;
  onBookingCreated: (request: InspectionRequestDetail) => void;
  onQuotationDecided: (decision: "accepted" | "rejected") => void;
  onCancelQuotation: (quotation: QuotationDetail) => void;
  onUndoCancel: (quotation: QuotationDetail) => void;
  timeZone?: string | null;
  isLoading: boolean;
  loadError: string | null;
}) {
  const open = quotation !== null || isLoading || loadError !== null;
  useRegisterRightDrawer(open, "lg");

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          key="quotation-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-40 overflow-hidden bg-black/40 backdrop-blur-sm"
          onClick={onClose}
        >
          <motion.aside
            key="quotation-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={quotation ? `Quotation preview: ${displayQuotationCode(quotation)}` : "Quotation preview"}
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "tween", duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-y-0 right-0 flex h-full w-[calc(100%-1.25rem)] max-w-full flex-col overflow-hidden rounded-l-2xl border border-y-0 border-r-0 border-l border-outline-variant bg-surface-container-lowest shadow-2xl will-change-transform sm:w-full sm:max-w-[720px] sm:rounded-none sm:border-y-0 sm:border-r-0"
          >
            {quotation ? (
              <QuotationPreviewContent
                quotation={quotation}
                previewMode={previewMode}
                linkedInspection={linkedInspection}
                onClose={onClose}
                onPreviewModeChange={onPreviewModeChange}
                onBookingCreated={onBookingCreated}
                onQuotationDecided={onQuotationDecided}
                onCancelQuotation={onCancelQuotation}
                onUndoCancel={onUndoCancel}
                timeZone={timeZone}
              />
            ) : (
              <div
                className="flex flex-1 items-center justify-center p-8 text-sm text-on-surface-variant"
                role={loadError ? "alert" : "status"}
              >
                {loadError ?? (isLoading ? "Loading quotation…" : "Could not load quotation.")}
              </div>
            )}
          </motion.aside>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

function QuotationPreviewContent({
  quotation,
  previewMode,
  linkedInspection,
  onClose,
  onPreviewModeChange,
  onBookingCreated,
  onQuotationDecided,
  onCancelQuotation,
  onUndoCancel,
  timeZone,
}: {
  quotation: QuotationDetail;
  previewMode: QuotationPreviewMode;
  linkedInspection: InspectionRequestDetail | null;
  onClose: () => void;
  onPreviewModeChange: (mode: QuotationPreviewMode) => void;
  onBookingCreated: (request: InspectionRequestDetail) => void;
  onQuotationDecided: (decision: "accepted" | "rejected") => void;
  onCancelQuotation: (quotation: QuotationDetail) => void;
  onUndoCancel: (quotation: QuotationDetail) => void;
  timeZone?: string | null;
}) {
  const { user } = useAuth();
  const { canUseModule, modulesReady } = useBusinessModuleSettings();
  const jobsModuleEnabled = canUseModule("jobs");
  const invoicesModuleEnabled = canUseModule("invoices");
  const [pdfOpen, setPdfOpen] = useState(false);
  const [invoicePdfOpen, setInvoicePdfOpen] = useState(false);
  const [invoicePdfSource, setInvoicePdfSource] = useState<string | null>(null);
  const [invoicePdfLoading, setInvoicePdfLoading] = useState(false);
  const [quotationPrintLoading, setQuotationPrintLoading] = useState(false);
  const [invoicePrintLoading, setInvoicePrintLoading] = useState(false);
  const [invoicePdfError, setInvoicePdfError] = useState<string | null>(null);
  const [copyDataOpen, setCopyDataOpen] = useState(false);
  const title = quotation.serviceTitle || "Quotation";
  const downloadFilename = `quotation-${title
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase() || "bmspro"}.pdf`;
  const invoiceDownloadFilename = `${(quotation.invoiceCode ?? "invoice")
    .replace(/[^a-z0-9.\-]+/gi, "-")
    .toLowerCase()}.pdf`;

  const canConvert =
    jobsModuleEnabled && canConvertQuotationToBooking(quotation);
  const showJobFooterAction =
    Boolean(quotation.bookingId) || canConvert;
  const hasInvoice = quotationHasInvoice(quotation);
  const jobLocked = quotationJobActionsLocked(quotation);
  const awaitingCustomer = quotationAwaitingCustomerAcceptance(quotation);
  const canCancel = canCancelQuotation(quotation);
  const isCancelled = quotation.status === "cancelled";
  const awaitingCustomerTitle =
    quotation.customerDecision === "rejected"
      ? "The customer rejected this quotation"
      : "Waiting for the customer to accept this quotation";
  const canProposeJobDates = linkedInspection
    ? canAdminProposeJobDates(linkedInspection)
    : false;
  const needsJobDateProposal = linkedInspection
    ? needsAdminJobDateProposal(linkedInspection)
    : false;
  const editHref = `/dashboard/quotations/new?quotationId=${encodeURIComponent(quotation.id)}`;
  const canEditQuotation =
    quotation.status === "draft" ||
    (quotation.status === "sent" && quotation.invoiceStatus !== "paid");
  const hasFooterActions = previewMode === "review";
  const copySections = useMemo(
    () => quotationCopySections(quotation),
    [quotation],
  );
  const displayPhone = formatAuPhoneDisplay(quotation.customer.phone);
  const contactLine =
    [displayPhone, quotation.customer.email].filter(Boolean).join(" · ") || "—";

  function closeInvoicePdf() {
    setInvoicePdfOpen(false);
    if (invoicePdfSource?.startsWith("blob:")) {
      URL.revokeObjectURL(invoicePdfSource);
    }
    setInvoicePdfSource(null);
    setInvoicePdfError(null);
  }

  async function fetchInvoicePdfBytes(): Promise<Uint8Array> {
    if (!user) {
      throw new Error("Could not open invoice PDF.");
    }
    return fetchAdminInvoicePdfBytes(user, quotation.id);
  }

  async function openInvoicePdf() {
    if (!user) {
      setInvoicePdfError("Could not open invoice PDF.");
      return;
    }
    if (!hasInvoice) {
      setInvoicePdfError("Could not open invoice PDF.");
      return;
    }

    setInvoicePdfError(null);
    setInvoicePdfLoading(true);
    try {
      const bytes = await fetchInvoicePdfBytes();
      setInvoicePdfSource(pdfBytesToObjectUrl(bytes));
      setInvoicePdfOpen(true);
    } catch (error) {
      setInvoicePdfError(
        error instanceof Error
          ? error.message
          : "Could not open invoice PDF.",
      );
    } finally {
      setInvoicePdfLoading(false);
    }
  }

  async function printQuotationPdf() {
    if (!user || !quotation.pdfUrl) return;
    setInvoicePdfError(null);
    setQuotationPrintLoading(true);
    try {
      const bytes = await fetchAdminQuotationPdfBytes(user, quotation.id);
      await printPdfBytes(bytes);
    } catch (error) {
      setInvoicePdfError(
        error instanceof Error
          ? error.message
          : "Could not print quotation PDF.",
      );
    } finally {
      setQuotationPrintLoading(false);
    }
  }

  async function printInvoicePdf() {
    if (!user || !hasInvoice) return;
    setInvoicePdfError(null);
    setInvoicePrintLoading(true);
    try {
      const bytes = await fetchInvoicePdfBytes();
      await printPdfBytes(bytes);
    } catch (error) {
      setInvoicePdfError(
        error instanceof Error
          ? error.message
          : "Could not print invoice PDF.",
      );
    } finally {
      setInvoicePrintLoading(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-outline-variant/60 px-4 py-4 sm:px-5">
        <div className="min-w-0 flex-1">
          <p className="font-body text-[12px] font-bold uppercase tracking-wider text-on-surface-variant">
            {previewMode === "convert_booking" && jobsModuleEnabled
              ? "Create job"
              : "Quotation preview"}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-1 font-mono text-[11px] font-semibold text-primary">
              {displayQuotationCode(quotation)}
            </span>
            <StatusPill status={quotation.status} />
            {quotation.bookingStatus && !quotation.bookingId ? (
              <BookingStatusPill status={quotation.bookingStatus} />
            ) : null}
            <CustomerDecisionPill quotation={quotation} />
            <CreatedSourcePill source={quotation.createdSource} />
          </div>
          <h3 className="mt-2 font-display text-[20px] font-semibold text-on-surface">
            {title}
          </h3>
          <p className="mt-1 font-body text-[12px] text-on-surface-variant">
            Sent {formatWhen(quotation.createdAt, timeZone)}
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
        {previewMode === "convert_booking" && jobsModuleEnabled ? (
          <ConvertToBookingPanel
            inspectionRequestId={quotation.inspectionRequestId}
            minBookingDate={bookingMinDateFromInspection(
              linkedInspection,
              timeZone,
            )}
            customerJobPreferredSlots={
              linkedInspection?.jobPreferredSlots ?? []
            }
            adminJobPreferredSlots={
              linkedInspection?.adminJobPreferredSlots ?? []
            }
            jobProposedSlots={linkedInspection?.jobProposedSlots ?? []}
            customerAcceptedJobSlot={
              linkedInspection?.customerAcceptedJobSlot ?? null
            }
            initialStartTime={linkedInspection?.scheduledStartTime ?? "10:00"}
            initialEndTime={linkedInspection?.scheduledEndTime ?? "11:00"}
            onSuccess={onBookingCreated}
            onCancel={() => onPreviewModeChange("review")}
          />
        ) : null}

        {previewMode === "review" && quotation.createdSource ? (
          <section className="rounded-xl border border-outline-variant/40 bg-surface-container-low px-3 py-2.5">
            <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
              Source
            </p>
            <div className="mt-2">
              <CreatedSourcePill source={quotation.createdSource} />
            </div>
          </section>
        ) : null}

        {previewMode === "review" && canEditQuotation ? (
          <section className="rounded-xl border border-amber-200 bg-amber-50/80 p-3">
            <p className="font-body text-[12px] font-semibold text-amber-900">
              {quotation.status === "draft"
                ? "This quotation is saved as a draft."
                : "You can edit this quotation."}
            </p>
            <p className="mt-1 font-body text-[12px] leading-relaxed text-amber-800">
              {quotation.status === "draft"
                ? "Edit it to make changes, then send it to the customer when ready."
                : "Update customer details, line items, notes, and pricing, then save."}
            </p>
            <Link
              href={editHref}
              onClick={onClose}
              className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 font-body text-[13px] font-semibold text-on-primary transition-colors hover:bg-primary/90"
            >
              <span className="material-symbols-outlined text-[18px]">
                edit_square
              </span>
              {quotation.status === "draft"
                ? "Edit & send draft"
                : "Edit quotation"}
            </Link>
          </section>
        ) : null}

        {previewMode === "review" && isCancelled ? (
          <section className="rounded-xl border border-rose-200 bg-rose-50/80 p-3">
            <p className="font-body text-[12px] font-semibold text-rose-900">
              This quotation has been cancelled.
            </p>
            <p className="mt-1 font-body text-[12px] leading-relaxed text-rose-800">
              Cancelled quotations are kept for reference only and cannot be
              edited, scheduled, or invoiced.
            </p>
            <button
              type="button"
              onClick={() => onUndoCancel(quotation)}
              className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-primary/30 bg-white px-4 py-2.5 font-body text-[13px] font-semibold text-primary transition-colors hover:bg-primary/5"
            >
              <span className="material-symbols-outlined text-[18px]">
                undo
              </span>
              Undo cancel
            </button>
          </section>
        ) : null}

        {previewMode === "review" ? (
        <>
        <section className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest p-3">
          <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
            Customer
          </p>
          <p className="mt-0.5 font-display text-[15px] font-semibold text-on-surface">
            {quotation.customer.fullName}
          </p>
          <p className="mt-1 font-body text-[13px] text-on-surface-variant">
            {contactLine}
          </p>
          <p className="mt-2 font-body text-[13px] text-on-surface">
            {formatAddressForDisplay(quotation.address)}
          </p>
        </section>

        {quotation.serviceDescription ? (
          <section className="rounded-xl border border-outline-variant/40 bg-surface-container-low px-3 py-2.5">
            <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
              Job description
            </p>
            <p className="mt-1 whitespace-pre-line font-body text-[13px] text-on-surface">
              {quotation.serviceDescription}
            </p>
          </section>
        ) : null}

        <section className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest p-3">
          <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
            Line items
          </p>
          <ul className="mt-2 space-y-1.5">
            {quotation.lineItems.map((item, index) => (
              <li
                key={`${item.name}-${index}`}
                className="flex items-center justify-between gap-3 font-body text-[13px]"
              >
                <span className="text-on-surface">{item.name}</span>
                <span className="font-numeric shrink-0 font-semibold text-on-surface">
                  {formatAud(item.priceAud)}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex items-center justify-between border-t border-outline-variant/40 pt-2 font-body text-[13px] font-semibold">
            <span>Subtotal</span>
            <span className="font-numeric">{formatAud(quotation.subtotalAud)}</span>
          </div>
          <div className="mt-3 flex items-center justify-between rounded-lg bg-primary/5 px-3 py-2 font-body text-[14px] font-bold text-primary">
            <span>Final price</span>
            <span className="font-numeric">{formatAud(quotation.finalPriceAud)}</span>
          </div>
        </section>

        {quotation.depositRequest ? (
          <section className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest p-3">
            <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
              Deposit
            </p>
            <div className="mt-2 flex items-center justify-between font-body text-[13px]">
              <span className="text-on-surface-variant">
                {quotation.depositRequest.mode === "percent" &&
                quotation.depositRequest.percent
                  ? `Deposit (${quotation.depositRequest.percent}%)`
                  : "Deposit required"}
              </span>
              <span className="font-numeric font-semibold text-on-surface">
                {formatAud(quotation.depositRequest.amountAud)}
              </span>
            </div>
            {quotation.depositPayment?.status === "paid" ||
            quotation.depositRequest.paid === true ? (
              <div className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50/80 px-3 py-2">
                <p className="flex items-center gap-1.5 font-body text-[12.5px] font-semibold text-emerald-800">
                  <span className="material-symbols-outlined text-[16px]">
                    check_circle
                  </span>
                  Deposit paid
                  {quotation.depositPayment?.paidAt
                    ? ` · ${formatWhen(quotation.depositPayment.paidAt, timeZone)}`
                    : ""}
                </p>
              </div>
            ) : quotation.status === "sent" ? (
              <div className="mt-2">
                <PaymentLinkButton
                  type="quotation"
                  targetId={quotation.id}
                  label="Copy deposit payment link"
                  className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-primary/40 bg-primary/5 px-3 font-body text-[13px] font-semibold text-primary transition-colors hover:bg-primary/10 disabled:cursor-not-allowed disabled:opacity-60"
                />
                <p className="mt-1.5 font-body text-[11px] text-on-surface-variant">
                  Share this secure link for the customer to pay the{" "}
                  {formatAud(quotation.depositRequest.amountAud)} deposit online.
                </p>
              </div>
            ) : (
              <p className="mt-2 font-body text-[11px] text-on-surface-variant">
                Send the quotation to let the customer pay the deposit online.
              </p>
            )}
          </section>
        ) : null}

        {quotation.notes ? (
          <section className="rounded-xl border border-outline-variant/40 bg-surface-container-low px-3 py-2.5">
            <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
              Notes
            </p>
            <p className="mt-1 whitespace-pre-line font-body text-[13px] text-on-surface">
              {quotation.notes}
            </p>
          </section>
        ) : null}

        {quotation.bookingId ? (
          <section className="rounded-xl border border-primary/25 bg-primary/5 p-3">
            <p className="font-body text-[11px] font-bold uppercase tracking-wider text-primary">
              Linked job
            </p>
            <Link
              href={jobBoardHref(quotation.bookingId)}
              onClick={onClose}
              className="mt-2 flex items-center gap-2 rounded-lg border border-outline-variant/60 bg-surface-container-low px-3 py-2.5 font-body text-[13px] font-semibold text-primary transition-colors hover:bg-surface-container"
            >
              <span className="material-symbols-outlined text-[18px]">
                assignment
              </span>
              <span className="font-mono text-[13px] font-semibold text-primary">
                {displayBookingCode({
                  id: quotation.bookingId,
                  bookingCode: quotation.bookingCode,
                })}
              </span>
            </Link>
          </section>
        ) : null}

        {hasInvoice ? (
          <section className="rounded-xl border border-emerald-200 bg-emerald-50/80 p-3">
            <p className="font-body text-[11px] font-bold uppercase tracking-wider text-emerald-800">
              Linked invoice
            </p>
            <p className="mt-1 font-mono text-[13px] font-semibold text-emerald-900">
              {quotation.invoiceCode ?? "Invoice issued"}
            </p>
          </section>
        ) : null}

        <section className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest p-3">
          <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
            Linked visit
          </p>
          <Link
            href={`/dashboard/requests?request=${quotation.inspectionRequestId}`}
            onClick={onClose}
            className="mt-2 flex items-center gap-2 rounded-lg border border-outline-variant/60 bg-surface-container-low px-3 py-2.5 font-body text-[13px] font-semibold text-primary transition-colors hover:bg-surface-container"
          >
            <span className="material-symbols-outlined text-[18px]">
              event_available
            </span>
            <InspectionRequestCode
              request={{ id: quotation.inspectionRequestId }}
              className="font-mono text-[13px] font-semibold text-primary"
            />
          </Link>
        </section>

        {previewMode === "review" &&
        jobsModuleEnabled &&
        linkedInspection &&
        quotation.customerDecision === "accepted" &&
        !quotation.bookingId &&
        linkedInspection.jobPreferredSlots.length > 0 ? (
          <section className="rounded-xl border border-amber-200/80 bg-amber-50/50 p-3">
            <p className="font-body text-[11px] font-bold uppercase tracking-wider text-amber-900">
              Customer preferred job days
            </p>
            <p className="mt-1 font-body text-[12px] text-amber-800">
              Picked when they accepted this quotation.
            </p>
            <div className="mt-2">
              <ScheduleSlotsList
                slots={linkedInspection.jobPreferredSlots}
                category="job"
                timeZone={timeZone}
              />
            </div>
            {needsJobDateProposal ? (
              <p className="mt-2.5 font-body text-[12px] font-semibold text-amber-900">
                If these days don&apos;t work, propose alternatives on the
                linked visit.
              </p>
            ) : null}
            {canProposeJobDates ? (
              <Link
                href={`/dashboard/requests?request=${encodeURIComponent(quotation.inspectionRequestId)}&action=propose-job-dates`}
                onClick={onClose}
                className={`mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 font-body text-[13px] font-semibold transition-colors ${
                  needsJobDateProposal
                    ? "bg-primary text-on-primary hover:bg-primary/90"
                    : "border border-amber-300/80 bg-white text-amber-900 hover:bg-amber-50"
                }`}
              >
                <span className="material-symbols-outlined text-[18px]">
                  edit_calendar
                </span>
                {linkedInspection.jobProposedSlots.length > 0
                  ? "Edit job day proposal"
                  : "Propose alternative job days"}
              </Link>
            ) : null}
          </section>
        ) : null}

        {hasFooterActions ? (
          <footer className="space-y-2 border-t border-outline-variant/40 pt-3">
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
            {quotation.status === "sent" ? (
              <DocumentEmailPanel documentType="quote" documentId={quotation.id} />
            ) : null}
            {awaitingCustomer && quotation.status === "sent" ? (
              <div
                className={`flex items-start gap-2 rounded-xl border p-3 ${
                  quotation.customerDecision === "rejected"
                    ? "border-rose-200 bg-rose-50/80"
                    : "border-amber-200 bg-amber-50/80"
                }`}
              >
                <span
                  className={`material-symbols-outlined shrink-0 text-[18px] ${
                    quotation.customerDecision === "rejected"
                      ? "text-rose-600"
                      : "text-amber-600"
                  }`}
                >
                  {quotation.customerDecision === "rejected"
                    ? "cancel"
                    : "hourglass_top"}
                </span>
                <div className="min-w-0 flex-1">
                  <p
                    className={`font-body text-[12px] font-semibold ${
                      quotation.customerDecision === "rejected"
                        ? "text-rose-800"
                        : "text-amber-800"
                    }`}
                  >
                    {quotation.customerDecision === "rejected"
                      ? "The customer rejected this quotation, so it cannot be converted into a job or an invoice."
                      : "Waiting for the customer to accept this quotation. Scheduling a job and issuing an invoice unlock once they accept."}
                  </p>
                  <QuotationOwnerDecisionButtons
                    className="mt-2.5"
                    quotationId={quotation.id}
                    status={quotation.status}
                    bookingId={quotation.bookingId}
                    customerDecision={quotation.customerDecision}
                    onDecided={onQuotationDecided}
                  />
                </div>
              </div>
            ) : null}
            {quotation.status === "sent" && modulesReady ? (
              <div
                className={`grid grid-cols-1 gap-2${
                  showJobFooterAction ? " sm:grid-cols-2" : ""
                }`}
              >
                {quotation.bookingId ? (
                  jobLocked ? (
                    <span
                      className={disabledActionClass}
                      title="Job completed and invoice already issued"
                    >
                      <span className="material-symbols-outlined text-[20px]">
                        assignment
                      </span>
                      View scheduled job
                    </span>
                  ) : (
                    <Link
                      href={jobBoardHref(quotation.bookingId)}
                      onClick={onClose}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 font-body text-[14px] font-semibold text-primary transition-colors hover:bg-primary/10"
                    >
                      <span className="material-symbols-outlined text-[20px]">
                        assignment
                      </span>
                      View scheduled job
                    </Link>
                  )
                ) : canConvert ? (
                  <button
                    type="button"
                    disabled={jobLocked || awaitingCustomer}
                    title={
                      jobLocked
                        ? "Job completed and invoice already issued"
                        : awaitingCustomer
                          ? awaitingCustomerTitle
                          : undefined
                    }
                    onClick={() => {
                      if (jobLocked || awaitingCustomer) return;
                      onPreviewModeChange("convert_booking");
                    }}
                    className={`inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 font-body text-[14px] font-semibold transition-colors ${
                      jobLocked || awaitingCustomer
                        ? "cursor-not-allowed bg-primary/40 text-on-primary/70"
                        : "bg-primary text-on-primary hover:bg-primary/90"
                    }`}
                  >
                    <span className="material-symbols-outlined text-[20px]">
                      event
                    </span>
                    Schedule job
                  </button>
                ) : null}
                {hasInvoice || awaitingCustomer || !invoicesModuleEnabled ? (
                  <span
                    className={disabledActionClass}
                    title={
                      !invoicesModuleEnabled
                        ? "Invoices are not activated for your business"
                        : hasInvoice
                          ? "Invoice already issued for this quotation"
                          : awaitingCustomerTitle
                    }
                  >
                    <span className="material-symbols-outlined text-[20px]">
                      receipt_long
                    </span>
                    Issue invoice
                  </span>
                ) : (
                  <Link
                    href={`/dashboard/invoices?quotation=${encodeURIComponent(quotation.id)}`}
                    onClick={onClose}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-outline-variant/60 bg-surface-container-low px-4 py-3 font-body text-[14px] font-semibold text-on-surface transition-colors hover:bg-surface-container"
                  >
                    <span className="material-symbols-outlined text-[20px]">
                      receipt_long
                    </span>
                    Issue invoice
                  </Link>
                )}
              </div>
            ) : null}

            {quotation.pdfUrl || hasInvoice ? (
              <div className="space-y-2">
                {quotation.pdfUrl ? (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => setPdfOpen(true)}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-outline-variant/60 bg-white px-4 py-3 font-body text-[14px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low"
                    >
                      <span className="material-symbols-outlined text-[20px]">
                        picture_as_pdf
                      </span>
                      View quotation PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => void printQuotationPdf()}
                      disabled={quotationPrintLoading}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-outline-variant/60 bg-white px-4 py-3 font-body text-[14px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <span
                        className={`material-symbols-outlined text-[20px] ${
                          quotationPrintLoading ? "animate-spin" : ""
                        }`}
                      >
                        {quotationPrintLoading ? "progress_activity" : "print"}
                      </span>
                      {quotationPrintLoading ? "Preparing…" : "Print quotation"}
                    </button>
                  </div>
                ) : null}
                {hasInvoice ? (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => void openInvoicePdf()}
                      disabled={invoicePdfLoading}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 font-body text-[14px] font-semibold text-emerald-900 transition-colors hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <span
                        className={`material-symbols-outlined text-[20px] ${
                          invoicePdfLoading ? "animate-spin" : ""
                        }`}
                      >
                        {invoicePdfLoading ? "progress_activity" : "receipt_long"}
                      </span>
                      {invoicePdfLoading ? "Loading invoice…" : "View invoice PDF"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void printInvoicePdf()}
                      disabled={invoicePrintLoading}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-outline-variant/60 bg-white px-4 py-3 font-body text-[14px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <span
                        className={`material-symbols-outlined text-[20px] ${
                          invoicePrintLoading ? "animate-spin" : ""
                        }`}
                      >
                        {invoicePrintLoading ? "progress_activity" : "print"}
                      </span>
                      {invoicePrintLoading ? "Preparing…" : "Print invoice"}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {invoicePdfError ? (
              <p
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-body text-[12px] text-rose-700"
              >
                {invoicePdfError}
              </p>
            ) : null}
            {canCancel ? (
              <button
                type="button"
                onClick={() => onCancelQuotation(quotation)}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 font-body text-[14px] font-semibold text-rose-700 transition-colors hover:bg-rose-100"
              >
                <span className="material-symbols-outlined text-[20px]">
                  cancel
                </span>
                Cancel quotation
              </button>
            ) : null}
          </footer>
        ) : null}
        </>
        ) : null}
      </div>

      {quotation.pdfUrl && user ? (
        <QuotationPdfViewerModal
          open={pdfOpen}
          onClose={() => setPdfOpen(false)}
          pdfUrl={quotation.pdfUrl}
          title={title}
          downloadFilename={downloadFilename}
          loadPdfBytes={() => fetchAdminQuotationPdfBytes(user, quotation.id)}
        />
      ) : null}
      {invoicePdfOpen && user && hasInvoice ? (
        <QuotationPdfViewerModal
          open={invoicePdfOpen}
          onClose={closeInvoicePdf}
          pdfUrl={invoicePdfSource ?? quotation.invoicePdfUrl ?? ""}
          title={`Invoice — ${quotation.invoiceCode ?? title}`}
          downloadFilename={invoiceDownloadFilename}
          loadPdfBytes={() => fetchAdminInvoicePdfBytes(user, quotation.id)}
        />
      ) : null}
      <CopyDataModal
        open={copyDataOpen}
        title="Copy quotation data"
        sections={copySections}
        onClose={() => setCopyDataOpen(false)}
        onCopy={async (selectedIds) => {
          const text = formatQuotationCopyText(quotation, selectedIds);
          if (!text.trim()) {
            throw new Error("Nothing to copy for the selected sections.");
          }
          await copyTextToClipboard(text);
        }}
      />
    </div>
  );
}

function CancelQuotationConfirmModal({
  quotation,
  isLoading,
  onClose,
  onConfirm,
}: {
  quotation: QuotationDetail | null;
  isLoading: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const open = quotation !== null;

  useEffect(() => {
    if (!open) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !isLoading) onClose();
    }

    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, isLoading, onClose]);

  if (!quotation) return null;

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Close dialog"
        onClick={onClose}
        disabled={isLoading}
        className="absolute inset-0 bg-on-background/50 backdrop-blur-sm"
      />

      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="cancel-quotation-title"
        aria-describedby="cancel-quotation-desc"
        className="relative w-full max-w-[440px] overflow-hidden rounded-2xl border border-outline-variant bg-surface-container-lowest shadow-2xl"
      >
        <div className="px-6 pt-6 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-rose-50 text-rose-600 ring-1 ring-rose-200">
            <span className="material-symbols-outlined material-symbols-filled text-[28px]">
              cancel
            </span>
          </div>
          <h2
            id="cancel-quotation-title"
            className="font-display text-headline-sm font-semibold text-on-surface"
          >
            Cancel this quotation?
          </h2>
          <div
            id="cancel-quotation-desc"
            className="mt-2 space-y-2 font-body text-body-md text-on-surface-variant"
          >
            <p>
              {displayQuotationCode(quotation)} for{" "}
              <span className="font-semibold text-on-surface">
                {quotation.customer.fullName || "this customer"}
              </span>{" "}
              will move to the Cancelled tab.
            </p>
            <p>
              It will be kept for reference, but cannot be edited, scheduled,
              or invoiced after cancellation.
            </p>
          </div>
        </div>

        <div className="mt-6 flex flex-col-reverse gap-2 border-t border-outline-variant bg-surface-container-low px-6 py-4 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onClose}
            disabled={isLoading}
            className="flex h-11 items-center justify-center rounded-lg border border-outline-variant bg-surface-container-lowest px-5 font-body text-[14px] font-semibold text-on-surface transition-colors hover:bg-surface-container disabled:opacity-60"
          >
            Keep quotation
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isLoading}
            className="flex h-11 items-center justify-center gap-2 rounded-lg bg-rose-600 px-5 font-body text-[14px] font-semibold text-white transition-all hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-70"
          >
            {isLoading ? (
              <>
                <span className="material-symbols-outlined animate-spin text-[18px]">
                  progress_activity
                </span>
                Cancelling...
              </>
            ) : (
              "Yes, cancel quotation"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

export function QuotationsBoard() {
  const { user, status: authStatus, role } = useAuth();
  const { canUseModule, modulesReady } = useBusinessModuleSettings();
  const jobsModuleEnabled = canUseModule("jobs");
  const profile = useBusinessProfile();
  const { requests: inspectionRequests } = useInspectionRequests();
  const { bookings } = useBookings();
  const [quotations, setQuotations] = useState<QuotationDetail[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  // Pending / Approved totals over every quotation, from the server: the list loads a page at a time.
  const [serverValueSummary, setServerValueSummary] = useState<QuotationValueSummary | null>(null);
  // Bumped after a change here (cancel, restore, delete, decision, job), so the totals are read again.
  const [totalsVersion, setTotalsVersion] = useState(0);
  const refreshValueTotals = () => setTotalsVersion((version) => version + 1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<QuotationDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [previewMode, setPreviewMode] =
    useState<QuotationPreviewMode>("review");
  const [filter, setFilter] = useState<QuotationFilter>("pending");
  // Set by clicking a value tile: shows exactly the quotes that tile adds up.
  const [valueFilter, setValueFilter] = useState<"pending" | "approved" | null>(
    null,
  );
  const [cancelTarget, setCancelTarget] = useState<QuotationDetail | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<QuotationDetail | null>(null);
  const [deleting, setDeleting] = useState(false);
  const timeZone = profile?.timezone;

  const load = useCallback(async (after: string | null = null, append = false) => {
    if (!user) {
      if (!append) setLoading(false);
      return;
    }

    if (append) {
      setLoadingMore(true);
      setLoadMoreError(null);
    } else {
      setLoading(true);
      setError(null);
    }
    try {
      const token = await user.getIdToken();
      const params = new URLSearchParams({
        view: "summary",
        limit: String(QUOTATION_SUMMARY_PAGE_SIZE),
      });
      if (after) params.set("cursor", after);
      const response = await fetch(`/api/quotations?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = (await response.json()) as {
        ok?: boolean;
        error?: string;
        quotations?: QuotationListSummary[];
        nextCursor?: string | null;
      };
      if (!response.ok || !data.ok) {
        throw new Error(data.error ?? "Could not load quotations.");
      }
      const page = (data.quotations ?? []).map(quotationFromListSummary);
      if (append) {
        setQuotations((current) => {
          const existing = new Set(current.map((quotation) => quotation.id));
          return [...current, ...page.filter((quotation) => !existing.has(quotation.id))];
        });
      } else {
        setQuotations(page);
      }
      setNextCursor(data.nextCursor ?? null);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not load quotations.";
      if (append) setLoadMoreError(message);
      else setError(message);
    } finally {
      if (append) setLoadingMore(false);
      else setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      void load();
    });
    return () => cancelAnimationFrame(frame);
  }, [load]);

  useEffect(() => {
    if (!user) return;
    let active = true;
    // The cards add up the loaded pages until (or unless) the server answers.
    void (async () => {
      const token = await user.getIdToken();
      const response = await fetch("/api/quotations?view=totals", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = (await response.json()) as { ok?: boolean; totals?: QuotationValueSummary };
      if (active) setServerValueSummary(response.ok && data.ok && data.totals ? data.totals : null);
    })().catch(() => {
      if (active) setServerValueSummary(null);
    });
    return () => { active = false; };
  }, [user, totalsVersion]);

  useEffect(() => {
    if (!selectedId || !user) {
      setSelectedDetail(null);
      setDetailLoading(false);
      setDetailError(null);
      return;
    }
    let active = true;
    setSelectedDetail(null);
    setDetailLoading(true);
    setDetailError(null);
    void (async () => {
      const token = await user.getIdToken();
      const response = await fetch(`/api/quotations?quotationId=${encodeURIComponent(selectedId)}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = (await response.json()) as {
        ok?: boolean;
        error?: string;
        quotation?: QuotationDetail;
      };
      if (!response.ok || !data.ok || !data.quotation) {
        throw new Error(data.error ?? "Could not load quotation.");
      }
      if (active) setSelectedDetail(data.quotation);
    })().catch((err: unknown) => {
      if (active) setDetailError(err instanceof Error ? err.message : "Could not load quotation.");
    }).finally(() => {
      if (active) setDetailLoading(false);
    });
    return () => { active = false; };
  }, [selectedId, user]);

  useEffect(() => {
    if (!modulesReady) return;
    if (!jobsModuleEnabled && previewMode === "convert_booking") {
      setPreviewMode("review");
    }
  }, [jobsModuleEnabled, modulesReady, previewMode]);

  const bookingById = useMemo(() => {
    const map = new Map<string, (typeof bookings)[number]>();
    for (const booking of bookings) {
      map.set(booking.id, booking);
    }
    return map;
  }, [bookings]);
  const requestById = useMemo(() => {
    const map = new Map<
      string,
      (typeof inspectionRequests)[number]
    >();
    for (const request of inspectionRequests) {
      map.set(request.id, request);
    }
    return map;
  }, [inspectionRequests]);
  const boardQuotations = useMemo(
    () => uniqueQuotationsForBoard(quotations, bookingById, requestById),
    [quotations, bookingById, requestById],
  );

  const selected = selectedDetail?.id === selectedId ? selectedDetail : null;

  const counts = useMemo(
    () => ({
      all: boardQuotations.length,
      pending: boardQuotations.filter(isPendingQuotation).length,
      completed: boardQuotations.filter(isCompletedQuotation).length,
      draft: boardQuotations.filter(
        (quotation) =>
          quotation.status === "draft" && !isCompletedQuotation(quotation),
      )
        .length,
      sent: boardQuotations.filter(
        (quotation) =>
          quotation.status === "sent" && !isCompletedQuotation(quotation),
      )
        .length,
      cancelled: boardQuotations.filter(
        (quotation) => quotation.status === "cancelled",
      ).length,
    }),
    [boardQuotations],
  );

  // Every quotation, as the mobile app sums them (the board collapses a
  // recurring job's quotes into one card, but each carries its own value).
  const valueSummary = useMemo(
    () => serverValueSummary ?? summarizeQuotationValues(quotations),
    [quotations, serverValueSummary],
  );

  const visibleQuotations = useMemo(
    () => {
      if (valueFilter === "pending") {
        return quotations.filter(isPendingValueQuotation);
      }
      if (valueFilter === "approved") {
        return quotations.filter(isApprovedQuotation);
      }
      if (filter === "all") return boardQuotations;
      if (filter === "pending") {
        return boardQuotations.filter(isPendingQuotation);
      }
      if (filter === "completed") {
        return boardQuotations.filter(isCompletedQuotation);
      }
      if (filter === "cancelled") {
        return boardQuotations.filter((quotation) => quotation.status === filter);
      }
      return boardQuotations.filter(
        (quotation) =>
          quotation.status === filter && !isCompletedQuotation(quotation),
      );
    },
    [filter, valueFilter, quotations, boardQuotations],
  );

  const linkedInspection = useMemo(() => {
    if (!selected) return null;
    return (
      inspectionRequests.find(
        (request) => request.id === selected.inspectionRequestId,
      ) ?? null
    );
  }, [inspectionRequests, selected]);

  function handleOpenQuotation(id: string) {
    setSelectedId(id);
    setPreviewMode("review");
  }
  useOpenFromViewParam(handleOpenQuotation);

  function handleStartConvertBooking(id: string) {
    if (!jobsModuleEnabled) return;
    setSelectedId(id);
    setPreviewMode("convert_booking");
  }

  function handleBookingCreated(request: InspectionRequestDetail) {
    setQuotations((prev) =>
      prev.map((quotation) => {
        if (quotation.inspectionRequestId !== request.id) return quotation;
        return {
          ...quotation,
          bookingId: request.bookingId,
          bookingCode: request.bookingCode,
          bookingStatus: request.bookingStatus,
          inspectionRequestStatus: request.status,
        };
      }),
    );
    setSelectedDetail((prev) => prev && prev.inspectionRequestId === request.id
      ? {
          ...prev,
          bookingId: request.bookingId,
          bookingCode: request.bookingCode,
          bookingStatus: request.bookingStatus,
          inspectionRequestStatus: request.status,
        }
      : prev);
    refreshValueTotals();
    setPreviewMode("review");
  }

  function handleQuotationDecided(decision: "accepted" | "rejected") {
    if (!selectedId) return;
    const decidedAt = Date.now();
    setQuotations((prev) =>
      prev.map((quotation) =>
        quotation.id === selectedId
          ? {
              ...quotation,
              customerDecision: decision,
              customerDecisionAt: decidedAt,
            }
          : quotation,
      ),
    );
    setSelectedDetail((prev) => prev?.id === selectedId
      ? { ...prev, customerDecision: decision, customerDecisionAt: decidedAt }
      : prev);
    refreshValueTotals();
  }

  async function confirmCancelQuotation() {
    if (!user || !cancelTarget) return;
    setCancelling(true);
    setError(null);
    try {
      const token = await user.getIdToken();
      const response = await fetch(`/api/quotations/${cancelTarget.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action: "cancel" }),
      });
      const data = (await response.json()) as {
        ok?: boolean;
        error?: string;
        quotation?: QuotationDetail;
      };
      if (!response.ok || !data.ok || !data.quotation) {
        throw new Error(data.error ?? "Could not cancel quotation.");
      }
      setQuotations((prev) =>
        prev.map((entry) =>
          entry.id === data.quotation!.id ? data.quotation! : entry,
        ),
      );
      refreshValueTotals();
      setSelectedDetail((current) => current?.id === data.quotation!.id ? data.quotation! : current);
      setPreviewMode("review");
      setFilter("cancelled");
      setCancelTarget(null);
    } catch (cancelError) {
      setError(
        cancelError instanceof Error
          ? cancelError.message
          : "Could not cancel quotation.",
      );
    } finally {
      setCancelling(false);
    }
  }

  async function handleUndoCancel(quotation: QuotationDetail) {
    if (!user) return;
    setError(null);
    try {
      const token = await user.getIdToken();
      const response = await fetch(`/api/quotations/${quotation.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action: "undo_cancel" }),
      });
      const data = (await response.json()) as {
        ok?: boolean;
        error?: string;
        quotation?: QuotationDetail;
      };
      if (!response.ok || !data.ok || !data.quotation) {
        throw new Error(data.error ?? "Could not restore quotation.");
      }
      setQuotations((prev) =>
        prev.map((entry) =>
          entry.id === data.quotation!.id ? data.quotation! : entry,
        ),
      );
      refreshValueTotals();
      setSelectedDetail((current) => current?.id === data.quotation!.id ? data.quotation! : current);
      setFilter(data.quotation.status);
      setPreviewMode("review");
    } catch (restoreError) {
      setError(
        restoreError instanceof Error
          ? restoreError.message
          : "Could not restore quotation.",
      );
    }
  }

  const deleteSeries = role === "business_owner" && Boolean(deleteTarget && seriesKeyForBookingId(
    deleteTarget.bookingId ?? requestById.get(deleteTarget.inspectionRequestId)?.bookingId,
    bookingById,
  ));

  async function confirmDeleteQuotation() {
    if (!user || !deleteTarget) return;
    setDeleting(true);
    setError(null);
    try {
      const token = await user.getIdToken();
      const response = await fetch(
        `/api/quotations/${encodeURIComponent(deleteTarget.id)}${deleteSeries ? "?scope=series" : ""}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      const data = (await response.json()) as { ok?: boolean; error?: string; deletedIds?: string[] };
      if (!response.ok || !data.ok) {
        throw new Error(data.error ?? "Could not delete quotation.");
      }
      const deletedIds = new Set(data.deletedIds ?? [deleteTarget.id]);
      setQuotations((prev) => prev.filter((entry) => !deletedIds.has(entry.id)));
      refreshValueTotals();
      if (selectedId && deletedIds.has(selectedId)) {
        setSelectedId(null);
        setPreviewMode("review");
      }
      setDeleteTarget(null);
    } catch (deleteError) {
      setError(
        deleteError instanceof Error
          ? deleteError.message
          : "Could not delete quotation.",
      );
    } finally {
      setDeleting(false);
    }
  }

  function handleClosePreview() {
    setSelectedId(null);
    setSelectedDetail(null);
    setDetailError(null);
    setPreviewMode("review");
  }

  if (authStatus === "loading" || loading) {
    return (
      <div className="space-y-3">
        {[0, 1].map((idx) => (
          <div
            key={idx}
            className="h-28 animate-pulse rounded-xl border border-outline-variant/40 bg-surface-container-lowest"
          />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 font-body text-[13px] text-rose-700"
      >
        {error}
      </div>
    );
  }

  if (quotations.length === 0) {
    return (
      <>
        <div className="rounded-xl border border-dashed border-outline-variant/60 bg-surface-container-lowest px-6 py-14 text-center sm:rounded-2xl sm:py-16">
          <span className="material-symbols-outlined text-[40px] text-outline-variant">
            request_quote
          </span>
          <p className="mt-4 font-display text-[20px] font-semibold text-on-surface">
            No quotations yet
          </p>
          <p className="mx-auto mt-2 max-w-md font-body text-[14px] leading-relaxed text-on-surface-variant">
            Create a quotation directly here, or send one from a completed
            request.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Link
              href="/dashboard/quotations/new?fromRequests=1"
              className="inline-flex items-center gap-2 rounded-xl border border-primary/30 bg-primary/5 px-5 py-2.5 font-body text-[14px] font-semibold text-primary transition-colors hover:bg-primary/10"
            >
              <span className="material-symbols-outlined text-[20px]">
                assignment
              </span>
              From request
            </Link>
            <Link
              href="/dashboard/quotations/new"
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 font-body text-[14px] font-semibold text-on-primary transition-colors hover:bg-primary/90"
            >
              <span className="material-symbols-outlined text-[20px]">add</span>
              New quotation
            </Link>
            <Link
              href="/dashboard/requests"
              className="inline-flex items-center gap-2 rounded-xl border border-outline-variant px-5 py-2.5 font-body text-[14px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low"
            >
              <span className="material-symbols-outlined text-[20px]">
                event_available
              </span>
              Requests
            </Link>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="font-body text-[12px] text-on-surface-variant">
          {counts.pending} pending · {counts.completed} completed · tap a card
          to open the side preview
        </p>
        {nextCursor ? (
          <p className="font-body text-[11px] text-on-surface-variant">
            Showing {quotations.length} loaded quotations; load older quotations for the remaining records.
          </p>
        ) : null}
        <div className="flex shrink-0 items-center gap-2">
          <Link
            href="/dashboard/quotations/new?fromRequests=1"
            className="inline-flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-4 py-2 font-body text-[13px] font-semibold text-primary transition-colors hover:bg-primary/10"
          >
            <span className="material-symbols-outlined text-[18px]">
              assignment
            </span>
            From request
          </Link>
          <Link
            href="/dashboard/quotations/new"
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 font-body text-[13px] font-semibold text-on-primary transition-colors hover:bg-primary/90"
          >
            <span className="material-symbols-outlined text-[18px]">add</span>
            New quotation
          </Link>
        </div>
      </div>

      <ValueSummaryCards
        items={[
          {
            label: "Pending quote value",
            valueAud: valueSummary.pendingAud,
            count: valueSummary.pendingCount,
            countNoun: "quote",
            icon: "hourglass_top",
            tone: "amber",
            selected: valueFilter === "pending",
            onClick: () =>
              setValueFilter((current) =>
                current === "pending" ? null : "pending",
              ),
          },
          {
            label: "Approved quote value",
            valueAud: valueSummary.approvedAud,
            count: valueSummary.approvedCount,
            countNoun: "quote",
            icon: "task_alt",
            tone: "green",
            selected: valueFilter === "approved",
            onClick: () =>
              setValueFilter((current) =>
                current === "approved" ? null : "approved",
              ),
          },
        ]}
      />

      <div className="mb-4 flex gap-1 overflow-x-auto rounded-xl border border-outline-variant/60 bg-surface-container-low p-1">
        {QUOTATION_TABS.map((tab) => {
          const selectedTab = valueFilter === null && filter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setFilter(tab.id);
                setValueFilter(null);
              }}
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
                {counts[tab.id]}
              </span>
            </button>
          );
        })}
      </div>

      {visibleQuotations.length > 0 ? (
        <ul className="space-y-3">
          {visibleQuotations.map((quotation) => (
            <li key={quotation.id}>
              <QuotationCard
                quotation={quotation}
                isPreviewOpen={selectedId === quotation.id}
                onOpen={() => handleOpenQuotation(quotation.id)}
                onBook={() => handleStartConvertBooking(quotation.id)}
                onCancel={() => setCancelTarget(quotation)}
                onUndoCancel={() => void handleUndoCancel(quotation)}
                onDelete={() => setDeleteTarget(quotation)}
                timeZone={timeZone}
                repeatCount={repeatingVisitCountForBookingId(
                  quotation.bookingId ??
                    requestById.get(quotation.inspectionRequestId)?.bookingId,
                  bookingById,
                )}
              />
            </li>
          ))}
        </ul>
      ) : (
        <section className="rounded-xl border border-dashed border-outline-variant/60 bg-surface-container-lowest px-5 py-8 text-center">
          <p className="font-display text-[17px] font-semibold text-on-surface">
            No{" "}
            {valueFilter
              ? `${valueFilter} `
              : filter === "all"
                ? ""
                : `${quotationFilterLabel(filter).toLowerCase()} `}
            quotations
          </p>
          <p className="mt-1 font-body text-[13px] text-on-surface-variant">
            Quotations for this tab will appear here.
          </p>
        </section>
      )}

      {loadMoreError ? (
        <p role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {loadMoreError}
        </p>
      ) : null}
      {nextCursor ? (
        <div className="mt-4 flex justify-center">
          <button
            type="button"
            className="rounded-lg border border-outline-variant/40 px-4 py-2 text-sm font-semibold hover:bg-surface-container disabled:opacity-50"
            disabled={loadingMore}
            onClick={() => void load(nextCursor, true)}
          >
            {loadingMore ? "Loading older quotations…" : "Load older quotations"}
          </button>
        </div>
      ) : null}

      <QuotationPreviewDrawer
        quotation={selected}
        previewMode={previewMode}
        linkedInspection={linkedInspection}
        onClose={handleClosePreview}
        onPreviewModeChange={setPreviewMode}
        onBookingCreated={handleBookingCreated}
        onQuotationDecided={handleQuotationDecided}
        onCancelQuotation={setCancelTarget}
        onUndoCancel={(quotation) => void handleUndoCancel(quotation)}
        timeZone={timeZone}
        isLoading={Boolean(selectedId) && (detailLoading || !selected)}
        loadError={detailError}
      />
      <CancelQuotationConfirmModal
        quotation={cancelTarget}
        isLoading={cancelling}
        onClose={() => {
          if (!cancelling) setCancelTarget(null);
        }}
        onConfirm={() => void confirmCancelQuotation()}
      />
      <DeleteConfirmModal
        open={deleteTarget !== null}
        title={deleteSeries ? "Delete quotations for this series?" : "Delete this quotation?"}
        description={
          deleteSeries
            ? "All quotations grouped under this recurring series will be permanently removed. Linked jobs, requests and invoices will be kept."
            : deleteTarget
            ? `Only ${displayQuotationCode(deleteTarget)} for ${
                deleteTarget.customer.fullName || "this customer"
              } will be permanently removed.${
                quotationHasInvoice(deleteTarget)
                  ? " Its linked invoice will be kept."
                  : ""
              } This cannot be undone.`
            : ""
        }
        confirmLabel={deleteSeries ? "Yes, delete series quotations" : "Yes, delete quotation"}
        cancelLabel="Keep quotation"
        onCancel={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        onConfirm={() => void confirmDeleteQuotation()}
        isLoading={deleting}
      />
    </>
  );
}
