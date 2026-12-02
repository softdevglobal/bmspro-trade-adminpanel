import { verifyAccountIdToken } from "@/lib/auth/account-access";
import "server-only";
import { inaccessibleInitialPassword, issueActivationLink } from "@/lib/auth/activation";

import { logAuditEvent } from "@/lib/audit/server";
import { adminAuth, adminDb } from "@/lib/firebase/admin";
import { toMillis } from "@/lib/onboarding/services/display";
import {
  buildCustomerAuthEmail,
  isScopedCustomerAuthEmail,
} from "@/lib/customer/scoped-auth";
import {
  CUSTOMER_COLLECTION,
  normalizeEmail,
  normalizePhone,
  type CustomerProfile,
  type CustomerProfileInput,
} from "@/lib/customer/types";
import { sendCustomerWelcomeEmail } from "@/lib/email/templates";
import { FieldValue } from "firebase-admin/firestore";

export type AuthedCustomer = {
  uid: string;
  /** Customer-facing email (not the scoped Firebase Auth email). */
  email: string;
  businessId: string | null;
  bookingSlug: string | null;
};

async function loadCustomerProfileDoc(
  uid: string,
): Promise<CustomerProfile | null> {
  const snap = await adminDb.collection(CUSTOMER_COLLECTION).doc(uid).get();
  if (!snap.exists) return null;
  return mapCustomerDoc(snap.id, snap.data() ?? {});
}

/** Validates a Bearer ID token from a customer client and returns uid/email. */
export async function authenticateCustomerRequest(
  request: Request,
  options: { bookingSlug?: string } = {},
): Promise<
  | { ok: true; customer: AuthedCustomer }
  | { ok: false; status: number; error: string }
> {
  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer (.+)$/);
  if (!match) {
    return { ok: false, status: 401, error: "Sign in to continue." };
  }
  try {
    const decoded = await verifyAccountIdToken(match[1]);
    const uid = decoded.uid;
    const profile = await loadCustomerProfileDoc(uid);
    const tokenEmail =
      typeof decoded.email === "string" && decoded.email
        ? decoded.email
        : null;
    const displayEmail = profile?.email
      ? normalizeEmail(profile.email)
      : tokenEmail && !isScopedCustomerAuthEmail(tokenEmail)
        ? normalizeEmail(tokenEmail)
        : "";

    const bookingSlug =
      options.bookingSlug?.trim() ||
      request.headers.get("x-booking-slug")?.trim() ||
      undefined;
    if (
      bookingSlug &&
      profile?.registeredBookingSlug &&
      profile.registeredBookingSlug.toLowerCase() !==
        bookingSlug.toLowerCase()
    ) {
      return {
        ok: false,
        status: 403,
        error: "Sign in with your account for this business.",
      };
    }

    return {
      ok: true,
      customer: {
        uid,
        email: displayEmail,
        businessId: profile?.registeredBusinessId ?? null,
        bookingSlug: profile?.registeredBookingSlug ?? null,
      },
    };
  } catch {
    return { ok: false, status: 401, error: "Session expired. Sign in again." };
  }
}

function mapCustomerDoc(uid: string, data: Record<string, unknown>): CustomerProfile {
  const registeredBusinessId =
    typeof data.registeredBusinessId === "string" &&
    data.registeredBusinessId.length > 0
      ? data.registeredBusinessId
      : null;
  const registeredBookingSlug =
    typeof data.registeredBookingSlug === "string" &&
    data.registeredBookingSlug.length > 0
      ? data.registeredBookingSlug
      : null;
  const registeredBusinessName =
    typeof data.registeredBusinessName === "string" &&
    data.registeredBusinessName.length > 0
      ? data.registeredBusinessName
      : null;

  return {
    uid,
    email: typeof data.email === "string" ? data.email : "",
    fullName: typeof data.fullName === "string" ? data.fullName : "",
    phone: typeof data.phone === "string" ? data.phone : "",
    registeredBusinessId,
    registeredBookingSlug,
    registeredBusinessName,
    company: typeof data.company === "string" ? data.company : undefined,
    notes: typeof data.notes === "string" ? data.notes : undefined,
    address: mapAddress(data.address),
    source: typeof data.source === "string" ? data.source : null,
    createdAt: toMillis(data.createdAt),
    updatedAt: toMillis(data.updatedAt),
  };
}

function mapAddress(value: unknown): CustomerProfile["address"] {
  if (!value || typeof value !== "object") return null;
  const a = value as Record<string, unknown>;
  const text = (key: string) => (typeof a[key] === "string" ? (a[key] as string) : "");
  const address = { street: text("street"), suburb: text("suburb"), state: text("state"), postcode: text("postcode") };
  return address.street || address.suburb || address.state || address.postcode ? address : null;
}

async function resolveBusinessByBookingSlug(slug: string): Promise<{
  id: string;
  bookingSlug: string;
  businessName: string;
  logoUrl: string | null;
} | null> {
  const normalized = slug.trim();
  if (!normalized) return null;

  const snap = await adminDb
    .collection("businesses")
    .where("bookingSlug", "==", normalized)
    .limit(1)
    .get();

  if (snap.empty) return null;
  const doc = snap.docs[0];
  const data = doc.data();
  return {
    id: doc.id,
    bookingSlug: normalized,
    businessName:
      typeof data.businessName === "string" ? data.businessName.trim() : "",
    logoUrl: typeof data.logoUrl === "string" ? data.logoUrl : null,
  };
}

/**
 * Writes registeredBusinessId, registeredBookingSlug, registeredBusinessName
 * once per customer (first signup from a /booknow/[slug] page).
 */
async function attachRegistrationBusinessIfEmpty(
  uid: string,
  bookingSlug: string | undefined,
): Promise<void> {
  if (!bookingSlug?.trim()) return;

  const ref = adminDb.collection(CUSTOMER_COLLECTION).doc(uid);
  const snap = await ref.get();
  const existing = snap.data() ?? {};
  if (
    typeof existing.registeredBusinessId === "string" &&
    existing.registeredBusinessId.length > 0
  ) {
    return;
  }

  const business = await resolveBusinessByBookingSlug(bookingSlug);
  if (!business) return;

  await ref.set(
    {
      registeredBusinessId: business.id,
      registeredBookingSlug: business.bookingSlug,
      registeredBusinessName: business.businessName,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
}

/** Reads or creates a baseline customer profile doc for the signed-in user. */
export async function getOrCreateCustomerProfile(
  customer: AuthedCustomer,
  options: { bookingSlug?: string } = {},
): Promise<CustomerProfile> {
  const ref = adminDb.collection(CUSTOMER_COLLECTION).doc(customer.uid);
  const snap = await ref.get();
  if (snap.exists) {
    const data = snap.data() ?? {};
    if (
      customer.email &&
      (typeof data.email !== "string" || data.email !== customer.email)
    ) {
      await ref.update({
        email: customer.email,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    await attachRegistrationBusinessIfEmpty(customer.uid, options.bookingSlug);
    const refreshed = await ref.get();
    return mapCustomerDoc(refreshed.id, refreshed.data() ?? {});
  }

  const now = FieldValue.serverTimestamp();
  await ref.set({
    uid: customer.uid,
    email: customer.email,
    fullName: "",
    phone: "",
    createdAt: now,
    updatedAt: now,
  });
  await attachRegistrationBusinessIfEmpty(customer.uid, options.bookingSlug);
  const created = await ref.get();
  const createdData = created.data() ?? {};

  await logAuditEvent({
    businessId:
      typeof createdData.registeredBusinessId === "string"
        ? createdData.registeredBusinessId
        : null,
    category: "customer",
    action: "customer.created",
    actor: {
      uid: customer.uid,
      role: "customer",
      name:
        typeof createdData.fullName === "string" && createdData.fullName
          ? createdData.fullName
          : null,
      email: customer.email,
    },
    source: "customer_portal",
    summary: `New customer ${customer.email} self-registered through the portal`,
    targetId: customer.uid,
    targetLabel:
      typeof createdData.fullName === "string" && createdData.fullName
        ? createdData.fullName
        : customer.email,
    metadata: { via: "self_signup" },
  });

  return mapCustomerDoc(created.id, createdData);
}


export type EnsuredCustomerAccount = {
  uid: string;
  email: string;
  /** True when the Firebase Auth user was created during this call. */
  created: boolean;
  /** True when a welcome email was sent during this call. */
  welcomeEmailSent: boolean;
  welcomePreviouslySent: boolean;
};

/**
 * Ensures a customer account exists for the given email - creating a Firebase
 * Auth user with an inaccessible random password and a `customers/{uid}` profile when one
 * doesn't already exist. Used when a business owner adds an inspection on a
 * customer's behalf. Welcome email with a single-use activation link on creation.
 */
export async function ensureCustomerAccount(input: {
  email: string;
  fullName: string;
  phone: string;
  businessId: string;
  businessName?: string | null;
  bookingSlug?: string | null;
  logoUrl?: string | null;
  /** Adjust welcome copy (e.g. quotation vs inspection). */
  context?: "quotation" | "inspection" | "onboarding" | null;
  /** When false, skip the welcome email even for new accounts. Defaults to true. */
  sendWelcomeEmail?: boolean;
  /** Voice intake cannot edit or take over an existing customer profile. */
  preserveExistingProfile?: boolean;
}): Promise<EnsuredCustomerAccount> {
  const email = normalizeEmail(input.email);
  const fullName = input.fullName.trim();
  const phone = normalizePhone(input.phone);

  let bookingSlug = input.bookingSlug?.trim() ?? "";
  if (!bookingSlug) {
    const businessSnap = await adminDb
      .collection("businesses")
      .doc(input.businessId)
      .get();
    const businessData = businessSnap.data() ?? {};
    bookingSlug =
      typeof businessData.bookingSlug === "string"
        ? businessData.bookingSlug.trim()
        : "";
  }
  if (!bookingSlug) {
    throw new Error("bookingSlug is required to provision a customer account.");
  }

  const authEmail = await buildCustomerAuthEmail(bookingSlug, email);

  let uid: string;
  let created = false;

  try {
    const existing = await adminAuth.getUserByEmail(authEmail);
    uid = existing.uid;
  } catch (error: unknown) {
    const code = (error as { code?: string }).code;
    if (code !== "auth/user-not-found") throw error;

    const authUser = await adminAuth.createUser({
      email: authEmail,
      password: inaccessibleInitialPassword(),
      displayName: fullName || undefined,
      emailVerified: false,
    });
    uid = authUser.uid;
    created = true;
  }

  const ref = adminDb.collection(CUSTOMER_COLLECTION).doc(uid);
  const snap = await ref.get();
  const now = FieldValue.serverTimestamp();

  // New to the customers collection - even if a login already existed.
  const isNewCustomer = !snap.exists;

  if (input.preserveExistingProfile && created && snap.exists) throw new Error("Customer setup requires staff verification.");

  if (input.preserveExistingProfile && !created) {
    const data = snap.data();
    if (!data || data.registeredBusinessId !== input.businessId || normalizeEmail(String(data.email ?? "")) !== email ||
        normalizePhone(String(data.phone ?? "")) !== phone || (await adminAuth.getUser(uid)).disabled) {
      throw new Error("Customer contact details could not be matched. Ask staff to verify the existing account.");
    }
    return { uid, email, created: false, welcomeEmailSent: false, welcomePreviouslySent: data.welcomeEmailSent === true };
  }

  if (isNewCustomer) {
    const profile = {
      uid,
      email,
      fullName,
      phone,
      ...(created ? { activationRequired: true, mustChangePassword: true } : {}),
      registeredBusinessId: input.businessId,
      registeredBookingSlug: bookingSlug || null,
      registeredBusinessName: input.businessName ?? null,
      createdAt: now,
      updatedAt: now,
    };
    if (input.preserveExistingProfile) await ref.create(profile);
    else await ref.set(profile);
  } else {
    const data = snap.data() ?? {};
    const update: Record<string, unknown> = { email, updatedAt: now };
    if (fullName && !data.fullName) update.fullName = fullName;
    if (phone && !data.phone) update.phone = phone;
    if (!data.registeredBusinessId) {
      update.registeredBusinessId = input.businessId;
      update.registeredBookingSlug = bookingSlug || null;
      update.registeredBusinessName = input.businessName ?? null;
    }
    await ref.set(update, { merge: true });
  }

  const profileSnap = await ref.get();
  const profileData = profileSnap.data() ?? {};
  const welcomeAlreadySent = profileData.welcomeEmailSent === true;
  let shouldSendWelcome =
    input.sendWelcomeEmail !== false && !welcomeAlreadySent;
  // Several emails from the same new customer can be handled at the same moment. Each would issue a new invitation and
  // replace the one before, so only the last email's link would work. The first run claims the invitation in a
  // transaction; the others skip it. A claim older than two minutes (a run that died) can be taken again.
  if (shouldSendWelcome) {
    shouldSendWelcome = await adminDb.runTransaction(async (tx) => {
      const fresh = (await tx.get(ref)).data() ?? {};
      if (fresh.welcomeEmailSent === true) return false;
      const claimed = typeof fresh.welcomeClaimedAt === "number" ? fresh.welcomeClaimedAt : 0;
      if (claimed && Date.now() - claimed < 2 * 60_000) return false;
      tx.set(ref, { welcomeClaimedAt: Date.now() }, { merge: true });
      return true;
    }).catch(() => false);
  }

  let welcomeEmailSent = false;
  if (shouldSendWelcome) {
    try {
      welcomeEmailSent = await sendCustomerWelcomeEmail({
        email,
        phone: phone ?? null,
        fullName,
        businessName: input.businessName ?? null,
        bookingSlug: input.bookingSlug ?? null,
        logoUrl: input.logoUrl ?? null,
        businessId: input.businessId,
        activationUrl: created || profileData.activationRequired === true ? await issueActivationLink(uid, "customer") : null,
        context: input.context ?? null,
      });
      await ref.set(
        welcomeEmailSent
          ? { welcomeEmailSent: true, welcomeClaimedAt: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() }
          : { welcomeClaimedAt: FieldValue.delete() },
        { merge: true },
      );
    } catch {
      /* welcome email is best-effort; release the claim so a later email can try again */
      await ref.set({ welcomeClaimedAt: FieldValue.delete() }, { merge: true }).catch(() => undefined);
    }
  }

  return { uid, email, created, welcomeEmailSent, welcomePreviouslySent: welcomeAlreadySent };
}

export async function updateCustomerProfile(
  customer: AuthedCustomer,
  input: CustomerProfileInput,
): Promise<CustomerProfile> {
  const ref = adminDb.collection(CUSTOMER_COLLECTION).doc(customer.uid);
  const snap = await ref.get();
  const existing = snap.data() ?? {};
  const shouldSendWelcome =
    existing.welcomeEmailSent !== true && input.fullName.trim().length >= 2;

  const profileEmail =
    input.email?.trim() ||
    (customer.email ? customer.email : "") ||
    (typeof existing.email === "string" ? existing.email : "");

  const now = FieldValue.serverTimestamp();
  if (!snap.exists) {
    await ref.set({
      uid: customer.uid,
      email: profileEmail ? normalizeEmail(profileEmail) : "",
      fullName: input.fullName,
      phone: input.phone,
      createdAt: now,
      updatedAt: now,
    });
  } else {
    const update: Record<string, unknown> = {
      fullName: input.fullName,
      phone: input.phone,
      updatedAt: now,
    };
    if (profileEmail) {
      update.email = normalizeEmail(profileEmail);
    }
    await ref.update(update);
  }

  await attachRegistrationBusinessIfEmpty(customer.uid, input.bookingSlug);

  const refreshed = await ref.get();
  const profile = mapCustomerDoc(refreshed.id, refreshed.data() ?? {});

  if (shouldSendWelcome) {
    try {
      const welcomeSlug =
        profile.registeredBookingSlug ?? input.bookingSlug ?? null;
      const welcomeBusiness = welcomeSlug
        ? await resolveBusinessByBookingSlug(welcomeSlug)
        : null;
      await sendCustomerWelcomeEmail({
        email: profileEmail ? normalizeEmail(profileEmail) : customer.email,
        phone: profile.phone ?? input.phone ?? null,
        fullName: profile.fullName,
        businessName: profile.registeredBusinessName,
        bookingSlug: welcomeSlug,
        logoUrl: welcomeBusiness?.logoUrl ?? null,
        businessId: profile.registeredBusinessId ?? welcomeBusiness?.id ?? null,
      });
      await ref.update({
        welcomeEmailSent: true,
        updatedAt: FieldValue.serverTimestamp(),
      });
    } catch {
      /* email is best-effort */
    }
  }

  return profile;
}

/** Lists customer profiles registered to a business (e.g. CSV import / booking signup). */
export async function listBusinessCustomers(
  businessId: string,
): Promise<CustomerProfile[]> {
  const snap = await adminDb
    .collection(CUSTOMER_COLLECTION)
    .where("registeredBusinessId", "==", businessId)
    .get();

  return snap.docs
    .map((doc) => mapCustomerDoc(doc.id, doc.data() ?? {}))
    .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0));
}
