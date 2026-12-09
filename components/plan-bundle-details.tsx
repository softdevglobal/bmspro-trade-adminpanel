import { offerType, SOFTWARE_PACKAGE_VALUE_AUD } from "@/lib/subscription-plans/offers";
import type { SubscriptionPlan } from "@/lib/subscription-plans/types";

export function PlanBundleDetails({ plan }: { plan: Pick<SubscriptionPlan, "offerType" | "aiMinutes"> }) {
  const kind = offerType(plan);
  return <div className={`rounded-xl border p-3 font-body ${kind === "ai_agent" ? "border-emerald-200 bg-emerald-50" : "border-outline-variant bg-surface-container-lowest"}`}>
    <p className={`text-[12px] font-bold ${kind === "ai_agent" ? "text-emerald-800" : "text-on-surface"}`}>{kind === "ai_agent" ? `AU$${SOFTWARE_PACKAGE_VALUE_AUD} software package included FREE` : "Software-only package"}</p>
    <p className="mt-1 text-[11px] leading-relaxed text-on-surface-variant">{kind === "ai_agent" ? "One bundled price. No additional $29 software subscription or charge." : "Software access and included staff seats. AI Agent is not included."}</p>
    {kind === "ai_agent" && plan.aiMinutes != null && <p className="mt-2 text-[12px] font-semibold text-emerald-800">{plan.aiMinutes.toLocaleString()} AI service minutes included</p>}
  </div>;
}
