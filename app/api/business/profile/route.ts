/**
 * Business profile API for the signed-in owner.
 *
 * GET   — returns business profile fields for the owner's business.
 * PATCH — updates contact details, logo, GST, or quotation terms.
 */

import { parseSlotCapacityInput } from "@/lib/calendar/slot-capacity";
import { adminDb } from "@/lib/firebase/admin";
import { hasActiveAiPackage } from "@/lib/ai/package-access";
import { aiPackageRequiredBody } from "@/lib/ai/package-access-message";
import { parseOpenDays, parseWorkingHoursInput } from "@/lib/calendar/working-hours";
import {
  mergeModuleSettings,
  normalizeModuleSettingsPatch,
} from "@/lib/business/module-settings";
import { requireBusinessOwner } from "@/lib/onboarding/services/server";
import {
  getBusinessProfile,
  requireBusinessMember,
  updateBusinessProfile,
  type BankTransferDetails,
} from "@/lib/onboarding/server";
import {
  isAuTimezone,
  MIN_SERVICE_AREAS,
  normaliseServiceAreas,
} from "@/lib/onboarding/types";
import {
  findStaffOwnerPhoneConflict,
  PHONE_TAKEN_ERROR,
} from "@/lib/users/phone-uniqueness";
import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";

export const runtime = "nodejs";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_PATTERN = /^\+?[\d\s()-]{6,}$/;

function parseGoogleReviewUrl(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw == null) return { ok: true, value: null };
  if (typeof raw !== "string") {
    return { ok: false, error: "Enter a valid Google review link." };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > 500) {
    return {
      ok: false,
      error: "Google review link must be 500 characters or less.",
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: "Enter a valid Google review URL (https://…).",
    };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      error: "Google review link must start with http:// or https://.",
    };
  }
  return { ok: true, value: trimmed };
}

function parseGstPercentageInput(
  raw: unknown,
): { ok: true; value: number } | { ok: false; error: string } {
  const value =
    typeof raw === "number"
      ? raw
      : typeof raw === "string"
        ? Number.parseFloat(raw)
        : NaN;
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    return {
      ok: false,
      error: "Enter a GST percentage between 0 and 100.",
    };
  }
  return { ok: true, value: Math.round(value * 100) / 100 };
}

export async function GET(request: Request) {
  // Read-only profile is needed by staff who can create quotations (GST,
  // terms, branding). Editing (PATCH) remains owner-only.
  const auth = await requireBusinessMember(request);
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error },
      { status: auth.status },
    );
  }
  const profile = await getBusinessProfile(auth.businessId);
  return NextResponse.json({ ok: true, profile });
}

export async function PATCH(request: Request) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error },
      { status: auth.status },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid request body." },
      { status: 400 },
    );
  }

  const raw = (body ?? {}) as Record<string, unknown>;
  if ("sophieBookingAuthority" in raw || "sophieJobAuthority" in raw) {
    try {
      if (!await hasActiveAiPackage(adminDb, auth.businessId)) return NextResponse.json({ ok: false, ...aiPackageRequiredBody }, { status: 403 });
    } catch { return NextResponse.json({ ok: false, error: "Could not check your AI package. Please retry." }, { status: 503 }); }
  }
  const updates: {
    businessName?: string | null;
    businessAddress?: string | null;
    businessEmail?: string | null;
    businessPhone?: string | null;
    abn?: string | null;
    googleReviewUrl?: string | null;
    timezone?: string;
    logoUrl?: string | null;
    registeredForGst?: boolean;
    gstPercentage?: number | null;
    termsAndConditions?: string | null;
    serviceAreas?: string[];
    slotCapacityJobs?: number;
    slotCapacityInspectionRequests?: number;
    sophieBookingAuthority?: boolean;
    sophieJobAuthority?: boolean;
    workingHours?: { startTime: string; endTime: string };
    openDays?: number[];
    enabledModules?: {
      quotations: boolean;
      invoices: boolean;
      jobs: boolean;
      expenses: boolean;
      requests: boolean;
    };
    feePayerMode?: "business" | "customer";
    bankTransferDetails?: BankTransferDetails | null;
  } = {};

  if ("feePayerMode" in raw) {
    if (raw.feePayerMode !== "business" && raw.feePayerMode !== "customer") {
      return NextResponse.json(
        { ok: false, error: "Invalid fee payer mode." },
        { status: 400 },
      );
    }
    updates.feePayerMode = raw.feePayerMode;
  }

  if ("bankTransferDetails" in raw) {
    const value = raw.bankTransferDetails;
    if (value == null) {
      updates.bankTransferDetails = null;
    } else if (!value || typeof value !== "object" || Array.isArray(value)) {
      return NextResponse.json(
        { ok: false, error: "Enter valid bank transfer details." },
        { status: 400 },
      );
    } else {
      const details = value as Record<string, unknown>;
      const bankName = typeof details.bankName === "string" ? details.bankName.trim() : "";
      const businessName = typeof details.businessName === "string" ? details.businessName.trim() : "";
      const bsb = typeof details.bsb === "string" ? details.bsb.trim() : "";
      const accountNumber = typeof details.accountNumber === "string" ? details.accountNumber.trim() : "";
      if (!bankName && !businessName && !bsb && !accountNumber) {
        updates.bankTransferDetails = null;
      } else if (!bankName || !businessName || !bsb || !accountNumber) {
        return NextResponse.json(
          { ok: false, error: "Complete all four bank transfer fields, or clear them all." },
          { status: 400 },
        );
      } else if (
        bankName.length > 100 ||
        businessName.length > 120 ||
        bsb.length > 12 ||
        accountNumber.length > 30 ||
        !/^\d{3}[- ]?\d{3}$/.test(bsb)
      ) {
        return NextResponse.json(
          { ok: false, error: "Enter a valid bank name, business name, BSB, and account number." },
          { status: 400 },
        );
      } else {
        updates.bankTransferDetails = { bankName, businessName, bsb, accountNumber };
      }
    }
  }

  if ("businessName" in raw) {
    if (typeof raw.businessName !== "string") {
      return NextResponse.json(
        { ok: false, error: "Business name is required." },
        { status: 400 },
      );
    }
    const trimmed = raw.businessName.trim();
    if (trimmed.length < 2) {
      return NextResponse.json(
        { ok: false, error: "Business name must be at least 2 characters." },
        { status: 400 },
      );
    }
    if (trimmed.length > 120) {
      return NextResponse.json(
        { ok: false, error: "Business name must be 120 characters or less." },
        { status: 400 },
      );
    }
    updates.businessName = trimmed;
  }

  if ("businessAddress" in raw) {
    if (raw.businessAddress == null) {
      updates.businessAddress = null;
    } else if (typeof raw.businessAddress === "string") {
      const trimmed = raw.businessAddress.trim();
      if (trimmed.length > 300) {
        return NextResponse.json(
          { ok: false, error: "Business address must be 300 characters or less." },
          { status: 400 },
        );
      }
      updates.businessAddress = trimmed || null;
    }
  }

  if ("businessEmail" in raw) {
    if (raw.businessEmail == null) {
      updates.businessEmail = null;
    } else if (typeof raw.businessEmail === "string") {
      const trimmed = raw.businessEmail.trim().toLowerCase();
      if (trimmed && !EMAIL_PATTERN.test(trimmed)) {
        return NextResponse.json(
          { ok: false, error: "Enter a valid business email address." },
          { status: 400 },
        );
      }
      updates.businessEmail = trimmed || null;
    }
  }

  if ("businessPhone" in raw) {
    if (raw.businessPhone == null) {
      updates.businessPhone = null;
    } else if (typeof raw.businessPhone === "string") {
      const trimmed = raw.businessPhone.trim();
      if (trimmed && !PHONE_PATTERN.test(trimmed)) {
        return NextResponse.json(
          { ok: false, error: "Enter a valid business phone number." },
          { status: 400 },
        );
      }
      updates.businessPhone = trimmed || null;
    }
  }

  if (updates.businessPhone) {
    const phoneConflict = await findStaffOwnerPhoneConflict(
      updates.businessPhone,
      { excludeBusinessId: auth.businessId },
    );
    if (phoneConflict) {
      return NextResponse.json(
        { ok: false, error: PHONE_TAKEN_ERROR },
        { status: 400 },
      );
    }
  }

  if ("abn" in raw) {
    if (raw.abn == null) {
      updates.abn = null;
    } else if (typeof raw.abn === "string") {
      const trimmed = raw.abn.trim();
      if (trimmed.length > 20) {
        return NextResponse.json(
          { ok: false, error: "ABN must be 20 characters or less." },
          { status: 400 },
        );
      }
      updates.abn = trimmed || null;
    }
  }

  if ("googleReviewUrl" in raw) {
    const parsed = parseGoogleReviewUrl(raw.googleReviewUrl);
    if (!parsed.ok) {
      return NextResponse.json(
        { ok: false, error: parsed.error },
        { status: 400 },
      );
    }
    updates.googleReviewUrl = parsed.value;
  }

  if ("timezone" in raw) {
    if (!isAuTimezone(raw.timezone)) {
      return NextResponse.json(
        { ok: false, error: "Please select a valid timezone." },
        { status: 400 },
      );
    }
    updates.timezone = raw.timezone;
  }

  if ("logoUrl" in raw) {
    updates.logoUrl =
      typeof raw.logoUrl === "string" && raw.logoUrl.trim()
        ? raw.logoUrl.trim()
        : null;
  }

  if ("registeredForGst" in raw) {
    updates.registeredForGst = Boolean(raw.registeredForGst);
  }

  if ("gstPercentage" in raw) {
    if (raw.gstPercentage == null || raw.gstPercentage === "") {
      updates.gstPercentage = null;
    } else {
      const parsed = parseGstPercentageInput(raw.gstPercentage);
      if (!parsed.ok) {
        return NextResponse.json(
          { ok: false, error: parsed.error },
          { status: 400 },
        );
      }
      updates.gstPercentage = parsed.value;
    }
  }

  if ("termsAndConditions" in raw) {
    if (raw.termsAndConditions == null) {
      updates.termsAndConditions = null;
    } else if (typeof raw.termsAndConditions === "string") {
      const trimmed = raw.termsAndConditions.trim();
      if (trimmed.length > 5000) {
        return NextResponse.json(
          { ok: false, error: "Terms and conditions must be 5000 characters or less." },
          { status: 400 },
        );
      }
      updates.termsAndConditions = trimmed || null;
    }
  }

  if ("serviceAreas" in raw) {
    if (!Array.isArray(raw.serviceAreas)) {
      return NextResponse.json(
        { ok: false, error: "Service areas must be a list." },
        { status: 400 },
      );
    }
    const normalized = normaliseServiceAreas(
      raw.serviceAreas.filter((item): item is string => typeof item === "string"),
    );
    if (normalized.length < MIN_SERVICE_AREAS) {
      return NextResponse.json(
        { ok: false, error: "Add at least one service area you cover." },
        { status: 400 },
      );
    }
    updates.serviceAreas = normalized;
  }

  if (
    "slotCapacityJobs" in raw ||
    "slotCapacityInspectionRequests" in raw
  ) {
    const parsed = parseSlotCapacityInput(
      raw.slotCapacityJobs,
      raw.slotCapacityInspectionRequests,
    );
    if (!parsed.ok) {
      return NextResponse.json(
        { ok: false, error: parsed.error },
        { status: 400 },
      );
    }
    updates.slotCapacityJobs = parsed.value.maxJobsPerHour;
    updates.slotCapacityInspectionRequests =
      parsed.value.maxInspectionsPerHour;
  }

  if ("sophieBookingAuthority" in raw) {
    if (typeof raw.sophieBookingAuthority !== "boolean") {
      return NextResponse.json(
        { ok: false, error: "Assistant booking authority must be enabled or disabled." },
        { status: 400 },
      );
    }
    updates.sophieBookingAuthority = raw.sophieBookingAuthority;
  }

  if ("sophieJobAuthority" in raw) {
    if (typeof raw.sophieJobAuthority !== "boolean") {
      return NextResponse.json(
        { ok: false, error: "Assistant job authority must be enabled or disabled." },
        { status: 400 },
      );
    }
    updates.sophieJobAuthority = raw.sophieJobAuthority;
  }

  if ("workingHours" in raw) {
    if (!raw.workingHours || typeof raw.workingHours !== "object") {
      return NextResponse.json(
        { ok: false, error: "Enter valid working hours." },
        { status: 400 },
      );
    }
    const hoursRaw = raw.workingHours as Record<string, unknown>;
    const parsed = parseWorkingHoursInput(hoursRaw.startTime, hoursRaw.endTime);
    if (!parsed.ok) {
      return NextResponse.json(
        { ok: false, error: parsed.error },
        { status: 400 },
      );
    }
    updates.workingHours = parsed.value;
  }

  if ("openDays" in raw) {
    const openDays = parseOpenDays(raw.openDays);
    if (!openDays) {
      return NextResponse.json(
        { ok: false, error: "Choose at least one day you're open." },
        { status: 400 },
      );
    }
    updates.openDays = openDays;
  }

  const current = await getBusinessProfile(auth.businessId);
  if (!current) {
    return NextResponse.json(
      { ok: false, error: "Business not found." },
      { status: 404 },
    );
  }

  if ("enabledModules" in raw) {
    const parsed = normalizeModuleSettingsPatch(raw.enabledModules);
    if (!parsed.ok) {
      return NextResponse.json(
        { ok: false, error: parsed.error },
        { status: 400 },
      );
    }
    const merged = mergeModuleSettings(current.enabledModules, parsed.value);
    updates.enabledModules = merged;
  }

  const registeredForGst =
    "registeredForGst" in updates
      ? updates.registeredForGst!
      : current.registeredForGst;

  if (registeredForGst) {
    const nextGst =
      "gstPercentage" in updates
        ? updates.gstPercentage
        : current.gstPercentage;
    if (nextGst == null) {
      updates.gstPercentage = 10;
    }
  }

  if (Object.keys(updates).length === 0) {
    return NextResponse.json(
      { ok: false, error: "No valid fields to update." },
      { status: 400 },
    );
  }

  await updateBusinessProfile(auth.businessId, updates);
  const profile = await getBusinessProfile(auth.businessId);

  if (profile && "serviceAreas" in updates) {
    const slug = profile.bookingSlug?.trim();
    if (slug) {
      revalidatePath(`/booknow/${slug}`);
    }
    const path = profile.bookingPath?.trim();
    if (path && path.startsWith("/")) {
      revalidatePath(path);
    }
  }

  return NextResponse.json({ ok: true, profile });
}
