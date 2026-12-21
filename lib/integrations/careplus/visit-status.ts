type VisitEvent =
  | "activity.scheduled"
  | "activity.completed"
  | "activity.amended"
  | "activity.cancelled"
  | "activity.missed";

/**
 * The CarePlus visit status a BMS event carries. A missed visit stays missed
 * when it is amended later (its follow-up changed), instead of reading as
 * scheduled again. Pure, so it is tested without Firebase.
 */
export function careplusVisitStatus(
  eventType: VisitEvent,
  jobStatus?: string | null,
): "scheduled" | "completed" | "cancelled" | "missed" {
  if (eventType === "activity.cancelled") return "cancelled";
  if (eventType === "activity.missed") return "missed";
  if (eventType === "activity.scheduled") return "scheduled";
  if (eventType === "activity.amended") return jobStatus === "missed" ? "missed" : "scheduled";
  return "completed";
}
