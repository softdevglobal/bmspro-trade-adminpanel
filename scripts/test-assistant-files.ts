/** Files given to the assistant. Run: npm run test:assistant-files */
import assert from "node:assert/strict";
import test from "node:test";
import { parseFileChat, requestFileChat } from "../lib/assistant-files/chat";
import { fileReadConfig, parseReading, requestFileReading, FileReadError } from "../lib/assistant-files/read";
import { ASSISTANT_MAX_ROWS, reviewCustomers, reviewItems, type CustomerRow, type ItemRow } from "../lib/assistant-files/shared";

const person = (over: Partial<CustomerRow>): CustomerRow => ({
  fullName: "Sam Lee", email: "", phone: "", mobile: "", company: "", notes: "", street: "", suburb: "", state: "", postcode: "", ...over,
});
const item = (over: Partial<ItemRow>): ItemRow => ({ name: "Tap", code: "", description: "", priceAud: 10, ...over });

test("+61 and 04 are the same number, against saved customers and within the file", () => {
  const rows = reviewCustomers(
    [person({ mobile: "+61 400 000 001" }), person({ fullName: "Ann", phone: "0400 000 002" }), person({ fullName: "Ann B", mobile: "+61400000002" })],
    [{ fullName: "Saved Sam", email: "", phone: "0400000001" }],
  );
  assert.match(rows[0]!.problem!, /Saved Sam/);
  assert.equal(rows[1]!.problem, null);
  assert.match(rows[2]!.problem!, /in this file/);
});

test("a missing price is never treated as zero, and existing items are flagged", () => {
  const rows = reviewItems([item({ priceAud: null }), item({ name: "  basin ", priceAud: 5 })], [{ name: "Basin", priceAud: 90 }]);
  assert.match(rows[0]!.problem!, /No price/);
  assert.equal(rows[1]!.existingPriceAud, 90);
});

test("the model's answer is cleaned and capped", () => {
  const reading = parseReading({ items: [...Array(120)].map((_, i) => ({ name: `n${i}`, priceAud: -1 })), customers: [null, {}] });
  assert.equal(reading.items.length, ASSISTANT_MAX_ROWS);
  assert.equal(reading.items[0]!.priceAud, null);
  assert.equal(reading.customers.length, 0);
  assert.equal(reading.more, true);
});

test("a cut-off or failed AI answer is an error, not a partial list", async () => {
  const config = fileReadConfig({ OPENAI_API_KEY: "fake" })!;
  const reply = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
  const content = { kind: "text" as const, text: "x" };
  await assert.rejects(requestFileReading(config, content, reply({ choices: [{ finish_reason: "length", message: { content: "{}" } }] })), FileReadError);
  await assert.rejects(requestFileReading(config, content, reply({}, 500)), FileReadError);
  assert.equal(fileReadConfig({}), null);
  assert.equal(fileReadConfig({ OPENAI_API_KEY: "k", AI_FILE_UPLOAD_ENABLED: "false" }), null);
});

test("file chat only names known steps, and the file is sent as data", async () => {
  assert.deepEqual(parseFileChat({ reply: " hi ", action: "delete_all", target: 5, purpose: "tech_support" }),
    { reply: "hi", action: "none", target: "", purpose: null });
  let sent: { messages: { role: string; content: unknown }[] } | undefined;
  const fake = (async (_url: unknown, init: { body: string }) => {
    sent = JSON.parse(init.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reply: "ok", action: "none", target: "", purpose: "" }) } }] }));
  }) as typeof fetch;
  await requestFileChat(fileReadConfig({ OPENAI_API_KEY: "k" })!, {
    fileName: "a.csv", content: { kind: "text", text: "x" }, message: "what is this", history: [{ role: "sophie", text: "earlier" }],
  }, fake);
  assert.deepEqual(sent!.messages.map((m) => m.role), ["system", "user", "assistant", "user"]);
});
