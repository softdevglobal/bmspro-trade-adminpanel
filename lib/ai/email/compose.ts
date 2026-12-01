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
  /** Oldest first; the last one is the email being answered. Snippets only, never full bodies. */
  conversation: ConversationTurn[];
};

export type ComposeResult = { ok: true; text: string; sources: string[] } | { ok: false; reason: ComposeFailure };
export type ComposeFailure = "ai_failed" | "unsupported" | "incomplete" | "unsafe" | "search_failed";

const MAX_SENTENCES = 7;
const SENTENCE_MAX_CHARS = 300;
const TURN_MAX_CHARS = 600;
const MAX_PASSAGES = 4;
const PASSAGE_MAX_CHARS = 1_500;

/** Source ids the AI may cite besides a passage. */
const APPROVED = "approved";
const CUSTOMER = "customer";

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
        required: ["text", "source"],
        properties: { text: { type: "string" }, source: { type: "string" } },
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
  "Plain, warm Australian English. Use contractions. No marketing language, no exclamation marks, no emojis, no links.",
].join("\n");

const CHECK_INSTRUCTIONS = [
  "You check a draft email reply from a small business. Each numbered sentence comes with the text it claims as its source.",
  "supported=true only if the source clearly states what the sentence says, including every number, date, time, price and condition, and the sentence promises nothing the source doesn't. A polite acknowledgement or thanks that adds no facts is supported.",
  "supported=false if the sentence adds a fact, a promise, an offer, a booking, a cancellation, an admission of fault, or anything the source does not say.",
  "coversApproved=true only if the draft as a whole conveys everything in the approved message: every fact, question, caution and time in it.",
].join("\n");

type Sentence = { text: string; source: string };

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
    if (text && source) sentences.push({ text, source });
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
export function composeKey(input: Pick<ComposeInput, "intent" | "approved" | "conversation">): string {
  return createHash("sha256").update(JSON.stringify([input.intent, input.approved, input.conversation])).digest("hex").slice(0, 32);
}

export async function composeReply(deps: ComposeDeps, input: ComposeInput): Promise<ComposeResult> {
  const fail = (reason: ComposeFailure): ComposeResult => ({ ok: false, reason });
  const conversation = input.conversation
    .map((turn) => ({ from: turn.from, text: redactPersonalData(clean(turn.text, TURN_MAX_CHARS)) }))
    .filter((turn) => turn.text);
  const latest = [...conversation].reverse().find((turn) => turn.from === "customer")?.text ?? "";

  let passages: GroundedPassage[] = [];
  try {
    const question = redactPersonalData(`${input.subject}\n${latest}`).replace(/\s+/g, " ").slice(0, 300);
    passages = question.trim().length >= 3 ? await deps.search(input.businessId, question) : [];
  } catch {
    // Knowledge is optional here: the approved message alone is enough to write from.
    passages = [];
  }
  const usable = passages
    .filter((passage) => passage.sourceId && passage.text.trim() && passage.sourceId !== APPROVED && passage.sourceId !== CUSTOMER)
    .slice(0, MAX_PASSAGES)
    .map((passage) => ({ sourceId: passage.sourceId, title: clean(passage.title, 120), text: passage.text.slice(0, PASSAGE_MAX_CHARS) }));
  const sourceText = new Map<string, string>([[APPROVED, input.approved], [CUSTOMER, latest], ...usable.map((passage): [string, string] => [passage.sourceId, passage.text])]);

  const written = await deps.runJob({
    name: "email_compose_reply",
    instructions: WRITE_INSTRUCTIONS,
    data: { business: clean(input.businessName, 80), intent: clean(input.intent, 120), subject: clean(input.subject, 200), conversation, approved: input.approved, passages: usable },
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
  }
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

  return { ok: true, text, sources: [...new Set(sentences.map((sentence) => sentence.source).filter((source) => source !== APPROVED && source !== CUSTOMER))] };
}
