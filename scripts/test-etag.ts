import assert from "node:assert/strict";
import test from "node:test";

import { jsonEtag, matchesIfNoneMatch, privateJson } from "../lib/http/etag";

const url = "https://trade.example/api/invoices?limit=100";
const body = { ok: true, invoices: [{ id: "a", finalPriceAud: 10 }], nextCursor: null };

function request(ifNoneMatch?: string) {
  return new Request(url, {
    headers: ifNoneMatch ? { "If-None-Match": ifNoneMatch } : {},
  });
}

test("the first reply has the list, an ETag and no-store caching", async () => {
  const reply = privateJson(request(), body, { "Server-Timing": "data;dur=1" });
  assert.equal(reply.status, 200);
  assert.deepEqual(await reply.json(), body);
  assert.equal(reply.headers.get("ETag"), jsonEtag(body));
  assert.equal(reply.headers.get("Cache-Control"), "private, no-store");
  assert.equal(reply.headers.get("Vary"), "Authorization");
  assert.equal(reply.headers.get("Server-Timing"), "data;dur=1");
});

test("the same list again is a 304 with no body", async () => {
  const etag = jsonEtag(body);
  for (const header of [
    etag,
    etag.slice(2), // without W/
    `${etag.slice(0, -1)}-gzip"`, // as Caddy rewrites it after compressing
    `W/"other", ${etag}`,
  ]) {
    const reply = privateJson(request(header), body);
    assert.equal(reply.status, 304, header);
    assert.equal(await reply.text(), "");
    assert.equal(reply.headers.get("ETag"), etag);
    assert.equal(reply.headers.get("Cache-Control"), "private, no-store");
  }
});

test("a changed list is sent in full", async () => {
  const old = jsonEtag(body);
  const changed = { ...body, invoices: [{ id: "a", finalPriceAud: 11 }] };
  const reply = privateJson(request(old), changed);
  assert.equal(reply.status, 200);
  assert.notEqual(reply.headers.get("ETag"), old);
  assert.deepEqual(await reply.json(), changed);
});

test("generatedAt doesn't change the ETag", () => {
  const first = privateJson(request(), { ...body, generatedAt: "2026-12-29T00:00:00Z" });
  const second = privateJson(request(first.headers.get("ETag")!), {
    ...body,
    generatedAt: "2026-12-29T00:05:00Z",
  });
  assert.equal(second.status, 304);
});

test("empty and junk If-None-Match never match", () => {
  const etag = jsonEtag(body);
  assert.equal(matchesIfNoneMatch(request(""), etag), false);
  assert.equal(matchesIfNoneMatch(request(" , "), etag), false);
  assert.equal(matchesIfNoneMatch(request('W/"nope"'), etag), false);
  assert.equal(matchesIfNoneMatch(request("*"), etag), false);
});
