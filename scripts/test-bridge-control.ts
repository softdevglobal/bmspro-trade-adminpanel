import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { bridgeControlHeaders } from "../lib/ai/bridge-control";

test("bridge control wire contract binds tenant, operation and exact content without exposing the signing key", () => {
  const secret = "offline-bridge-control-secret-1234567890";
  const url = new URL("https://bridge.example/sophie-callback/status?id=fixture&did=0359111403&businessId=tenant-a");
  const body = JSON.stringify({ businessId: "tenant-a", number: "0412345678" });
  const headers = bridgeControlHeaders(secret,"tenant-a",url,"POST",body);
  const [encoded,mac] = headers["X-BMSPro-Control"].split(".");
  const claim = JSON.parse(Buffer.from(encoded,"base64url").toString());
  assert.equal(claim.v,1);
  assert.equal(claim.aud,"bmspro-bridge-control");
  assert.equal(claim.businessId,"tenant-a");
  assert.equal(claim.path,url.pathname+url.search);
  assert.equal(claim.method,"POST");
  assert.equal(claim.exp-claim.iat,30);
  assert.equal(claim.bodyHash,createHash("sha256").update(body).digest("hex"));
  assert.match(claim.nonce,/^[a-f0-9]{32}$/);
  assert.equal(mac,createHmac("sha256",secret).update(encoded).digest("hex"));
  assert.equal(headers["X-BMSPro-Trade-Business"],"tenant-a");
  assert.notEqual(bridgeControlHeaders(secret,"tenant-a",url)["X-BMSPro-Control"],headers["X-BMSPro-Control"]);
  assert.equal(encoded.includes(secret),false);
});
