/**
 * Imports one public web page as plain text.
 *
 * We fetch the page ourselves (LangChain's web loaders have no SSRF checks), refusing
 * private, local and cloud-internal addresses on every redirect hop. Mozilla
 * Readability (html-text.ts) then keeps the main text, with its lists and table rows,
 * and drops menus and footers.
 */
import "server-only";
import { lookup } from "node:dns/promises";
import { isIPv4, isIPv6 } from "node:net";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import type { Readable } from "node:stream";
import type { LookupAddress } from "node:dns";
import { KnowledgeError } from "../../data/knowledge-sources";
import { cleanText } from "./file-loaders";

const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const NON_PUBLIC_IPV4_RANGES: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 16], ["192.88.99.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
];

/** True for any address a user-supplied URL must never reach. */
export function isPrivateAddress(raw: string): boolean {
  let ip = raw.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIPv4(ip)) return NON_PUBLIC_IPV4_RANGES.some(([base, prefix]) => ipv4InCidr(ip, base, prefix));
  if (!isIPv6(ip)) return true;
  // Only global-unicast IPv6 is eligible. This excludes unspecified, loopback,
  // link-local, ULA, multicast, mapped and NAT64 addresses before special ranges.
  const firstWord = Number.parseInt(ip.split(":")[0] || "0", 16);
  if (firstWord < 0x2000 || firstWord > 0x3fff || firstWord === 0x2002 || firstWord === 0x3fff) return true;
  const words = ip.split(":");
  const secondWord = Number.parseInt(words[1] || "0", 16);
  return firstWord === 0x2001 && (secondWord < 0x0200 || secondWord === 0x0db8);
}

function ipv4Value(ip: string) {
  return ip.split(".").reduce((value, part) => (value << 8) | Number(part), 0) >>> 0;
}

function ipv4InCidr(ip: string, base: string, prefix: number) {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ipv4Value(ip) & mask) === (ipv4Value(base) & mask);
}

async function assertPublicUrl(url: URL): Promise<LookupAddress> {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new KnowledgeError(400, "Use an http or https address.");
  if (url.username || url.password) throw new KnowledgeError(400, "Remove the user name and password from the address.");
  if (url.port && !((url.protocol === "http:" && url.port === "80") || (url.protocol === "https:" && url.port === "443"))) {
    throw new KnowledgeError(400, "That port isn't allowed.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIPv4(host) || isIPv6(host)
    ? [{ address: host, family: isIPv4(host) ? 4 : 6 }]
    : await lookup(host, { all: true, verbatim: true }).catch(() => []);
  if (!addresses.length) throw new KnowledgeError(400, "That website couldn't be found.");
  if (addresses.some(entry => isPrivateAddress(entry.address))) {
    throw new KnowledgeError(400, "That address isn't allowed.");
  }
  // Validate every returned A/AAAA record, then pin this request to one already
  // checked address. This prevents a second DNS lookup from rebinding to an
  // internal address between validation and connection.
  return addresses.find(entry => entry.family === 4) ?? addresses[0];
}

function requestPinnedPage(url: URL, pinned: LookupAddress): Promise<IncomingMessage> {
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  const expectedHost = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: "GET",
      agent: false,
      headers: { Accept: "text/html", "Accept-Encoding": "gzip, deflate, br", "User-Agent": "BMSProKnowledgeImport/1.0" },
      signal: AbortSignal.timeout(10_000),
      lookup(hostname, options, callback) {
        const requestedHost = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
        if (requestedHost !== expectedHost) {
          const error = Object.assign(new Error("Pinned URL host changed."), { code: "EHOSTUNREACH" });
          callback(error, "", pinned.family);
          return;
        }
        if (options.all) callback(null, [pinned]);
        else callback(null, pinned.address, pinned.family);
      },
    }, resolve);
    req.once("error", reject);
    req.end();
  });
}

async function readCapped(response: IncomingMessage): Promise<string> {
  const encoding = String(response.headers["content-encoding"] ?? "").trim().toLowerCase();
  let stream: Readable = response;
  if (encoding === "gzip") stream = response.pipe(createGunzip());
  else if (encoding === "deflate") stream = response.pipe(createInflate());
  else if (encoding === "br") stream = response.pipe(createBrotliDecompress());
  else if (encoding && encoding !== "identity") {
    response.destroy();
    throw new KnowledgeError(422, "That page uses an unsupported content encoding.");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const value of stream) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      size += chunk.length;
      if (size > MAX_HTML_BYTES) {
        stream.destroy();
        response.destroy();
        throw new KnowledgeError(400, "That page is too large.");
      }
      chunks.push(chunk);
    }
  } catch (error) {
    response.destroy();
    throw error;
  }
  return Buffer.concat(chunks).toString("utf8");
}

function decodeEntities(text: string) {
  return text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'");
}

export async function loadWebsitePage(raw: string): Promise<{ url: string; title: string; text: string }> {
  let url = new URL(raw);
  url.hash = "";
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const pinned = await assertPublicUrl(url);
    const response = await requestPinnedPage(url, pinned);
    const status = response.statusCode ?? 0;
    if (status >= 300 && status < 400) {
      const next = response.headers.location;
      response.destroy();
      if (!next) throw new KnowledgeError(422, "The page redirected without an address.");
      url = new URL(Array.isArray(next) ? next[0] : next, url);
      url.hash = "";
      continue;
    }
    if (status < 200 || status >= 300) {
      response.destroy();
      throw new KnowledgeError(422, `The page answered with error ${status}.`);
    }
    const contentType = response.headers["content-type"];
    if (!(Array.isArray(contentType) ? contentType.join(";") : contentType ?? "").toLowerCase().includes("text/html")) {
      response.destroy();
      throw new KnowledgeError(422, "That address isn't a web page.");
    }

    const html = await readCapped(response);
    // Readability finds the main article; tables and lists keep their rows and lines
    // (LangChain's MozillaReadabilityTransformer returns flat text that glues them together).
    const { webPageToText } = await import("./html-text");
    const page = await webPageToText(html, url.href);
    const title = page.title || decodeEntities(/<title[^>]*>([^<]{2,200})<\/title>/i.exec(html)?.[1]?.trim() ?? "") || url.hostname;
    return { url: url.href, title: title.slice(0, 120), text: cleanText(page.text) };
  }
  throw new KnowledgeError(422, "Too many redirects.");
}
