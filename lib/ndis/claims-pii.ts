import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** Participant identifiers use a dedicated key so they never share email credentials. */
function key(): Buffer {
  const encoded = process.env.NDIS_CLAIMS_PII_KEY?.trim();
  const bytes = encoded ? Buffer.from(encoded, "base64") : Buffer.alloc(0);
  if (bytes.length !== 32) throw new Error("NDIS_CLAIMS_PII_KEY must be a 32-byte base64 key.");
  return bytes;
}

export function ndisClaimsPiiKeyReady(): boolean {
  try { key(); return true; } catch { return false; }
}

export function encryptNdisIdentifier(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

export function decryptNdisIdentifier(envelope: string): string {
  const [version, iv, tag, ciphertext] = envelope.split(".");
  if (version !== "v1" || !iv || !tag || !ciphertext) throw new Error("Unsupported participant identifier envelope.");
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
}
