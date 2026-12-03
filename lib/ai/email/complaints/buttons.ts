/**
 * Which buttons a complaint shows at each stage (components/complaint-case-card.tsx). Pure, so Talk to
 * Sophie's browser and server tools refuse the same things. The server's moveCase is looser in places.
 */

export type ComplaintButton = "resolve" | "close" | "acknowledge" | "reopen" | "follow_up";

const BUTTONS: Record<string, readonly ComplaintButton[]> = {
  waiting_owner: ["resolve", "close"],
  escalated: ["resolve", "close", "acknowledge"],
  waiting_customer: ["resolve", "close"],
  revisit_booked: ["close"],
  follow_up: ["resolve", "close", "reopen", "follow_up"],
};

export const complaintButtonAllowed = (status: string, button: ComplaintButton) => BUTTONS[status]?.includes(button) === true;

export const COMPLAINT_STAGES: Record<string, string> = {
  open: "just opened", waiting_staff: "waiting for the technician", waiting_owner: "waiting for the owner",
  escalated: "overdue, waiting for the owner", waiting_customer: "waiting for the customer", revisit_booked: "return visit booked",
  follow_up: "checking the fix", resolved: "resolved", resolved_no_reply: "resolved, no reply from the customer",
  closed_by_owner: "closed without resolving",
};

/** Why a button can't be used, in a sentence to say to the owner. */
export const complaintButtonRefusal = (status: string) =>
  `That can't be done while the case is ${COMPLAINT_STAGES[status] ?? "at this stage"}.`;

/** Voice may send this many complaint emails (return-visit offers and follow-ups) per owner per hour. */
export const VOICE_COMPLAINT_EMAILS = { limit: 10, windowMs: 3_600_000 } as const;
export const voiceComplaintEmailKey = (uid: string) => `owner-voice:complaint-email:${uid}`;
