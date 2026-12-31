import assert from "node:assert/strict";
import test from "node:test";
import { classifyContactRows, parseContactRow } from "../lib/customer/contact-import";

test("phone-only Australian contact is accepted without an email", () => {
  const parsed = parseContactRow({ "Source ID": "i2g-42", Customer: "Ada Smith", Mobile: "0412 345 678" }, 2);
  assert.equal(parsed.outcome, "new");
  assert.equal(parsed.email, "");
  assert.equal(parsed.mobile, "412345678");
});

test("invalid and incomplete contacts go to review", () => {
  assert.equal(parseContactRow({ Customer: "Ada Smith", Mobile: "0412 345 678" }, 2).outcome, "review");
  assert.equal(parseContactRow({ "Source ID": "2", Customer: "Ada Smith", Mobile: "123" }, 2).outcome, "review");
  assert.equal(parseContactRow({ "Source ID": "3", Customer: "Ada Smith" }, 2).outcome, "review");
});

test("an exact legacy email match is reconciled without merging another source ID", async () => {
  const rows = [
    { "Source ID": "1", Customer: "Ada Smith", Email: "ada@example.com", Mobile: "0412 345 678" },
    { "Source ID": "2", Customer: "Ben Brown", Mobile: "0400 000 001" },
  ];
  const decisions = await classifyContactRows("tenant-a", rows, 0, [
    { uid: "legacy-a", fullName: "Ada Smith", email: "ada@example.com", phone: "0412345678" },
  ]);
  assert.equal(decisions[0].outcome, "existing");
  assert.equal(decisions[1].outcome, "new");
  assert.notEqual(decisions[1].id, "legacy-a");
});

test("a phone already used by a different customer goes to review", async () => {
  const decisions = await classifyContactRows("tenant-a", [
    { "Source ID": "2", Customer: "Ben Brown", Mobile: "0412 345 678" },
  ], 0, [
    { uid: "legacy-a", fullName: "Ada Smith", email: "ada@example.com", phone: "0412345678" },
  ]);
  assert.equal(decisions[0].outcome, "review");
  assert.match(decisions[0].reason, /matches an existing customer/);
});

test("shared phones within one file are both marked for review", async () => {
  const decisions = await classifyContactRows("tenant-a", [
    { "Source ID": "1", Customer: "Ada Smith", Mobile: "0412 345 678" },
    { "Source ID": "2", Customer: "Ben Brown", Mobile: "0412345678" },
  ], 0, []);
  assert.deepEqual(decisions.map((item) => item.outcome), ["review", "review"]);
});
