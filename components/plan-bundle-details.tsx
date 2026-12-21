import { offerType } from "@/lib/subscription-plans/offers";
import type { SubscriptionPlan } from "@/lib/subscription-plans/types";

export function PlanBundleDetails({ plan }: { plan: Pick<SubscriptionPlan, "offerType" | "aiMinutes" | "includedSoftwarePackage"> }) {
  const kind = offerType(plan);
  const software = plan.includedSoftwarePackage;
  return <div className={`rounded-xl border p-3 font-body ${kind === "ai_agent" ? "border-emerald-200 bg-emerald-50" : "border-outline-variant bg-surface-container-lowest"}`}>
    <p className={`text-[12px] font-bold ${kind === "ai_agent" ? "text-emerald-800" : "text-on-surface"}`}>{kind === "ai_agent" ? `${software?.name ?? "Software package"} included FREE` : "Software-only package"}</p>
    {kind === "ai_agent" && software && <p className="mt-1 text-[11px] font-semibold text-emerald-800">{software.priceLabel} software value included at no extra charge.</p>}
    <p className="mt-1 text-[11px] leading-relaxed text-on-surface-variant">{kind === "ai_agent" ? "One bundled price. No additional software subscription or charge." : "Software access and included staff seats. AI Agent is not included."}</p>
    {kind === "ai_agent" && plan.aiMinutes != null && <p className="mt-2 text-[12px] font-semibold text-emerald-800">{plan.aiMinutes.toLocaleString()} AI service minutes included</p>}
  </div>;
}
