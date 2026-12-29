import { adoptOnboardingLogo } from "@/lib/security/logo-storage";
import { resolveAppBaseUrl } from "@/lib/config/base-url";
import { getStorageBucketName } from "@/lib/firebase/admin";
import { trustedStorageObject } from "@/lib/security/file-types";
import { verifyAccountIdToken } from "@/lib/auth/account-access";
import { superAdminProfileAllowed } from "@/lib/auth/access-state";
import "server-only";
import { agentName, agentVoice } from "@/lib/ai/agent-identity";
import { inaccessibleInitialPassword, issueActivationLink } from "@/lib/auth/activation";
import { parseSlotCapacityFromBusiness } from "@/lib/calendar/slot-capacity";
import {
  DEFAULT_WORKING_HOURS,
  parseOpenDays,
  parseWorkingHoursFromBusiness,
  type BusinessWorkingHours,
} from "@/lib/calendar/working-hours";
import { assertBusinessActive } from "@/lib/onboarding/business-status";
import { adminAuth, adminDb } from "@/lib/firebase/admin";
import {
  isReservedSlug,
  slugifyBusinessName,
} from "@/lib/onboarding/booking-slug";
import {
  validateOnboardingPayload,
  type OnboardingPayload,
  type TenantSource,
  type TenantStatus,
} from "@/lib/onboarding/types";
import {
  buildTenantSubscriptionFields,
  getSubscriptionPlanById,
  listSubscriptionPlans,
} from "@/lib/subscription-plans/server";
import {
  buildTenantSmsFields,
  resolveSmsPackageForPlan,
} from "@/lib/sms-packages/server";
import type { SubscriptionPlan } from "@/lib/subscription-plans/types";
import { sendOwnerWelcomeEmail } from "@/lib/email/templates";
import {
  findStaffOwnerPhoneConflict,
  PHONE_TAKEN_ERROR,
} from "@/lib/users/phone-uniqueness";
import { PLATFORM_TIME_ZONE } from "@/lib/platform/timezone";
import { allocateTenantNumber } from "@/lib/reference-codes.server";
import {
  NEW_BUSINESS_MODULE_DEFAULTS,
  parseBusinessModuleSettings,
  type BusinessModuleSettings,
} from "@/lib/business/module-settings";
import { parseFeePayerMode, type FeePayerMode } from "@/lib/stripe/fees";
import {
  buildCareplusLinkedNdisSetupDoc,
  buildRequestedNdisSetupDoc,
  isNdisSetupEnabled,
  NDIS_SETUPS_COLLECTION,
} from "@/lib/ndis/server";
import {
  careplusSubscriptionSummary,
  type CareplusTradeSubscription,
  postcodeFromAddress,
  timezoneForState,
  tradeBusinessStructure,
  type CareplusAccountRequest,
} from "@/lib/integrations/careplus/accounts";
import { FieldValue, type DocumentReference } from "firebase-admin/firestore";

/**
 * Find an unused booking slug for a new business. Falls back to appending a
 * short random suffix if the preferred slug is taken or reserved.
 */
async function reserveBookingSlug(name: string): Promise<string> {
  const base = slugifyBusinessName(name) || "business";
  const candidates = [base];
  if (isReservedSlug(base)) candidates.length = 0;

  for (let attempt = 0; attempt < 12; attempt += 1) {
    const candidate =
      candidates.shift() ??
      `${base}-${Math.random().toString(36).slice(2, 6)}`;
    if (isReservedSlug(candidate)) continue;
    const existing = await adminDb
      .collection("businesses")
      .where("bookingSlug", "==", candidate)
      .limit(1)
      .get();
    if (existing.empty) return candidate;
  }
  // Last resort — should never get here.
  return `${base}-${Date.now().toString(36)}`;
}

type CreateTenantOptions = {
  source: TenantSource;
  status: TenantStatus;
  createdByUid?: string | null;
  createdByEmail?: string | null;
};

export type CreateTenantResult =
  | { ok: true; tenantId: string; uid?: string }
  | { ok: false; error: string };

/**
 * Verify that a request bears a valid Firebase ID token belonging to a
 * super-admin user. Returns the decoded token on success.
 */
export async function requireSuperAdmin(req: Request): Promise<
  | { ok: true; uid: string; email: string | undefined }
  | { ok: false; status: number; error: string }
> {
  const authHeader = req.headers.get("authorization") ?? "";
  const match = authHeader.match(/^Bearer (.+)$/);
  if (!match) {
    return { ok: false, status: 401, error: "Missing authorization header." };
  }

  try {
    const decoded = await verifyAccountIdToken(match[1]);
    const isSuperAdmin =
      decoded.superAdmin === true || decoded.role === "super_admin";

    if (!isSuperAdmin) {
      const snap = await adminDb
        .collection("super_admins")
        .doc(decoded.uid)
        .get();
      if (!snap.exists || !superAdminProfileAllowed(snap.data())) {
        return { ok: false, status: 403, error: "Super admin access required." };
      }
    }

    return { ok: true, uid: decoded.uid, email: decoded.email };
  } catch {
    return { ok: false, status: 401, error: "Invalid or expired session." };
  }
}

async function resolveOnboardingPlan(
  selectedPlanId: string,
  options: { allowHidden?: boolean },
): Promise<{ ok: true; plan: SubscriptionPlan } | { ok: false; error: string }> {
  const plan = await getSubscriptionPlanById(selectedPlanId);
  if (!plan || !plan.active) {
    return { ok: false, error: "Please select a valid subscription plan." };
  }
  if (plan.hidden && !options.allowHidden) {
    return { ok: false, error: "This plan is not available for signup." };
  }
  return { ok: true, plan };
}

export async function createTenantFromPayload(
  raw: Partial<OnboardingPayload>,
  options: CreateTenantOptions
): Promise<CreateTenantResult> {
  const validated = validateOnboardingPayload(raw, { requirePassword: false });
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }

  const planResult = await resolveOnboardingPlan(validated.value.selectedPlanId, {
    allowHidden: true,
  });
  if (!planResult.ok) {
    return { ok: false, error: planResult.error };
  }

  return createTenantWithOwnerAccount(validated.value, planResult.plan, {
    password: inaccessibleInitialPassword(),
    status: options.status,
    source: options.source,
    createdByUid: options.createdByUid ?? null,
    createdByEmail: options.createdByEmail ?? null,
  });
}

async function createTenantWithOwnerAccount(
  value: OnboardingPayload,
  selectedPlan: SubscriptionPlan,
  options: {
    password: string;
    status: TenantStatus;
    source: TenantSource;
    createdByUid?: string | null;
    createdByEmail?: string | null;
    /** A Sales lead id from the sign-up link (64 hex characters, already checked). */
    salesLeadRef?: string | null;
  }
): Promise<CreateTenantResult> {
  try {
    await adminAuth.getUserByEmail(value.accountEmail);
    return {
      ok: false,
      error: "An account with this email already exists.",
    };
  } catch (error: unknown) {
    const code = (error as { code?: string }).code;
    if (code !== "auth/user-not-found") {
      return { ok: false, error: "Could not verify email availability." };
    }
  }

  if (value.businessPhone) {
    const phoneConflict = await findStaffOwnerPhoneConflict(
      value.businessPhone,
    );
    if (phoneConflict) {
      return { ok: false, error: PHONE_TAKEN_ERROR };
    }
  }

  let uid: string | null = null;

  if (!resolveAppBaseUrl()) {
    return { ok: false, error: "Configure APP_URL before provisioning accounts." };
  }

  try {
    const authUser = await adminAuth.createUser({
      email: value.accountEmail,
      password: options.password,
      displayName: value.ownerFullName || value.businessName,
      emailVerified: false,
    });
    uid = authUser.uid;

    const businessRef = adminDb.collection("businesses").doc();
    const tenantId = businessRef.id;
    value = { ...value, logoUrl: await adoptOnboardingLogo(value.logoUrl, tenantId) };
    const now = FieldValue.serverTimestamp();
    const bookingSlug = await reserveBookingSlug(value.businessName);
    const tenantNumber = await allocateTenantNumber();

    await adminAuth.setCustomUserClaims(uid, {
      role: "pending_owner",
      businessId: tenantId,
    });

    const subscriptionFields = buildTenantSubscriptionFields(selectedPlan);
    const smsPackage = await resolveSmsPackageForPlan(selectedPlan);
    const smsFields = smsPackage
      ? buildTenantSmsFields(smsPackage, {
          subscriptionValidityDays: selectedPlan.validityDays,
        })
      : {};
    const salesLeadRef = await unclaimedSalesLeadRef(options.salesLeadRef);
    // The NDIS path is only recorded as a request here. A verified owner must
    // confirm it after activation; nothing is linked, enabled or charged.
    const ndisRequested = value.workspacePath === "ndis" && isNdisSetupEnabled();
    const batch = adminDb.batch();
    if (ndisRequested) {
      batch.set(
        adminDb.collection(NDIS_SETUPS_COLLECTION).doc(tenantId),
        buildRequestedNdisSetupDoc({
          businessId: tenantId,
          source: options.source === "self_signup" ? "self_signup" : "admin_provisioning",
          requestedBy: options.createdByUid ?? null,
          services: value.ndisSetup ?? null,
        }),
      );
    }
    batch.set(
      businessRef,
      {
        ...businessDocument(businessRef, value, selectedPlan, {
          ndisRequested,
          status: options.status,
          source: options.source,
          ownerUid: uid,
          bookingSlug,
          createdByUid: options.createdByUid ?? null,
          createdByEmail: options.createdByEmail ?? null,
          tenantNumber,
          subscriptionFields: { ...subscriptionFields.business, ...smsFields },
        }),
        ...(salesLeadRef ? { salesLeadRef, salesLeadLinkSource: "signup_link", salesLeadLinkedAt: now } : {}),
      }
    );
    batch.set(adminDb.collection("users").doc(uid), {
      uid,
      email: value.accountEmail,
      fullName: value.ownerFullName || null,
      businessId: tenantId,
      role: "owner",
      activationRequired: true,
      mustChangePassword: true,
      emailVerificationRequired: true,
      ...subscriptionFields.ownerUser,
      createdAt: now,
      updatedAt: now,
    });
    await batch.commit();

    const activationUrl = await issueActivationLink(uid, "owner");
    await sendOwnerWelcomeEmail({
      email: value.accountEmail,
      phone: value.businessPhone || null,
      ownerName: value.ownerFullName || null,
      businessName: value.businessName,
      bookingSlug,
      planName: selectedPlan.name,
      logoUrl: value.logoUrl ?? null,
      businessId: tenantId,
      activationUrl,
    });

    return { ok: true, tenantId, uid };
  } catch (error: unknown) {
    if (uid) {
      try {
        await adminAuth.deleteUser(uid);
      } catch {
        /* rollback best-effort */
      }
    }

    const code = (error as { code?: string }).code;
    if (code === "auth/email-already-exists") {
      return {
        ok: false,
        error: "An account with this email already exists.",
      };
    }
    if (code === "auth/weak-password") {
      return { ok: false, error: "Could not set the default account password." };
    }

    console.error("createTenantWithOwnerAccount failed:", error);
    return { ok: false, error: "Could not create the tenant. Please try again." };
  }
}

function businessDocument(
  ref: DocumentReference,
  value: OnboardingPayload,
  _selectedPlan: SubscriptionPlan,
  options: {
    status: TenantStatus;
    source: TenantSource;
    ownerUid?: string | null;
    bookingSlug: string;
    createdByUid?: string | null;
    createdByEmail?: string | null;
    tenantNumber: number;
    subscriptionFields: Record<string, unknown>;
    ndisRequested?: boolean;
  }
) {
  const now = FieldValue.serverTimestamp();

  return {
    id: ref.id,
    businessName: value.businessName,
    businessType: value.businessType,
    // Workspace path is independent of businessType ("Cleaning" stays Cleaning).
    operatingPath: "standard",
    ...(options.ndisRequested ? { ndisSetupRequested: true } : {}),
    abn: value.abn || null,
    businessStructure: value.businessStructure,
    registeredForGst: value.registeredForGst,
    gstPercentage: value.registeredForGst ? 10 : null,
    businessAddress: value.businessAddress || null,
    state: value.state,
    postcode: value.postcode,
    timezone: value.timezone,
    businessPhone: value.businessPhone,
    businessEmail: value.accountEmail,
    mainSuburb: `${value.state}, ${value.postcode}`,
    serviceAreas: value.serviceAreas,
    logoUrl: value.logoUrl ?? null,
    bookingSlug: options.bookingSlug,
    bookingPath: `/booknow/${options.bookingSlug}`,
    ownerUid: options.ownerUid ?? null,
    owner: {
      fullName: value.ownerFullName || null,
      email: value.accountEmail,
    },
    ...options.subscriptionFields,
    emailVerificationPending: options.source === "self_signup",
    status: options.status,
    source: options.source,
    isActive: options.status === "active",
    onboardingProgress: 100,
    onboardingStep: "complete",
    createdByUid: options.createdByUid ?? null,
    createdByEmail: options.createdByEmail ?? null,
    tenantNumber: options.tenantNumber,
    createdAt: now,
    updatedAt: now,
    workingHours: DEFAULT_WORKING_HOURS,
    enabledModules: { ...NEW_BUSINESS_MODULE_DEFAULTS },
  };
}

export type BusinessProfilePlan = {
  name: string;
  price: number;
  period: string;
};

export type BankTransferDetails = {
  bankName: string;
  businessName: string;
  bsb: string;
  accountNumber: string;
};

export type SophieCallingHours = { start: string; end: string; weekdaysOnly: boolean };
export const DEFAULT_SOPHIE_CALLING_HOURS: SophieCallingHours = { start: "09:00", end: "17:00", weekdaysOnly: true };

/** Reads a small profile for the current owner's business. */
export type BusinessProfile = {
  businessName: string | null;
  logoUrl: string | null;
  bookingSlug: string | null;
  bookingPath: string | null;
  registeredForGst: boolean;
  gstPercentage: number | null;
  businessAddress: string | null;
  businessEmail: string | null;
  businessPhone: string | null;
  abn: string | null;
  /** Google review / write-a-review URL sent to customers after paid invoices. */
  googleReviewUrl: string | null;
  businessType: string | null;
  state: string | null;
  timezone: string | null;
  plan: BusinessProfilePlan | null;
  termsAndConditions: string | null;
  serviceAreas: string[];
  slotCapacityJobs: number;
  slotCapacityInspectionRequests: number;
  /** Owner permission for Sophie to confirm assigned inspection requests. */
  sophieBookingAuthority: boolean;
  /** Owner permission for Sophie to book, reschedule and cancel jobs by voice. */
  sophieJobAuthority: boolean;
  sophieTalkEnabled: boolean;
  sophieAgentName: string;
  sophieAgentVoice: string;
  sophieLiveListenEnabled: boolean;
  /** Owner permission for automatic missed-call callbacks. */
  sophieMissedCallbacksEnabled: boolean;
  /** Explicit business-owner permission for Sophie invoice calls. */
  sophieInvoiceCallsEnabled: boolean;
  sophieCallingHours: SophieCallingHours;
  workingHours: BusinessWorkingHours;
  /** Open weekdays (0 = Sunday); null until the owner sets them. */
  openDays: number[] | null;
  enabledModules: BusinessModuleSettings;
  /** Who covers the Stripe processing fee on customer payments. */
  feePayerMode: FeePayerMode;
  /** Connected Stripe account id (null until the owner connects Stripe). */
  stripeConnectAccountId: string | null;
  /** True once the connected account can accept charges. */
  stripeConnectOnboarded: boolean;
  bankTransferDetails: BankTransferDetails | null;
  /** NDIS setup is switched on and this business asked for it or confirmed it. */
  ndisVisible: boolean;
};

function parseGstPercentage(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  if (raw < 0 || raw > 100) return null;
  return Math.round(raw * 100) / 100;
}

export async function getBusinessProfile(
  businessId: string,
): Promise<BusinessProfile | null> {
  const snap = await adminDb.collection("businesses").doc(businessId).get();
  if (!snap.exists) return null;
  const data = snap.data() ?? {};
  const slug =
    typeof data.bookingSlug === "string" ? data.bookingSlug : null;
  const registeredForGst = Boolean(data.registeredForGst);
  const parsedGst = parseGstPercentage(data.gstPercentage);
  const planRaw = data.plan as
    | { name?: string; price?: number; period?: string }
    | null
    | undefined;
  const plan =
    planRaw && typeof planRaw.name === "string" && planRaw.name.trim()
      ? {
          name: planRaw.name.trim(),
          price:
            typeof planRaw.price === "number" && Number.isFinite(planRaw.price)
              ? planRaw.price
              : 0,
          period:
            typeof planRaw.period === "string" && planRaw.period.trim()
              ? planRaw.period.trim()
              : "mo",
        }
      : null;
  return {
    businessName:
      typeof data.businessName === "string" ? data.businessName : null,
    logoUrl: typeof data.logoUrl === "string" ? data.logoUrl : null,
    bookingSlug: slug,
    bookingPath:
      typeof data.bookingPath === "string"
        ? data.bookingPath
        : slug
          ? `/booknow/${slug}`
          : null,
    registeredForGst,
    gstPercentage: registeredForGst ? (parsedGst ?? 10) : null,
    businessAddress:
      typeof data.businessAddress === "string" ? data.businessAddress : null,
    businessEmail:
      typeof data.businessEmail === "string" ? data.businessEmail : null,
    businessPhone:
      typeof data.businessPhone === "string" ? data.businessPhone : null,
    abn: typeof data.abn === "string" ? data.abn : null,
    googleReviewUrl:
      typeof data.googleReviewUrl === "string" && data.googleReviewUrl.trim()
        ? data.googleReviewUrl.trim()
        : null,
    businessType:
      typeof data.businessType === "string" ? data.businessType : null,
    state: typeof data.state === "string" ? data.state : null,
    timezone:
      typeof data.timezone === "string" && data.timezone.trim()
        ? data.timezone
        : PLATFORM_TIME_ZONE,
    plan,
    termsAndConditions:
      typeof data.termsAndConditions === "string" &&
      data.termsAndConditions.trim()
        ? data.termsAndConditions.trim()
        : null,
    serviceAreas: Array.isArray(data.serviceAreas)
      ? (data.serviceAreas as unknown[])
          .filter((area): area is string => typeof area === "string")
          .map((area) => area.trim())
          .filter(Boolean)
      : [],
    slotCapacityJobs: parseSlotCapacityFromBusiness(data).maxJobsPerHour,
    slotCapacityInspectionRequests:
      parseSlotCapacityFromBusiness(data).maxInspectionsPerHour,
    sophieBookingAuthority: data.sophieBookingAuthority === true,
    sophieTalkEnabled: data.sophieTalkEnabled === true,
    sophieAgentName: agentName(data.sophieAgentName),
    sophieAgentVoice: agentVoice(data.sophieAgentVoice),
    sophieLiveListenEnabled: data.sophieLiveListenEnabled === true,
    sophieMissedCallbacksEnabled: data.sophieMissedCallbacksEnabled === true,
    sophieInvoiceCallsEnabled: data.sophieInvoiceCallsEnabled === true,
    sophieCallingHours: (() => {
      const hours = data.sophieCallingHours;
      if (!hours || typeof hours !== "object") return DEFAULT_SOPHIE_CALLING_HOURS;
      const value = hours as Record<string, unknown>;
      const start = typeof value.start === "string" ? value.start : "";
      const end = typeof value.end === "string" ? value.end : "";
      const validTime = (time: unknown) => typeof time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
      if (!validTime(start) || !validTime(end) || start >= end) return DEFAULT_SOPHIE_CALLING_HOURS;
      return { start, end, weekdaysOnly: value.weekdaysOnly !== false };
    })(),
    sophieJobAuthority: data.sophieJobAuthority === true,
    workingHours: parseWorkingHoursFromBusiness(data),
    openDays: parseOpenDays(data.openDays),
    enabledModules: parseBusinessModuleSettings(data),
    feePayerMode: parseFeePayerMode(data.feePayerMode),
    stripeConnectAccountId:
      typeof data.stripeConnectAccountId === "string" &&
      data.stripeConnectAccountId.trim()
        ? data.stripeConnectAccountId.trim()
        : null,
    stripeConnectOnboarded: data.stripeConnectOnboarded === true,
    ndisVisible:
      isNdisSetupEnabled() &&
      (data.operatingPath === "ndis" || data.ndisSetupRequested === true),
    bankTransferDetails: (() => {
      const details = data.bankTransferDetails;
      if (!details || typeof details !== "object") return null;
      const raw = details as Record<string, unknown>;
      const bankName = typeof raw.bankName === "string" ? raw.bankName.trim() : "";
      const businessName = typeof raw.businessName === "string" ? raw.businessName.trim() : "";
      const bsb = typeof raw.bsb === "string" ? raw.bsb.trim() : "";
      const accountNumber = typeof raw.accountNumber === "string" ? raw.accountNumber.trim() : "";
      return bankName && businessName && bsb && accountNumber
        ? { bankName, businessName, bsb, accountNumber }
        : null;
    })(),
  };
}

/** Updates editable business profile fields for the settings page. */
export async function updateBusinessProfile(
  businessId: string,
  updates: {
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
    workingHours?: BusinessWorkingHours;
    openDays?: number[];
    enabledModules?: BusinessModuleSettings;
    feePayerMode?: FeePayerMode;
    bankTransferDetails?: BankTransferDetails | null;
  },
): Promise<void> {
  const payload: Record<string, unknown> = {
    updatedAt: FieldValue.serverTimestamp(),
  };

  if ("feePayerMode" in updates && updates.feePayerMode) {
    payload.feePayerMode = updates.feePayerMode;
  }

  if ("bankTransferDetails" in updates) {
    payload.bankTransferDetails = updates.bankTransferDetails;
  }

  if ("businessName" in updates) {
    payload.businessName = updates.businessName;
  }

  if ("businessAddress" in updates) {
    payload.businessAddress = updates.businessAddress;
  }

  if ("businessEmail" in updates) {
    payload.businessEmail = updates.businessEmail;
  }

  if ("businessPhone" in updates) {
    payload.businessPhone = updates.businessPhone;
  }

  if ("abn" in updates) {
    payload.abn = updates.abn;
  }

  if ("googleReviewUrl" in updates) {
    payload.googleReviewUrl = updates.googleReviewUrl;
  }

  if ("timezone" in updates) {
    payload.timezone = updates.timezone;
  }

  if ("logoUrl" in updates) {
    if (updates.logoUrl) trustedStorageObject(updates.logoUrl, getStorageBucketName(), [`business-logos/${businessId}/`]);
    payload.logoUrl = updates.logoUrl;
  }

  if ("registeredForGst" in updates) {
    payload.registeredForGst = updates.registeredForGst;
    if (updates.registeredForGst === false) {
      payload.gstPercentage = null;
    }
  }

  if ("gstPercentage" in updates) {
    payload.gstPercentage = updates.gstPercentage;
  }

  if ("termsAndConditions" in updates) {
    payload.termsAndConditions = updates.termsAndConditions;
  }

  if ("serviceAreas" in updates) {
    payload.serviceAreas = updates.serviceAreas;
  }

  if ("slotCapacityJobs" in updates) {
    payload.slotCapacityJobs = updates.slotCapacityJobs;
  }

  if ("slotCapacityInspectionRequests" in updates) {
    payload.slotCapacityInspectionRequests = updates.slotCapacityInspectionRequests;
  }

  if ("sophieBookingAuthority" in updates) {
    payload.sophieBookingAuthority = updates.sophieBookingAuthority === true;
    payload.sophieBookingAuthorityUpdatedAt = FieldValue.serverTimestamp();
  }

  if ("sophieJobAuthority" in updates) {
    payload.sophieJobAuthority = updates.sophieJobAuthority === true;
    payload.sophieJobAuthorityUpdatedAt = FieldValue.serverTimestamp();
  }

  if ("workingHours" in updates && updates.workingHours) {
    payload.workingHours = updates.workingHours;
  }

  if ("openDays" in updates && updates.openDays) {
    payload.openDays = updates.openDays;
  }

  if ("enabledModules" in updates && updates.enabledModules) {
    payload.enabledModules = {
      requests: true,
      quotations: updates.enabledModules.quotations,
      invoices: updates.enabledModules.invoices,
      jobs: updates.enabledModules.jobs,
      expenses: updates.enabledModules.expenses,
    };
  }

  await adminDb.collection("businesses").doc(businessId).update(payload);
}

/** Super-admin update of tenant trade module toggles. */
export async function updateTenantModules(
  businessId: string,
  enabledModules: BusinessModuleSettings,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const trimmedId = businessId.trim();
  if (!trimmedId) {
    return { ok: false, error: "Tenant id is required." };
  }

  const snap = await adminDb.collection("businesses").doc(trimmedId).get();
  if (!snap.exists) {
    return { ok: false, error: "Tenant not found." };
  }

  await adminDb.collection("businesses").doc(trimmedId).update({
    enabledModules: {
      requests: true,
      quotations: enabledModules.quotations,
      invoices: enabledModules.invoices,
      jobs: enabledModules.jobs,
      expenses: enabledModules.expenses,
    },
    updatedAt: FieldValue.serverTimestamp(),
  });

  return { ok: true };
}

/** Updates (or clears) the logo on a business document. */
export async function updateBusinessLogo(
  businessId: string,
  logoUrl: string | null,
): Promise<void> {
  await updateBusinessProfile(businessId, { logoUrl });
}

export type BusinessMemberAuth = {
  ok: true;
  uid: string;
  email: string | undefined;
  businessId: string;
  role: string;
};

/**
 * Verifies owner, admin, or staff with a businessId claim (admin panel users).
 */
export async function requireBusinessMember(req: Request): Promise<
  BusinessMemberAuth | { ok: false; status: number; error: string }
> {
  const authHeader = req.headers.get("authorization") ?? "";
  const match = authHeader.match(/^Bearer (.+)$/);
  if (!match) {
    return { ok: false, status: 401, error: "Missing authorization header." };
  }

  try {
    const decoded = await verifyAccountIdToken(match[1]);
    let businessId =
      typeof decoded.businessId === "string" ? decoded.businessId : null;
    let role = typeof decoded.role === "string" ? decoded.role : null;

    if (!businessId || !role) {
      const userSnap = await adminDb.collection("users").doc(decoded.uid).get();
      if (userSnap.exists) {
        const data = userSnap.data() ?? {};
        if (!businessId && typeof data.businessId === "string") {
          businessId = data.businessId;
        }
        if (!role && typeof data.role === "string") {
          role = data.role;
        }
      }
    }

    if (role === "business_owner") role = "owner";

    if (
      !businessId ||
      (role !== "owner" && role !== "admin" && role !== "staff")
    ) {
      return {
        ok: false,
        status: 403,
        error: "Business member access required.",
      };
    }

    const accessDenied = await assertBusinessActive(businessId);
    if (accessDenied) {
      return accessDenied;
    }

    return {
      ok: true,
      uid: decoded.uid,
      email: decoded.email,
      businessId,
      role,
    };
  } catch {
    return { ok: false, status: 401, error: "Invalid or expired session." };
  }
}

async function resolveBusinessIdFromBookingSlug(
  slug: string,
): Promise<string | null> {
  const trimmed = slug.trim();
  if (!trimmed) return null;
  const snap = await adminDb
    .collection("businesses")
    .where("bookingSlug", "==", trimmed)
    .limit(1)
    .get();
  return snap.empty ? null : snap.docs[0].id;
}

export type AuditLogAccess =
  | { ok: true; scope: "platform"; uid: string; email: string | undefined }
  | {
      ok: true;
      scope: "tenant";
      uid: string;
      email: string | undefined;
      businessId: string;
      role: string;
    }
  | {
      ok: true;
      scope: "customer";
      uid: string;
      email: string | undefined;
      businessId: string;
    };

/**
 * Resolves who may read audit logs and how results must be scoped.
 * Super admin → all tenants; owner/staff → own business; customer → own activity.
 */
export async function resolveAuditLogAccess(
  req: Request,
  options?: { bookingSlug?: string | null },
): Promise<AuditLogAccess | { ok: false; status: number; error: string }> {
  const authHeader = req.headers.get("authorization") ?? "";
  const match = authHeader.match(/^Bearer (.+)$/);
  if (!match) {
    return { ok: false, status: 401, error: "Missing authorization header." };
  }

  try {
    const decoded = await verifyAccountIdToken(match[1]);
    const claimRole = decoded.role;
    const isSuperAdminClaim =
      decoded.superAdmin === true || claimRole === "super_admin";

    if (isSuperAdminClaim) {
      return { ok: true, scope: "platform", uid: decoded.uid, email: decoded.email };
    }

    const superSnap = await adminDb
      .collection("super_admins")
      .doc(decoded.uid)
      .get();
    if (superSnap.exists && superAdminProfileAllowed(superSnap.data())) {
      return { ok: true, scope: "platform", uid: decoded.uid, email: decoded.email };
    }

    const businessIdClaim =
      typeof decoded.businessId === "string" ? decoded.businessId : null;

    if (
      businessIdClaim &&
      (claimRole === "owner" || claimRole === "admin" || claimRole === "staff")
    ) {
      return {
        ok: true,
        scope: "tenant",
        uid: decoded.uid,
        email: decoded.email,
        businessId: businessIdClaim,
        role: typeof claimRole === "string" ? claimRole : "staff",
      };
    }

    const customerSnap = await adminDb.collection("customers").doc(decoded.uid).get();
    if (!customerSnap.exists) {
      return { ok: false, status: 403, error: "Access denied." };
    }

    const data = customerSnap.data() ?? {};
    let businessId =
      typeof data.registeredBusinessId === "string"
        ? data.registeredBusinessId
        : null;
    const storedSlug =
      typeof data.registeredBookingSlug === "string"
        ? data.registeredBookingSlug
        : null;
    const slug = (options?.bookingSlug?.trim() || storedSlug || "").trim();

    if (!businessId && slug) {
      businessId = await resolveBusinessIdFromBookingSlug(slug);
    }

    if (!businessId) {
      return {
        ok: false,
        status: 403,
        error: "Could not determine your business.",
      };
    }

    return {
      ok: true,
      scope: "customer",
      uid: decoded.uid,
      email: decoded.email,
      businessId,
    };
  } catch {
    return { ok: false, status: 401, error: "Invalid or expired session." };
  }
}

/**
 * A lead id from a Sales sign-up link, kept only while no other business is linked to that lead.
 * One lead links to one business; a second sign-up with the same link is created without the link.
 */
async function unclaimedSalesLeadRef(leadRef: string | null | undefined): Promise<string | null> {
  if (!leadRef) return null;
  try {
    const taken = await adminDb.collection("businesses").where("salesLeadRef", "==", leadRef).limit(1).get();
    return taken.empty ? leadRef : null;
  } catch {
    return null;
  }
}

export async function registerSelfSignupTenant(
  raw: Partial<OnboardingPayload>,
  extras: { salesLeadRef?: string | null } = {},
): Promise<CreateTenantResult> {
  const validated = validateOnboardingPayload(raw, { requirePassword: true });
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }
  const value = validated.value;
  const password = value.password!;

  const planResult = await resolveOnboardingPlan(value.selectedPlanId, {
    allowHidden: false,
  });
  if (!planResult.ok) {
    return { ok: false, error: planResult.error };
  }

  return createTenantWithOwnerAccount(value, planResult.plan, {
    password,
    status: "pending_review",
    source: "self_signup",
    salesLeadRef: extras.salesLeadRef ?? null,
  });
}

// ---------------------------------------------------------------------------
// Accounts created from a CarePlus provider registration
// ---------------------------------------------------------------------------

export const CAREPLUS_ACCOUNT_LINKS_COLLECTION = "careplus_account_links";
const CAREPLUS_CLAIM_STALE_MS = 2 * 60 * 1000;

export type CareplusTenantResult =
  | {
      ok: true;
      status: "created" | "existing";
      tenantId: string;
      uid: string;
      subscription: CareplusTradeSubscription | null;
    }
  | { ok: false; status: number; code: string; error: string };

/** The plan and trial a business is on now; null when it cannot be read. */
async function readCareplusSubscription(tenantId: string): Promise<CareplusTradeSubscription | null> {
  try {
    const snap = await adminDb.collection("businesses").doc(tenantId).get();
    return snap.exists ? careplusSubscriptionSummary(snap.data() ?? {}) : null;
  } catch {
    return null;
  }
}

/**
 * The plan for businesses created from CarePlus: CAREPLUS_TRADE_PLAN_ID when
 * set, otherwise the active "Starter" plan, otherwise the lowest-priced one.
 */
async function resolveCareplusPlan(): Promise<SubscriptionPlan | null> {
  const configured = process.env.CAREPLUS_TRADE_PLAN_ID?.trim();
  if (configured) {
    const plan = await getSubscriptionPlanById(configured);
    return plan?.active ? plan : null;
  }
  const plans = await listSubscriptionPlans({ includeHidden: true });
  return plans.find((plan) => plan.name.trim().toLowerCase() === "starter") ?? plans[0] ?? null;
}

/**
 * Creates an active Trade business and owner login for a CarePlus provider.
 * The owner signs in with the same email and the password they confirmed in
 * CarePlus. CarePlus already verified the email, so no activation is needed.
 *
 * One CarePlus provider gets at most one Trade business: the provider id is
 * claimed first, so a retry returns the business that already exists. An
 * email that already has a Trade login is never taken over.
 */
export async function createCareplusTenant(
  input: CareplusAccountRequest,
): Promise<CareplusTenantResult> {
  const linkRef = adminDb.collection(CAREPLUS_ACCOUNT_LINKS_COLLECTION).doc(input.providerId);
  const claim = await adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(linkRef);
    const data = snap.data();
    if (data && data.status === "complete") return { kind: "existing", data } as const;
    if (data?.status === "pending" && Date.now() - Number(data.startedAtMs ?? 0) < CAREPLUS_CLAIM_STALE_MS) {
      return { kind: "busy" } as const;
    }
    tx.set(linkRef, {
      status: "pending",
      providerId: input.providerId,
      careplusUid: input.careplusUid,
      email: input.email,
      startedAtMs: Date.now(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { kind: "claimed" } as const;
  });
  if (claim.kind === "busy") {
    return { ok: false, status: 409, code: "in_progress", error: "Your BMS Pro Trade login is already being created. Try again in a minute." };
  }
  if (claim.kind === "existing") {
    const existing = claim.data;
    if (existing.careplusUid !== input.careplusUid || existing.email !== input.email) {
      return { ok: false, status: 409, code: "provider_linked", error: "This CarePlus workspace already has a BMS Pro Trade business for another login." };
    }
    const tenantId = String(existing.businessId);
    return {
      ok: true,
      status: "existing",
      tenantId,
      uid: String(existing.tradeUid),
      subscription: await readCareplusSubscription(tenantId),
    };
  }

  const release = () => linkRef.delete().catch(() => undefined);
  try {
    await adminAuth.getUserByEmail(input.email);
    await release();
    return {
      ok: false,
      status: 409,
      code: "account_exists",
      error: "This email already has a BMS Pro Trade login. Sign in to BMS Pro Trade with that password, then connect this workspace from NDIS setup.",
    };
  } catch (error: unknown) {
    if ((error as { code?: string }).code !== "auth/user-not-found") {
      await release();
      throw error;
    }
  }

  const plan = await resolveCareplusPlan();
  if (!plan) {
    await release();
    return { ok: false, status: 503, code: "no_plan", error: "BMS Pro Trade has no subscription plan for new businesses. Contact support." };
  }

  const postcode = postcodeFromAddress(input.address);
  const phoneTaken = input.phone ? await findStaffOwnerPhoneConflict(input.phone) : null;
  const value: OnboardingPayload = {
    businessType: "Other",
    businessName: input.businessName,
    abn: input.abn,
    businessStructure: tradeBusinessStructure(input.businessStructure),
    registeredForGst: false,
    businessAddress: input.address,
    state: input.state,
    postcode,
    timezone: timezoneForState(input.state),
    // Phone numbers are unique across Trade owners and staff; a clash is left blank.
    businessPhone: phoneTaken ? "" : input.phone,
    ownerFullName: input.ownerName,
    accountEmail: input.email,
    selectedPlanId: plan.id,
    serviceAreas: [input.state],
    logoUrl: null,
    workspacePath: "ndis",
    ndisSetup: null,
  };

  let uid: string | null = null;
  try {
    const authUser = await adminAuth.createUser({
      email: input.email,
      password: input.password,
      displayName: input.ownerName || input.businessName,
      emailVerified: true,
    });
    uid = authUser.uid;

    const businessRef = adminDb.collection("businesses").doc();
    const tenantId = businessRef.id;
    const now = FieldValue.serverTimestamp();
    const bookingSlug = await reserveBookingSlug(value.businessName);
    const tenantNumber = await allocateTenantNumber();
    const subscriptionFields = buildTenantSubscriptionFields(plan);
    const smsPackage = await resolveSmsPackageForPlan(plan);
    const smsFields = smsPackage
      ? buildTenantSmsFields(smsPackage, { subscriptionValidityDays: plan.validityDays })
      : {};
    // Claims first: if the batch below fails, deleting the user undoes this too.
    await adminAuth.setCustomUserClaims(uid, { role: "owner", businessId: tenantId });

    const batch = adminDb.batch();
    batch.set(businessRef, {
      ...businessDocument(businessRef, value, plan, {
        status: "active",
        source: "careplus",
        ownerUid: uid,
        bookingSlug,
        tenantNumber,
        subscriptionFields: { ...subscriptionFields.business, ...smsFields },
      }),
      operatingPath: "ndis",
      postcode: postcode || null,
      mainSuburb: postcode ? `${value.state}, ${postcode}` : value.state,
      careplus: { providerId: input.providerId, linkedAt: now },
    });
    batch.set(adminDb.collection("users").doc(uid), {
      uid,
      email: value.accountEmail,
      fullName: value.ownerFullName || null,
      businessId: tenantId,
      role: "owner",
      activationRequired: false,
      mustChangePassword: false,
      emailVerificationRequired: false,
      ...subscriptionFields.ownerUser,
      createdAt: now,
      updatedAt: now,
    });
    batch.set(
      adminDb.collection(NDIS_SETUPS_COLLECTION).doc(tenantId),
      buildCareplusLinkedNdisSetupDoc({
        businessId: tenantId,
        ownerUid: uid,
        ownerEmail: value.accountEmail,
        providerId: input.providerId,
        providerName: input.businessName,
        services: input.ndisServices,
      }),
    );
    batch.set(linkRef, {
      status: "complete",
      providerId: input.providerId,
      careplusUid: input.careplusUid,
      email: input.email,
      tradeUid: uid,
      businessId: tenantId,
      completedAt: now,
      updatedAt: now,
    });
    await batch.commit();

    return {
      ok: true,
      status: "created",
      tenantId,
      uid,
      subscription: careplusSubscriptionSummary(subscriptionFields.business),
    };
  } catch (error: unknown) {
    if (uid) {
      await adminAuth.deleteUser(uid).catch(() => undefined);
    }
    await release();
    const code = (error as { code?: string }).code;
    if (code === "auth/email-already-exists") {
      return { ok: false, status: 409, code: "account_exists", error: "This email already has a BMS Pro Trade login." };
    }
    if (code === "auth/invalid-password" || code === "auth/weak-password") {
      return { ok: false, status: 400, code: "weak_password", error: "BMS Pro Trade could not use this password. Choose a longer one." };
    }
    console.error("createCareplusTenant failed:", (error as Error)?.name ?? "Error");
    return { ok: false, status: 500, code: "failed", error: "BMS Pro Trade could not create the login. Please try again." };
  }
}

