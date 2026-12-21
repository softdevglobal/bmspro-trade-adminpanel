import { dateLabel } from "../hours";
import { suggestFreeSessions, type FreeSession } from "../free-sessions";
import type { ActionDeps, ActionHandler } from "./context";

/**
 * "Wednesday morning suits": the customer picked one of the times offered for a pending request Sophie added
 * in this conversation. The request gets that time first, marked as the customer's choice, so the owner sees
 * it at the top when confirming. Nothing is booked or confirmed: the request stays pending, and only a time the
 * request already lists can be chosen. Undo puts the old order back.
 *
 * The pick is read against the list that was sent (conversation.ts), then checked again against the calendar
 * right now: a time that has since been taken, or an offer that has gone stale, is never noted.
 */

export type TimeChoice = { requestId: string; date: string; timeRange: "morning" | "afternoon"; label: string; offeredAt: number | null };

/** An offer older than this is stale: the calendar is looked at again before anything is noted. */
export const OFFER_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

/** The choice read at sorting time, kept on the email's row (triage.ts). */
export function timeChoiceOf(triage: { timeChoice?: unknown }): TimeChoice | null {
  const value = triage.timeChoice as (Partial<TimeChoice> & { offeredAt?: unknown }) | null | undefined;
  if (!value || typeof value.requestId !== "string" || typeof value.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)) return null;
  const timeRange = value.timeRange === "afternoon" ? "afternoon" : "morning";
  return {
    requestId: value.requestId, date: value.date, timeRange, label: `${dateLabel(value.date)}, ${timeRange}`,
    offeredAt: typeof value.offeredAt === "number" ? value.offeredAt : null,
  };
}

export type ChosenCheck =
  /** Still free, and the offer isn't stale. */
  | { outcome: "free" }
  /** Taken since, or the offer is old: these times are free now (possibly none). */
  | { outcome: "gone"; free: FreeSession[] }
  /** The calendar can't be read here. */
  | { outcome: "unavailable" };

/** Is the time the customer picked still free right now, and is the offer recent enough to rely on? */
export async function checkChosenTime(
  deps: Pick<ActionDeps, "timeZone" | "businessHours" | "sessionDays">,
  businessId: string,
  choice: Pick<TimeChoice, "date" | "timeRange" | "offeredAt">,
  now: number,
): Promise<ChosenCheck> {
  if (!deps.sessionDays) return { outcome: "unavailable" };
  const free = await suggestFreeSessions({ timeZone: deps.timeZone, businessHours: deps.businessHours, sessionDays: deps.sessionDays }, businessId, now, 28);
  const stale = choice.offeredAt !== null && now - choice.offeredAt > OFFER_MAX_AGE_MS;
  const stillFree = free.some((slot) => slot.date === choice.date && slot.timeRange === choice.timeRange);
  return stillFree && !stale ? { outcome: "free" } : { outcome: "gone", free };
}

export const notePreferredTime: ActionHandler = {
  async run(context) {
    const choice = timeChoiceOf(context.triage);
    if (!choice) return { status: "needs_details", summary: "I couldn't tell which of the offered times they picked." };
    if (!context.deps.preferRequestSlot) return { status: "manual", summary: "I can't change requests here. Put their time first under Requests." };
    // Checked against the calendar now, whoever acts: nothing is noted for a time that is gone.
    const check = await checkChosenTime(context.deps, context.businessId, choice, context.now);
    if (check.outcome === "unavailable") return { status: "manual", summary: "I couldn't check your calendar, so I haven't noted their choice. Check it under Requests." };
    if (check.outcome === "gone") return { status: "needs_details", summary: `${choice.label} isn't free any more, or the offer is old, so I haven't noted it. Offer them other times.` };
    const result = await context.deps.preferRequestSlot({
      businessId: context.businessId, requestId: choice.requestId, date: choice.date, timeRange: choice.timeRange, triageId: context.triageId,
    });
    if (!result.ok) return { status: "needs_details", summary: `I couldn't note their choice: ${result.reason}` };
    return {
      status: "done",
      summary: `They picked ${choice.label}. It's now first on request ${result.code ?? ""} as their choice. Confirm it under Requests.`.replace("  ", " "),
      undo: { requestId: choice.requestId, previous: result.previous },
    };
  },
  async undo(context, data) {
    if (!context.deps.restoreRequestSlots) throw new Error("Change the request under Requests.");
    const result = await context.deps.restoreRequestSlots({
      businessId: context.businessId, requestId: String(data.requestId), slots: Array.isArray(data.previous) ? data.previous : [],
    });
    if (!result.ok) throw new Error(result.reason);
    return "Put the request's times back as they were.";
  },
};
