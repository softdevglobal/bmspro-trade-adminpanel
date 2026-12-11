import type { UsagePeriod } from "./calculation";
import { offerType } from "@/lib/subscription-plans/offers";

export const MAX_AI_MINUTES = 10_000_000;
export function validAiMinutes(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_AI_MINUTES;
}

export type AiPackage = {
  id: string;
  name: string;
  minutes: number;
  validityDays: 7 | 28;
  description: string | null;
  color: string;
};
export type AiPackageEnrollment = {
  package: AiPackage;
  period: UsagePeriod;
  pending: AiPackage | null;
};

/** No prices, payment identifiers, staff or SMS entitlements in the AI selection API. */
export function aiPackageFromPlan(id: string, data: Record<string, unknown>): AiPackage | null {
  if (data.active === false || data.hidden === true || offerType(data) !== "ai_agent" || !validAiMinutes(data.aiMinutes)) return null;
  return { id, name: typeof data.name === "string" ? data.name : "AI package", minutes: data.aiMinutes,
    validityDays: data.billingCycle === "monthly" ? 28 : 7,
    description: typeof data.description === "string" ? data.description : null,
    color: typeof data.color === "string" ? data.color : "blue" };
}

export function selectAiPackage(current: AiPackageEnrollment | null, target: AiPackage, initialPeriod: UsagePeriod): { enrollment: AiPackageEnrollment; outcome: "activated" | "changed" | "scheduled" | "unchanged" } {
  if (!current) return { enrollment: { package: target, period: { ...initialPeriod, basis: "ai_package" }, pending: null }, outcome: "activated" };
  if (target.id === current.package.id) return { enrollment: { ...current, pending: null }, outcome: current.pending ? "changed" : "unchanged" };
  if (target.validityDays !== current.package.validityDays || target.minutes < current.package.minutes) {
    return { enrollment: { ...current, pending: target }, outcome: "scheduled" };
  }
  return { enrollment: { ...current, package: target, pending: null }, outcome: "changed" };
}

export function renewAiPackage(current: AiPackageEnrollment, target: AiPackage, now: number): AiPackageEnrollment {
  const duration = target.validityDays * 86_400_000;
  const start = current.period.end + Math.floor((now - current.period.end) / duration) * duration;
  return { package: target, period: { start, end: start + duration, basis: "ai_package" }, pending: null };
}
