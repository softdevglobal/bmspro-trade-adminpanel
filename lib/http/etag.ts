import { createHash } from "node:crypto";
import { NextResponse } from "next/server";

/**
 * Conditional replies for signed-in lists (R03 PF-04). The app keeps the last
 * reply and its ETag in memory and sends `If-None-Match`; when nothing changed
 * the server answers 304 with no body, so the list isn't sent again.
 *
 * Use only after the request's auth has passed: a 304 is still a reply about
 * this user's data. Replies stay `private, no-store`, so browsers and shared
 * caches keep nothing; only the app's in-memory copy is revalidated.
 */

// Proxies that compress a reply may add the encoding to the tag (Caddy turns
// "abc" into "abc-gzip"); compare without it.
const ENCODING_SUFFIX = /-(?:gzip|br|zstd|deflate)$/;

function normaliseTag(tag: string): string {
  let value = tag.trim();
  if (value.startsWith("W/")) value = value.slice(2);
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    value = value.slice(1, -1);
  }
  return value.replace(ENCODING_SUFFIX, "");
}

/** A weak ETag for a JSON value: the first 27 characters of its SHA-256. */
export function jsonEtag(value: unknown): string {
  const hash = createHash("sha256")
    .update(JSON.stringify(value) ?? "")
    .digest("base64url")
    .slice(0, 27);
  return `W/"${hash}"`;
}

/** True when the request's `If-None-Match` names this ETag. */
export function matchesIfNoneMatch(request: Request, etag: string): boolean {
  const header = request.headers.get("if-none-match");
  if (!header) return false;
  const wanted = normaliseTag(etag);
  return header
    .split(",")
    .some((tag) => tag.trim() !== "" && normaliseTag(tag) === wanted);
}

/**
 * JSON for a signed-in list, with an ETag and a 304 when the caller already
 * has it. `generatedAt` changes on every reply, so it is left out of the tag.
 */
export function privateJson(
  request: Request,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): NextResponse {
  const { generatedAt: _generatedAt, ...stable } = body;
  void _generatedAt;
  const etag = jsonEtag(stable);
  const replyHeaders: Record<string, string> = {
    "Cache-Control": "private, no-store",
    Vary: "Authorization",
    ...headers,
    ETag: etag,
  };
  if (matchesIfNoneMatch(request, etag)) {
    return new NextResponse(null, { status: 304, headers: replyHeaders });
  }
  return NextResponse.json(body, { headers: replyHeaders });
}
