import { dateLabel } from "../hours";
import type { ActionHandler } from "./context";

/**
 * "Wednesday morning suits": the customer picked one of the times offered for a pending request Sophie added
 * in this conversation. The request gets that time first, marked as the customer's choice, so the owner sees
 * it at the top when confirming. Nothing is booked or confirmed: the request stays pending, and only a time the
 * request already lists can be chosen. Undo puts the old order back.
 */

export type TimeChoice = { requestId: string; date: string; timeRange: "morning" | "afternoon"; label: string };

/** The choice read at sorting time, kept on the email's row (triage.ts). */
export function timeChoiceOf(triage: { timeChoice?: unknown }): TimeChoice | null {
  const value = triage.timeChoice as Partial<TimeChoice> | null | undefined;
  if (!value || typeof value.requestId !== "string" || typeof value.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)) return null;
  const timeRange = value.timeRange === "afternoon" ? "afternoon" : "morning";
  return { requestId: value.requestId, date: value.date, timeRange, label: `${dateLabel(value.date)}, ${timeRange}` };
}

export const notePreferredTime: ActionHandler = {
  async run(context) {
    const choice = timeChoiceOf(context.triage);
    if (!choice) return { status: "needs_details", summary: "I couldn't tell which of the offered times they picked." };
    if (!context.deps.preferRequestSlot) return { status: "manual", summary: "I can't change requests here. Put their time first under Requests." };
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
