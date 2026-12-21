import assert from "node:assert/strict";
import test from "node:test";

import type { WriterJob, WriterResult } from "../lib/ai/agent/writer";
import { quotedSite } from "../lib/ai/email/actions/reply";
import { parseClassifierAnswer } from "../lib/ai/email/classify";
import { composeKey, composeReply, keepsApprovedFigures, type ComposeDeps, type ComposeInput } from "../lib/ai/email/compose";
import type { GroundedPassage } from "../lib/ai/email/grounded-draft";
import { DEFAULT_STYLE } from "../lib/ai/email/style";
import { composable, renderReply, type ReplyFacts } from "../lib/ai/email/templates";

// compose.ts: the AI writes every reply from the template's approved message, this business's knowledge and the
// conversation; the code keeps the facts, and anything doubtful falls back to the template's own words.

type Sentence = { text: string; source: string };

function fakes(options: { write?: Sentence[] | "fail"; supported?: boolean[]; covers?: boolean; passages?: GroundedPassage[] } = {}) {
  const calls = { jobs: [] as string[], data: {} as Record<string, unknown>, searched: [] as string[] };
  const deps: ComposeDeps = {
    async search(businessId) {
      calls.searched.push(businessId);
      return options.passages ?? [];
    },
    async runJob<T>(job: WriterJob<T>): Promise<WriterResult<T>> {
      calls.jobs.push(job.name);
      calls.data[job.name] = job.data;
      if (job.name === "email_compose_reply") {
        if (options.write === "fail") return { ok: false, reason: "unreachable" };
        const parsed = job.parse({ sentences: options.write ?? [] });
        return parsed === null ? { ok: false, reason: "invalid" } : { ok: true, value: parsed };
      }
      const count = (job.data as { sentences: unknown[] }).sentences.length;
      const supported = options.supported ?? Array(count).fill(true);
      const parsed = job.parse({ coversApproved: options.covers ?? true, results: supported.map((value, index) => ({ index, supported: value })) });
      return parsed === null ? { ok: false, reason: "invalid" } : { ok: true, value: parsed };
    },
  };
  return { deps, calls };
}

// Runbook SE-001: Alex asked for a quote only, with an office address in the footer.
const ALEX = "Hi, I'm following up on my call. Could you please send me a quote for installing 26 downlights? I'm after a quote only at this stage. Thanks, Alex Alex | Example Business | 10 Sample Street, Lynbrook (office)";
const SE001: ComposeInput = {
  businessId: "business-a",
  businessName: "Safe Spark Electrical",
  intent: "Quote request: ask for the work address",
  approved: "Thanks for getting in touch about a quote for installing 26 downlights. Could you confirm the installation address so we can prepare your quote?",
  subject: "Quote for 26 downlights",
  conversation: [{ from: "customer", text: ALEX }],
};

test("SE-001: the AI's reply fits the customer, conveys the approved message, and is used inside the house format", async () => {
  const { deps, calls } = fakes({
    write: [
      { text: "Thanks for following up about the quote for installing 26 downlights.", source: "approved" },
      { text: "Could you confirm the installation address so we can prepare the quote?", source: "approved" },
    ],
  });
  const result = await composeReply(deps, SE001);
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(calls.searched, ["business-a"], "this business's knowledge only");
  assert.deepEqual(calls.jobs, ["email_compose_reply", "email_compose_check"]);

  const facts: ReplyFacts = { businessName: "Safe Spark Electrical", businessPhone: null, ownerFirstName: null, firstName: "Alex", serviceName: "installing 26 downlights", suburb: null, originalSubject: "Quote for 26 downlights", firstInThread: true };
  const reply = renderReply("quote_request_received", facts, DEFAULT_STYLE, 0, result.ok ? result.text : null);
  assert.ok(reply.ok);
  assert.equal(reply.body, [
    "Hi Alex,",
    "",
    "Thanks for following up about the quote for installing 26 downlights. Could you confirm the installation address so we can prepare the quote?",
    "",
    "Thanks,",
    "Sophie",
    "Safe Spark Electrical",
  ].join("\n"));
  assert.ok(!/Lynbrook|visit|free at the moment|booked/.test(reply.body), "no signature address, no visit, no times");
});

test("a figure the source doesn't state means the template's own words", async () => {
  const { deps } = fakes({ write: [{ text: "A quote for 26 downlights is usually $900.", source: "approved" }] });
  assert.deepEqual(await composeReply(deps, SE001), { ok: false, reason: "unsupported" });
});

test("an unknown source, or a sentence the checker doesn't back, means the template's own words", async () => {
  const unknown = fakes({ write: [{ text: "Thanks for following up.", source: "made-up" }] });
  assert.deepEqual(await composeReply(unknown.deps, SE001), { ok: false, reason: "unsupported" });
  const doubted = fakes({ write: [{ text: "We can come out tomorrow to measure up the 26 downlights.", source: "approved" }], supported: [false] });
  assert.deepEqual(await composeReply(doubted.deps, SE001), { ok: false, reason: "unsupported" });
});

test("dropping an offered time or the approved question means the template's own words", async () => {
  const times: ComposeInput = { ...SE001, intent: "Request received", approved: "We've received your request.\n\nThese times are free at the moment: Tuesday 1 December, morning; Wednesday 2 December, morning. Nothing is booked yet." };
  const dropped = fakes({ write: [{ text: "We've received your request and Tuesday 1 December, morning is free.", source: "approved" }] });
  assert.deepEqual(await composeReply(dropped.deps, times), { ok: false, reason: "incomplete" });
  assert.equal(keepsApprovedFigures(times.approved, "Tuesday 1 December or Wednesday 2 December"), true);

  const notCovered = fakes({ write: [{ text: "Thanks for following up about the quote for installing 26 downlights.", source: "approved" }], covers: false });
  assert.deepEqual(await composeReply(notCovered.deps, SE001), { ok: false, reason: "incomplete" });
});

test("links and instructions are never sent", async () => {
  const link = fakes({ write: [{ text: "Could you confirm the installation address at www.example.com?", source: "approved" }] });
  assert.equal((await composeReply(link.deps, SE001)).ok, false);
});

test("the AI may add what this business published, and acknowledge what the customer said", async () => {
  const passages = [{ sourceId: "k-quotes", title: "Quotes", text: "Quotes are free and usually sent within 2 business days." }];
  const { deps } = fakes({
    passages,
    write: [
      { text: "Thanks for letting us know you only need a quote for the 26 downlights.", source: "customer" },
      { text: "Could you confirm the installation address so we can prepare your quote?", source: "approved" },
      { text: "Quotes are usually sent within 2 business days.", source: "k-quotes" },
    ],
  });
  const result = await composeReply(deps, SE001);
  assert.ok(result.ok);
  assert.deepEqual(result.ok && result.sources, ["k-quotes"]);
});

test("the AI failing means the template's own words", async () => {
  const { deps } = fakes({ write: "fail" });
  assert.deepEqual(await composeReply(deps, SE001), { ok: false, reason: "ai_failed" });
});

test("the safety reply, the owner's own wording and knowledge answers are never reworded", () => {
  assert.equal(composable("safety_holding"), false);
  assert.equal(composable("grounded_answer"), false);
  assert.equal(composable(`custom_${"a".repeat(40)}`), false);
  assert.equal(composable("quote_request_received"), true);
  const facts: ReplyFacts = { businessName: "Safe Spark Electrical", businessPhone: "(03) 9000 0000", ownerFirstName: null, firstName: "Jamie", serviceName: null, suburb: null, originalSubject: "Smoke", firstInThread: true, safetyBody: "Leave the room and call 112 now." };
  const safety = renderReply("safety_holding", facts, DEFAULT_STYLE, 0, "Something else entirely.");
  assert.ok(safety.ok && !safety.body.includes("Something else") && safety.body.startsWith("Leave the room and call 112 now."));
  // Without the owner's own words there is no safety reply at all: nothing is built in.
  assert.deepEqual(renderReply("safety_holding", { ...facts, safetyBody: null }, DEFAULT_STYLE), { ok: false, missing: ["safetyBody"] });
});

test("SE-001 second turn: the work site the customer wrote is acknowledged, never a signature address", () => {
  const site = (address: string, suburb = "") => quotedSite({ result: { extracted: { address, suburb } } });
  assert.equal(site("20 Sample Street", "Lynbrook"), "20 Sample Street, Lynbrook");
  assert.equal(site("10 Sample Street, Lynbrook (office)"), null, "an office address");
  assert.equal(site(""), null);
  const facts: ReplyFacts = { businessName: "Safe Spark Electrical", businessPhone: null, ownerFirstName: null, firstName: "Alex", serviceName: "installing 26 downlights", suburb: null, originalSubject: "Re: Quote", firstInThread: false, siteAddress: "20 Sample Street, Lynbrook" };
  const reply = renderReply("quote_request_received", facts, DEFAULT_STYLE);
  assert.ok(reply.ok && reply.body.includes("We've noted the work is at 20 Sample Street, Lynbrook, and we'll prepare your quote for installing 26 downlights. We'll keep this to a quote for now, with no site visit."), reply.ok ? reply.body : "");
  assert.ok(reply.ok && !/\$|price|booked|Tuesday|morning/.test(reply.body), "no price, no date, no visit offered");
});

test("the same approved message in the same conversation is the same draft (preview = send)", () => {
  assert.equal(composeKey(SE001), composeKey({ ...SE001 }));
  assert.notEqual(composeKey(SE001), composeKey({ ...SE001, approved: `${SE001.approved} More.` }));
});

// ---- Answering every question (docs/sophie-email-improvements/07) -----------------------------------------------

const SOLAR_QUESTIONS = ["How much is an inspection?", "Can you give me an estimate from photos?", "Can I supply my own light fittings?"];
const SOLAR: ComposeInput = {
  businessId: "business-a",
  businessName: "Safe Spark Electrical",
  intent: "Thanks, tell us a bit more",
  approved: "Thanks for getting in touch. Could you tell us a little more about what you need, and the suburb?",
  subject: "Solar panels",
  conversation: [{ from: "customer", text: "OK. A few questions: how much is an inspection? Can you give me an estimate from photos? And can I supply my own light fittings?" }],
  questions: SOLAR_QUESTIONS,
  followUp: true,
};
type Answered = { text: string; source: string; answers?: number[] };
const flagAll: Answered[] = [
  { text: "Thanks for getting in touch.", source: "approved" },
  { text: "I'll need to check what an inspection would cost.", source: "check", answers: [0] },
  { text: "I'll also need to check whether we can estimate from photos.", source: "check", answers: [1] },
  { text: "And I'll need to check whether your own fittings are suitable.", source: "check", answers: [2] },
  { text: "Could you tell us a little more about what you need, and the suburb?", source: "approved" },
];

test("every question is answered or said to need checking, in one reply, with nothing invented", async () => {
  const { deps } = fakes({ write: flagAll as never });
  const result = await composeReply(deps, SOLAR);
  assert.ok(result.ok, JSON.stringify(result));
  assert.ok(result.ok && result.text.includes("what an inspection would cost") && result.text.includes("estimate from photos") && result.text.includes("own fittings"));
  assert.ok(result.ok && !/\$|\d/.test(result.text), "no price and no number was made up");
  assert.deepEqual(result.ok && result.sources, [], "a 'needs checking' sentence cites no passage");
});

test("a question left unanswered, or only repeated back, means the template's own words", async () => {
  const skipped = fakes({ write: flagAll.filter((sentence) => !sentence.answers?.includes(1)) as never });
  assert.deepEqual(await composeReply(skipped.deps, SOLAR), { ok: false, reason: "incomplete" });
  const echoed = fakes({ write: [...flagAll.slice(0, 3), { text: "You'd like to supply your own light fittings.", source: "customer", answers: [2] }, flagAll[4]] as never });
  assert.deepEqual(await composeReply(echoed.deps, SOLAR), { ok: false, reason: "incomplete" }, "repeating the customer's words answers nothing");
});

test("a published answer is used and cited; the question with no published answer is flagged", async () => {
  const passages = [{ sourceId: "k-fees", title: "Inspection fees", text: "Site inspections cost $99, taken off the job price if you go ahead." }];
  const { deps } = fakes({
    passages,
    write: [
      { text: "Site inspections cost $99, taken off the job price if you go ahead.", source: "k-fees", answers: [0] },
      { text: "I'll need to check whether we can estimate from photos.", source: "check", answers: [1] },
      { text: "I'll also need to check whether your own fittings are suitable.", source: "check", answers: [2] },
      { text: "Could you tell us a little more about what you need, and the suburb?", source: "approved" },
    ] as never,
  });
  const result = await composeReply(deps, SOLAR);
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.ok && result.sources, ["k-fees"]);
});

test("a 'needs checking' sentence may not carry a figure or claim an answer", async () => {
  const figure = fakes({ write: [{ text: "I'll need to check, but it's usually about $150.", source: "check", answers: [0, 1, 2] }, flagAll[4]] as never });
  assert.deepEqual(await composeReply(figure.deps, SOLAR), { ok: false, reason: "unsupported" });
  const claim = fakes({ write: [{ text: "Yes, you can supply your own fittings.", source: "check", answers: [0, 1, 2] }, flagAll[4]] as never });
  assert.deepEqual(await composeReply(claim.deps, SOLAR), { ok: false, reason: "unsupported" }, "'check' is only for saying it needs checking");
});

test("no follow-up is promised unless the workflow really assigns one", async () => {
  const unassigned = fakes({ write: flagAll as never });
  assert.deepEqual(await composeReply(unassigned.deps, { ...SOLAR, followUp: false }), { ok: false, reason: "unsupported" }, "\"I'll need to check\" promises a person will");
  const careful: Answered[] = [
    { text: "I can't confirm what an inspection would cost from the information available.", source: "check", answers: [0] },
    { text: "I can't confirm whether we can estimate from photos.", source: "check", answers: [1] },
    { text: "I can't confirm whether your own fittings are suitable.", source: "check", answers: [2] },
    flagAll[4],
  ];
  const ok = fakes({ write: careful as never });
  const result = await composeReply(ok.deps, { ...SOLAR, followUp: false });
  assert.ok(result.ok, JSON.stringify(result));
  assert.ok(result.ok && !/\b(we'll|i'll|someone will|get back to you)\b/i.test(result.text));
  // The offer to check is a promise too (the handoff's solar wording is only for a business that assigns the follow-up).
  const offer = fakes({ write: [{ text: "I can't confirm whether we install solar panels. I can check with our electrical team if you'd like.", source: "check", answers: [0, 1, 2] }, flagAll[4]] as never });
  assert.equal((await composeReply(offer.deps, { ...SOLAR, followUp: false })).ok, false);
  assert.equal((await composeReply(offer.deps, { ...SOLAR, followUp: true })).ok, true);
});

test("each question gets its own search of this business's knowledge, and the draft key depends on the questions", async () => {
  const searched: string[] = [];
  const { deps } = fakes({ write: flagAll as never });
  const original = deps.search;
  deps.search = async (businessId, question) => { searched.push(question); return original(businessId, question); };
  await composeReply(deps, SOLAR);
  assert.deepEqual(searched, SOLAR_QUESTIONS);
  assert.notEqual(composeKey(SOLAR), composeKey({ ...SOLAR, questions: SOLAR_QUESTIONS.slice(0, 2) }));
  assert.notEqual(composeKey(SOLAR), composeKey({ ...SOLAR, followUp: false }));
});

test("the classifier's questions are kept short, free of personal data and capped", () => {
  const answer = {
    kind: "customer_enquiry", confidence: 0.9, summary: "Asks about solar.", urgency: "routine", customerIntent: null, complaintType: null,
    friendlyType: null, jobRef: null, extracted: { customerName: "", phone: "", address: "", suburb: "", service: "", preferredTimes: [], supplierName: "", billAmount: "", billDueDate: "", billReference: "", importantDate: "" },
    flags: [], questions: ["Do you install solar panels?", "ok", "Can you call me on 0412 345 678?", ...Array.from({ length: 8 }, (_, index) => `Question number ${index} here?`)],
  };
  const parsed = parseClassifierAnswer(answer, new Set(["customer_enquiry"]));
  assert.equal(parsed?.questions?.length, 6);
  assert.equal(parsed?.questions?.[0], "Do you install solar panels?");
  assert.ok(!parsed?.questions?.includes("ok"));
  assert.ok(!parsed?.questions?.some((question) => question.includes("0412 345 678")), "no phone number is kept");
  assert.deepEqual(parseClassifierAnswer({ ...answer, questions: undefined }, new Set(["customer_enquiry"]))?.questions, [], "an older answer without questions still parses");
});

test("a quote reply never brings up a site visit the customer didn't ask for", async () => {
  const quote = { ...SE001, noVisit: true };
  const brings = fakes({ write: [{ text: "Thanks for the quote request for 26 downlights.", source: "approved" }, { text: "We can send someone out for a site visit next week.", source: "approved" }] });
  assert.deepEqual(await composeReply(brings.deps, quote), { ok: false, reason: "unsupported" });
  const fine = fakes({ write: [{ text: "Thanks for getting in touch about a quote for installing 26 downlights. Could you confirm the installation address so we can prepare your quote?", source: "approved" }] });
  assert.equal((await composeReply(fine.deps, quote)).ok, true);
  // When the customer raised a visit themselves, mentioning it is theirs to say (the second check still decides what may be promised).
  const asked = { ...quote, conversation: [{ from: "customer" as const, text: "Could someone come for a site visit first? Quote for 26 downlights." }] };
  assert.equal((await composeReply(fakes({ write: [{ text: "Thanks for asking about a site visit and a quote for 26 downlights.", source: "customer" }, { text: "Could you confirm the installation address so we can prepare your quote?", source: "approved" }] }).deps, asked)).ok, true);
});
