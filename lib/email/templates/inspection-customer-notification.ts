import "server-only";

import {
  renderEmail,
  type EmailDetailRow,
  type EmailTone,
} from "@/lib/email/layout";
import { sendEmail } from "@/lib/email/zeptomail";
import { sendSms } from "@/lib/sms/textbee";
import { firstName } from "@/lib/email/templates/_shared/first-name";
import { platformBrandLogoSrc } from "@/lib/email/templates/_shared/platform-logo";
import { appBaseUrl } from "@/lib/email/templates/_shared/urls";
import { buildBookingUrl } from "@/lib/onboarding/booking-slug";
import { formatInspectionVisitReference } from "@/lib/inspection/types";
import type { NotificationType } from "@/lib/notifications/types";

/** Eyebrow + tone shown in the customer email for each notification type. */
const EMAIL_PRESENTATION: Record<
  NotificationType,
  { eyebrow: string; tone: EmailTone }
> = {
  request_created: { eyebrow: "Request", tone: "brand" },
  request_scheduled: { eyebrow: "Visit confirmed", tone: "success" },
  request_proposed: { eyebrow: "New times proposed", tone: "warning" },
  request_assigned: { eyebrow: "Team member assigned", tone: "success" },
  visit_on_the_way: { eyebrow: "On the way", tone: "brand" },
  booking_on_the_way: { eyebrow: "Job on the way", tone: "brand" },
  request_cancelled: { eyebrow: "Request cancelled", tone: "danger" },
  request_completed: { eyebrow: "Visit completed", tone: "success" },
  job_completed: { eyebrow: "Job completed", tone: "success" },
  invoice_sent: { eyebrow: "Invoice", tone: "brand" },
  invoice_follow_up_review: { eyebrow: "Invoice review", tone: "warning" },
  quotation_sent: { eyebrow: "Quotation", tone: "brand" },
  quotation_accepted: { eyebrow: "Quotation accepted", tone: "success" },
  quotation_rejected: { eyebrow: "Quotation rejected", tone: "danger" },
  leave_requested: { eyebrow: "Leave request", tone: "warning" },
  leave_assignment_conflict: { eyebrow: "Schedule conflict", tone: "warning" },
  staff_off_day: { eyebrow: "Staff off day", tone: "warning" },
  schedule_reminder: { eyebrow: "Schedule reminder", tone: "brand" },
  // Expense alerts go to owners only (portal and push), never to customers.
  expense_approval_needed: { eyebrow: "Expense approval", tone: "warning" },
  expense_report_ready: { eyebrow: "Expense report", tone: "brand" },
  // Custom messages are in-app/push only and never emailed to customers.
  system_message: { eyebrow: "Announcement", tone: "brand" },
};

export type InspectionCustomerNotificationEmailInput = {
  customerEmail: string;
  customerPhone?: string | null;
  customerName?: string | null;
  bookingSlug?: string | null;
  businessName?: string | null;
  logoUrl?: string | null;
  businessId?: string | null;
  inspectionRequestId?: string | null;
  type: NotificationType;
  title: string;
  body: string;
  emailDetails?: EmailDetailRow[];
  emailHighlight?: string | null;
  emailHighlightLabel?: string | null;
};

function resolveBusinessLogoUrl(url: string | null | undefined): string | null {
  if (!url?.trim()) return null;
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const base = appBaseUrl();
  if (base && trimmed.startsWith("/")) return `${base}${trimmed}`;
  return null;
}

function customerAccountUrl(
  bookingSlug: string | null | undefined,
  tab: "requests" | "history" = "requests",
): string | null {
  if (!bookingSlug) return null;
  // `buildBookingUrl` alone falls back to `NEXT_PUBLIC_BOOKING_BASE_URL`, which is
  // inlined at build time and can ship a stale `localhost:3000`. Resolve the
  // origin at runtime instead so the CTA points at the live booking engine.
  const origin = appBaseUrl();
  if (!origin) return null;
  return `${buildBookingUrl(bookingSlug, origin)}/account/${tab}`;
}

/**
 * Best-effort email mirroring a customer inspection notification.
 * Uses the `request` sender.
 */
export async function sendInspectionCustomerNotificationEmail(
  input: InspectionCustomerNotificationEmailInput,
): Promise<void> {
  if (!input.customerEmail) return;
  try {
    const ctaUrl = customerAccountUrl(
      input.bookingSlug,
      input.type === "job_completed" || input.type === "invoice_sent"
        ? "history"
        : "requests",
    );
    const presentation = EMAIL_PRESENTATION[input.type];
    const receipt = input.type === "request_created";
    const businessName = input.businessName?.trim() || null;
    const details: EmailDetailRow[] = [];
    const inspectionId = input.inspectionRequestId?.trim();
    if (inspectionId) {
      details.push({
        label: "Inspection",
        value: formatInspectionVisitReference(inspectionId),
      });
    }
    if (input.emailDetails?.length) details.push(...input.emailDetails);

    const html = renderEmail({
      eyebrow: presentation?.eyebrow ?? "Request",
      tone: presentation?.tone ?? "brand",
      headerAlign: "center",
      headerHeadline: receipt ? businessName ?? "Service request" : "BMS Pro Trade",
      businessOnlyBranding: receipt,
      platformLogoUrl: receipt ? null : platformBrandLogoSrc(),
      bodyLogoUrl: resolveBusinessLogoUrl(input.logoUrl),
      title: input.title,
      greetingName: firstName(input.customerName),
      body: input.body,
      details,
      highlight: input.emailHighlight ?? null,
      highlightLabel: input.emailHighlightLabel ?? null,
      ctaUrl,
      ctaLabel:
        input.type === "booking_on_the_way"
          ? "View my booking"
          : input.type === "job_completed"
            ? "View job history"
            : input.type === "invoice_sent"
              ? "View your invoice"
              : receipt ? "View your request" : "View site inspection",
      footnote:
        receipt ? (businessName ? `You’re receiving this because you sent a request to ${businessName}.` : "You’re receiving this because you sent a service request.")
        : input.type === "booking_on_the_way"
          ? "You're receiving this about your scheduled job with BMS Pro Trade."
          : "You're receiving this because you booked through BMS Pro Trade.",
      businessName,
      logoUrl: null,
    });
    await sendEmail({
      sender: "request",
      ...(receipt ? { fromName: businessName ?? "Service Requests" } : {}),
      to: input.customerEmail,
      toName: input.customerName ?? null,
      subject: input.title,
      htmlBody: html,
    });
  } catch {
    /* email is best-effort */
  }

  // SMS is sent independently so an email failure never skips the SMS.
  if (input.customerPhone) {
    const smsBody = input.body?.replace(/\s+/g, " ").trim();
    await sendSms({
      to: input.customerPhone,
      businessId: input.businessId,
      senderName: input.businessName,
      source: "inspection_notification",
      message: smsBody ? `${input.title}. ${smsBody}` : input.title,
    });
  }
}
