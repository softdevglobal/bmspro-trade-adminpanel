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
import { Agent, fetch as undiciFetch } from "undici";
import { KnowledgeError } from "../../data/knowledge-sources";
import { cleanText } from "./file-loaders";

const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;

/** True for any address a user-supplied URL must never reach. */
export function isPrivateAddress(raw: string): boolean {
  let ip = raw.toLowerCase().replace(/^\[|\]$/g, "");
  if (ip.startsWith("::ffff:")) {
    ip = ip.slice(7);
    if (!isIPv4(ip)) return true; // hex-form IPv4-mapped address: refuse rather than decode
  }
  if (isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 169 && b === 254)               // link-local + cloud metadata
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0)                 // 192.0.0.0/24 special use
      || (a === 198 && (b === 18 || b === 19))  // benchmarking
      || (a === 100 && b >= 64 && b <= 127);    // carrier-grade NAT, includes Tailscale
  }
  if (!isIPv6(ip)) return true;
  return ip === "::" || ip === "::1" || ip.startsWith("fc") || ip.startsWith("fd")
    || /^fe[89ab]/.test(ip) || ip.startsWith("ff") || ip.startsWith("64:ff9b:");
}

type ResolvedAddress = { address: string; family: number };
type WebsiteResponse = {
  status: number; ok: boolean; headers: { get(name: string): string | null };
  body: { getReader(): ReadableStreamDefaultReader<Uint8Array>; cancel(): Promise<void> } | null;
};
type ResolveHost = (host: string) => Promise<ResolvedAddress[]>;
const resolveHost: ResolveHost = async host => isIPv4(host) || isIPv6(host)
  ? [{ address: host, family: isIPv4(host) ? 4 : 6 }]
  : lookup(host, { all: true });

async function publicAddresses(url: URL, resolve: ResolveHost): Promise<ResolvedAddress[]> {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new KnowledgeError(400, "Use an http or https address.");
  if (url.username || url.password) throw new KnowledgeError(400, "Remove the user name and password from the address.");
  if (url.port && url.port !== "80" && url.port !== "443") throw new KnowledgeError(400, "That port isn't allowed.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await resolve(host).catch(() => []);
  if (!addresses.length) throw new KnowledgeError(400, "That website couldn't be found.");
  if (addresses.some(entry => isPrivateAddress(entry.address) ||
      (entry.family !== 4 && entry.family !== 6) ||
      (entry.family === 4 && !isIPv4(entry.address)) ||
      (entry.family === 6 && !isIPv6(entry.address))))
    throw new KnowledgeError(400, "That address isn't allowed.");
  return addresses;
}

/** A fresh dispatcher for one validated hop. The socket can use only the checked IP. */
async function fetchPinned(url: URL, address: ResolvedAddress): Promise<{response: WebsiteResponse; close: () => Promise<void>}> {
  const agent = new Agent({ connections: 1, pipelining: 1, connect: {
    lookup(host, _options, callback) {
      if (host.toLowerCase().replace(/\.$/, "") !== url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "")) {
        callback(new Error("Unexpected website host"), "", 0); return;
      }
      callback(null, address.address, address.family);
    },
  } });
  try {
    const response = await undiciFetch(url, { dispatcher: agent, redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: { Accept: "text/html", "User-Agent": "BMSProKnowledgeImport/1.0" } });
    return {response, close: () => agent.close()};
  } catch (error) {
    await agent.destroy();
    throw error;
  }
}

async function readCapped(response: WebsiteResponse): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_HTML_BYTES) { await reader.cancel(); throw new KnowledgeError(400, "That page is too large."); }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

function decodeEntities(text: string) {
  return text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'");
}

export async function loadWebsitePage(raw: string, deps: {
  resolve?: ResolveHost;
  fetchPage?: typeof fetchPinned;
} = {}): Promise<{ url: string; title: string; text: string }> {
  let url = new URL(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const [address] = await publicAddresses(url, deps.resolve ?? resolveHost);
    const { response, close } = await (deps.fetchPage ?? fetchPinned)(url, address);
    try {
      if (response.status >= 300 && response.status < 400) {
        const next = response.headers.get("location");
        if (!next) throw new KnowledgeError(422, "The page redirected without an address.");
        url = new URL(next, url);
        continue;
      }
      if (!response.ok) throw new KnowledgeError(422, `The page answered with error ${response.status}.`);
      if (!(response.headers.get("content-type") ?? "").includes("text/html")) throw new KnowledgeError(422, "That address isn't a web page.");

      const html = await readCapped(response);
      // Readability finds the main article; tables and lists keep their rows and lines
      // (LangChain's MozillaReadabilityTransformer returns flat text that glues them together).
      const { webPageToText } = await import("./html-text");
      const page = await webPageToText(html, url.href);
      const title = page.title || decodeEntities(/<title[^>]*>([^<]{2,200})<\/title>/i.exec(html)?.[1]?.trim() ?? "") || url.hostname;
      return { url: url.href, title: title.slice(0, 120), text: cleanText(page.text) };
    } finally {
      await response.body?.cancel().catch(() => {});
      await close();
    }
  }
  throw new KnowledgeError(422, "Too many redirects.");
}
