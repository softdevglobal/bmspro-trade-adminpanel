import assert from "node:assert/strict";
import test from "node:test";

import type { WriterJob, WriterResult } from "../lib/ai/agent/writer";
import { quotedSite } from "../lib/ai/email/actions/reply";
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
