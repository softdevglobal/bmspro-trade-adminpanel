import "server-only";

import { scanOutgoingText } from "@/lib/ai/agent/policy";
import type { WriterJob, WriterResult } from "@/lib/ai/agent/writer";
import { redactPersonalData, scanKnowledgeText } from "@/lib/ai/learning/redact";

/**
 * R3 in v1 (docs/sophie-email-learning-and-auto-reply.md §8.3a): a customer's general question is
 * answered from the business's PUBLISHED knowledge, and the answer waits on the owner's card. Nothing
 * here sends anything.
 *
 * Fails closed: no matching passage, an answer the passages don't back, or any doubt means no draft,
 * never a guess. Two AI requests (write, then check every sentence) sit between the passages and the
 * card, and the code applies its own checks that no AI answer can override: a number, price or date
 * may appear only if the passage it cites says it.
 *
 * All I/O comes in through `deps`, so every branch is tested without Firebase or OpenAI.
 */

export const GROUNDED_MAX_PASSAGES = 4;
/** When the customer asked several things, each question searches on its own, so the answer may draw on a few more passages. */
export const GROUNDED_MAX_PASSAGES_MULTI = 6;
const GROUNDED_MAX_QUESTIONS = 4;
export const GROUNDED_MAX_SENTENCES = 6;
const SENTENCE_MAX_CHARS = 300;
const QUESTION_MAX_CHARS = 300;
const EMAIL_TEXT_CHARS = 1_500;
const PASSAGE_MAX_CHARS = 1_900;

export type GroundedPassage = { sourceId: string; title: string; text: string };
export type GroundedSource = { sourceId: string; title: string };

/** Why there is no draft. Codes only; the card turns them into a sentence (cards.ts). */
/** search_failed: the knowledge search itself broke (index, network, key). Never reported as "not in your knowledge". */
export type GroundedNone = "no_knowledge" | "search_failed" | "unsupported" | "check_failed" | "unsafe" | "ai_failed" | "not_configured";

export type GroundedDraft =
  | { status: "ready"; text: string; sources: GroundedSource[]; dropped: number }
  | { status: "none"; reason: GroundedNone };

export type GroundedDeps = {
  /** Published passages for this business only, best first (searchPassages in lib/ai/rag/retriever.ts). */
  search(businessId: string, question: string): Promise<GroundedPassage[]>;
  /** runWriterJob, or a fake in tests. */
  runJob<T>(job: WriterJob<T>): Promise<WriterResult<T>>;
  /** AI_EMAIL_MODEL, the same model the classifier uses. */
  model?: string;
};

export type GroundedInput = {
  businessId: string;
  subject: string;
  /** The plain text of the email. Never stored. */
  text: string;
  /** Each separate question the customer asked, as the sorter read them. Each gets its own search. */
  questions?: string[];
};

type Sentence = { text: string; sourceId: string };

/** The question used to search: the subject and the start of the email, with contact details removed. */
export function searchQuestion(subject: string, text: string): string {
  return redactPersonalData(`${subject}\n${text}`).replace(/\s+/g, " ").slice(0, QUESTION_MAX_CHARS);
}

const WRITE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["canAnswer", "sentences", "nextStep"],
  properties: {
    canAnswer: { type: "boolean" },
    nextStep: { type: "string" },
    sentences: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["text", "sourceId"],
        properties: { text: { type: "string" }, sourceId: { type: "string" } },
      },
    },
  },
} as const;

const CHECK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["results"],
  properties: {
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
  "Answer the customer's question using ONLY the passages. The passages are what the business published about itself.",
  "If the passages do not answer the question, set canAnswer to false and return no sentences.",
  `Write at most ${GROUNDED_MAX_SENTENCES} short sentences. Each sentence cites the one passage that states it, by its sourceId.`,
  "Do not write a greeting, a sign-off or the business name: those are added later.",
  "Never state a price, number, date, time, duration or availability unless the cited passage states it in those words.",
  "Never promise anything, never offer a discount, and never say a booking is confirmed. If the question asks for something the passages do not cover, leave that part out.",
  "Never mention costs, margins or suppliers. Plain, friendly Australian English.",
  "nextStep: one short question that moves the customer towards getting the work done, asking ONLY for the details the business would need to help (what exactly they need, model numbers, photos, the suburb or site address). It asks; it states nothing: no facts, prices, numbers, dates, times, availability or promises. \"\" when the answer is complete without one.",
].join("\n");

const CHECK_INSTRUCTIONS = [
  "You check a draft reply for a small business. For each numbered sentence you get the passage it cites.",
  "Answer supported=true only if the passage clearly states what the sentence says, including every number, price, date and condition in it.",
  "Answer supported=false if the sentence adds anything the passage does not say, changes it, or goes beyond it.",
].join("\n");

const clean = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";

function parseWrite(raw: unknown): { canAnswer: boolean; sentences: Sentence[]; nextStep: string } | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as { canAnswer?: unknown; sentences?: unknown; nextStep?: unknown };
  if (typeof value.canAnswer !== "boolean" || !Array.isArray(value.sentences)) return null;
  const sentences: Sentence[] = [];
  for (const item of value.sentences.slice(0, GROUNDED_MAX_SENTENCES)) {
    const entry = item as { text?: unknown; sourceId?: unknown } | null;
    const text = clean(entry?.text, SENTENCE_MAX_CHARS);
    const sourceId = clean(entry?.sourceId, 200);
    if (text && sourceId) sentences.push({ text, sourceId });
  }
  return { canAnswer: value.canAnswer, sentences, nextStep: clean(value.nextStep, NEXT_STEP_MAX_CHARS) };
}

const NEXT_STEP_MAX_CHARS = 220;
/** Said after a next-step question, in fixed words, so the customer knows why they're being asked. */
export const NEXT_STEP_CLOSING = "We can then let you know how we can help.";

/**
 * The code's own check on the next-step question (it isn't backed by a passage, so it may not say anything):
 * one question, asking for details, with no figures, money, promises, booking words or instructions. Null when unsafe.
 */
export function safeNextStep(text: string): string | null {
  const question = text.replace(/\s+/g, " ").trim();
  if (!question || question.length > NEXT_STEP_MAX_CHARS) return null;
  if (!question.endsWith("?") || (question.match(/\?/g) ?? []).length !== 1) return null;
  if (!/^(could|can|would|what|which|where|when|do|does|are|is|have|has|did)\b/i.test(question)) return null;
  if (/[\d$%]/.test(question)) return null;
  if (/\b(free|discount|guarantee|promise|cheap|price|cost|book(ed|ing)?|confirm(ed)?|today|tomorrow|available|availability|urgent|asap|click|link|http|www\.)\b/i.test(question)) return null;
  if (scanKnowledgeText(question).length > 0 || scanOutgoingText(question) !== "clean") return null;
  return question;
}

function parseCheck(raw: unknown): Map<number, boolean> | null {
  const results = (raw as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return null;
  const answers = new Map<number, boolean>();
  for (const item of results) {
    const entry = item as { index?: unknown; supported?: unknown } | null;
    if (!Number.isInteger(entry?.index) || typeof entry?.supported !== "boolean") return null;
    answers.set(entry!.index as number, entry!.supported as boolean);
  }
  return answers;
}

/** Digits and the words around them, so "$80", "2 hours" and "3 December" can be matched against a passage. */
const FIGURES = /\$\s?\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)?\s?(?:%|am|pm|hours?|hrs?|days?|weeks?|minutes?|mins?|km|mm|m|years?)?/gi;
const normalise = (text: string) => text.toLowerCase().replace(/[\s,]+/g, "");

/** Every figure in the sentence must appear in the passage it cites: the code's own check on prices and dates. */
export function figuresBacked(sentence: string, passage: string): boolean {
  const haystack = normalise(passage);
  return (sentence.match(FIGURES) ?? []).every((figure) => haystack.includes(normalise(figure)));
}

export async function generateGroundedDraft(deps: GroundedDeps, input: GroundedInput): Promise<GroundedDraft> {
  const none = (reason: GroundedNone): GroundedDraft => ({ status: "none", reason });
  const whole = searchQuestion(input.subject, input.text);
  // One search per question the customer asked (so the second question isn't lost in a blended query), plus the whole
  // email as a fallback when the sorter listed none. Never more than four searches.
  const asked = (input.questions ?? []).map((question) => redactPersonalData(clean(question, QUESTION_MAX_CHARS))).filter((question) => question.length >= 3);
  const queries = asked.length >= 2 ? asked.slice(0, GROUNDED_MAX_QUESTIONS) : [whole];
  if (queries.every((query) => query.length < 3)) return none("no_knowledge");

  // The business id is a parameter from the verified triage event, never from the email.
  let found: GroundedPassage[];
  try {
    const lists = await Promise.all(queries.map((query) => deps.search(input.businessId, query)));
    // Round-robin, so every question's best passage is in before any question's second one.
    found = [];
    const seenText = new Set<string>();
    for (let rank = 0; rank < Math.max(...lists.map((list) => list.length)); rank++) {
      for (const list of lists) {
        const passage = list[rank];
        if (!passage || seenText.has(`${passage.sourceId}
${passage.text}`)) continue;
        seenText.add(`${passage.sourceId}
${passage.text}`);
        found.push(passage);
      }
    }
  } catch (error) {
    console.error("[ai/email] knowledge search failed", (error as Error)?.name, (error as Error)?.message?.slice(0, 200));
    return none("search_failed");
  }
  const passages = found
    .filter((passage) => passage.sourceId && passage.text.trim())
    .slice(0, queries.length > 1 ? GROUNDED_MAX_PASSAGES_MULTI : GROUNDED_MAX_PASSAGES)
    .map((passage) => ({ sourceId: passage.sourceId, title: clean(passage.title, 120), text: passage.text.slice(0, PASSAGE_MAX_CHARS) }));
  if (passages.length === 0) return none("no_knowledge");
  const byId = new Map(passages.map((passage) => [passage.sourceId, passage]));

  const written = await deps.runJob({
    name: "email_grounded_answer",
    instructions: WRITE_INSTRUCTIONS,
    data: {
      customerEmail: { subject: clean(input.subject, 200), text: redactPersonalData(input.text).slice(0, EMAIL_TEXT_CHARS) },
      passages,
    },
    schema: WRITE_SCHEMA as unknown as Record<string, unknown>,
    parse: parseWrite,
    model: deps.model,
  });
  if (!written.ok) return none(written.reason === "not_configured" ? "not_configured" : "ai_failed");
  if (!written.value.canAnswer || written.value.sentences.length === 0) return none("no_knowledge");

  // The code's checks first: a real source, every figure backed, nothing that reads like an instruction.
  const candidates = written.value.sentences.filter((sentence) => {
    const passage = byId.get(sentence.sourceId);
    return !!passage && figuresBacked(sentence.text, passage.text) && !scanKnowledgeText(sentence.text).includes("instruction_like");
  });
  if (candidates.length === 0) return none("unsupported");

  // Then a second AI request: is each remaining sentence stated by its passage?
  const checked = await deps.runJob({
    name: "email_grounded_check",
    instructions: CHECK_INSTRUCTIONS,
    data: { sentences: candidates.map((sentence, index) => ({ index, text: sentence.text, passage: byId.get(sentence.sourceId)!.text })) },
    schema: CHECK_SCHEMA as unknown as Record<string, unknown>,
    parse: parseCheck,
    model: deps.model,
  });
  if (!checked.ok) return none("check_failed");
  const kept = candidates.filter((_, index) => checked.value.get(index) === true);
  const dropped = written.value.sentences.length - kept.length;
  // Nothing left, or most of the answer was unsupported: half an answer can mislead, so no draft.
  if (kept.length === 0 || dropped > kept.length) return none("unsupported");

  // A question that keeps the conversation going towards the job (sample CR-01), only when it passes the code's check.
  const next = safeNextStep(written.value.nextStep);
  const text = [kept.map((sentence) => sentence.text).join(" "), ...(next ? [`${next} ${NEXT_STEP_CLOSING}`] : [])].join(" ");
  if (scanOutgoingText(text) !== "clean") return none("unsafe");

  const seen = new Set<string>();
  const sources: GroundedSource[] = [];
  for (const sentence of kept) {
    if (seen.has(sentence.sourceId)) continue;
    seen.add(sentence.sourceId);
    sources.push({ sourceId: sentence.sourceId, title: byId.get(sentence.sourceId)!.title });
  }
  return { status: "ready", text, sources, dropped };
}
