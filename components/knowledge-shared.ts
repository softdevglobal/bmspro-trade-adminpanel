/** Used by both the AI knowledge page and the Tech support page. */
import { auth } from "@/lib/firebase/client";
import type { KnowledgeSource, KnowledgeStatus } from "@/lib/ai/data/knowledge-sources";

export const INPUT_CLASS =
  "w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2.5 font-body text-[14px] text-on-surface placeholder:text-outline focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary";
export const CARD_CLASS = "rounded-2xl border border-outline-variant bg-surface p-5 shadow-sm sm:p-6";
export const PRIMARY_BUTTON =
  "inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 font-body text-[13px] font-semibold text-on-primary transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50";
export const SECONDARY_BUTTON =
  "inline-flex items-center gap-1 rounded-lg border border-outline-variant px-3 py-1.5 font-body text-[12px] font-semibold text-on-surface-variant transition-colors hover:bg-surface-container-low disabled:cursor-not-allowed disabled:opacity-50";

// Mirrors lib/ai/data/knowledge-sources.ts and lib/ai/rag/loaders/file-loaders.ts (kept local so the client bundle stays small).
export const OWNER_BODY_MAX = 20_000;
export const IMPORTED_BODY_MAX = 300_000;
export const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
export const IMPORT_ACCEPT = ".pdf,.pptx,.docx,.xlsx,.csv,.txt,.md";

export const STATUS_STYLE: Record<KnowledgeStatus, { label: string; className: string }> = {
  published: { label: "Published", className: "bg-primary/10 text-primary" },
  draft: { label: "Draft", className: "bg-surface-container-high text-on-surface-variant" },
  needs_review: { label: "Needs review", className: "bg-error-container/60 text-error" },
  archived: { label: "Deleted", className: "bg-surface-container-high text-on-surface-variant" },
};
export const FLAG_LABEL: Record<string, string> = {
  personal_data: "contains a phone number, email or long number",
  instruction_like: "contains text that looks like instructions to the AI",
};

export type ApiResult = { ok?: boolean; error?: string } & Record<string, unknown>;
/** The list sends a preview of `body`; `bodyLength` is the full length. */
export type ListedSource = KnowledgeSource & { bodyLength?: number };

export async function authFetch(path: string, options: RequestInit = {}): Promise<ApiResult> {
  const user = auth.currentUser;
  if (!user) throw new Error("Please sign in again.");
  const token = await user.getIdToken();
  const response = await fetch(path, {
    ...options,
    cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(options.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({})) as ApiResult;
  if (!response.ok || body.ok === false) throw new Error(body.error || "Request failed.");
  return body;
}

/** File import: get a signed link, upload straight to Storage, then ask the server to read it. */
export async function uploadKnowledgeFile(file: File, title: string, purpose: string | null, note: string): Promise<ApiResult> {
  const start = await authFetch("/api/ai/knowledge/upload-url", {
    method: "POST", body: JSON.stringify({ fileName: file.name, sizeBytes: file.size }),
  });
  // No login token here: the signed link is the permission, and the headers are part of its signature.
  const put = await fetch(String(start.uploadUrl), { method: "PUT", headers: start.headers as Record<string, string>, body: file });
  if (!put.ok) throw new Error("Upload failed. Please try again.");
  return authFetch("/api/ai/knowledge/import", {
    method: "POST", body: JSON.stringify({
      uploadId: start.uploadId, ...(title ? { title } : {}),
      purpose, ...(note.trim() ? { purposeNote: note.trim() } : {}),
    }),
  });
}

export type IndexState = { label: string; pending: boolean; error: boolean; stalled: boolean };

/** Background indexing normally takes seconds; after this long it has almost certainly stopped. */
const STALL_MS = 3 * 60_000;

export function indexState(source: KnowledgeSource, now: number): IndexState {
  if (source.indexError) return { label: source.indexError, pending: false, error: true, stalled: false };
  if (source.indexedVersion < source.version) {
    const since = Math.max(source.updatedAt ?? 0, source.indexRequestedAt ?? 0);
    if (since && now - since > STALL_MS) {
      return { label: "Preparing didn\u2019t finish. Press Retry.", pending: false, error: true, stalled: true };
    }
    return { label: "Preparing for Sophie…", pending: true, error: false, stalled: false };
  }
  return { label: `Ready · ${source.chunkCount} passage${source.chunkCount === 1 ? "" : "s"}`, pending: false, error: false, stalled: false };
}
