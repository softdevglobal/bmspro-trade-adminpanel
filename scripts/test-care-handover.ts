import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";

import {
  CARE_HANDOVER_PATH,
  TRADE_CARE_HANDOVER_DOMAIN,
  assertCareJob,
  assertCareVisit,
  careHandoverRequest,
  parseCareHandoverBody,
} from "../lib/ndis/care-handover";
import { CareplusChannelError } from "../lib/ndis/careplus-channel";

// Both are read when a request is made, so setting them here is enough.
process.env.BMS_CAREPLUS_MASTER_SECRET = "synthetic-master-secret-for-tests-only-0123456789";
process.env.BMS_CAREPLUS_ORIGIN = "https://careplus.example";
delete process.env.BMS_CAREPLUS_SECRETS_JSON;

const actor = { uid: "worker-1", businessId: "biz-1" };
const ndisScope = {
  serviceScope: "ndis",
  groupCode: "0107",
  status: "scoped",
  scopeVersion: 1,
  setBy: { uid: "owner-1", name: "Owner", role: "owner" },
};
const job = (fields: Record<string, unknown> = {}) => ({
  businessId: "biz-1",
  assignedTo: { uid: "worker-1" },
  ndisScope,
  ...fields,
});
const status = (code: number) => (error: unknown) =>
  error instanceof CareplusChannelError && error.status === code;

test("only the assigned worker on an NDIS visit with an active CarePlus link may continue", () => {
  assert.doesNotThrow(() => assertCareVisit(actor, "job-1", job(), "active"));
  assert.throws(() => assertCareVisit(actor, "job-1", undefined, "active"), status(404));
  assert.throws(() => assertCareVisit(actor, "job-1", job({ businessId: "biz-2" }), "active"), status(404));
  assert.throws(() => assertCareVisit(actor, "../job", job(), "active"), status(404));
  assert.throws(() => assertCareVisit(actor, "job-1", job({ ndisScope: null }), "active"), status(409));
  assert.throws(
    () => assertCareVisit(actor, "job-1", job({ ndisScope: { ...ndisScope, serviceScope: "standard" } }), "active"),
    status(409),
  );
  assert.throws(() => assertCareVisit(actor, "job-1", job({ assignedTo: { uid: "someone-else" } }), "active"), status(403));
  assert.throws(() => assertCareVisit(actor, "job-1", job({ assignedTo: null }), "active"), status(403));
  assert.throws(() => assertCareVisit(actor, "job-1", job(), "revoked"), status(409));
  assert.throws(() => assertCareVisit(actor, "job-1", job(), null), status(409));
  // The page load checks the job alone, then hides the card when CarePlus isn't linked.
  assert.doesNotThrow(() => assertCareJob(actor, "job-1", job()));
  assert.throws(() => assertCareJob(actor, "job-1", job({ assignedTo: { uid: "someone-else" } })), status(403));
  assert.throws(() => assertCareJob(actor, "job-1", job({ ndisScope: null })), status(409));
});

test("only known actions are forwarded", () => {
  assert.equal(parseCareHandoverBody({ action: "accept", id: "h1" }).action, "accept");
  assert.equal(parseCareHandoverBody({ action: "progress_note", clientRef: "note-ref-0001" }).action, "progress_note");
  for (const bad of [null, [], "accept", { action: "view" }, { action: "reassign" }, { action: "resolve" }, {}])
    assert.throws(() => parseCareHandoverBody(bad), status(400));
});

test("requests are signed with the business key CarePlus derives, without redirects", async () => {
  let seen = null as { url: string; init: RequestInit } | null;
  const fakeFetch = (async (url: URL | string, init?: RequestInit) => {
    seen = { url: String(url), init: init! };
    return new Response(JSON.stringify({ view: { incoming: [] } }), { status: 200 });
  }) as typeof fetch;
  const now = 1_767_000_000_000;
  const result = await careHandoverRequest(
    { businessId: "biz-1", tradeUid: "worker-1", jobId: "job-1", request: { action: "view" } },
    fakeFetch,
    now,
  );
  assert.deepEqual(result, { view: { incoming: [] } });
  assert.ok(seen);
  const { url, init } = seen!;
  assert.equal(url, `https://careplus.example${CARE_HANDOVER_PATH}`);
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "error");
  assert.equal(init.cache, "no-store");
  const headers = init.headers as Record<string, string>;
  const raw = String(init.body);
  assert.deepEqual(JSON.parse(raw), { businessId: "biz-1", tradeUid: "worker-1", jobId: "job-1", request: { action: "view" } });
  // CarePlus: key = HMAC(master, businessId); signature = HMAC(key, `${ts}.${domain}\n${raw}`).
  const key = createHmac("sha256", process.env.BMS_CAREPLUS_MASTER_SECRET!).update("biz-1").digest("hex");
  const expected = createHmac("sha256", key).update(`${now}.${TRADE_CARE_HANDOVER_DOMAIN}\n${raw}`).digest("hex");
  assert.equal(headers["x-bms-timestamp"], String(now));
  assert.equal(headers["x-bms-signature"], expected);
});

test("CarePlus refusals keep their status; failures never expose the body", async () => {
  const reply = (status: number, body: string) =>
    (async () => new Response(body, { status })) as unknown as typeof fetch;
  const input = { businessId: "biz-1", tradeUid: "worker-1", jobId: "job-1", request: { action: "view" } };
  await assert.rejects(
    careHandoverRequest(input, reply(409, JSON.stringify({ error: "Read back every critical or urgent open action before accepting." }))),
    (error: unknown) => error instanceof CareplusChannelError && error.status === 409 && /Read back/.test(error.message),
  );
  await assert.rejects(careHandoverRequest(input, reply(500, "stack trace with details")), status(502));
  await assert.rejects(careHandoverRequest(input, reply(200, "not json")), status(502));
  await assert.rejects(careHandoverRequest(input, reply(200, JSON.stringify({ big: "x".repeat(600 * 1024) }))), status(502));
  await assert.rejects(
    careHandoverRequest(input, (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch),
    (error: unknown) => error instanceof CareplusChannelError && error.status === 502 && /supervisor/.test(error.message),
  );
  await assert.rejects(
    careHandoverRequest({ ...input, request: { action: "save_draft", content: "x".repeat(250_000) } }, reply(200, "{}")),
    status(413),
  );
});

test("no master secret means no request leaves the server", async () => {
  const saved = process.env.BMS_CAREPLUS_MASTER_SECRET;
  delete process.env.BMS_CAREPLUS_MASTER_SECRET;
  let called = false;
  try {
    await assert.rejects(
      careHandoverRequest(
        { businessId: "biz-1", tradeUid: "worker-1", jobId: "job-1", request: { action: "view" } },
        (async () => {
          called = true;
          return new Response("{}");
        }) as unknown as typeof fetch,
      ),
      status(503),
    );
    assert.equal(called, false);
  } finally {
    process.env.BMS_CAREPLUS_MASTER_SECRET = saved;
  }
});
