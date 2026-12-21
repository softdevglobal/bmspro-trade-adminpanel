import "server-only";
import { createHash, createHmac, randomBytes } from "node:crypto";

/** Only server code signs bridge operations, after authorizing the owner/worker. */
export function bridgeControlHeaders(secret: string, businessId: string, url: URL, method = "GET", body = "") {
  const signingSecret = process.env.AI_BRIDGE_CONTROL_SIGNING_SECRET?.trim() || secret;
  if (signingSecret.length < 32 || /[\r\n]/.test(signingSecret) || !businessId || businessId.length > 128) {
    throw new Error("Invalid bridge control credentials.");
  }
  const iat = Math.floor(Date.now() / 1000);
  const encoded = Buffer.from(JSON.stringify({
    v: 1, aud: "bmspro-bridge-control", businessId, method, path: url.pathname + url.search,
    iat, exp: iat + 30, nonce: randomBytes(16).toString("hex"),
    bodyHash: createHash("sha256").update(body).digest("hex"),
  })).toString("base64url");
  return {
    Authorization: `Bearer ${secret}`,
    "X-BMSPro-Trade-Business": businessId,
    "X-BMSPro-Control": `${encoded}.${createHmac("sha256", signingSecret).update(encoded).digest("hex")}`,
  };
}
