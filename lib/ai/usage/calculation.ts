/** Service-time units, independent of provider cost and wall-clock task latency. */
export const USAGE_POLICY_VERSION = "service-time-v1";
export type UsageKind = "voice" | "chat" | "email";
export type UsageEvent = {
  origin?: "owner_dashboard";
  kind: UsageKind;
  sourceId: string;
  startedAt: number;
  endedAt: number;
  serviceMs: number;
  policyVersion: string;
};
export type UsagePeriod = { start: number; end: number; basis: "subscription" | "calendar_month_utc" | "ai_package" };
export type UsageSummary = {
  businessId: string;
  businessName: string;
  period: UsagePeriod;
  allowanceMinutes: number | null;
  usedMs: number;
  remainingMs: number | null;
  overageMs: number;
  breakdown: Record<UsageKind, number>;
  eventCount: number;
  recent: UsageEvent[];
  package?: import("./packages").AiPackage | null;
  pendingPackage?: import("./packages").AiPackage | null;
  allowanceSource?: "admin_override" | "package" | "not_configured";
  adminOverrideMinutes?: number | null;
};

export function timestampMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function") {
    const result: unknown = value.toMillis();
    return typeof result === "number" && Number.isFinite(result) ? result : null;
  }
  return null;
}

export function usagePeriod(business: Record<string, unknown>, now: number): UsagePeriod {
  const start = timestampMs(business.subscriptionPeriodStart);
  const end = timestampMs(business.subscriptionPeriodEnd);
  if (start !== null && end !== null && start < end && start <= now && now < end) {
    return { start, end, basis: "subscription" };
  }
  const date = new Date(now);
  return { start: Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1), end: Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1), basis: "calendar_month_utc" };
}

export function voiceUsage(input: { callId: string; startedAt: string; answeredAt: string | null; endedAt: string; durationMs: number }): UsageEvent | null {
  if (!input.answeredAt) return null;
  const startedAt = Math.max(Date.parse(input.startedAt), Date.parse(input.answeredAt));
  const endedAt = Date.parse(input.endedAt);
  // Reject inconsistent bridge clocks instead of turning setup or invalid time into usage.
  if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt) || endedAt <= startedAt || endedAt - startedAt > input.durationMs || endedAt - startedAt > 6 * 3_600_000) return null;
  return { kind: "voice", sourceId: input.callId, startedAt, endedAt, serviceMs: endedAt - startedAt, policyVersion: USAGE_POLICY_VERSION };
}

/** Call this only after a successful standalone workflow, never for nested tools. */
export function taskUsage(kind: "chat" | "email", sourceId: string, completedAt: number): UsageEvent {
  if (!sourceId || !Number.isFinite(completedAt)) throw new Error("Invalid usage source");
  return { kind, sourceId, startedAt: completedAt, endedAt: completedAt, serviceMs: kind === "chat" ? 30_000 : 60_000, policyVersion: USAGE_POLICY_VERSION };
}

export function serviceMsInPeriod(event: UsageEvent, period: UsagePeriod): number {
  if (event.kind === "voice") return Math.max(0, Math.min(event.endedAt, period.end) - Math.max(event.startedAt, period.start));
  return event.endedAt >= period.start && event.endedAt < period.end ? event.serviceMs : 0;
}

export function summarizeUsage(businessId: string, businessName: string, period: UsagePeriod, allowanceMinutes: number | null, events: UsageEvent[]): UsageSummary {
  const breakdown = { voice: 0, chat: 0, email: 0 };
  const included = events.filter(event => serviceMsInPeriod(event, period) > 0);
  for (const event of included) breakdown[event.kind] += serviceMsInPeriod(event, period);
  return summaryFromTotals(businessId, businessName, period, allowanceMinutes,
    { breakdown, eventCount: included.length, recent: included.sort((a, b) => b.endedAt - a.endedAt).slice(0, 20) });
}

export function summaryFromTotals(businessId: string, businessName: string, period: UsagePeriod, allowanceMinutes: number | null,
  { breakdown, eventCount, recent }: Pick<UsageSummary, "breakdown" | "eventCount" | "recent">): UsageSummary {
  const usedMs = breakdown.voice + breakdown.chat + breakdown.email;
  const budgetMs = allowanceMinutes === null ? null : allowanceMinutes * 60_000;
  return { businessId, businessName, period, allowanceMinutes, usedMs, remainingMs: budgetMs === null ? null : Math.max(0, budgetMs - usedMs), overageMs: budgetMs === null ? 0 : Math.max(0, usedMs - budgetMs), breakdown, eventCount, recent };
}
