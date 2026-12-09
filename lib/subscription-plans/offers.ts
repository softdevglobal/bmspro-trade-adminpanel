import type { SubscriptionPlan } from "./types";

export type OfferType = "software_only" | "ai_agent" | "legacy";
export const SOFTWARE_PACKAGE_VALUE_AUD = 29;
export function offerType(plan: { offerType?: unknown; aiMinutes?: unknown }): OfferType {
  if (plan.offerType === "software_only" || plan.offerType === "ai_agent" || plan.offerType === "legacy") return plan.offerType;
  // Existing staff-based plans must never become AI offers merely because their
  // price happens to be $299. An existing configured AI allowance is explicit.
  return typeof plan.aiMinutes === "number" && Number.isSafeInteger(plan.aiMinutes) && plan.aiMinutes >= 0 ? "ai_agent" : "legacy";
}

export const TRADE_OFFER_PRESETS = [
  { key: "SOFTWARE_STARTER", name: "Software Starter", price: 29, offerType: "software_only", aiMinutes: null, staff: 5, color: "blue", description: "BMS Pro Trade software with five staff seats. AI Agent is not included." },
  { key: "AI_AGENT_STARTER", name: "AI Agent Starter", price: 299, offerType: "ai_agent", aiMinutes: 2000, staff: 5, color: "teal", description: "AI Agent with 2,000 included service minutes, five staff seats and the $29 software package included free." },
  { key: "AI_AGENT_PRO", name: "AI Agent Pro", price: 399, offerType: "ai_agent", aiMinutes: 3000, staff: 5, color: "purple", description: "AI Agent with 3,000 included service minutes, five staff seats and the $29 software package included free." },
  { key: "AI_AGENT_PREMIUM", name: "AI Agent Premium", price: 599, offerType: "ai_agent", aiMinutes: 5000, staff: 5, color: "orange", description: "AI Agent with 5,000 included service minutes, five staff seats and the $29 software package included free." },
] as const;

export function onboardingPlanGroups<T extends Pick<SubscriptionPlan, "price" | "offerType" | "aiMinutes">>(plans: T[]) {
  return [
    { type: "ai_agent" as const, title: "AI Agent packages", description: "Every AI Agent package includes the $29 software package FREE. One bundled price, with no additional software charge." },
    { type: "software_only" as const, title: "Software only", description: "Standalone software for businesses that do not need an AI Agent." },
  ].map(group => ({ ...group, plans: plans.filter(plan => group.type === "ai_agent" ? offerType(plan) === "ai_agent" : offerType(plan) !== "ai_agent").sort((a, b) => a.price - b.price) })).filter(group => group.plans.length > 0);
}
