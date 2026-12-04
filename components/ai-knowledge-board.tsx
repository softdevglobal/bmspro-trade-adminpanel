"use client";

import { auth } from "@/lib/firebase/client";
import type { KnowledgeKind, KnowledgeOrigin, KnowledgeSource, KnowledgeStatus } from "@/lib/ai/data/knowledge-sources";
import { KNOWLEDGE_PURPOSES, PURPOSE_LABEL, PURPOSE_NOTE_MAX, describePurpose, purposeError,
  type KnowledgePurpose } from "@/lib/ai/data/knowledge-purpose";
import { useVoiceDraft } from "@/lib/ai/owner-call/voice-draft-store";
import {
  knowledgeReadBack, registerKnowledgePageVoice, VOICE_KNOWLEDGE_TEXT_MAX, type KnowledgeManageAction,
} from "@/lib/ai/owner-call/owner-knowledge";
import { matchByName } from "@/lib/ai/owner-call/owner-team";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AiSearchActivity } from "./ai-search-activity";
import { VoiceDraftCard } from "./voice-draft-card";
import { useAgentName } from "@/lib/business/use-agent-name";
import { withAgentName } from "@/lib/ai/agent-identity";

const INPUT_CLASS =
  "w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2.5 font-body text-[14px] text-on-surface placeholder:text-outline focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary";
const CARD_CLASS = "rounded-2xl border border-outline-variant bg-surface p-5 shadow-sm sm:p-6";
const PRIMARY_BUTTON =
  "inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 font-body text-[13px] font-semibold text-on-primary transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50";
const SECONDARY_BUTTON =
  "inline-flex items-center gap-1 rounded-lg border border-outline-variant px-3 py-1.5 font-body text-[12px] font-semibold text-on-surface-variant transition-colors hover:bg-surface-container-low disabled:cursor-not-allowed disabled:opacity-50";

/** Common topics callers ask about; clicking one pre-fills the title. */
const TOPIC_SUGGESTIONS: Array<{ title: string; kind: "faq" | "policy"; hint: string }> = [
  { title: "Opening hours", kind: "faq", hint: "e.g. We work Monday to Friday, 7am to 4pm. Closed weekends and public holidays." },
  { title: "Service areas", kind: "faq", hint: "e.g. We cover Lynbrook, Lyndhurst, Hampton Park and Dandenong." },
  { title: "Call-out fee", kind: "policy", hint: "e.g. We charge a $90 call-out fee within our service area." },
  { title: "Quotes", kind: "policy", hint: "e.g. Quotes are free. Bigger jobs get a site visit and a written quote." },
  { title: "Payment methods", kind: "policy", hint: "e.g. We accept card and bank transfer. Payment is due on completion." },
  { title: "Licensing and insurance", kind: "faq", hint: "e.g. All our electricians are licensed and we hold public liability insurance." },
  { title: "Warranty", kind: "policy", hint: "e.g. 12-month workmanship warranty; parts carry the manufacturer's warranty." },
  { title: "Emergency work", kind: "faq", hint: "e.g. We don't offer after-hours call-outs. In an emergency call 000." },
  { title: "Cancellations and rescheduling", kind: "policy", hint: "e.g. Please give 24 hours' notice to cancel or move a visit." },
  { title: "Types of work we do", kind: "faq", hint: "e.g. Power points, lighting, switchboards… We don't do solar." },
];

const KIND_LABEL: Record<KnowledgeKind, string> = {
  faq: "FAQ", policy: "Policy", note: "Note", document: "Document", website: "Website",
  business_facts: "Business facts", service_descriptions: "Services",
};

// Mirrors lib/ai/data/knowledge-sources.ts and lib/ai/rag/loaders/file-loaders.ts (kept local so the client bundle stays small).
const OWNER_BODY_MAX = 20_000;
const IMPORTED_BODY_MAX = 300_000;
const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
const IMPORT_ACCEPT = ".pdf,.pptx,.docx,.xlsx,.csv,.txt,.md";
const isImported = (kind: KnowledgeKind) => kind === "document" || kind === "website";

function formatBytes(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function originLabel(origin: KnowledgeOrigin | null): string | null {
  if (!origin) return null;
  if (origin.type === "url") {
    try { const url = new URL(origin.url); return `From ${url.hostname}${url.pathname === "/" ? "" : url.pathname}`; }
    catch { return `From ${origin.url}`; }
  }
  const unit = origin.type === "pdf" ? "page" : origin.type === "xlsx" ? "sheet" : origin.type === "csv" ? "row" : null;
  return `From ${origin.fileName}${unit ? `, ${origin.parts} ${unit}${origin.parts === 1 ? "" : "s"}` : ""}`;
}
const STATUS_STYLE: Record<KnowledgeStatus, { label: string; className: string }> = {
  published: { label: "Published", className: "bg-primary/10 text-primary" },
  draft: { label: "Draft", className: "bg-surface-container-high text-on-surface-variant" },
  needs_review: { label: "Needs review", className: "bg-error-container/60 text-error" },
  archived: { label: "Deleted", className: "bg-surface-container-high text-on-surface-variant" },
};
const FLAG_LABEL: Record<string, string> = {
  personal_data: "contains a phone number, email or long number",
  instruction_like: "contains text that looks like instructions to the AI",
};

type Filter = "all" | "published" | "draft" | "needs_review";
type Unanswered = { id: string; question: string; count: number };
type TestMatch = { sourceId: string; title: string; text: string; distance: number; matchedBy?: "keyword" | "meaning" | "both" };
type TestTimings = { embedMs: number; nearestMs: number; keywordMs: number; totalMs: number };
type TestResult = {
  status: "FOUND" | "NO_MATCH"; durationMs: number; matches: TestMatch[];
  timings: TestTimings | null; closestDistance: number | null; maxDistance: number | null;
};
const ms = (value: number) => `${Math.round(value)} ms`;
type Editor = {
  id: string | null; version: number; kind: "faq" | "policy" | "note" | "document" | "website"; title: string; body: string;
  /** Imported entries only. Null on entries imported before descriptions existed. */
  purpose: KnowledgePurpose | null; purposeNote: string;
};
type PurposeValue = { purpose: KnowledgePurpose | null; note: string };
const EMPTY_PURPOSE: PurposeValue = { purpose: null, note: "" };
type ImportKind = "file" | "website";
type ApiResult = { ok?: boolean; error?: string } & Record<string, unknown>;
/** The list sends a preview of `body`; `bodyLength` is the full length. */
type ListedSource = KnowledgeSource & { bodyLength?: number };
type IndexState = { label: string; pending: boolean; error: boolean; stalled: boolean };

/** Background indexing normally takes seconds; after this long it has almost certainly stopped. */
const STALL_MS = 3 * 60_000;

const EMPTY_EDITOR: Editor = { id: null, version: 0, kind: "faq", title: "", body: "", purpose: null, purposeNote: "" };

/** "What is this file?" Its description is added to the top of every passage Sophie reads from the entry. */
function PurposePicker({ id, value, onChange, disabled, label = "What is this file?" }: {
  id: string; value: PurposeValue; onChange: (value: PurposeValue) => void; disabled?: boolean; label?: string;
}) {
  const agentLabel = useAgentName();
  const noteRequired = value.purpose === "other";
  const preview = describePurpose(value.purpose, value.note);
  return (
    <fieldset disabled={disabled}>
      <legend className="mb-1 block font-body text-[13px] font-semibold text-on-surface">
        {label} <span className="font-normal text-error">*</span>
      </legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {KNOWLEDGE_PURPOSES.map(purpose => {
          const checked = value.purpose === purpose;
          return (
            <label key={purpose}
              className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 transition-colors ${checked ? "border-primary bg-primary/5" : "border-outline-variant hover:bg-surface-container-low"}`}>
              <input type="radio" name={`${id}-purpose`} value={purpose} checked={checked} className="mt-0.5 accent-primary"
                onChange={() => onChange({ ...value, purpose })} />
              <span className="min-w-0">
                <span className="block font-body text-[13px] font-semibold text-on-surface">{withAgentName(PURPOSE_LABEL[purpose].title, agentLabel)}</span>
                <span className="block font-body text-[11px] text-on-surface-variant">{withAgentName(PURPOSE_LABEL[purpose].hint, agentLabel)}</span>
              </span>
            </label>
          );
        })}
      </div>
      <label htmlFor={`${id}-note`} className="mb-1 mt-3 block font-body text-[13px] font-semibold text-on-surface">
        {noteRequired ? "Describe this file" : `Note for ${agentLabel}`}{" "}
        <span className={`font-normal ${noteRequired ? "text-error" : "text-on-surface-variant"}`}>{noteRequired ? "*" : "(optional)"}</span>
      </label>
      <input id={`${id}-note`} value={value.note} onChange={event => onChange({ ...value, note: event.target.value })} maxLength={PURPOSE_NOTE_MAX}
        placeholder={noteRequired ? "e.g. Our spare parts we keep in the van" : "e.g. Prices include GST. Stock changes daily."} className={INPUT_CLASS} />
      {preview && (
        <p className="mt-1 font-body text-[11px] text-on-surface-variant">{`${agentLabel} reads this at the top of every passage: `}<span className="italic text-on-surface">&ldquo;{preview}&rdquo;</span>
        </p>
      )}
    </fieldset>
  );
}

async function authFetch(path: string, options: RequestInit = {}): Promise<ApiResult> {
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

type BoardResult =
  | { ok: true; sources: ListedSource[]; voiceEnabled: boolean; unanswered?: Unanswered[]; at: number }
  | { ok: false; error: string };

/** `withUnanswered: false` is the light refresh used while entries are being prepared. */
async function fetchBoard(withUnanswered = true): Promise<BoardResult> {
  try {
    const [knowledge, open] = await Promise.all([
      authFetch("/api/ai/knowledge"),
      withUnanswered ? authFetch("/api/ai/unanswered").catch(() => ({ questions: [] }) as ApiResult) : Promise.resolve(null),
    ]);
    return {
      ok: true,
      sources: (knowledge.sources as ListedSource[]) ?? [],
      voiceEnabled: knowledge.voiceEnabled === true,
      unanswered: open ? (open.questions as Unanswered[]) ?? [] : undefined,
      at: Date.now(),
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not load AI knowledge." };
  }
}

function indexState(source: KnowledgeSource, now: number): IndexState {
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

export function AiKnowledgeBoard() {
  const agentLabel = useAgentName();
  const [sources, setSources] = useState<ListedSource[]>([]);
  // Time of the last list refresh. Kept in state so render stays pure.
  const [now, setNow] = useState(0);
  const [unanswered, setUnanswered] = useState<Unanswered[]>([]);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [editor, setEditor] = useState<Editor>(EMPTY_EDITOR);
  const [hint, setHint] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [importFile, setImportFile] = useState<File | null>(null);
  const [fileTitle, setFileTitle] = useState("");
  const [filePurpose, setFilePurpose] = useState<PurposeValue>(EMPTY_PURPOSE);
  const [urlPurpose, setUrlPurpose] = useState<PurposeValue>(EMPTY_PURPOSE);
  const [importUrl, setImportUrl] = useState("");
  const [urlTitle, setUrlTitle] = useState("");
  // Which import is running, if any. The two cards are separate but share this lock.
  const [importing, setImporting] = useState<ImportKind | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  /** Applies a fetch result to state. Kept separate so effects only set state in promise callbacks. */
  const apply = useCallback((result: BoardResult) => {
    if (result.ok) {
      setSources(result.sources);
      setVoiceEnabled(result.voiceEnabled);
      setNow(result.at);
      if (result.unanswered) setUnanswered(result.unanswered);
    } else {
      setNotice({ tone: "error", text: result.error });
    }
    setLoading(false);
  }, []);

  const load = useCallback(async () => { apply(await fetchBoard()); }, [apply]);

  useEffect(() => {
    let cancelled = false;
    void fetchBoard().then(result => { if (!cancelled) apply(result); });
    return () => { cancelled = true; };
  }, [apply]);

  // A note saved from Talk to Sophie (by voice or the card's button) appears in the list.
  const voiceSavedId = useVoiceDraft().savedId;
  useEffect(() => {
    if (!voiceSavedId) return;
    let cancelled = false;
    void fetchBoard().then(result => { if (!cancelled) apply(result); });
    return () => { cancelled = true; };
  }, [voiceSavedId, apply]);

  // While anything is being prepared, refresh just the list every few seconds so the
  // status updates by itself. Stuck entries stop the polling and show Retry instead.
  const anyPending = sources.some(source => indexState(source, now).pending);
  useEffect(() => {
    if (!anyPending) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void fetchBoard(false).then(result => { if (!cancelled && result.ok) apply(result); });
    }, 4000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [anyPending, apply]);

  /**
   * Runs an action; if it resolves to a string, that replaces the default success message.
   * Returns what was shown, so Sophie (voice) can say the same.
   */
  async function run(action: () => Promise<unknown>, done: string): Promise<{ ok: boolean; text: string }> {
    setBusy(true);
    setNotice(null);
    try {
      const override = await action();
      const text = typeof override === "string" ? override : done;
      setNotice({ tone: "info", text });
      await load();
      return { ok: true, text };
    } catch (error) {
      const text = error instanceof Error ? error.message : "Something went wrong.";
      setNotice({ tone: "error", text });
      return { ok: false, text };
    } finally {
      setBusy(false);
    }
  }

  const counts = useMemo(() => ({
    all: sources.length,
    published: sources.filter(source => source.status === "published").length,
    draft: sources.filter(source => source.status === "draft").length,
    needs_review: sources.filter(source => source.status === "needs_review").length,
  }), [sources]);
  const visible = filter === "all" ? sources : sources.filter(source => source.status === filter);
  const existingTitles = useMemo(() => new Set(sources.map(source => source.title.trim().toLowerCase())), [sources]);
  const editorMax = isImported(editor.kind) ? IMPORTED_BODY_MAX : OWNER_BODY_MAX;
  const editorValid = editor.title.trim().length >= 2 && editor.body.trim().length >= 10 && editor.body.trim().length <= editorMax
    // Older imported entries may have no description yet; once one is chosen it must be valid.
    && !(isImported(editor.kind) && editor.purpose !== null && purposeError(editor.purpose, editor.purposeNote));
  const fileValid = !!importFile && importFile.size <= MAX_IMPORT_BYTES && !purposeError(filePurpose.purpose, filePurpose.note);
  const urlAddressValid = /^https?:\/\/\S+\.\S+/i.test(importUrl.trim());
  const urlValid = urlAddressValid && !purposeError(urlPurpose.purpose, urlPurpose.note);

  function startNew(topic?: (typeof TOPIC_SUGGESTIONS)[number]) {
    setEditor({ ...EMPTY_EDITOR, kind: topic?.kind ?? "faq", title: topic?.title ?? "" });
    setHint(topic ? withAgentName(topic.hint, agentLabel) : null);
    editorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  /** Opens an entry in the editor. Returns the full entry it opened (null if it could not). */
  async function startEdit(listed: ListedSource): Promise<KnowledgeSource | null> {
    if (listed.generated) return null;
    let source: KnowledgeSource = listed;
    // The list only has a preview of long entries. Load the full text first,
    // otherwise saving would cut the entry down to the preview.
    if ((listed.bodyLength ?? listed.body.length) > listed.body.length) {
      setBusy(true);
      try {
        source = (await authFetch(`/api/ai/knowledge/${listed.id}`)).source as KnowledgeSource;
      } catch (error) {
        setNotice({ tone: "error", text: error instanceof Error ? error.message : "Could not open the entry." });
        return null;
      } finally {
        setBusy(false);
      }
    }
    setEditor({ id: source.id, version: source.version, kind: source.kind as Editor["kind"], title: source.title, body: source.body,
      purpose: source.purpose ?? null, purposeNote: source.purposeNote ?? "" });
    setHint(null);
    editorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    return source;
  }

  /** "Review and publish" on a saved voice draft: open it in the editor below. */
  async function openVoiceDraft(id: string) {
    try {
      await startEdit((await authFetch(`/api/ai/knowledge/${id}`)).source as KnowledgeSource);
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Could not open the draft." });
    }
  }

  const save = (publish: boolean) => run(async () => {
    const payload = {
      title: editor.title.trim(), body: editor.body.trim(),
      ...(isImported(editor.kind) && editor.purpose ? { purpose: editor.purpose, purposeNote: editor.purposeNote.trim() } : {}),
    };
    let message: string | undefined;
    if (editor.id) {
      const result = await authFetch(`/api/ai/knowledge/${editor.id}`, {
        method: "PATCH", body: JSON.stringify({ version: editor.version, ...payload }),
      });
      if (result.status === "needs_review") {
        message = "Saved, but held for review because it may contain contact details or AI instructions. Check it, then publish from the list.";
      } else if (publish && result.status !== "published") {
        await authFetch(`/api/ai/knowledge/${editor.id}`, {
          method: "PATCH", body: JSON.stringify({ version: Number(result.version), status: "published" }),
        });
      } else if (!publish && result.status === "published") {
        message = `Saved. It's still published, so ${agentLabel} will use the new wording.`;
      }
    } else {
      const created = await authFetch("/api/ai/knowledge", { method: "POST", body: JSON.stringify({ kind: editor.kind, ...payload }) });
      const flags = (created.flags as string[]) ?? [];
      if (flags.length) {
        message = `Saved, but held for review: it ${flags.map(flag => FLAG_LABEL[flag] ?? flag).join(" and ")}. Check it, then publish from the list.`;
      } else if (publish) {
        await authFetch(`/api/ai/knowledge/${String(created.id)}`, { method: "PATCH", body: JSON.stringify({ version: 1, status: "published" }) });
      }
    }
    setEditor(EMPTY_EDITOR);
    setHint(null);
    return message;
  }, publish ? `Saved and published. ${agentLabel} can use it on new calls once it shows Ready.` : `Saved as a draft. ${agentLabel} won't use it until you publish it.`);

  /** File import: get a signed link, upload straight to Storage, then ask the server to read it. */
  async function importFromFile(file: File, title: string, described: PurposeValue) {
    const start = await authFetch("/api/ai/knowledge/upload-url", {
      method: "POST", body: JSON.stringify({ fileName: file.name, sizeBytes: file.size }),
    });
    // No login token here: the signed link is the permission, and the headers are part of its signature.
    const put = await fetch(String(start.uploadUrl), { method: "PUT", headers: start.headers as Record<string, string>, body: file });
    if (!put.ok) throw new Error("Upload failed. Please try again.");
    return authFetch("/api/ai/knowledge/import", {
      method: "POST", body: JSON.stringify({
        uploadId: start.uploadId, ...(title ? { title } : {}),
        purpose: described.purpose, ...(described.note.trim() ? { purposeNote: described.note.trim() } : {}),
      }),
    });
  }

  async function runImport(kind: ImportKind) {
    if (importing || (kind === "file" ? !fileValid || !importFile : !urlValid)) return;
    setImporting(kind);
    setBusy(true);
    setNotice(null);
    try {
      const rawTitle = (kind === "file" ? fileTitle : urlTitle).trim();
      const title = rawTitle.length >= 2 ? rawTitle : "";
      const result = kind === "file" && importFile
        ? await importFromFile(importFile, title, filePurpose)
        : await authFetch("/api/ai/knowledge/import-url", {
          method: "POST", body: JSON.stringify({
            url: importUrl.trim(), ...(title ? { title } : {}),
            purpose: urlPurpose.purpose, ...(urlPurpose.note.trim() ? { purposeNote: urlPurpose.note.trim() } : {}),
          }),
        });
      const flags = (result.flags as string[]) ?? [];
      const parts = [`Imported as a draft. Read the text below, fix anything wrong, then publish. ${agentLabel} only uses published entries.`];
      if (flags.length) parts.push(`Held for review: it ${flags.map(flag => FLAG_LABEL[flag] ?? flag).join(" and ")}.`);
      if (result.truncated === true) parts.push("Only the first 300,000 characters were kept. Split the document and import the rest.");
      setNotice({ tone: "info", text: parts.join(" ") });
      if (kind === "file") {
        setImportFile(null);
        setFileTitle("");
        setFilePurpose(EMPTY_PURPOSE);
        if (fileInputRef.current) fileInputRef.current.value = "";
      } else {
        setImportUrl("");
        setUrlTitle("");
        setUrlPurpose(EMPTY_PURPOSE);
      }
      await load();
      // Open the new entry so the owner can check the extracted text straight away.
      const opened = await authFetch(`/api/ai/knowledge/${String(result.id)}`).catch(() => null);
      if (opened?.source) await startEdit(opened.source as KnowledgeSource);
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Import failed." });
    } finally {
      setImporting(null);
      setBusy(false);
    }
  }

  const setStatus = (source: KnowledgeSource, status: "draft" | "published") => {
    let acknowledgeFlags = false;
    if (status === "published" && source.flags.length) {
      acknowledgeFlags = window.confirm(
        `"${source.title}" ${source.flags.map(flag => FLAG_LABEL[flag] ?? flag).join(" and ")}.\n\nSophie may say this text to callers. Publish anyway?`,
      );
      if (!acknowledgeFlags) return;
    }
    void run(() => authFetch(`/api/ai/knowledge/${source.id}`, {
      method: "PATCH", body: JSON.stringify({ version: source.version, status, ...(acknowledgeFlags ? { acknowledgeFlags: true } : {}) }),
    }), status === "published" ? `Published. ${agentLabel} can use it on new calls.` : `Unpublished. ${agentLabel} will stop using it.`);
  };

  const retry = (source: KnowledgeSource) => run(
    () => authFetch(`/api/ai/knowledge/${source.id}/reindex`, { method: "POST" }),
    `Preparing "${source.title}" again. It shows Ready when done.`,
  );

  const remove = (source: KnowledgeSource) => {
    if (!window.confirm(`Delete "${source.title}"? ${agentLabel} will stop using it.`)) return;
    if (editor.id === source.id) setEditor(EMPTY_EDITOR);
    void run(() => authFetch(`/api/ai/knowledge/${source.id}`, { method: "DELETE" }), "Deleted.");
  };

  // ---- Sophie (voice): the editor and the entry actions, like the owner. See lib/ai/owner-call/owner-knowledge.ts ----
  /** The entry Sophie asked to publish, unpublish or delete; outlined in the list until confirmed or cancelled. */
  const [pendingManage, setPendingManage] = useState<{ source: ListedSource; action: KnowledgeManageAction } | null>(null);
  const voice = useRef({ sources, editor, pendingManage, startEdit, save, run });
  useEffect(() => {
    voice.current = { sources, editor, pendingManage, startEdit, save, run };
  });
  useEffect(() => {
    if (loading) return;
    const typed = (kind: KnowledgeKind) => kind === "faq" || kind === "policy" || kind === "note";
    const find = (entryTitle: string) => matchByName(voice.current.sources, (source) => source.title, entryTitle, "knowledge entry");
    const outline = (element: Element | null | undefined) => {
      if (!(element instanceof HTMLElement)) return;
      element.scrollIntoView({ behavior: "smooth", block: "center" });
      element.classList.add("ring-2", "ring-primary", "ring-offset-2");
      window.setTimeout(() => element.classList.remove("ring-2", "ring-primary", "ring-offset-2"), 2_000);
    };
    // The editor as it will look once React renders; picks up the owner's own typing between calls.
    let liveEditor = voice.current.editor;
    let seenEditor = liveEditor;
    const sync = () => { if (voice.current.editor !== seenEditor) liveEditor = seenEditor = voice.current.editor; };

    return registerKnowledgePageVoice({
      async openEdit(entryTitle) {
        const found = find(entryTitle);
        if (!found.ok) return found.result;
        const listed = found.item;
        if (listed.generated || !typed(listed.kind)) {
          return { status: "NOT_BY_VOICE", message: `"${listed.title}" is an imported file, a web page or built from settings. Edit it on this page by hand.` };
        }
        setFilter("all");
        setPendingManage(null);
        const source = await voice.current.startEdit(listed);
        if (!source) return { status: "FAILED", message: "Could not open that entry." };
        liveEditor = seenEditor = {
          id: source.id, version: source.version, kind: source.kind as Editor["kind"], title: source.title, body: source.body,
          purpose: source.purpose ?? null, purposeNote: source.purposeNote ?? "",
        };
        outline(editorRef.current);
        return {
          status: "OPENED",
          message: `"${source.title}" (${source.status === "needs_review" ? "needs review" : source.status}) is open in the editor. It says: ` +
            `${source.body.slice(0, 1_500)}. Ask what to change, then use knowledge_form_step.`,
        };
      },
      async form(args) {
        sync();
        if (args.action === "show") {
          outline(editorRef.current);
          return { status: "OK", message: "The editor is on screen." };
        }
        if (!liveEditor.id) return { status: "NOT_OPEN", message: "No entry is open. Use open_knowledge_entry first; new notes use prepare_knowledge_draft." };
        if (args.action === "fill") {
          const title = args.title ?? liveEditor.title;
          const body = args.text ?? liveEditor.body;
          if (title.length < 2 || title.length > 120) return { status: "INVALID", message: "Use a title of 2-120 characters." };
          if (body.length < 10 || body.length > VOICE_KNOWLEDGE_TEXT_MAX) {
            return { status: "INVALID", message: `Use text of 10-${VOICE_KNOWLEDGE_TEXT_MAX} characters. Longer text belongs on this page.` };
          }
          liveEditor = { ...liveEditor, title, body };
          setEditor(liveEditor);
          outline(editorRef.current);
          return { status: "OK", message: "Typed into the editor. When the owner is done, use review." };
        }
        if (args.action === "review") {
          return {
            status: "REVIEW",
            message: `Read back: ${knowledgeReadBack(liveEditor.title.trim(), liveEditor.body.trim())} Then ask: Should I save this? Save only after a clear yes.`,
          };
        }
        // save: same as the "Save as draft" button; a published entry stays published unless it now has warnings.
        const result = await voice.current.save(false);
        return result.ok ? { status: "SAVED", message: `${result.text} Tell the owner.` } : { status: "NOT_SAVED", message: result.text };
      },
      prepare(entryTitle, action) {
        const found = find(entryTitle);
        if (!found.ok) return found.result;
        const source = found.item;
        if (action === "publish" && source.status === "published") return { status: "ALREADY", message: `"${source.title}" is already published.` };
        if (action === "unpublish" && source.status !== "published") return { status: "ALREADY", message: `"${source.title}" is not published.` };
        if (action === "publish" && source.flags.length) {
          return { status: "NEEDS_REVIEW", message: `"${source.title}" has warnings. The owner must review and publish it on this page.` };
        }
        if (action === "delete" && source.generated) return { status: "NOT_BY_VOICE", message: "This entry is built from business settings. Change those settings instead." };
        setFilter("all");
        setPendingManage({ source, action });
        window.setTimeout(() => outline(document.querySelector(`[data-knowledge-id="${source.id}"]`)), 50);
        return {
          status: "CONFIRM",
          message: action === "publish"
            ? `"${source.title}" is highlighted. Nothing changed yet. Read back what ${agentLabel} would tell callers: ${source.body.slice(0, 600)}. Ask: Should I publish it?`
            : action === "unpublish"
              ? `"${source.title}" is highlighted. Nothing changed yet. Ask: Should I unpublish it, so ${agentLabel} stops using it on calls?`
              : `"${source.title}" is highlighted. Nothing changed yet. Ask: Should I delete it? ${agentLabel} stops using it on calls.`,
        };
      },
      async confirm() {
        const pending = voice.current.pendingManage;
        if (!pending) return { status: "NOTHING_TO_CONFIRM", message: "Nothing is waiting on this page." };
        setPendingManage(null);
        const { source, action } = pending;
        // Same requests as the Publish / Unpublish / Delete buttons, without the browser's own confirm box:
        // the owner already said yes to Sophie's read-back.
        if (action === "delete" && voice.current.editor.id === source.id) setEditor(EMPTY_EDITOR);
        const result = action === "delete"
          ? await voice.current.run(() => authFetch(`/api/ai/knowledge/${source.id}`, { method: "DELETE" }), "Deleted.")
          : await voice.current.run(() => authFetch(`/api/ai/knowledge/${source.id}`, {
            method: "PATCH", body: JSON.stringify({ version: source.version, status: action === "publish" ? "published" : "draft" }),
          }), action === "publish" ? `Published. ${agentLabel} can use it on new calls.` : `Unpublished. ${agentLabel} will stop using it.`);
        return result.ok ? { status: "DONE", message: `${result.text} Tell the owner.` } : { status: "FAILED", message: result.text };
      },
      cancel() {
        setPendingManage(null);
        return { status: "CANCELLED", message: "Nothing was changed." };
      },
    });
  }, [loading, agentLabel]);

  const refreshFacts = () => run(
    () => authFetch("/api/ai/knowledge/reindex", { method: "POST" }),
    "Refreshing business facts and services from your settings. New facts arrive as drafts for you to check and publish.",
  );

  async function test() {
    if (question.trim().length < 3) return;
    setTesting(true);
    setTestResult(null);
    setNotice(null);
    try {
      const result = await authFetch("/api/ai/knowledge/search", { method: "POST", body: JSON.stringify({ question: question.trim() }) });
      setTestResult({
        status: result.status as TestResult["status"], durationMs: Number(result.durationMs), matches: (result.matches as TestMatch[]) ?? [],
        timings: (result.timings as TestTimings | undefined) ?? null,
        closestDistance: typeof result.closestDistance === "number" ? result.closestDistance : null,
        maxDistance: typeof result.maxDistance === "number" ? result.maxDistance : null,
      });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Search failed." });
    } finally {
      setTesting(false);
    }
  }

  const answer = (item: Unanswered) => {
    const text = answers[item.id]?.trim() ?? "";
    if (text.length < 10) return;
    void run(async () => {
      await authFetch(`/api/ai/unanswered/${item.id}/approve`, { method: "POST", body: JSON.stringify({ answer: text }) });
      setAnswers(current => { const next = { ...current }; delete next[item.id]; return next; });
    }, `Answer saved as a published FAQ. ${agentLabel} can use it on new calls once it shows Ready.`);
  };
  const dismiss = (item: Unanswered) =>
    void run(() => authFetch(`/api/ai/unanswered/${item.id}/dismiss`, { method: "POST" }), "Question dismissed.");

  if (loading) {
    return (
      <div className="flex min-h-80 items-center justify-center">
        <span className="material-symbols-outlined animate-spin text-[28px] text-primary">progress_activity</span>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-semibold text-on-surface">AI knowledge</h1>
          <p className="mt-1 max-w-2xl font-body text-[13px] text-on-surface-variant">{`What ${agentLabel}, your AI receptionist, can tell callers about your business. She only uses `}<strong>published</strong> entries,
            and live details like availability and bookings always come from your calendar, not from here.
          </p>
        </div>
        <button type="button" disabled={busy} onClick={refreshFacts} className={SECONDARY_BUTTON}>
          <span className="material-symbols-outlined text-[16px]">sync</span>
          Refresh business facts
        </button>
      </div>

      {!voiceEnabled && (
        <div className="flex items-start gap-2 rounded-lg bg-surface-container-low px-3 py-2 font-body text-[13px] text-on-surface-variant">
          <span className="material-symbols-outlined text-[18px]">info</span>
          Phone calls aren&apos;t using this knowledge yet. You can add and test entries now; they&apos;ll be used once AI knowledge is switched on for calls.
        </div>
      )}

      {notice && (
        <p className={`rounded-lg px-3 py-2 font-body text-[13px] ${notice.tone === "error" ? "bg-error-container/60 text-error" : "bg-primary/10 text-primary"}`}>
          {notice.text}
        </p>
      )}

      {/* Note Sophie prepared in Talk to Sophie, waiting for the owner's OK */}
      <VoiceDraftCard onOpenSaved={openVoiceDraft} />

      {/* Test a question */}
      <div className={CARD_CLASS}>
        <div className="mb-3 flex items-center gap-2">
          <span className="material-symbols-outlined text-primary">record_voice_over</span>
          <h3 className="font-display text-[17px] font-bold text-on-surface">Test a question</h3>
        </div>
        <p className="mb-3 font-body text-[13px] text-on-surface-variant">{`Ask it the way a caller would. You'll see what ${agentLabel} would find.`}</p>
        <form className="flex flex-col gap-2 sm:flex-row" onSubmit={event => { event.preventDefault(); void test(); }}>
          <input value={question} onChange={event => setQuestion(event.target.value)} maxLength={300}
            placeholder="e.g. Do you charge to come out?" className={INPUT_CLASS} />
          <button type="submit" disabled={testing || question.trim().length < 3} className={PRIMARY_BUTTON}>
            <span className={`material-symbols-outlined text-[18px] ${testing ? "animate-spin" : ""}`}>{testing ? "progress_activity" : "search"}</span>
            Test
          </button>
        </form>
        {testResult && (
          <div className="mt-4 flex flex-col gap-2">
            {testResult.status === "NO_MATCH" ? (
              <p className="rounded-lg bg-surface-container-low px-3 py-2 font-body text-[13px] text-on-surface-variant">{`No published entry matches. ${agentLabel} would say she doesn't have that detail on hand. Add an entry to cover it.`}{testResult.closestDistance !== null && testResult.maxDistance !== null && (
                  <span className="mt-1 block text-[12px]">
                    {testResult.closestDistance <= testResult.maxDistance + 0.05
                      ? "An entry nearly matched. If it does answer this, add the caller’s wording to that entry."
                      : "Nothing came close."}{" "}
                    <span title="Lower is closer. Entries further than the cut-off are not used.">
                      (closest {testResult.closestDistance.toFixed(3)}, cut-off {testResult.maxDistance})
                    </span>
                  </span>
                )}
              </p>
            ) : (
              <>
                <p className="font-body text-[12px] text-on-surface-variant">{`${agentLabel} would answer from `}{testResult.matches.length === 1 ? "this entry" : "these entries"} (best match first, {testResult.durationMs} ms):
                </p>
                {testResult.matches.map((match, index) => (
                  <div key={`${match.sourceId}-${index}`} className="rounded-xl border border-outline-variant p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-body text-[13px] font-semibold text-on-surface">{match.title}</p>
                      <span className="text-right font-body text-[11px] text-on-surface-variant" title="Lower is a closer match">
                        {match.matchedBy === "keyword" || (!match.matchedBy && match.distance === 0) ? "Matched your words"
                          : `${match.distance < 0.3 ? "Strong match" : match.distance < 0.45 ? "Good match" : "Weak match"} · ${match.distance}`}
                        {match.matchedBy === "both" && <span className="block">and your words</span>}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-3 whitespace-pre-wrap font-body text-[12px] text-on-surface-variant">{match.text}</p>
                  </div>
                ))}
              </>
            )}
            {testResult.timings && (
              <p className="font-body text-[11px] text-on-surface-variant">
                Time: understanding the question {ms(testResult.timings.embedMs)}, search by meaning {ms(testResult.timings.nearestMs)},
                search by words {ms(testResult.timings.keywordMs)} (at the same time) · total {ms(testResult.timings.totalMs)}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Import a file */}
      <div className={CARD_CLASS}>
        <div className="mb-3 flex items-center gap-2">
          <span className="material-symbols-outlined text-primary">upload_file</span>
          <h3 className="font-display text-[17px] font-bold text-on-surface">Import a file</h3>
        </div>
        <p className="mb-3 font-body text-[13px] text-on-surface-variant">
          Add a price list, spreadsheet, brochure, terms or slide deck. We read the text and save it as a draft for you to check.
        </p>
        <form className="flex flex-col gap-3" onSubmit={event => { event.preventDefault(); void runImport("file"); }}>
          <div>
            <label className="mb-1 block font-body text-[13px] font-semibold text-on-surface">File</label>
            <div className="flex flex-wrap items-center gap-3">
              <input ref={fileInputRef} type="file" accept={IMPORT_ACCEPT} disabled={!!importing} className="hidden" id="ai-knowledge-import-file"
                onChange={event => {
                  const file = event.target.files?.[0] ?? null;
                  setImportFile(file);
                  if (file && !fileTitle.trim()) setFileTitle(file.name.replace(/\.[^.]+$/, "").slice(0, 120));
                }} />
              <label htmlFor="ai-knowledge-import-file" className={`${SECONDARY_BUTTON} cursor-pointer`}>
                <span className="material-symbols-outlined text-[16px]">attach_file</span>
                Choose file…
              </label>
              {importFile && (
                <span className={`font-body text-[13px] ${importFile.size > MAX_IMPORT_BYTES ? "text-error" : "text-on-surface"}`}>
                  {importFile.name} ({formatBytes(importFile.size)}){importFile.size > MAX_IMPORT_BYTES ? " · too large" : ""}
                </span>
              )}
            </div>
            <p className="mt-1 font-body text-[11px] text-on-surface-variant">
              PDF, PowerPoint .pptx, Word .docx, Excel .xlsx, CSV, TXT or MD, up to 25 MB. Scanned PDFs and old .ppt/.doc/.xls files aren&apos;t supported.
            </p>
          </div>
          <div>
            <label className="mb-1 block font-body text-[13px] font-semibold text-on-surface">Title <span className="font-normal text-on-surface-variant">(optional)</span></label>
            <input value={fileTitle} onChange={event => setFileTitle(event.target.value)} maxLength={120} disabled={!!importing}
              placeholder="e.g. Prices" className={INPUT_CLASS} />
          </div>
          <PurposePicker id="import-file" value={filePurpose} onChange={setFilePurpose} disabled={!!importing} />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="flex items-start gap-1 font-body text-[11px] text-on-surface-variant">
              <span className="material-symbols-outlined text-[14px]">info</span>
              Imported text is saved as a draft. Check it before you publish.
            </p>
            <button type="submit" disabled={busy || !!importing || !fileValid} className={PRIMARY_BUTTON}>
              <span className={`material-symbols-outlined text-[18px] ${importing === "file" ? "animate-spin" : ""}`}>{importing === "file" ? "progress_activity" : "download"}</span>
              {importing === "file" ? "Importing…" : "Import file"}
            </button>
          </div>
        </form>
      </div>

      {/* Add a website page */}
      <div className={CARD_CLASS}>
        <div className="mb-3 flex items-center gap-2">
          <span className="material-symbols-outlined text-primary">language</span>
          <h3 className="font-display text-[17px] font-bold text-on-surface">Add a website page</h3>
        </div>
        <p className="mb-3 font-body text-[13px] text-on-surface-variant">
          Paste the link to one page of your website, like Services, Pricing or FAQ. We read the main text and save it as a draft. Add each useful page separately.
        </p>
        <form className="flex flex-col gap-3" onSubmit={event => { event.preventDefault(); void runImport("website"); }}>
          <div>
            <label htmlFor="ai-knowledge-import-url" className="mb-1 block font-body text-[13px] font-semibold text-on-surface">Website URL</label>
            <input id="ai-knowledge-import-url" value={importUrl} onChange={event => setImportUrl(event.target.value)} maxLength={2000}
              type="url" inputMode="url" autoComplete="url" disabled={!!importing}
              placeholder="https://yourbusiness.com.au/services" className={INPUT_CLASS} />
            {importUrl.trim() && !urlAddressValid && (
              <p className="mt-1 font-body text-[11px] text-error">Enter the full address, starting with https://</p>
            )}
          </div>
          <div>
            <label className="mb-1 block font-body text-[13px] font-semibold text-on-surface">Title <span className="font-normal text-on-surface-variant">(optional)</span></label>
            <input value={urlTitle} onChange={event => setUrlTitle(event.target.value)} maxLength={120} disabled={!!importing}
              placeholder="Uses the page title if left blank" className={INPUT_CLASS} />
          </div>
          <PurposePicker id="import-url" label="What is this page?" value={urlPurpose} onChange={setUrlPurpose} disabled={!!importing} />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="flex items-start gap-1 font-body text-[11px] text-on-surface-variant">
              <span className="material-symbols-outlined text-[14px]">info</span>
              Pages built entirely with JavaScript may give little text. If so, copy the text into a new entry instead.
            </p>
            <button type="submit" disabled={busy || !!importing || !urlValid} className={PRIMARY_BUTTON}>
              <span className={`material-symbols-outlined text-[18px] ${importing === "website" ? "animate-spin" : ""}`}>{importing === "website" ? "progress_activity" : "add_link"}</span>
              {importing === "website" ? "Adding…" : "Add page"}
            </button>
          </div>
        </form>
      </div>

      {/* Editor */}
      <div ref={editorRef} className={CARD_CLASS}>
        <div className="mb-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-primary">{editor.id ? "edit" : "add_notes"}</span>
            <h3 className="font-display text-[17px] font-bold text-on-surface">{editor.id ? "Edit entry" : "Add an entry"}</h3>
          </div>
          {editor.id && (
            <button type="button" onClick={() => startNew()} className={SECONDARY_BUTTON}>Cancel edit</button>
          )}
        </div>

        {!editor.id && (
          <div className="mb-4">
            <p className="mb-2 font-body text-[12px] font-semibold text-on-surface-variant">Common topics</p>
            <div className="flex flex-wrap gap-2">
              {TOPIC_SUGGESTIONS.map(topic => {
                const done = existingTitles.has(topic.title.toLowerCase());
                return (
                  <button key={topic.title} type="button" onClick={() => startNew(topic)} disabled={done}
                    className="inline-flex items-center gap-1 rounded-full border border-outline-variant px-3 py-1 font-body text-[12px] font-medium text-on-surface-variant transition-colors hover:border-primary hover:text-primary disabled:cursor-default disabled:opacity-50 disabled:hover:border-outline-variant disabled:hover:text-on-surface-variant">
                    <span className="material-symbols-outlined text-[14px]">{done ? "check" : "add"}</span>
                    {topic.title}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-[160px_1fr]">
            <div>
              <label className="mb-1 block font-body text-[13px] font-semibold text-on-surface">Type</label>
              <select value={editor.kind} disabled={!!editor.id}
                onChange={event => setEditor({ ...editor, kind: event.target.value as Editor["kind"] })} className={INPUT_CLASS}>
                <option value="faq">FAQ</option>
                <option value="policy">Policy</option>
                <option value="note">Note</option>
                {isImported(editor.kind) && <option value={editor.kind}>{KIND_LABEL[editor.kind]}</option>}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-body text-[13px] font-semibold text-on-surface">Topic</label>
              <input value={editor.title} onChange={event => setEditor({ ...editor, title: event.target.value })} maxLength={120}
                placeholder="e.g. Call-out fee" className={INPUT_CLASS} />
            </div>
          </div>
          {isImported(editor.kind) && (
            <div>
              {!editor.purpose && (
                <p className="mb-2 rounded-lg bg-error-container/60 px-3 py-2 font-body text-[12px] text-error">{`Choose what this is, so ${agentLabel} knows how to use it (for example, that these are products you sell).`}</p>
              )}
              <PurposePicker id="editor" label="What is this?" value={{ purpose: editor.purpose, note: editor.purposeNote }}
                onChange={value => setEditor({ ...editor, purpose: value.purpose, purposeNote: value.note })} />
            </div>
          )}
          <div>
            <label className="mb-1 block font-body text-[13px] font-semibold text-on-surface">{isImported(editor.kind) ? "Text" : "Answer"}</label>
            <textarea value={editor.body} onChange={event => setEditor({ ...editor, body: event.target.value })}
              rows={isImported(editor.kind) ? 14 : 5} maxLength={editorMax}
              placeholder={hint ?? `Write it the way you'd want ${agentLabel} to explain it on the phone. One topic per entry works best.`}
              className={INPUT_CLASS} />
            {isImported(editor.kind) && (
              <p className="mt-1 font-body text-[11px] text-on-surface-variant">
                {editor.body.length.toLocaleString()} / {editorMax.toLocaleString()}{` characters. Remove anything ${agentLabel} shouldn't say, like old prices or staff names.`}</p>
            )}
            <p className="mt-1 font-body text-[11px] text-on-surface-variant">{`Only include what's true and approved. Don't include customer details. Your business phone and email are already known to ${agentLabel}.`}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy || !editorValid} onClick={() => save(true)} className={PRIMARY_BUTTON}>
              <span className="material-symbols-outlined text-[18px]">publish</span>
              Save and publish
            </button>
            <button type="button" disabled={busy || !editorValid} onClick={() => save(false)}
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-outline-variant px-4 font-body text-[13px] font-semibold text-on-surface-variant transition-colors hover:bg-surface-container-low disabled:cursor-not-allowed disabled:opacity-50">
              Save as draft
            </button>
          </div>
        </div>
      </div>

      {/* Questions Sophie couldn't answer */}
      {unanswered.length > 0 && (
        <div className={CARD_CLASS}>
          <div className="mb-3 flex items-center gap-2">
            <span className="material-symbols-outlined text-primary">help</span>
            <h3 className="font-display text-[17px] font-bold text-on-surface">{`Questions ${agentLabel} couldn't answer`}</h3>
          </div>
          <p className="mb-3 font-body text-[13px] text-on-surface-variant">
            Callers asked these and there was no published answer. Answer one to add it as a FAQ.
          </p>
          <ul className="flex flex-col gap-3">
            {unanswered.map(item => (
              <li key={item.id} className="rounded-xl border border-outline-variant p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-body text-[13px] font-semibold text-on-surface">
                    “{item.question}” <span className="font-normal text-on-surface-variant">· asked {item.count}×</span>
                  </p>
                  <button type="button" disabled={busy} onClick={() => dismiss(item)} className={SECONDARY_BUTTON}>Dismiss</button>
                </div>
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <textarea value={answers[item.id] ?? ""} rows={2} maxLength={20000}
                    onChange={event => setAnswers(current => ({ ...current, [item.id]: event.target.value }))}
                    placeholder={`Type the answer ${agentLabel} should give…`} className={INPUT_CLASS} />
                  <button type="button" disabled={busy || (answers[item.id]?.trim().length ?? 0) < 10} onClick={() => answer(item)} className={PRIMARY_BUTTON}>
                    Answer
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* How searches went on real calls */}
      <AiSearchActivity fetcher={authFetch} />

      {/* Entries */}
      <div className={CARD_CLASS}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-primary">menu_book</span>
            <h3 className="font-display text-[17px] font-bold text-on-surface">Entries</h3>
          </div>
          <div className="flex flex-wrap gap-1">
            {(["all", "published", "draft", "needs_review"] as const).map(key => (
              <button key={key} type="button" onClick={() => setFilter(key)}
                className={`rounded-full px-3 py-1 font-body text-[12px] font-medium transition-colors ${filter === key ? "bg-primary text-on-primary" : "border border-outline-variant text-on-surface-variant hover:bg-surface-container-low"}`}>
                {key === "all" ? "All" : STATUS_STYLE[key].label} ({counts[key]})
              </button>
            ))}
          </div>
        </div>

        {visible.length === 0 ? (
          <p className="px-3 py-6 text-center font-body text-[13px] text-on-surface-variant">
            {sources.length === 0 ? "No entries yet. Pick a common topic above to start." : "Nothing here."}
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {visible.map(source => {
              const state = indexState(source, now);
              const status = STATUS_STYLE[source.status];
              return (
                <li key={source.id} data-knowledge-id={source.id}
                  className={`rounded-xl border p-4 ${editor.id === source.id ? "border-primary" : "border-outline-variant"} ${
                    pendingManage?.source.id === source.id ? "ring-2 ring-amber-400 ring-offset-2" : ""}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-body text-[14px] font-semibold text-on-surface">{source.title}</p>
                        <span className={`rounded-full px-2 py-0.5 font-body text-[11px] font-semibold ${status.className}`}>{status.label}</span>
                        <span className="rounded-full border border-outline-variant px-2 py-0.5 font-body text-[11px] text-on-surface-variant">{KIND_LABEL[source.kind] ?? source.kind}</span>
                        {source.createdVia === "owner_voice" && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-2 py-0.5 font-body text-[11px] font-semibold text-amber-900">
                            <span className="material-symbols-outlined text-[12px]">mic</span>Added by voice
                          </span>
                        )}
                      </div>
                      <p className={`mt-1 flex items-center gap-1 font-body text-[11px] ${state.error ? "text-error" : "text-on-surface-variant"}`}>
                        {state.pending && <span className="material-symbols-outlined animate-spin text-[12px]">progress_activity</span>}
                        {state.label}
                      </p>
                      {source.purpose && (
                        <p className="mt-1 flex items-center gap-1 font-body text-[11px] text-on-surface-variant">
                          <span className="material-symbols-outlined text-[12px]">label</span>
                          {source.purpose === "other" ? source.purposeNote || PURPOSE_LABEL.other.title : PURPOSE_LABEL[source.purpose].title}
                          {source.purpose !== "other" && source.purposeNote ? ` · ${source.purposeNote}` : ""}
                        </p>
                      )}
                      {isImported(source.kind) && !source.purpose && (
                        <p className="mt-1 font-body text-[11px] text-error">No description yet. Edit to say what this is.</p>
                      )}
                      {originLabel(source.origin) && (
                        <p className="mt-1 flex items-center gap-1 font-body text-[11px] text-on-surface-variant">
                          <span className="material-symbols-outlined text-[12px]">{source.origin?.type === "url" ? "language" : "description"}</span>
                          {originLabel(source.origin)}
                          {source.truncated && <span className="text-error"> · only the first 300,000 characters were kept</span>}
                        </p>
                      )}
                      {source.flags.length > 0 && (
                        <p className="mt-1 font-body text-[11px] text-error">
                          Check before publishing: {source.flags.map(flag => FLAG_LABEL[flag] ?? flag).join("; ")}.
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {state.error && (
                        <button type="button" disabled={busy} onClick={() => void retry(source)} className={SECONDARY_BUTTON}>
                          <span className="material-symbols-outlined text-[14px]">refresh</span>Retry
                        </button>
                      )}
                      {!source.generated && (
                        <button type="button" disabled={busy} onClick={() => void startEdit(source)} className={SECONDARY_BUTTON}>
                          <span className="material-symbols-outlined text-[14px]">edit</span>Edit
                        </button>
                      )}
                      {source.status === "published" ? (
                        <button type="button" disabled={busy} onClick={() => setStatus(source, "draft")} className={SECONDARY_BUTTON}>Unpublish</button>
                      ) : (
                        <button type="button" disabled={busy} onClick={() => setStatus(source, "published")} className={SECONDARY_BUTTON}>
                          <span className="material-symbols-outlined text-[14px]">publish</span>Publish
                        </button>
                      )}
                      <button type="button" disabled={busy} onClick={() => remove(source)} className={SECONDARY_BUTTON}>
                        <span className="material-symbols-outlined text-[14px]">delete</span>Delete
                      </button>
                    </div>
                  </div>
                  <p className="mt-2 line-clamp-4 whitespace-pre-wrap font-body text-[13px] text-on-surface">{source.body}</p>
                  {source.generated && (
                    <p className="mt-2 font-body text-[11px] text-on-surface-variant">
                      Built from your business settings and services. To change it, update your settings, then press Refresh business facts.
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
