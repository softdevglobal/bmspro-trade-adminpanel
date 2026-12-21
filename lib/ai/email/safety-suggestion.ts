import { agentName } from "../agent-identity";

/**
 * A starting point for the owner's safety reply (docs/sophie-email-learning-and-auto-reply.md §10.5).
 * The platform suggests it from the business's own details; it is only ever a draft the owner reads, edits,
 * saves and approves. Nothing here is sent by itself, and Sophie sends nothing until the owner approves words.
 * Pure: no server access, so the Settings screen and the tests use the same text.
 */

/** The usual emergency number for a business time zone, or null when we can't tell (the owner fills it in). */
export function emergencyNumberFor(timeZone: string | null | undefined): string | null {
  const zone = (timeZone ?? "").trim();
  if (/^Australia\//.test(zone)) return "Triple Zero (000)";
  if (zone === "Pacific/Auckland" || zone === "Pacific/Chatham") return "111";
  if (zone === "Europe/London" || zone === "Europe/Dublin" || zone === "Europe/Belfast") return "999";
  if (/^America\/(New_York|Chicago|Denver|Los_Angeles|Phoenix|Anchorage|Toronto|Vancouver|Edmonton|Winnipeg|Halifax|Detroit)$/.test(zone) || zone === "Pacific/Honolulu") return "911";
  if (/^Europe\//.test(zone)) return "112";
  if (zone === "Asia/Colombo") return "119";
  return null;
}

export type SafetySuggestionFacts = {
  businessName: string | null;
  agentName?: string | null;
  phone: string | null;
  email: string | null;
  ownerFirstName: string | null;
  timeZone: string | null;
};

/**
 * The suggested wording, filled from the business's own details. Left out when unknown: no phone and no email
 * means "reply to this email". The signature (the agent's name, then the business name) is added when it is sent, so it
 * isn't repeated here. Null without a business name, because the reply says who it is from.
 */
export function suggestSafetyReply(facts: SafetySuggestionFacts): string | null {
  const business = facts.businessName?.trim();
  if (!business) return null;
  const emergency = emergencyNumberFor(facts.timeZone) ?? "your local emergency number";
  const who = facts.ownerFirstName?.trim() ? `${facts.ownerFirstName.trim()} and the team at ${business}` : `the team at ${business}`;
  const phone = facts.phone?.trim();
  const email = facts.email?.trim();
  const contact = phone && email ? `call us on ${phone} or email ${email}`
    : phone ? `call us on ${phone}`
    : email ? `email us at ${email}`
    : "reply to this email";
  return [
    `This is ${agentName(facts.agentName)}, the AI assistant at ${business}.`,
    "",
    `If anything is unsafe right now, move away from it and call ${emergency} from a safe place. Don't touch it, and don't wait for our reply or a technician to arrive.`,
    "",
    `We've alerted ${who}, and someone will contact you as soon as possible. You can also ${contact}.`,
  ].join("\n");
}
