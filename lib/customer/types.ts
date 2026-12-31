/**
 * Shared types for customer (booking-side) accounts.
 *
 * Each business has its own customer login for the same display email.
 * Firebase Auth uses a scoped internal email; `email` here is the real address.
 *
 * Firestore `customers/{uid}` registration fields (set on signup for that business):
 * - registeredBusinessId
 * - registeredBookingSlug
 * - registeredBusinessName
 */

export const CUSTOMER_COLLECTION = "customers";

export type CustomerProfile = {
  uid: string;
  contactOnly?: boolean;
  smsConsent?: "unknown" | "granted" | "denied";
  smsConsentDate?: string | null;
  smsConsentEvidence?: string | null;
  smsSuppressed?: boolean;
  email: string;
  fullName: string;
  phone: string;
  mobile?: string;
  landline?: string;
  phoneType?: "mobile" | "landline" | "unverified" | null;
  registeredBusinessId: string | null;
  registeredBookingSlug: string | null;
  registeredBusinessName: string | null;
  /** Optional details the owner adds by hand (Add / Edit customer). */
  company?: string;
  notes?: string;
  address?: { street: string; suburb: string; state: string; postcode: string } | null;
  /** How the customer was added: manual, voice, mcp (or csv from the settings import). */
  source?: string | null;
  sourceSystem?: string | null;
  sourceId?: string | null;
  createdAt: number | null;
  updatedAt: number | null;
};

export type CustomerProfileInput = {
  fullName: string;
  phone: string;
  /** Booking slug from `/booknow/[slug]` — saved on first signup only. */
  bookingSlug?: string;
  /** Customer-facing email (stored separately from scoped Firebase Auth email). */
  email?: string;
};

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(value: string): boolean {
  return EMAIL_REGEX.test(value.trim());
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function normalizePhone(value: string): string {
  return value.replace(/\D/g, "");
}

export function validateCustomerProfileInput(
  raw: unknown,
):
  | { ok: true; value: CustomerProfileInput }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "Invalid profile data." };
  }
  const item = raw as Record<string, unknown>;
  const fullName =
    typeof item.fullName === "string" ? item.fullName.trim() : "";
  const phone =
    typeof item.phone === "string" ? normalizePhone(item.phone) : "";
  const bookingSlugRaw =
    typeof item.bookingSlug === "string" ? item.bookingSlug.trim() : "";
  const bookingSlug = bookingSlugRaw.length > 0 ? bookingSlugRaw : undefined;
  const emailRaw = typeof item.email === "string" ? item.email.trim() : "";
  let email: string | undefined;
  if (emailRaw.length > 0) {
    if (!isValidEmail(emailRaw)) {
      return { ok: false, error: "Enter a valid email address." };
    }
    email = normalizeEmail(emailRaw);
  }

  if (fullName.length < 2) {
    return { ok: false, error: "Enter your full name." };
  }
  if (phone.length < 6) {
    return { ok: false, error: "Enter a valid mobile number." };
  }
  return { ok: true, value: { fullName, phone, bookingSlug, email } };
}
