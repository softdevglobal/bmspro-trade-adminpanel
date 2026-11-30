import "server-only";

import { renderEmail, type EmailDetailRow } from "@/lib/email/layout";
import { sendEmail } from "@/lib/email/zeptomail";
import { sendSms } from "@/lib/sms/textbee";
import { firstName } from "@/lib/email/templates/_shared/first-name";
import { appBaseUrl } from "@/lib/email/templates/_shared/urls";

function resolveBusinessLogoUrl(url: string | null | undefined): string | null {
  if (!url?.trim()) return null;
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const base = appBaseUrl();
  if (base && trimmed.startsWith("/")) return `${base}${trimmed}`;
  return null;
}

export type CustomerWelcomeEmailInput = {
  email: string;
  phone?: string | null;
  fullName?: string | null;
  /** Business they signed up from (e.g. PD Plumbing). */
  businessName?: string | null;
  bookingSlug?: string | null;
  /** Optional business logo URL shown in the email body. */
  logoUrl?: string | null;
  businessId?: string | null;
  /** Single-use activation link, only for accounts created by the business. */
  activationUrl?: string | null;
  context?: "quotation" | "inspection" | "onboarding" | null;
};

/**
 * Sends a welcome email when a customer creates a booking-side account.
 * Uses the `system` (noreply@) sender. Best-effort — never throws.
 */
export async function sendCustomerWelcomeEmail(
  input: CustomerWelcomeEmailInput,
): Promise<boolean> {
  const businessName = input.businessName?.trim() || null;
  const business = businessName ?? "your trade business";
  const slug = input.bookingSlug?.trim();
  const base = appBaseUrl();
  const accountUrl = slug && base ? `${base}/booknow/${encodeURIComponent(slug)}/account` : null;

  const details: EmailDetailRow[] = [{ label: "Email", value: input.email }];
  if (businessName) {
    details.unshift({ label: "Booking with", value: businessName });
  }

  const portalLine =
    input.context === "onboarding"
      ? "access your customer portal"
      : input.context === "quotation"
      ? "view quotations, request visits, and track your jobs"
      : input.context === "inspection"
        ? "track your requests and proposed times"
        : "submit requests, track proposed times, and see confirmed visit details";

  const html = renderEmail({
    eyebrow: "Account created",
    tone: "brand",
    headerAlign: "center",
    headerHeadline: businessName ? `Welcome to ${businessName}` : "Customer account",
    businessOnlyBranding: true,
    bodyLogoUrl: resolveBusinessLogoUrl(input.logoUrl),
    title: input.activationUrl ? "Activate your customer account" : "Your customer account is ready",
    greetingName: firstName(input.fullName),
    body: input.activationUrl
      ? `Your customer account with ${business} lets you ${portalLine}. Use the secure link below to choose your password and activate your account.`
      : `You can now ${portalLine} with ${business}.\n\nSign in with the email you used to register.`,
    details,
    ctaUrl: input.activationUrl || accountUrl,
    ctaLabel: input.activationUrl ? "Activate my account" : "View my account",
    footnote:
      "If you didn't create this account, you can ignore this email.",
    businessName,
  });

  const sent = await sendEmail({
    sender: "system",
    fromName: businessName ?? "Customer Accounts",
    to: input.email,
    toName: input.fullName ?? null,
    subject: businessName ? `Your ${businessName} customer account` : "Your customer account",
    htmlBody: html,
  });

  if (input.phone && (!input.activationUrl || sent)) {
    await sendSms({
      to: input.phone,
      businessId: input.businessId,
      senderName: businessName ?? "Customer Accounts",
      source: "customer_welcome",
      message: input.activationUrl
        ? `Your customer account with ${business} is ready. Check your email for the secure link to activate it and set your password.`
        : `Your customer account with ${business} is ready.${input.context === "onboarding" && accountUrl ? ` Sign in: ${accountUrl}` : ""}`,
    });
  }

  return sent;
}
