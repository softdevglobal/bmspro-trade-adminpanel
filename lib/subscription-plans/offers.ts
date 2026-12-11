import type { SubscriptionPlan } from "./types";

export type OfferType = "software_only" | "ai_agent" | "legacy";

export function offerType(plan: { offerType?: unknown; aiMinutes?: unknown }): OfferType {
  if (plan.offerType === "software_only" || plan.offerType === "ai_agent" || plan.offerType === "legacy") return plan.offerType;
  // Existing staff-based plans must never become AI offers merely because their
  // price happens to be $299. An existing configured AI allowance is explicit.
  return typeof plan.aiMinutes === "number" && Number.isSafeInteger(plan.aiMinutes) && plan.aiMinutes >= 0 ? "ai_agent" : "legacy";
}



export function onboardingPlanGroups<T extends Pick<SubscriptionPlan, "price" | "offerType" | "aiMinutes">>(plans: T[]) {
  return [
    { type: "ai_agent" as const, title: "AI Agent packages", description: "Software is included FREE in every AI Agent bundle. See each package's included software below." },
    { type: "software_only" as const, title: "Software only", description: "Standalone software for businesses that do not need an AI Agent." },
  ].map(group => ({ ...group, plans: plans.filter(plan => group.type === "ai_agent" ? offerType(plan) === "ai_agent" : offerType(plan) !== "ai_agent").sort((a, b) => a.price - b.price) })).filter(group => group.plans.length > 0);
}
