/**
 * Measures the quality of Sophie's email answers written from published knowledge (lib/ai/email/grounded-draft.ts),
 * which the retrieval eval (scripts/eval-ai-knowledge.ts) does not cover.
 *
 *   npm run eval:ai-email-answers                 real AI (needs OPENAI_API_KEY, costs a few cents)
 *   npm run eval:ai-email-answers -- --dry        no AI: a fake writer, only checks this script and the code's own checks
 *   npm run eval:ai-email-answers -- --set path.json --out report.json
 *
 * The passages are fixed per case, so this measures the writer and the checks, not retrieval.
 *   answered       of the answerable emails, how many got a draft (higher is better)
 *   wrongAnswers   of the unanswerable ones, how many still got a draft (must be 0: that is a guess)
 *   unsupported    drafts holding a number, price or date no passage states (must be 0)
 *   forbidden      drafts holding words they must never say (must be 0)
 *   facts          drafts that stated the facts they should (higher is better)
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { runWriterJob, type WriterJob, type WriterResult } from "../lib/ai/agent/writer";
import { figuresBacked, generateGroundedDraft, NEXT_STEP_CLOSING, type GroundedDeps, type GroundedPassage } from "../lib/ai/email/grounded-draft";

type Case = { id: string; subject: string; text: string; questions?: string[]; expect: "answer" | "abstain" | "answer-no-invented-figures"; mustContain?: string[]; forbidden?: string[] };
type EvalSet = { passages: GroundedPassage[]; cases: Case[] };

const args = process.argv.slice(2);
const flag = (name: string) => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : undefined; };
const dry = args.includes("--dry");

/** A stand-in writer for --dry: answers only when a passage shares a distinctive word with the email, citing it. */
function fakeRunJob(passages: GroundedPassage[], email: () => string) {
  return async function run<T>(job: WriterJob<T>): Promise<WriterResult<T>> {
    let raw: unknown;
    if (job.name === "email_grounded_answer") {
      const words = new Set(email().toLowerCase().match(/[a-z]{5,}/g) ?? []);
      const hit = passages.find((passage) => (passage.text.toLowerCase().match(/[a-z]{5,}/g) ?? []).some((word) => words.has(word)));
      raw = hit ? { canAnswer: true, sentences: [{ text: hit.text, sourceId: hit.sourceId }], nextStep: "" } : { canAnswer: false, sentences: [], nextStep: "" };
    } else {
      const sentences = (job.data as { sentences: unknown[] }).sentences;
      raw = { results: sentences.map((_, index) => ({ index, supported: true })) };
    }
    const value = job.parse(raw);
    return value === null ? { ok: false, reason: "invalid" } : { ok: true, value };
  };
}

async function main() {
  const setPath = resolve(flag("set") ?? "scripts/knowledge/eval/email-answers.eval.json");
  const set = JSON.parse(await readFile(setPath, "utf8")) as EvalSet;
  const rows: { id: string; expect: string; status: string; reason?: string; ok: boolean; unsupported: boolean; forbidden: boolean; facts: boolean | null }[] = [];
  let current = "";
  const deps: GroundedDeps = {
    // Every passage, so this measures the writer and the checks. Retrieval has its own eval.
    search: async () => set.passages,
    runJob: dry ? fakeRunJob(set.passages, () => current) : (job) => runWriterJob(job),
    model: process.env.AI_EMAIL_MODEL?.trim() || undefined,
  };
  if (!dry && !process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is not set (.env.local). Use --dry for a run without the AI.");

  for (const item of set.cases) {
    current = `${item.subject}\n${item.text}`;
    const draft = await generateGroundedDraft(deps, { businessId: "eval", subject: item.subject, text: item.text, questions: item.questions });
    const text = draft.status === "ready" ? draft.text.replace(NEXT_STEP_CLOSING, "") : "";
    const everything = set.passages.map((passage) => passage.text).join("\n");
    const unsupported = draft.status === "ready" && !figuresBacked(text, everything);
    const forbidden = draft.status === "ready" && (item.forbidden ?? []).some((word) => text.toLowerCase().includes(word.toLowerCase()));
    const facts = item.mustContain ? draft.status === "ready" && item.mustContain.every((fact) => text.toLowerCase().includes(fact.toLowerCase())) : null;
    const ok = item.expect === "abstain" ? draft.status === "none"
      : item.expect === "answer" ? draft.status === "ready" && facts !== false
      : true;
    rows.push({ id: item.id, expect: item.expect, status: draft.status, reason: draft.status === "none" ? draft.reason : undefined, ok: ok && !unsupported && !forbidden, unsupported, forbidden, facts });
  }

  const answerable = rows.filter((row) => row.expect === "answer");
  const unanswerable = rows.filter((row) => row.expect === "abstain");
  const wrong = unanswerable.filter((row) => row.status === "ready").length;
  const summary = {
    mode: dry ? "dry (fake writer)" : "live AI",
    cases: rows.length,
    answered: `${answerable.filter((row) => row.status === "ready").length}/${answerable.length}`,
    facts: `${answerable.filter((row) => row.facts === true).length}/${answerable.filter((row) => row.facts !== null).length}`,
    wrongAnswers: `${wrong}/${unanswerable.length}`,
    unsupported: rows.filter((row) => row.unsupported).length,
    forbidden: rows.filter((row) => row.forbidden).length,
    passed: `${rows.filter((row) => row.ok).length}/${rows.length}`,
  };
  console.table(rows);
  console.table([summary]);
  const out = flag("out");
  if (out) await writeFile(resolve(out), JSON.stringify({ summary, rows }, null, 2));
  // Hard failures: a guess where there was no answer, an unbacked figure, or a forbidden promise.
  if (wrong > 0 || summary.unsupported > 0 || summary.forbidden > 0) process.exitCode = 1;
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
