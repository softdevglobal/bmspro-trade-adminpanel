import type { MissedFollowUpPlan } from "@/lib/bookings/missed-follow-up";
import type {
  InspectionAddress,
  InspectionAssignment,
  InspectionCustomer,
  InspectionQuotationSummary,
  InspectionRequestType,
  InspectionSlot,
} from "@/lib/inspection/types";
import type { JobRecurrenceRule } from "@/lib/bookings/recurrence";
import type { NdisVisitScope } from "@/lib/ndis/visit-scope";
import type { EvidenceHead } from "@/lib/ndis/visit-checklist";

export const JOBS_COLLECTION = "jobs";

export const BOOKING_STATUSES = [
  "awaiting",
  "scheduled",
  "ongoing",
  "cancelled",
  "completed",
  "missed",
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export const BOOKING_STATUS_LABELS: Record<BookingStatus, string> = {
  awaiting: "Awaiting job",
  scheduled: "Scheduled",
  ongoing: "Ongoing",
  cancelled: "Cancelled",
  completed: "Completed",
  missed: "Missed",
};

export const BOOKING_STATUS_TONE: Record<BookingStatus, string> = {
  awaiting:
    "bg-orange-50 text-orange-800 border border-orange-200",
  scheduled:
    "bg-emerald-50 text-emerald-700 border border-emerald-200",
  ongoing: "bg-amber-50 text-amber-800 border border-amber-200",
  cancelled:
    "bg-stone-100 text-stone-600 border border-stone-200",
  completed: "bg-sky-50 text-sky-700 border border-sky-200",
  missed: "bg-rose-50 text-rose-800 border border-rose-200",
};

export function parseBookingStatus(raw: unknown): BookingStatus | null {
  if (typeof raw !== "string") return null;
  if (raw === "await") return "awaiting";
  if ((BOOKING_STATUSES as readonly string[]).includes(raw)) {
    return raw as BookingStatus;
  }
  return null;
}

export type BookingDetail = {
  id: string;
  businessId: string;
  /** Human-readable code, e.g. `BK 4K7H2M9P`. */
  bookingCode: string | null;
  inspectionRequestId: string;
  inspectionRequestCode: string | null;
  quotationId: string | null;
  status: BookingStatus;
  requestType: InspectionRequestType;
  serviceId: string | null;
  serviceName: string | null;
  serviceBusinessType: string | null;
  customRequest: { title: string; description: string } | null;
  customer: InspectionCustomer;
  customerId: string | null;
  address: InspectionAddress;
  scheduledSlot: InspectionSlot | null;
  scheduledStartTime: string | null;
  scheduledEndTime: string | null;
  /** Extra on-site days beyond `scheduledSlot` (multi-day direct jobs). */
  additionalJobDays: InspectionSlot[];
  estimatedDurationMinutes: number | null;
  assignedTo: InspectionAssignment | null;
  ownerNote: string | null;
  /** Internal briefing for staff/admin — not shown to customers. */
  jobInstructionsDescription: string | null;
  jobInstructionsTasks: string[];
  /** Shared id for visits generated from one recurrence rule. */
  seriesId: string | null;
  seriesIndex: number | null;
  seriesCount: number | null;
  recurrence: JobRecurrenceRule | null;
  seriesException: boolean;
  /** Qualification this visit requires when matching staff. */
  requiredSkill: string | null;
  quotation: InspectionQuotationSummary | null;
  visitStartedAt: number | null;
  visitEndedAt: number | null;
  bookingStartedAt: number | null;
  /** Auto-completed booking created when a quotation is invoiced without a job visit. */
  completedFromInvoice: boolean;
  /** Optional photos captured before work started. */
  beforeImageUrls: string[];
  /** Optional photos captured after work finished. */
  afterImageUrls: string[];
  /** When the job was cancelled (null unless status is `cancelled`). */
  cancelledAt: number | null;
  missedReason: string | null;
  /** Free-text follow-up note recorded with a missed visit. */
  missedFollowUp: string | null;
  missedAt: number | null;
  /** Who follows up a missed visit, by when, and whether it is done. */
  missedFollowUpPlan: MissedFollowUpPlan | null;
  careplusSourceRevision: number;
  careplusScheduled: boolean;
  /**
   * NDIS scope for this one visit. Null (or Standard Trade) for every
   * ordinary job; only an authorised scheduler can set it, server-side.
   */
  ndisScope: NdisVisitScope | null;
  /** Latest NDIS evidence revision and status. Null for ordinary visits. */
  ndisEvidence: EvidenceHead | null;
  createdAt: number | null;
  updatedAt: number | null;
};
