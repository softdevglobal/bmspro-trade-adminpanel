/** C04 claim routing and lifecycle rules. No payer status is inferred from an invoice or upload. */
export const NDIS_CLAIM_FUNDING = ["ndia_managed", "plan_managed", "self_managed", "private_pay"] as const;
export type NdisClaimFunding = (typeof NDIS_CLAIM_FUNDING)[number];

export const NDIS_CLAIM_STATUSES = [
  "DRAFT", "VALIDATED", "APPROVED", "EXPORT_PREPARED", "SUBMITTED",
  "SUBMISSION_UNKNOWN", "PENDING", "REVIEW", "REJECTED", "ACCEPTED",
  "PART_PAID", "PAID", "RECONCILED",
] as const;
export type NdisClaimStatus = (typeof NDIS_CLAIM_STATUSES)[number];

export type NdisClaimRoute = "ndia_portal" | "plan_manager_invoice" | "participant_invoice" | "private_invoice";

export function claimRoute(funding: NdisClaimFunding): NdisClaimRoute {
  switch (funding) {
    case "ndia_managed": return "ndia_portal";
    case "plan_managed": return "plan_manager_invoice";
    case "self_managed": return "participant_invoice";
    case "private_pay": return "private_invoice";
  }
}

/** Allowed status edges. A caller must verify a matched payer receipt before paid transitions. */
export function mayTransitionClaim(from: NdisClaimStatus, to: NdisClaimStatus): boolean {
  const next: Record<NdisClaimStatus, readonly NdisClaimStatus[]> = {
    DRAFT: ["VALIDATED"],
    VALIDATED: ["DRAFT", "APPROVED"],
    APPROVED: ["DRAFT", "EXPORT_PREPARED"],
    EXPORT_PREPARED: ["SUBMITTED", "SUBMISSION_UNKNOWN"],
    SUBMITTED: ["PENDING", "REVIEW", "REJECTED", "ACCEPTED", "SUBMISSION_UNKNOWN"],
    SUBMISSION_UNKNOWN: ["PENDING", "REVIEW", "REJECTED", "ACCEPTED"],
    PENDING: ["REVIEW", "REJECTED", "ACCEPTED", "PART_PAID", "PAID"],
    REVIEW: ["PENDING", "REJECTED", "ACCEPTED", "PART_PAID", "PAID"],
    REJECTED: ["DRAFT"],
    ACCEPTED: ["PART_PAID", "PAID"],
    PART_PAID: ["PAID", "RECONCILED"],
    PAID: ["RECONCILED"],
    RECONCILED: [],
  };
  return next[from].includes(to);
}

export type ClaimDeadline = { daysSinceDelivery: number; daysRemaining: number; alertAt: 30 | 60 | 75 | 85 | null; overdue: boolean };

/** The actual instant rendered in the provider's local zone with an explicit offset. */
export function localClaimInstant(ms: number, timeZone: string): string | null {
  if (!Number.isSafeInteger(ms)) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
      minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset",
    }).formatToParts(new Date(ms));
    const read = (name: string) => parts.find((part) => part.type === name)?.value ?? "";
    const offset = read("timeZoneName").replace("GMT", "") || "+00:00";
    if (!/^[+-]\d{2}:\d{2}$/.test(offset)) return null;
    return `${read("year")}-${read("month")}-${read("day")}T${read("hour")}:${read("minute")}:${read("second")}${offset}`;
  } catch {
    return null;
  }
}

/** Calendar days from the actual local delivery date, independent of UTC clock shifts. */
export function claimDeadline(deliveryDate: string, today: string): ClaimDeadline | null {
  const valid = /^\d{4}-\d{2}-\d{2}$/;
  if (!valid.test(deliveryDate) || !valid.test(today)) return null;
  if (deliveryDate < "2026-12-01") return null;
  const parse = (value: string) => {
    const [year, month, day] = value.split("-").map(Number);
    const ms = Date.UTC(year, month - 1, day);
    return new Date(ms).toISOString().slice(0, 10) === value ? ms : null;
  };
  const start = parse(deliveryDate);
  const end = parse(today);
  if (start === null || end === null || end < start) return null;
  const daysSinceDelivery = Math.round((end - start) / 86_400_000);
  const alertAt = ([85, 75, 60, 30] as const).find((day) => daysSinceDelivery >= day) ?? null;
  return { daysSinceDelivery, daysRemaining: 90 - daysSinceDelivery, alertAt, overdue: daysSinceDelivery > 90 };
}
