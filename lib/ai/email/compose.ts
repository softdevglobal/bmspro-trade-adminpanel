import { createHash } from "node:crypto";

import type { WriterJob, WriterResult } from "@/lib/ai/agent/writer";
import { scanOutgoingText } from "@/lib/ai/agent/policy";
import { redactPersonalData, scanKnowledgeText } from "@/lib/ai/learning/redact";

import { figuresBacked, type GroundedPassage } from "./grounded-draft";

/**
 * Every customer reply written by the AI, in this business's own words and knowledge, while the code keeps
 * the facts (docs/email/Sophie-Sample-Customer-Emails-and-Expected-Replies.md, START-HERE runbook SE-001).
 *
 * The built-in template still decides WHAT the reply must say: its rendered text is the "approved message"
 * (the facts from records, the question to ask, "nothing is booked yet"). The AI decides HOW to say it: it
 * answers the customer's actual message and the conversation so far ("the address in my signature is our
 * office"), and may add what this business's published knowledge (RAG, this business only) states.
 *
 * Fails closed to the template. The draft is used only when:
 *  - every sentence cites where it comes from (the approved message, a passage, or the customer's own words)
 *    and every number, price, date and time in it appears in that source (code check);
 *  - every figure in the approved message (offered times, a booking code) is still in the draft (code check);
 *  - a second AI request agrees each sentence is stated by its source, nothing is promised beyond it, and the
 *    whole approved message is conveyed;
 *  - nothing in it reads like an instruction, a link or private data.
 * Never used for the safety reply or for wording the owner saved themselves. All I/O comes in through `deps`.
 */

export type ComposeDeps = {
  /** Published passages of this business only (searchPassages), best first. */
  search(businessId: string, question: string): Promise<GroundedPassage[]>;
  runJob<T>(job: WriterJob<T>): Promise<WriterResult<T>>;
  model?: string;
};

export type ConversationTurn = { from: "customer" | "business"; text: string };

export type ComposeInput = {
  businessId: string;
  businessName: string;
  /** What kind of reply this is ("Quote request: ask for the work address"). */
  intent: string;
  /** The template's rendered middle: everything that must be conveyed, and the limit of what may be said. */
  approved: string;
  subject: string;
  /** Oldest first; the last one is the email being answered. Each writer's own words, read from the mailbox (or the stored preview). Never saved. */
  conversation: ConversationTurn[];
  /** Each separate question in the customer's newest message. Every one is answered from a source or said to need checking. */
  questions?: string[];
  /** Whether the approved workflow really assigns a person to follow up (the owner is notified). When false, no reply may promise one. */
  followUp?: boolean;
  /** A quote, not a visit: no sentence of the AI's own may bring up a site visit or inspection. */
  noVisit?: boolean;
};

export type ComposeResult = { ok: true; text: string; sources: string[] } | { ok: false; reason: ComposeFailure };
export type ComposeFailure = "ai_failed" | "unsupported" | "incomplete" | "unsafe" | "search_failed";

const MAX_SENTENCES = 7;
const SENTENCE_MAX_CHARS = 300;
/** The email being answered gets the most room; earlier messages are context. */
const NEWEST_MAX_CHARS = 2_000;
const TURN_MAX_CHARS = 800;
const MAX_PASSAGES = 4;
const PASSAGE_MAX_CHARS = 1_500;

/** Source ids the AI may cite besides a passage. */
const APPROVED = "approved";
const CUSTOMER = "customer";
/** A sentence that only says the answer needs checking: no facts, no figures. */
const CHECK = "check";
const MAX_QUESTIONS = 6;

const WRITE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["sentences"],
  properties: {
    sentences: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["text", "source", "answers"],
        properties: { text: { type: "string" }, source: { type: "string" }, answers: { type: "array", items: { type: "integer" } } },
      },
    },
  },
} as const;

const CHECK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["results", "coversApproved"],
  properties: {
    coversApproved: { type: "boolean" },
    results: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["index", "supported"],
        properties: { index: { type: "integer" }, supported: { type: "boolean" } },
      },
    },
  },
} as const;

const WRITE_INSTRUCTIONS = [
  "Write the body of an email reply from a small trade business to its customer. You are the business's assistant.",
  "Write ONLY the body: no greeting, no sign-off, no name, no business name at the end. Those are added later.",
  "`approved` is the message the business has approved for this email. Your reply MUST convey all of it: every fact, every question and every caution in it (for example \"Nothing is booked yet\"). Keep every time, date, number and reference in it exactly as written.",
  "Make it fit the customer: answer what they actually wrote, in the context of the conversation. Briefly acknowledge what they told you (for example a corrected address, or that they only want a quote).",
  "You may add facts from `passages` (what the business published about itself) when they help answer the customer.",
  "Never add anything else. No price, number, date, time, duration or availability unless `approved`, a passage or the customer's own words state it. No promise, discount, booking, confirmation or cancellation that `approved` does not make. Never admit fault or blame anyone.",
  "If an earlier reply in the conversation offered visit times the customer didn't want, you may say those times were offered in error, but never say a booking or inspection was cancelled.",
  `At most ${MAX_SENTENCES} short sentences. For each, give its source: "${APPROVED}" for the approved message, a passage's sourceId, or "${CUSTOMER}" when it only repeats what the customer wrote.`,
  "`questions` lists each separate question the customer asked, numbered from 0. Answer every one, once. Put the numbers of the questions a sentence answers in its `answers` (an empty list when it answers none).",
  "Answer a question only from `approved` or a passage, and cite that source. If neither states the answer, say plainly that you can't confirm it or that it needs checking, with source \"" + CHECK + "\" and no number, price, date or time. Never guess, and never say yes or no without a source.",
  "If `followUp` is false, never say anyone will check, call, contact or get back to the customer, and never offer to check: say only that you can't confirm it from the information available. If it is true, you may say the business will check.",
  "Plain, warm Australian English. Use contractions. No marketing language, no exclamation marks, no emojis, no links.",
].join("\n");

const CHECK_INSTRUCTIONS = [
  "You check a draft email reply from a small business. Each numbered sentence comes with the text it claims as its source.",
  "supported=true only if the source clearly states what the sentence says, including every number, date, time, price and condition, and the sentence promises nothing the source doesn't. A polite acknowledgement or thanks that adds no facts is supported.",
  "supported=false if the sentence adds a fact, a promise, an offer, a booking, a cancellation, an admission of fault, or anything the source does not say.",
  "coversApproved=true only if the draft as a whole conveys everything in the approved message: every fact, question, caution and time in it.",
].join("\n");

type Sentence = { text: string; source: string; answers: number[] };

/** A site visit or inspection being brought up. */
const VISIT_WORDS = /\b(site visit|visit|inspect(?:ion)?|come out|come and (?:look|inspect)|drop by)\b/i;

/** Says an answer needs checking (and nothing more). */
const NEEDS_CHECK = /\b(check|confirm|verify|find out|not sure)\b/i;
/** Promises or offers a person's follow-up. Only allowed when the workflow assigns one. */
const PROMISES_FOLLOW_UP = /\b(i|we)(?:'ll| will| can| could)\b.{0,40}\b(check|find out|look into|call|contact|get back|come back|follow up|let you know)\b|\b(someone|a team member|our team|the team|the owner)\b.{0,30}\b(will|can)\b.{0,30}\b(check|call|contact|get back|follow up|let you know)\b|\bget back to you\b/i;

const clean = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";

function parseWrite(raw: unknown): Sentence[] | null {
  const items = (raw as { sentences?: unknown } | null)?.sentences;
  if (!Array.isArray(items)) return null;
  const sentences: Sentence[] = [];
  for (const item of items.slice(0, MAX_SENTENCES)) {
    const entry = item as { text?: unknown; source?: unknown } | null;
    const text = clean(entry?.text, SENTENCE_MAX_CHARS);
    const source = clean(entry?.source, 200);
    const answers = Array.isArray((entry as { answers?: unknown } | null)?.answers)
      ? ((entry as { answers: unknown[] }).answers).filter((value): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) < MAX_QUESTIONS)
      : [];
    if (text && source) sentences.push({ text, source, answers });
  }
  return sentences;
}

function parseCheck(raw: unknown): { supported: Map<number, boolean>; covers: boolean } | null {
  const value = raw as { results?: unknown; coversApproved?: unknown } | null;
  if (!value || !Array.isArray(value.results) || typeof value.coversApproved !== "boolean") return null;
  const supported = new Map<number, boolean>();
  for (const item of value.results) {
    const entry = item as { index?: unknown; supported?: unknown } | null;
    if (!Number.isInteger(entry?.index) || typeof entry?.supported !== "boolean") return null;
    supported.set(entry!.index as number, entry!.supported as boolean);
  }
  return { supported, covers: value.coversApproved };
}

const FIGURE = /\$\s?\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)?/g;
/** Every figure in the approved message is still in the draft: offered times and references are never dropped. */
export function keepsApprovedFigures(approved: string, draft: string): boolean {
  const haystack = draft.toLowerCase().replace(/[\s,]+/g, "");
  return (approved.match(FIGURE) ?? []).every((figure) => haystack.includes(figure.toLowerCase().replace(/[\s,]+/g, "")));
}

/** A stable key for one approved message in one conversation, so a preview and the send use the same draft. */
export function composeKey(input: Pick<ComposeInput, "intent" | "approved" | "conversation" | "questions" | "followUp" | "noVisit">): string {
  return createHash("sha256").update(JSON.stringify([input.intent, input.approved, input.conversation, input.questions ?? [], input.followUp ?? true, input.noVisit ?? false])).digest("hex").slice(0, 32);
}

export async function composeReply(deps: ComposeDeps, input: ComposeInput): Promise<ComposeResult> {
  const fail = (reason: ComposeFailure): ComposeResult => ({ ok: false, reason });
  const newest = input.conversation.map((turn) => turn.from).lastIndexOf("customer");
  const conversation = input.conversation
    .map((turn, index) => ({ from: turn.from, text: redactPersonalData(clean(turn.text, index === newest ? NEWEST_MAX_CHARS : TURN_MAX_CHARS)) }))
    .filter((turn) => turn.text);
  const latest = [...conversation].reverse().find((turn) => turn.from === "customer")?.text ?? "";

  const questions = (input.questions ?? []).map((question) => redactPersonalData(clean(question, 200))).filter((question) => question.length >= 3).slice(0, MAX_QUESTIONS);
  let passages: GroundedPassage[] = [];
  try {
    // One search for each question (at most four), so every question has its own chance of a published answer.
    const asked = questions.length > 0
      ? questions.slice(0, 4)
      : [redactPersonalData(`${input.subject}\n${latest}`).replace(/\s+/g, " ").slice(0, 300)];
    const found = await Promise.all(asked.filter((question) => question.trim().length >= 3).map((question) => deps.search(input.businessId, question)));
    const seen = new Set<string>();
    passages = found.flat().filter((passage) => (seen.has(passage.sourceId) ? false : !!seen.add(passage.sourceId)));
  } catch {
    // Knowledge is optional here: the approved message alone is enough to write from.
    passages = [];
  }
  const usable = passages
    .filter((passage) => passage.sourceId && passage.text.trim() && passage.sourceId !== APPROVED && passage.sourceId !== CUSTOMER)
    .slice(0, questions.length > 1 ? MAX_PASSAGES + 2 : MAX_PASSAGES)
    .map((passage) => ({ sourceId: passage.sourceId, title: clean(passage.title, 120), text: passage.text.slice(0, PASSAGE_MAX_CHARS) }));
  const sourceText = new Map<string, string>([[APPROVED, input.approved], [CUSTOMER, latest], [CHECK, "No published information covers this. The sentence may only say that the answer can't be confirmed or needs checking."], ...usable.map((passage): [string, string] => [passage.sourceId, passage.text])]);

  const written = await deps.runJob({
    name: "email_compose_reply",
    instructions: WRITE_INSTRUCTIONS,
    data: { business: clean(input.businessName, 80), intent: clean(input.intent, 120), subject: clean(input.subject, 200), conversation, approved: input.approved, passages: usable, questions, followUp: input.followUp ?? true },
    schema: WRITE_SCHEMA as unknown as Record<string, unknown>,
    parse: parseWrite,
    model: deps.model,
  });
  if (!written.ok || written.value.length === 0) return fail("ai_failed");

  // The code's checks first: a known source, every figure backed by it, nothing that reads like an instruction.
  const sentences = written.value;
  for (const sentence of sentences) {
    const source = sourceText.get(sentence.source);
    if (source === undefined || !figuresBacked(sentence.text, source)) return fail("unsupported");
    if (scanKnowledgeText(sentence.text).includes("instruction_like")) return fail("unsafe");
    // Whatever source it claims: a visit is only mentioned when the approved message or the customer's own words do.
    if (input.noVisit && VISIT_WORDS.test(sentence.text) && !VISIT_WORDS.test(input.approved) && !VISIT_WORDS.test(latest)) return fail("unsupported");
    if (sentence.source === CHECK && (/\d/.test(sentence.text) || !NEEDS_CHECK.test(sentence.text))) return fail("unsupported");
    // A person's follow-up is only promised when the approved workflow really assigns one.
    if (input.followUp === false && PROMISES_FOLLOW_UP.test(sentence.text) && !PROMISES_FOLLOW_UP.test(input.approved)) return fail("unsupported");
  }
  // Every question the customer asked is answered from the approved message or a passage, or said to need checking:
  // repeating their own words back doesn't answer anything.
  const answered = new Set(sentences.filter((sentence) => sentence.source !== CUSTOMER).flatMap((sentence) => sentence.answers));
  if (questions.some((_, index) => !answered.has(index))) return fail("incomplete");
  const text = sentences.map((sentence) => sentence.text).join(" ");
  if (!keepsApprovedFigures(input.approved, text)) return fail("incomplete");
  if (scanOutgoingText(text) !== "clean" || /https?:|www\.|@/i.test(text)) return fail("unsafe");

  const checked = await deps.runJob({
    name: "email_compose_check",
    instructions: CHECK_INSTRUCTIONS,
    data: { approved: input.approved, sentences: sentences.map((sentence, index) => ({ index, text: sentence.text, source: sourceText.get(sentence.source) })) },
    schema: CHECK_SCHEMA as unknown as Record<string, unknown>,
    parse: parseCheck,
    model: deps.model,
  });
  if (!checked.ok) return fail("ai_failed");
  if (!sentences.every((_, index) => checked.value.supported.get(index) === true)) return fail("unsupported");
  if (!checked.value.covers) return fail("incomplete");

  return { ok: true, text, sources: [...new Set(sentences.map((sentence) => sentence.source).filter((source) => source !== APPROVED && source !== CUSTOMER && source !== CHECK))] };
}
