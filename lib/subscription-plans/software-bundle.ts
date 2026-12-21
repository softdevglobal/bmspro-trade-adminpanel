import { offerType } from "./offers";
import { formatPriceLabel, normalizeBillingCycle } from "./helpers";
import type { IncludedSoftwarePackage } from "./types";

/** Display value of included software; never added to the AI package price. */
export function softwarePackageSummary(id: string, data: Record<string, unknown> | undefined): IncludedSoftwarePackage | null {
  if (!data || offerType(data) === "ai_agent" || typeof data.name !== "string" || !data.name.trim() || typeof data.price !== "number" || !Number.isFinite(data.price) || data.price < 0) return null;
  return { id, name: data.name.trim(), price: data.price,
    priceLabel: typeof data.priceLabel === "string" && data.priceLabel.trim() ? data.priceLabel.trim() : formatPriceLabel(data.price, normalizeBillingCycle(data.billingCycle)) };
}
