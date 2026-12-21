import "server-only";
import { validAiMinutes } from "@/lib/ai/usage/packages";
import { offerType } from "./offers";
import { softwarePackageSummary } from "./software-bundle";

import { adminDb } from "@/lib/firebase/admin";
import { syncSubscriptionPlanStripeLink } from "@/lib/stripe/subscription-plan-prices";
import { isStripeConfigured } from "@/lib/stripe/config";
import {
  buildTenantSmsRenewalFields,
  resolveSmsPackageForPlan,
} from "@/lib/sms-packages/server";
import {
  formatBillingNote,
  formatPeriodLabel,
  formatPriceLabel,
  normalizeBillingCycle,
  validatePlanDescription,
  validityDaysForCycle,
  isAutomaticPriceLabel,
} from "@/lib/subscription-plans/helpers";
import { normalizePlanThemeId } from "@/lib/subscription-plans/theme";
import {
  SUBSCRIPTION_PLANS_COLLECTION,
  AI_SUBSCRIPTION_PLANS_COLLECTION,
  type SubscriptionPlan,
  type SubscriptionPlanInput,
  type IncludedSoftwarePackage,
} from "@/lib/subscription-plans/types";
import { FieldValue, Timestamp, type DocumentData } from "firebase-admin/firestore";

const REMOVE_STRIPE_CATALOG_FIELDS = {
  stripePriceId: FieldValue.delete(),
  stripeProductId: FieldValue.delete(),
} as const;

function toMillis(value: unknown): number | null {
  if (value && typeof value === "object" && "toMillis" in value) {
    const fn = (value as { toMillis?: () => number }).toMillis;
    if (typeof fn === "function") return fn.call(value);
  }
  return null;
}

function mapPlanDoc(id: string, data: DocumentData): SubscriptionPlan {
  const billingCycle = normalizeBillingCycle(data.billingCycle);
  const validityDays =
    typeof data.validityDays === "number" && Number.isFinite(data.validityDays)
      ? data.validityDays
      : validityDaysForCycle(billingCycle);
  const price =
    typeof data.price === "number" && Number.isFinite(data.price)
      ? data.price
      : 0;

  return {
    id,
    offerType: offerType(data),
    includedSoftwarePlanId: typeof data.includedSoftwarePlanId === "string" && data.includedSoftwarePlanId.trim() ? data.includedSoftwarePlanId.trim() : null,
    includedSoftwarePackage: data.includedSoftwarePackage && typeof data.includedSoftwarePackage === "object" && typeof data.includedSoftwarePlanId === "string" ? softwarePackageSummary(data.includedSoftwarePlanId, data.includedSoftwarePackage) : null,
    aiMinutes: validAiMinutes(data.aiMinutes) ? data.aiMinutes : null,
    name: typeof data.name === "string" ? data.name : "Plan",
    price,
    priceLabel:
      typeof data.priceLabel === "string" && data.priceLabel.trim()
        ? data.priceLabel.trim()
        : formatPriceLabel(price, billingCycle),
    staff:
      typeof data.staff === "number" && Number.isFinite(data.staff) ? data.staff : 5,
    features: Array.isArray(data.features)
      ? data.features.filter((f): f is string => typeof f === "string")
      : [],
    popular: data.popular === true,
    color: normalizePlanThemeId(data.color),
    icon: typeof data.icon === "string" ? data.icon : "inventory_2",
    active: data.active !== false,
    hidden: data.hidden === true,
    stripePriceId: null,
    stripeProductId: null,
    trialDays:
      typeof data.trialDays === "number" && Number.isFinite(data.trialDays)
        ? Math.max(0, data.trialDays)
        : 0,
    plan_key:
      typeof data.plan_key === "string" && data.plan_key.trim()
        ? data.plan_key.trim()
        : null,
    billingCycle,
    validityDays,
    description:
      typeof data.description === "string" && data.description.trim()
        ? data.description.trim()
        : null,
    smsPackageId:
      typeof data.smsPackageId === "string" && data.smsPackageId.trim()
        ? data.smsPackageId.trim()
        : null,
    createdAt: toMillis(data.createdAt),
    updatedAt: toMillis(data.updatedAt),
  };
}

function normalisePlanInput(input: SubscriptionPlanInput, software: IncludedSoftwarePackage | null): Record<string, unknown> {
  if (input.aiMinutes != null && !validAiMinutes(input.aiMinutes)) throw new Error("AI minutes must be a whole number between 0 and 10,000,000.");
  const billingCycle = normalizeBillingCycle(input.billingCycle);
  const validityDays = validityDaysForCycle(billingCycle);
  const price = Number.isFinite(input.price) ? input.price : 0;

  return {
    name: input.name.trim(),
    price,
    priceLabel:
      input.priceLabel?.trim() || formatPriceLabel(price, billingCycle),
    staff: Number.isFinite(input.staff) ? input.staff : 5,
    offerType: offerType(input),
    includedSoftwarePlanId: software?.id ?? null,
    includedSoftwarePackage: software,
    aiMinutes: offerType(input) !== "software_only" && validAiMinutes(input.aiMinutes) ? input.aiMinutes : null,
    features: Array.isArray(input.features)
      ? input.features.filter((f) => typeof f === "string" && f.trim())
      : [],
    popular: input.popular === true,
    color: normalizePlanThemeId(input.color),
    icon: input.icon?.trim() || "inventory_2",
    active: input.active !== false,
    hidden: input.hidden === true,
    trialDays:
      typeof input.trialDays === "number" && Number.isFinite(input.trialDays)
        ? Math.max(0, input.trialDays)
        : 0,
    plan_key: input.plan_key?.trim() || null,
    billingCycle,
    validityDays,
    description: input.description?.trim() || null,
    smsPackageId: input.smsPackageId?.trim() || null,
    updatedAt: FieldValue.serverTimestamp(),
  };
}

export async function listSubscriptionPlans(options?: {
  includeAi?: boolean;
  includeInactive?: boolean;
  includeHidden?: boolean;
}): Promise<SubscriptionPlan[]> {
  const snap = await adminDb.collection(SUBSCRIPTION_PLANS_COLLECTION).get();
  const aiSnap = options?.includeAi ? await adminDb.collection(AI_SUBSCRIPTION_PLANS_COLLECTION).get() : null;
  const softwareDocs = snap.docs.filter(doc => offerType(doc.data()) !== "ai_agent");
  let plans = [...softwareDocs, ...(aiSnap?.docs ?? [])].map(doc => mapPlanDoc(doc.id, doc.data() ?? {}));
  const documents = new Map(snap.docs.map(doc => [doc.id, doc.data()]));
  plans = plans.map(plan => offerType(plan) === "ai_agent" && plan.includedSoftwarePlanId
    ? { ...plan, includedSoftwarePackage: softwarePackageSummary(plan.includedSoftwarePlanId, documents.get(plan.includedSoftwarePlanId)) ?? plan.includedSoftwarePackage ?? null }
    : plan);

  if (!options?.includeInactive) {
    plans = plans.filter((plan) => plan.active);
  }
  if (!options?.includeHidden) {
    plans = plans.filter((plan) => !plan.hidden);
  }

  plans.sort((a, b) => a.price - b.price || a.name.localeCompare(b.name));
  return plans;
}

async function findPlanSnapshot(planId: string) {
  const software = await adminDb.collection(SUBSCRIPTION_PLANS_COLLECTION).doc(planId).get();
  return software.exists ? software : adminDb.collection(AI_SUBSCRIPTION_PLANS_COLLECTION).doc(planId).get();
}

export async function getSubscriptionPlanById(
  planId: string,
): Promise<SubscriptionPlan | null> {
  const trimmed = planId.trim();
  if (!trimmed) return null;

  const snap = await findPlanSnapshot(trimmed);
  if (!snap.exists) return null;
  const plan = mapPlanDoc(snap.id, snap.data() ?? {});
  if (offerType(plan) === "ai_agent" && plan.includedSoftwarePlanId) {
    const software = await adminDb.collection(SUBSCRIPTION_PLANS_COLLECTION).doc(plan.includedSoftwarePlanId).get();
    plan.includedSoftwarePackage = softwarePackageSummary(software.id, software.data()) ?? plan.includedSoftwarePackage ?? null;
  }
  return plan;
}

async function resolveIncludedSoftware(input: SubscriptionPlanInput, previous?: SubscriptionPlan): Promise<IncludedSoftwarePackage | null> {
  if (offerType(input) !== "ai_agent") return null;
  const id = input.includedSoftwarePlanId?.trim();
  if (!id) {
    // Preserve older incomplete records on unrelated API updates. New packages
    // and the admin wizard must choose a real software package.
    if (previous && offerType(previous) === "ai_agent" && !previous.includedSoftwarePlanId && input.includedSoftwarePlanId === undefined) return null;
    throw new Error("Select the software package included free with this AI package.");
  }
  if (id.includes("/") || [".", ".."].includes(id)) throw new Error("Invalid included software package.");
  if (id === previous?.id) throw new Error("An AI package cannot include itself as its software package.");
  const snapshot = await adminDb.collection(SUBSCRIPTION_PLANS_COLLECTION).doc(id).get();
  const software = softwarePackageSummary(id, snapshot.data());
  if (!software || (snapshot.get("active") === false && previous?.includedSoftwarePlanId !== id)) throw new Error("Choose an available software package, not another AI package.");
  return software;
}

async function applySubscriptionPlanStripeLink(
  planId: string,
  input: SubscriptionPlanInput,
): Promise<{ stripePriceId: string; stripeProductId: string }> {
  if (!isStripeConfigured()) {
    throw new Error("Stripe is not configured. Set STRIPE_SECRET_KEY in .env.local.");
  }

  return syncSubscriptionPlanStripeLink({
    planId,
    name: input.name,
    price: input.price,
    billingCycle: normalizeBillingCycle(input.billingCycle),
    description: input.description,
    staff: input.staff,
  });
}

function withRuntimeStripeIds(
  plan: SubscriptionPlan,
  stripe: { stripePriceId: string; stripeProductId: string },
): SubscriptionPlan {
  return {
    ...plan,
    stripePriceId: stripe.stripePriceId,
    stripeProductId: stripe.stripeProductId,
  };
}

/** Super-admin action — create or refresh Stripe product/price for a plan (not stored in Firestore). */
export async function syncSubscriptionPlanToStripe(
  planId: string,
): Promise<SubscriptionPlan | null> {
  const existing = await getSubscriptionPlanById(planId);
  if (!existing) return null;

  const stripe = await applySubscriptionPlanStripeLink(planId, {
    name: existing.name,
    price: existing.price,
    priceLabel: existing.priceLabel,
    staff: existing.staff,
    features: existing.features,
    popular: existing.popular,
    color: existing.color,
    icon: existing.icon,
    active: existing.active,
    hidden: existing.hidden,
    trialDays: existing.trialDays,
    plan_key: existing.plan_key,
    billingCycle: existing.billingCycle,
    description: existing.description,
    smsPackageId: existing.smsPackageId,
  });

  return withRuntimeStripeIds(existing, stripe);
}

/** Ensures a plan has a Stripe recurring price before checkout. */
export async function resolveSubscriptionPlanForCheckout(
  planId: string,
): Promise<SubscriptionPlan> {
  const plan = await getSubscriptionPlanById(planId.trim());
  if (!plan || !plan.active) {
    throw new Error("Subscription plan not found or inactive.");
  }

  if (!isStripeConfigured()) {
    throw new Error(
      "This plan is not linked to Stripe. Ask your administrator to link it in Packages.",
    );
  }

  const stripe = await applySubscriptionPlanStripeLink(plan.id, {
    name: plan.name,
    price: plan.price,
    priceLabel: plan.priceLabel,
    staff: plan.staff,
    features: plan.features,
    popular: plan.popular,
    color: plan.color,
    icon: plan.icon,
    active: plan.active,
    hidden: plan.hidden,
    trialDays: plan.trialDays,
    plan_key: plan.plan_key,
    billingCycle: plan.billingCycle,
    description: plan.description,
    smsPackageId: plan.smsPackageId,
  });

  return withRuntimeStripeIds(plan, stripe);
}

/** Links every plan missing a Stripe price (best effort). */
export async function syncAllUnlinkedSubscriptionPlans(): Promise<void> {
  if (!isStripeConfigured()) return;

  const plans = await listSubscriptionPlans({
    includeInactive: true,
    includeHidden: true,
  });

  await Promise.all(
    plans
      .filter((plan) => !plan.stripePriceId)
      .map(async (plan) => {
        try {
          await syncSubscriptionPlanToStripe(plan.id);
        } catch (error) {
          console.warn(
            `[stripe] Could not sync subscription plan ${plan.id}:`,
            error,
          );
        }
      }),
  );
}

export async function createSubscriptionPlan(
  input: SubscriptionPlanInput,
): Promise<SubscriptionPlan> {
  const name = input.name?.trim();
  if (!name || name.length < 2) {
    throw new Error("Plan name is required.");
  }

  const description = validatePlanDescription(input.description);
  if (!description.ok) {
    throw new Error(description.error);
  }

  const ref = adminDb.collection(offerType(input) === "ai_agent" ? AI_SUBSCRIPTION_PLANS_COLLECTION : SUBSCRIPTION_PLANS_COLLECTION).doc();
  const baseInput: SubscriptionPlanInput = {
    ...input,
    name,
    description: description.value,
  };
  const data = {
    ...normalisePlanInput(baseInput, await resolveIncludedSoftware(baseInput)),
    createdAt: FieldValue.serverTimestamp(),
  };
  await ref.set(data);
  const snap = await ref.get();
  return mapPlanDoc(ref.id, snap.data() ?? {});
}

export async function updateSubscriptionPlan(
  planId: string,
  input: Partial<SubscriptionPlanInput>,
): Promise<SubscriptionPlan | null> {
  const snap = await findPlanSnapshot(planId);
  const ref = snap.ref;
  if (!snap.exists) return null;

  const existing = mapPlanDoc(snap.id, snap.data() ?? {});
  const merged: SubscriptionPlanInput = {
    includedSoftwarePlanId: input.includedSoftwarePlanId !== undefined ? input.includedSoftwarePlanId : existing.includedSoftwarePlanId ?? undefined,
    offerType: input.offerType ?? existing.offerType,
    aiMinutes: input.aiMinutes !== undefined ? input.aiMinutes : existing.aiMinutes ?? null,
    name: input.name?.trim() || existing.name,
    price: input.price ?? existing.price,
    priceLabel: input.priceLabel ?? (isAutomaticPriceLabel(existing.priceLabel, existing.price, existing.billingCycle) ? formatPriceLabel(input.price ?? existing.price, input.billingCycle ?? existing.billingCycle) : existing.priceLabel),
    staff: input.staff ?? existing.staff,
    features: input.features ?? existing.features,
    popular: input.popular ?? existing.popular,
    color: input.color ?? existing.color,
    icon: input.icon ?? existing.icon,
    active: input.active ?? existing.active,
    hidden: input.hidden ?? existing.hidden,
    trialDays: input.trialDays ?? existing.trialDays,
    plan_key: input.plan_key !== undefined ? input.plan_key : existing.plan_key,
    billingCycle: input.billingCycle ?? existing.billingCycle,
    description:
      input.description !== undefined ? input.description : existing.description,
    smsPackageId:
      input.smsPackageId !== undefined
        ? input.smsPackageId
        : existing.smsPackageId,
  };

  const description = validatePlanDescription(merged.description);
  if (!description.ok) {
    throw new Error(description.error);
  }
  merged.description = description.value;

  const normalized = normalisePlanInput(merged, await resolveIncludedSoftware(merged, existing));
  const target = adminDb.collection(offerType(merged) === "ai_agent" ? AI_SUBSCRIPTION_PLANS_COLLECTION : SUBSCRIPTION_PLANS_COLLECTION).doc(planId);
  if (target.path !== ref.path) {
    await adminDb.runTransaction(async tx => {
      const [current, destination] = await Promise.all([tx.get(ref), tx.get(target)]);
      if (!current.exists || !current.updateTime?.isEqual(snap.updateTime!)) throw new Error("Package changed. Refresh and try again.");
      if (destination.exists) throw new Error("A package with this ID already exists in the destination catalogue.");
      tx.create(target, { ...current.data(), ...normalized, stripePriceId: null, stripeProductId: null });
      tx.delete(ref);
    });
  } else {
    await ref.update({ ...normalized, ...REMOVE_STRIPE_CATALOG_FIELDS });
  }
  const updated = await target.get();
  return mapPlanDoc(planId, updated.data() ?? {});
}

export async function deleteSubscriptionPlan(planId: string): Promise<boolean> {
  const snap = await findPlanSnapshot(planId);
  const ref = snap.ref;
  if (!snap.exists) return false;
  const references = await adminDb.collection(AI_SUBSCRIPTION_PLANS_COLLECTION).where("includedSoftwarePlanId", "==", planId).limit(1).get();
  if (references.docs.length) throw new Error("This software package is included in an AI package. Update those bundles or hide the software package instead.");
  await ref.delete();
  return true;
}

/** Plan fields written onto businesses and owner users at tenant creation. */
export function buildTenantSubscriptionFields(plan: SubscriptionPlan): {
  business: Record<string, unknown>;
  ownerUser: Record<string, unknown>;
} {
  const now = Date.now();
  const trialMs =
    plan.trialDays > 0 ? plan.trialDays * 24 * 60 * 60 * 1000 : 0;
  const trialEnd = trialMs > 0 ? now + trialMs : null;
  const hasTrial = plan.trialDays > 0;
  const billingStatus = hasTrial ? "trialing" : "pending";
  const accountStatus = hasTrial ? "active_trial" : "pending_payment";
  const periodMs = plan.validityDays * 24 * 60 * 60 * 1000;

  const businessPlan = {
    offerType: offerType(plan),
    aiMinutes: offerType(plan) === "ai_agent" && validAiMinutes(plan.aiMinutes) ? plan.aiMinutes : null,
    softwareIncluded: offerType(plan) === "ai_agent",
    includedSoftwarePlanId: offerType(plan) === "ai_agent" ? plan.includedSoftwarePlanId ?? null : null,
    includedSoftwarePackage: offerType(plan) === "ai_agent" ? plan.includedSoftwarePackage ?? null : null,
    softwareBundleValue: offerType(plan) === "ai_agent" ? plan.includedSoftwarePackage?.price ?? null : null,
    id: plan.id,
    name: plan.name,
    price: plan.price,
    priceLabel: plan.priceLabel,
    period: formatPeriodLabel(plan.validityDays),
    trialDays: plan.trialDays > 0 ? plan.trialDays : null,
    plan_key: plan.plan_key,
    billingCycle: plan.billingCycle,
    validityDays: plan.validityDays,
    staff: plan.staff,
  };

  return {
    business: {
      planId: plan.id,
      plan: businessPlan,
      staffLimit: plan.staff,
      currentStaffCount: 0,
      billing_status: billingStatus,
      accountStatus,
      trialDays: plan.trialDays,
      hasFreeTrial: hasTrial,
      ...(hasTrial && trialEnd != null
        ? {
            trial_start: Timestamp.fromMillis(now),
            trial_end: Timestamp.fromMillis(trialEnd),
          }
        : {}),
      subscriptionPeriodStart: now,
      subscriptionPeriodEnd: now + periodMs,
    },
    ownerUser: {
      planId: plan.id,
      plan: plan.name,
      plan_key: plan.plan_key,
      price: plan.priceLabel,
      staffLimit: plan.staff,
      currentStaffCount: 0,
      billing_status: billingStatus,
      accountStatus,
      trialDays: plan.trialDays,
      hasFreeTrial: hasTrial,
      ...(hasTrial && trialEnd != null
        ? {
            trial_start: Timestamp.fromMillis(now),
            trial_end: Timestamp.fromMillis(trialEnd),
          }
        : {}),
    },
  };
}

export function planBillingNote(plan: SubscriptionPlan): string {
  return formatBillingNote(plan.billingCycle, plan.validityDays);
}

/** A billing period end that is in the future and within about a year, or null. */
export function validBillingPeriodEnd(
  periodEndMs: number | null | undefined,
  now = Date.now(),
): number | null {
  if (typeof periodEndMs !== "number" || !Number.isFinite(periodEndMs)) return null;
  if (periodEndMs <= now || periodEndMs > now + 400 * 24 * 60 * 60 * 1000) return null;
  return periodEndMs;
}

/**
 * Advances the subscription billing period and re-grants bundled SMS from the plan.
 * Call from Stripe Checkout confirm or webhook renewal handlers. When Stripe's own
 * period end is known, access runs until then, so it never lapses before Stripe
 * charges the next payment; otherwise the plan's validity days are used.
 */
export async function renewTenantSubscription(
  businessId: string,
  options: { periodEndMs?: number | null } = {},
): Promise<void> {
  const trimmedId = businessId.trim();
  if (!trimmedId) {
    throw new Error("Business id is required.");
  }

  const ref = adminDb.collection("businesses").doc(trimmedId);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new Error("Business not found.");
  }

  const data = snap.data() ?? {};
  const planId =
    typeof data.planId === "string" && data.planId.trim()
      ? data.planId.trim()
      : typeof (data.plan as { id?: string } | undefined)?.id === "string"
        ? (data.plan as { id: string }).id
        : null;

  const plan = planId ? await getSubscriptionPlanById(planId) : null;
  const validityDays =
    plan?.validityDays ??
    (typeof (data.plan as { validityDays?: number } | undefined)?.validityDays ===
      "number"
      ? (data.plan as { validityDays: number }).validityDays
      : 28);

  const now = Date.now();
  const periodMs = validityDays * 24 * 60 * 60 * 1000;
  const periodEnd = validBillingPeriodEnd(options.periodEndMs, now) ?? now + periodMs;
  const smsPackage = plan ? await resolveSmsPackageForPlan(plan) : null;
  const smsRenewalFields = smsPackage
    ? buildTenantSmsRenewalFields(smsPackage, data, {
        periodEndMs: periodEnd,
      })
    : {};

  await ref.update({
    subscriptionPeriodStart: now,
    subscriptionPeriodEnd: periodEnd,
    billing_status: "active",
    accountStatus: "active",
    ...smsRenewalFields,
    updatedAt: FieldValue.serverTimestamp(),
  });

  const ownerUid = typeof data.ownerUid === "string" ? data.ownerUid : null;
  if (ownerUid) {
    await adminDb.collection("users").doc(ownerUid).update({
      billing_status: "active",
      accountStatus: "active",
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
}

/** Count businesses on each subscription plan (by planId or legacy plan.id). */
export async function countTenantsByPlan(): Promise<Record<string, number>> {
  const snapshot = await adminDb.collection("businesses").get();
  const counts: Record<string, number> = {};

  for (const doc of snapshot.docs) {
    const data = doc.data() ?? {};
    const planId =
      typeof data.planId === "string" && data.planId.trim()
        ? data.planId.trim()
        : typeof (data.plan as { id?: string } | undefined)?.id === "string"
          ? (data.plan as { id: string }).id
          : null;
    if (!planId) continue;
    counts[planId] = (counts[planId] ?? 0) + 1;
  }

  return counts;
}
