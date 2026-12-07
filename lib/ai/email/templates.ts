import type { HoursAnswer } from "./hours";
import type { StatusFact } from "./status";
import { greetingFor, type EmailStyle } from "./style";
import { agentName } from "../agent-identity";

/**
 * Sophie's built-in reply templates (docs/sophie-email-learning-and-auto-reply.md §8.1 R1, §8.3,
 * §8.5, §8.8). Pure. Every fact in a reply comes from records the caller reads; a template whose
 * required facts are missing isn't sent (the owner is asked), and Sophie never fills a slot with a
 * guess. The words are fixed here: no AI writes any part of them.
 *
 * Every reply follows the house format in docs/email/Sophie-Sample-Customer-Emails-and-Expected-Replies.md:
 * "Hi {name},", the answer, the owner's sign-off ("Thanks,"), then the agent's name and the business name.
 */

export const REPLY_TEMPLATE_IDS = [
  "request_received",
  "quote_request_received",
  "details_needed",
  "date_needed",
  "date_unclear",
  "out_of_area",
  "time_noted",
  "times_updated",
  "enquiry_received",
  "availability_answer",
  "friendly_thanks",
  "compliment_thanks",
  "season_greeting",
  "person_passed_on",
  "hours_answer",
  "status_answer",
  "complaint_received",
  "complaint_which_visit",
  "complaint_return_visit_offer",
  "complaint_follow_up",
  "reschedule_received",
  /** R3 (§8.3a): an answer written from the owner's published knowledge, kept on the triage row. */
  "grounded_answer",
] as const;
/** Templates an owner or a rule can pick. */
export type ReplyTemplateId = (typeof REPLY_TEMPLATE_IDS)[number];
/** Plus the safety reply (§10.5), which only the safety path sends, never a card or a rule. */
export type TemplateId = ReplyTemplateId | "safety_holding";

/** A template the owner approved (docs §8.1, R2): `custom_<40 hex>`, read at the moment of sending. */
export type CustomTemplateRef = `custom_${string}`;
export const isCustomTemplate = (value: unknown): value is CustomTemplateRef => typeof value === "string" && /^custom_[0-9a-f]{40}$/.test(value);

export const isReplyTemplate = (value: unknown): value is ReplyTemplateId | CustomTemplateRef =>
  isCustomTemplate(value) || (typeof value === "string" && (REPLY_TEMPLATE_IDS as readonly string[]).includes(value));

/** Facts from records. Null or empty means "not known". */
export type ReplyFacts = {
  businessName: string | null;
  /** The name the owner gave their agent: it signs the reply. Left out means the default. */
  agentName?: string | null;
  businessPhone: string | null;
  ownerFirstName: string | null;
  /** From the customer record (verified) or the details the owner confirmed on the card. */
  firstName: string | null;
  /** From the request the owner confirmed (step 6b). */
  serviceName: string | null;
  suburb: string | null;
  originalSubject: string;
  /** No earlier Sophie reply in this thread: the reply introduces her. */
  firstInThread: boolean;
  /** For hours_answer: worked out from the hours, open days and closures (hours.ts). */
  hours?: HoursAnswer | null;
  /** For status_answer: the one record that answers the question (status.ts). */
  status?: StatusFact | null;
  /** For complaint_received: "9 am Thursday 4 December". */
  responseBy?: string | null;
  /** For complaint_which_visit: the customer's visits still to come, as sentences from their own records. */
  upcomingVisits?: string[] | null;
  /** For hours_answer, a verified customer only: one line about their visit in the next 7 days (§8.6). */
  visitLine?: string | null;
  /** For reschedule_received: the one open booking they mean, from their own records. */
  bookingCode?: string | null;
  /** For a saved template (R2): the owner's approved wording, with {firstName} as its one slot. */
  customBody?: string | null;
  /** For complaint_return_visit_offer: the times offered, as written ("Saturday 28 November, 8 am to 9 am"). */
  offerTimes?: string[] | null;
  /** For grounded_answer: the checked draft written from published knowledge (grounded-draft.ts). */
  groundedBody?: string | null;
  /** For safety_holding: the owner's own approved safety wording (settings `safetyReplyBody`). */
  safetyBody?: string | null;
  /** For time_noted: the offered time the customer picked ("Wednesday 2 December, morning"). */
  chosenTime?: string | null;
  /** For details_needed: what's still missing, as a sentence ("your name and the address where the work is"). */
  missingDetails?: string | null;
  /** For quote_request_received: the work site the customer wrote (never a signature address), when given. */
  siteAddress?: string | null;
  /** For date_needed: the date they asked for that has already passed ("15 January 2024"). */
  pastDate?: string | null;
  /** For date_unclear: the date as written ("03/04") and what it could mean ("3 April or 4 March"). */
  unclearDate?: string | null;
  unclearReadings?: string | null;
  /** For out_of_area: the place the business doesn't go to. */
  areaPlace?: string | null;
  /** For request_received: free times from the calendar ("Tuesday 2 December, morning"), when the owner offers them. */
  freeTimes?: string[] | null;
  /** For quote_request_received: they asked a question and a person is told, so the reply says it was passed on. */
  questionPassedOn?: boolean;
};

type Template = {
  title: string;
  version: number;
  /** Facts that must be known, or the reply isn't sent. */
  requires: (keyof ReplyFacts)[];
  /** One or more variants of the middle of the email. Sophie rotates them (§8.8). */
  variants: ((facts: ReplyFacts) => string)[];
  /** An optional extra paragraph after the middle, from records. */
  after?: (facts: ReplyFacts) => string | null;
};

const team = (facts: ReplyFacts) => facts.ownerFirstName || "the team";

export const REPLY_TEMPLATES: Record<TemplateId, Template> = {
  request_received: {
    title: "Request received",
    version: 1,
    requires: ["businessName"],
    variants: [(facts) => {
      const what = facts.serviceName ? ` for ${facts.serviceName}` : "";
      const where = facts.suburb ? ` in ${facts.suburb}` : "";
      const urgent = facts.businessPhone ? `\n\nIf it's urgent, please call us on ${facts.businessPhone}.` : "";
      return `Thanks for getting in touch. We've received your request${what}${where}, and we'll be in touch to confirm a time.${urgent}`;
    }],
    // Free times from the calendar, only when the owner switched this on. They are offered, never booked.
    after: (facts) => facts.freeTimes?.length
      ? `These times are free at the moment: ${facts.freeTimes.join("; ")}. If one suits you, reply with it and we'll confirm. Nothing is booked yet.`
      : null,
  },
  // Sample CR-16: thanks them for the quote request and asks where the work is. Offers no visit and no times,
  // because a quote is all they asked for, and an address in a signature is not the work site.
  quote_request_received: {
    title: "Quote request: ask for the work address",
    version: 2,
    requires: ["businessName"],
    variants: [(facts) => {
      const work = facts.serviceName ? ` for ${facts.serviceName}` : "";
      // The customer told us where the work is (runbook SE-001, second turn): acknowledge it and ask nothing more.
      // No price, no date, no visit: a quote is all they asked for.
      if (facts.siteAddress) {
        return `Thanks for confirming the installation address. We've noted the work is at ${facts.siteAddress}, and we'll prepare your quote${work}. We'll keep this to a quote for now, with no site visit.`;
      }
      const passedOn = facts.questionPassedOn ? ` We've passed your question on to ${team(facts)}, who will come back to you with what we need.` : "";
      return `Thanks for getting in touch about a quote${work}. Could you confirm the installation address so we can prepare your quote?${passedOn}`;
    }],
  },
  // "What times do you have?" with no request to book: the real free sessions from the calendar. Offered, never booked.
  availability_answer: {
    title: "Free times (no booking)",
    version: 1,
    requires: ["businessName", "freeTimes"],
    variants: [() => "Thanks for your email. Here is when we have room at the moment."],
    after: (facts) => `These times are free: ${facts.freeTimes!.join("; ")}. If one suits you, reply with it and we'll confirm. Nothing is booked, so there's no commitment while you compare.`,
  },
  // In a conversation (conversation.ts): asks for exactly what's missing before a request can be added. No times yet.
  details_needed: {
    title: "Ask for the details to add the request",
    version: 1,
    requires: ["businessName", "missingDetails"],
    variants: [(facts) => `Happy to help with that. So we can add your request, could you send ${facts.missingDetails}? We'll then suggest some times that suit.`],
  },
  // The date asked for has passed (request-guard.ts): ask for a new one. No times are offered and nothing is held.
  date_needed: {
    title: "Ask for a new date",
    version: 1,
    requires: ["businessName", "pastDate"],
    variants: [(facts) => `Thanks for getting in touch${facts.serviceName ? ` about ${facts.serviceName}` : ""}. ${facts.pastDate} has already passed. Could you send a future date that suits you? Nothing has been booked.`],
  },
  // A day and month that could be read two ways (request-guard.ts unclearDate): ask which, offer nothing.
  date_unclear: {
    title: "Ask which date they mean",
    version: 1,
    requires: ["businessName", "unclearDate", "unclearReadings"],
    variants: [(facts) => `Thanks for getting in touch${facts.serviceName ? ` about ${facts.serviceName}` : ""}. Could you confirm which date you mean by ${facts.unclearDate}? It could be ${facts.unclearReadings}. Nothing has been booked.`],
  },
  // The place is on the owner's "never go" list (service-area.ts): said once, politely, and nothing is offered.
  out_of_area: {
    title: "We don't work in that area",
    version: 1,
    requires: ["businessName", "areaPlace"],
    variants: [(facts) => `Thanks for getting in touch. Sorry, we don't service ${facts.areaPlace}, so we can't quote or book work at that address.`],
  },
  // The time they picked is no longer free (or the offer is old): fresh times from the calendar, offered and never booked.
  times_updated: {
    title: "That time isn't free: other times",
    version: 1,
    requires: ["businessName", "freeTimes"],
    variants: [() => "Thanks for getting back to us. That time is no longer available."],
    after: (facts) => `These times are free at the moment: ${facts.freeTimes!.join("; ")}. If one suits you, reply with it and we'll confirm. Nothing is booked yet.`,
  },
  // The customer picked one of the offered times (actions/time-choice.ts). Noted, never confirmed: the owner confirms.
  time_noted: {
    title: "Note the time they picked",
    version: 1,
    requires: ["businessName", "chosenTime"],
    variants: [(facts) => `Thanks, we've noted ${facts.chosenTime} as the time that suits you. We'll confirm it with you shortly. Nothing is booked yet.`],
  },
  // No answer in the knowledge: keep the conversation going towards the job by asking for what's needed to help.
  enquiry_received: {
    title: "Thanks, tell us a bit more",
    version: 2,
    requires: ["businessName"],
    variants: [(facts) => `Thanks for your email. Could you tell us a little more about what you need${facts.suburb ? "" : ", and the suburb where the work is"}? ${team(facts) === "the team" ? "The team" : team(facts)} will then get back to you with the right answer.`],
  },
  friendly_thanks: {
    title: "Thank you",
    version: 1,
    requires: ["businessName"],
    variants: [
      (facts) => `Thanks so much${facts.firstName ? `, ${facts.firstName}` : ""}! We're really glad you're happy with our work.`,
      (facts) => `Thank you for letting us know${facts.firstName ? `, ${facts.firstName}` : ""}. It's great to hear you're happy with our work.`,
      (facts) => `That's lovely to hear${facts.firstName ? `, ${facts.firstName}` : ""}. Thank you for taking the time to write.`,
    ],
  },
  compliment_thanks: {
    title: "Thank you, I'll pass it on",
    version: 1,
    requires: ["businessName"],
    variants: [() => "Thank you so much for the kind words. I'll pass them on to the team."],
  },
  season_greeting: {
    title: "Season's greetings",
    version: 1,
    requires: ["businessName"],
    variants: [(facts) => `Thank you, and the same to you from all of us at ${facts.businessName}!`],
  },
  person_passed_on: {
    title: "Passed on to a person",
    version: 1,
    requires: ["businessName"],
    variants: [(facts) => `I've passed this to ${team(facts)}, who will get back to you.`],
  },
  // §8.6: hours_open, hours_closed_day and hours_after_close, chosen from the facts.
  hours_answer: {
    title: "Our opening hours",
    version: 1,
    requires: ["businessName", "hours"],
    variants: [(facts) => {
      const hours = facts.hours!;
      const next = hours.next ? `We're open ${hours.next.dayLabel}, from ${hours.next.start} to ${hours.next.end}.` : "";
      if (hours.template === "hours_open") return `Yes, we're open ${hours.dayLabel}, from ${hours.start} to ${hours.end}.`;
      if (hours.template === "hours_closed_day") return `We're closed ${hours.dayLabel}. ${next.replace("We're open", "We're open again")}`;
      return `${hours.closedWhenSent ? "We'd closed for the day when your email came in." : "That day has finished now."} ${next}`;
    }],
    // The answer, then at most one line from their own booking (tier T1, verified senders only).
    after: (facts) => facts.visitLine ?? null,
  },
  // §9.1: where's my booking, request or quote. One sentence from one record, never an amount.
  status_answer: {
    title: "Where your booking, request or quote is up to",
    version: 1,
    requires: ["businessName", "status"],
    variants: [(facts) => facts.status!.sentence],
  },
  // §10.4 step 3: sympathy, never fault. No staff names, excuses, diagnosis or offers.
  complaint_received: {
    title: "Sorry to hear that, passed on",
    version: 1,
    requires: ["businessName", "responseBy"],
    variants: [(facts) => `I'm sorry to hear about this, and thank you for letting us know. I've passed it to ${team(facts)}, and we'll get back to you by ${facts.responseBy}.`],
  },
  // The records show only a visit still to come, so "late" can't be that one. Ask which visit; admit nothing, open no case yet.
  complaint_which_visit: {
    title: "Which visit do you mean?",
    version: 1,
    requires: ["businessName", "upcomingVisits"],
    variants: [(facts) => {
      const visits = facts.upcomingVisits!;
      const ours = visits.length === 1 ? `Our records show ${visits[0]}.` : `Our records show these visits: ${visits.join("; ")}.`;
      return `I'm sorry to hear about this, and thank you for letting us know. Before I pass it on, I want to be sure I have the right visit. ${ours} I can't see one that has already taken place.\n\nCould you reply with the booking or request reference, and the day it happened? Once I have that, I'll pass it to ${team(facts)}.`;
    }],
  },
  // §10.10: the owner chose these times. The wording offers a visit; it never admits fault or says a price.
  complaint_return_visit_offer: {
    title: "Offer to come back",
    version: 1,
    requires: ["businessName", "offerTimes"],
    variants: [(facts) => `Thank you for your patience. We'd like to put this right, and we can come back on ${facts.offerTimes!.join(" or ")}. Please reply with the time that suits you, and ${team(facts)} will confirm it.`],
  },
  // §10.7: after the return visit. Asks if it's fixed; promises nothing and admits nothing.
  complaint_follow_up: {
    title: "Is it fixed now?",
    version: 1,
    requires: ["businessName"],
    variants: [(facts) => `Thank you again for your patience. Our return visit is finished, and we'd like to be sure everything is working properly now. Please reply to let us know, and if it isn't, ${team(facts)} will take another look.`],
  },
  // §9.1: "can we move our visit?". Acknowledges; never agrees to a time or promises the change.
  reschedule_received: {
    title: "Got your request to change the booking",
    version: 1,
    requires: ["businessName", "bookingCode"],
    variants: [(facts) => `We've received your request to change your booking ${facts.bookingCode}. ${team(facts)} will confirm a new time with you.`],
  },
  // §8.3a: the words come from the owner's published knowledge, checked sentence by sentence. Owner sends only.
  grounded_answer: {
    title: "Answer from your knowledge",
    version: 1,
    requires: ["businessName", "groundedBody"],
    variants: [(facts) => facts.groundedBody!],
    // When the customer also asked for dates, the free times come from the calendar (reply.ts), never from the knowledge.
    after: (facts) => facts.freeTimes?.length
      ? `These times are free at the moment: ${facts.freeTimes.join("; ")}. If one suits you, reply with it and we'll confirm. Nothing is booked yet.`
      : null,
  },
  // The owner's own words, written and approved under Settings → Sophie → Safety reply. Nothing is built in: the
  // emergency number and who to call are the business's to choose. Without approved words, nothing is sent.
  safety_holding: {
    title: "Safety reply",
    version: 3,
    requires: ["businessName", "safetyBody"],
    variants: [(facts) => facts.safetyBody!],
  },
};

/** The longest safety reply the owner can write. */
export const SAFETY_REPLY_MAX = 1000;

export const templateTitle = (id: TemplateId | CustomTemplateRef) => (isCustomTemplate(id) ? "Your saved reply" : REPLY_TEMPLATES[id].title);

/** The owner's saved wording as a template: the one slot is the customer's first name, left out when it isn't known. */
const CUSTOM: Template = {
  title: "Your saved reply",
  version: 1,
  requires: ["businessName", "customBody"],
  variants: [(facts) => {
    const body = facts.customBody ?? "";
    return facts.firstName
      ? body.replace(/\{firstName\}/g, facts.firstName)
      : body.replace(/,?\s*\{firstName\}/g, "").replace(/\s{2,}/g, " ").replace(/^[,\s]+/, "").replace(/^(\p{Ll})/u, (letter) => letter.toUpperCase());
  }],
};

const clean = (value: string | null | undefined, max: number) => {
  const text = (value ?? "").replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
};

/** Keeps line breaks (a draft is a short paragraph or two), drops control and bidi characters. */
const cleanBlock = (value: string | null | undefined, max: number) => {
  const text = (value ?? "")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text ? text.slice(0, max) : null;
};

/** A first name safe to print: one word of letters, from a record. Anything else means "Hi there". */
export function safeFirstName(fullName: string | null | undefined): string | null {
  const first = clean(fullName, 80)?.split(" ")[0] ?? "";
  return /^[\p{L}][\p{L}'’-]{0,29}$/u.test(first) ? first : null;
}

export function replySubject(original: string): string {
  const subject = clean(original, 200) ?? "";
  if (!subject) return "Re: your email";
  return /^re:/i.test(subject) ? subject : `Re: ${subject}`;
}

export type RenderedReply = { ok: true; subject: string; body: string; templateVersion: number; approved: string } | { ok: false; missing: (keyof ReplyFacts)[] };

/**
 * Templates the AI may reword (compose.ts). Not the safety reply (it must say exactly this, at once), not the
 * owner's own saved wording, and not an answer the AI already wrote and checked from knowledge.
 */
export const composable = (id: TemplateId | CustomTemplateRef): boolean =>
  !isCustomTemplate(id) && id !== "safety_holding" && id !== "grounded_answer" && id !== "availability_answer";

/**
 * Fills a template from records. `variant` picks the wording (e.g. from the email's id). `composed` is the
 * AI's body written from this template's approved message (compose.ts): it replaces the template's own words,
 * inside the same greeting and signature. `approved` in the result is that message, for the AI to work from.
 */
export function renderReply(id: TemplateId | CustomTemplateRef, rawFacts: ReplyFacts, style: EmailStyle, variant = 0, composed: string | null = null): RenderedReply {
  const template = isCustomTemplate(id) ? CUSTOM : REPLY_TEMPLATES[id];
  const facts: ReplyFacts = {
    ...rawFacts,
    businessName: clean(rawFacts.businessName, 80),
    businessPhone: clean(rawFacts.businessPhone, 30),
    ownerFirstName: safeFirstName(rawFacts.ownerFirstName),
    firstName: safeFirstName(rawFacts.firstName),
    serviceName: clean(rawFacts.serviceName, 80),
    suburb: clean(rawFacts.suburb, 60),
    siteAddress: clean(rawFacts.siteAddress, 120),
    missingDetails: clean(rawFacts.missingDetails, 200),
    chosenTime: clean(rawFacts.chosenTime, 80),
    responseBy: clean(rawFacts.responseBy, 60),
    visitLine: clean(rawFacts.visitLine, 160),
    bookingCode: clean(rawFacts.bookingCode, 40),
    customBody: isCustomTemplate(id) ? clean(rawFacts.customBody, 700) : null,
    groundedBody: id === "grounded_answer" ? cleanBlock(rawFacts.groundedBody, 1200) : null,
    // The suggested safety wording introduces the agent by name; wording saved before a rename follows it.
    safetyBody: id === "safety_holding" ? cleanBlock(rawFacts.safetyBody, SAFETY_REPLY_MAX)?.replace(/\bThis is Sophie, the AI assistant\b/g, `This is ${agentName(rawFacts.agentName)}, the AI assistant`) ?? null : null,
    freeTimes: (rawFacts.freeTimes ?? []).map((time) => clean(time, 80)).filter((time): time is string => !!time).slice(0, 3),
    offerTimes: (rawFacts.offerTimes ?? []).map((time) => clean(time, 80)).filter((time): time is string => !!time).slice(0, 3),
  };
  if (facts.offerTimes?.length === 0) facts.offerTimes = null;
  if (facts.freeTimes?.length === 0) facts.freeTimes = null;
  const missing = template.requires.filter((key) => !facts[key]);
  if (missing.length > 0) return { ok: false, missing };
  const own = template.variants[Math.abs(variant) % template.variants.length](facts);
  const after = template.after?.(facts) ?? null;
  const approved = [own, ...(after ? [after] : [])].join("\n\n");
  const written = composed && composable(id) ? cleanBlock(composed, 1500) : null;
  const middle = written ?? own;
  // The house format (docs/email/Sophie-Sample-Customer-Emails-and-Expected-Replies.md): a greeting, the
  // answer, the sign-off, then the agent's name and the business name. No "AI assistant", no marketing, no footer.
  // "STOP" and "person" replies still work (replies.ts applyReplyCommand); they just aren't advertised.
  const signature = `${agentName(facts.agentName)}\n${facts.businessName}`;
  // A safety reply leads with the instruction, by name, and has no pleasantries (sample CR-23).
  const body = id === "safety_holding"
    ? [middle, "", signature].join("\n")
    : [
      greetingFor(style, facts.firstName),
      "",
      middle,
      // The AI's body already conveys the extra paragraph (compose.ts checks it); the template adds it itself.
      ...(!written && after ? ["", after] : []),
      "",
      style.signOff,
      signature,
    ].join("\n");
  return { ok: true, subject: replySubject(facts.originalSubject), body, templateVersion: template.version, approved };
}
