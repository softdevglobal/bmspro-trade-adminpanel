import { createHash } from "node:crypto";

import type { InspectionRequestInput } from "@/lib/inspection/types";

import type { ConfirmedDetails } from "../details";
import { dateLabel } from "../hours";
import type { EmailAction } from "../types";
import type { ActionContext, ActionHandler } from "./context";
import { offeredSessions } from "./reply";

/**
 * Saving a customer, and adding a site inspection or job request (step 6b). They use only the
 * details the owner confirmed on the card, never what the AI read by itself. A request goes in as a
 * pending custom request: the owner still confirms a time, prices the work or turns it into a job,
 * as with any request. The customer gets the platform's usual "request received" email.
 */

const sender = (context: ActionContext) => String((context.triage.sender as { address?: string } | null)?.address ?? "");
const details = (context: ActionContext) => (context.decision.details ?? null) as ConfirmedDetails | null;

/** A fixed request id per email and kind, so a retried run finds what it already added (T06). */
export function emailRequestId(triageId: string, kind: "inspection_request" | "job_request"): string {
  return createHash("sha256").update(`${triageId}\n${kind}`).digest("hex").slice(0, 20);
}

export const saveCustomer: ActionHandler = {
  async run(context) {
    const confirmed = details(context);
    const email = sender(context);
    // Sophie registering a stranger on her own (an answer she sent herself, or an approved rule): the owner is told
    // when she can't. The welcome email with the activation link goes only when the provider's own authentication
    // (SPF/DKIM/DMARC aligned with the From domain) passed for this email, so a spoofed From never gets a link mailed to it.
    const auto = context.decision.via === "grounded" || context.decision.via === "rule" || context.decision.via === "conversation";
    const senderVerified = (context.triage as { authResult?: string }).authResult === "pass";
    if (!confirmed || !email) {
      return {
        status: "needs_details",
        summary: !auto ? "Confirm the customer's details on the card first."
          : context.decision.autoRegister === "limit" ? "I didn't register them: I've already registered the most new customers I'm allowed to today. Add them under Customers if you want them saved."
          : "I didn't register them: the email doesn't give me a name I can use, or I couldn't be sure it came from them. Add them under Customers if you want them saved.",
      };
    }
    try {
      const account = await context.deps.ensureCustomer({
        businessId: context.businessId, email, fullName: confirmed.fullName, phone: confirmed.phone, actorUid: context.actorUid,
        ...(auto ? { sendInvite: senderVerified } : {}),
      });
      if (auto && account.created && !senderVerified) {
        return { status: "done", summary: `Registered ${confirmed.fullName} as a customer. No invite was sent because I couldn't verify the email came from them: send one under Customers if you want them to activate an account.` };
      }
      return account.created
        ? {
            status: "done",
            summary: account.welcomeEmailSent
              ? `Saved ${confirmed.fullName} as a customer and emailed them an invite to activate their account.`
              : `Saved ${confirmed.fullName} as a customer, but the invite email could not be sent. Resend it under Customers.`,
          }
        : { status: "skipped", summary: `${confirmed.fullName} is already a customer. Nothing was changed.` };
    } catch {
      return { status: "needs_details", summary: `${email} is already a customer with different details. Check them under Customers.` };
    }
  },
  // No undo: a saved customer is a real account. Remove it under Customers if it was a mistake.
};

/**
 * When the "request received" reply goes out with free times, the customer is offered up to three days.
 * The request lists those same days (the owner's own pick first), so the inspection shows what the
 * customer was told instead of only the first day. They are still only suggestions: nothing is booked
 * until the owner confirms. A request needs distinct dates, so a day's second session is left out.
 */
async function withOfferedDays(context: ActionContext, request: InspectionRequestInput): Promise<InspectionRequestInput> {
  const actions = (context.decision.actions ?? []) as EmailAction[];
  const replies = actions.some((action) => action.kind === "reply" && action.template === "request_received");
  if (!replies) return request;
  try {
    const offered = await offeredSessions(context, { preferredSlots: request.preferredSlots.map(({ date, timeRange }) => ({ date, timeRange: timeRange === "afternoon" ? "afternoon" : "morning" })) }, context.now);
    if (!offered) return request;
    const slots: InspectionRequestInput["preferredSlots"] = [];
    for (const slot of [...request.preferredSlots.slice(0, 1), ...offered]) {
      if (slots.length < 3 && !slots.some((item) => item.date === slot.date)) slots.push({ date: slot.date, timeRange: slot.timeRange });
    }
    return slots.length > 0 ? { ...request, preferredSlots: slots } : request;
  } catch {
    return request;
  }
}

function addRequest(kind: "inspection_request" | "job_request"): ActionHandler {
  const what = kind === "job_request" ? "job request" : "site inspection request";
  return {
    async run(context) {
      const confirmedRequest = (context.decision.requestInput ?? null) as InspectionRequestInput | null;
      if (!confirmedRequest) return { status: "needs_details", summary: "Confirm the customer's details and a preferred date on the card first." };
      const request = await withOfferedDays(context, confirmedRequest);
      const requestId = emailRequestId(context.triageId, kind);
      const customerId = await context.deps.findCustomer(context.businessId, request.customer.email);
      const result = await context.deps.createRequest({
        businessId: context.businessId, requestId, request, customerId, triageId: context.triageId, kind,
      });
      if (!result.ok) return { status: "needs_details", summary: `I couldn't add the ${what}: ${result.error}` };
      const code = result.requestCode ? ` ${result.requestCode}` : "";
      if (result.booked) {
        const { date, startTime, endTime, staffName } = result.booked;
        const time = startTime && endTime ? `, ${startTime} to ${endTime}` : "";
        return {
          status: "done",
          summary: `Booked ${what}${code} for ${dateLabel(date)}${time}${staffName ? ` with ${staffName}` : ""}, under your booking permission. The customer and technician were told. Undo cancels it.`,
          undo: { requestId, code: result.requestCode, booked: true },
        };
      }
      const why = result.notBookedReason ? ` I couldn't book it myself: ${result.notBookedReason.replace(/\.?$/, ".")}` : "";
      return {
        status: "done",
        summary: `Added ${what}${code}. It's pending: you confirm the time, as with any request.${why}`,
        undo: { requestId, code: result.requestCode },
      };
    },
    async undo(context, data) {
      const result = await context.deps.cancelRequest({
        businessId: context.businessId, requestId: String(data.requestId), triageId: context.triageId, actorUid: context.actorUid,
      });
      if (!result.ok) throw new Error(result.reason);
      return `Cancelled the ${what}${data.code ? ` ${String(data.code)}` : ""}.`;
    },
  };
}

export const createInspection = addRequest("inspection_request");
export const createJobRequest = addRequest("job_request");
