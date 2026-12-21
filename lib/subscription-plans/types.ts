/** Firestore collection for sellable subscription packages. */
export const SUBSCRIPTION_PLANS_COLLECTION = "subscription_plans";
/** Isolated AI catalogue; never exposed by the public software-plan list. */
export const AI_SUBSCRIPTION_PLANS_COLLECTION = "ai_subscription_plans";

export type BillingCycle = "weekly" | "monthly";
export type IncludedSoftwarePackage = { id: string; name: string; price: number; priceLabel: string };

export type SubscriptionPlan = {
  offerType?: import("./offers").OfferType;
  includedSoftwarePlanId?: string | null;
  includedSoftwarePackage?: IncludedSoftwarePackage | null;
  id: string;
  name: string;
  price: number;
  priceLabel: string;
  staff: number;
  features: string[];
  popular: boolean;
  color: string;
  icon: string;
  active: boolean;
  hidden: boolean;
  stripePriceId: string | null;
  stripeProductId: string | null;
  trialDays: number;
  plan_key: string | null;
  billingCycle: BillingCycle;
  validityDays: number;
  description: string | null;
  smsPackageId: string | null;
  /** Null/absent: not offered as an AI-minute package. Zero is an explicit zero allowance. */
  aiMinutes?: number | null;
  createdAt: number | null;
  updatedAt: number | null;
};

export type SubscriptionPlanInput = {
  offerType?: import("./offers").OfferType;
  includedSoftwarePlanId?: string | null;
  name: string;
  price: number;
  priceLabel?: string;
  staff: number;
  features?: string[];
  popular?: boolean;
  color?: string;
  icon?: string;
  active?: boolean;
  hidden?: boolean;
  trialDays?: number;
  plan_key?: string | null;
  billingCycle?: BillingCycle;
  description?: string | null;
  smsPackageId?: string | null;
  aiMinutes?: number | null;
};
