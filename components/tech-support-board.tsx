"use client";

/**
 * Help guides the AI receptionist can talk a caller through. A guide is an ordinary
 * knowledge entry with the tech_support purpose, so it uses the same API, indexing and search.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { TECH_SUPPORT_PURPOSE } from "@/lib/ai/data/knowledge-purpose";
import { useAgentName } from "@/lib/business/use-agent-name";
import { CARD_CLASS, FLAG_LABEL, IMPORTED_BODY_MAX, IMPORT_ACCEPT, INPUT_CLASS, MAX_IMPORT_BYTES, OWNER_BODY_MAX, PRIMARY_BUTTON,
  SECONDARY_BUTTON, STATUS_STYLE, authFetch, indexState, uploadKnowledgeFile, type ListedSource } from "./knowledge-shared";

/** Longer guides may be split into parts when saved for search. */
const GUIDE_ADVISED_CHARS = 1500;
const STARTER = "Stop first: if there is smoke, a burning smell, sparks or water near electrics, do not touch anything. In an emergency call 000.\n\n1. \n2. \n3. \n\nIf that does not fix it, stop and book a visit.";

type Filter = "all" | "published" | "draft" | "needs_review";
type Editor = { id: string | null; version: number; imported: boolean; title: string; body: string };
type TestMatch = { sourceId: string; title: string; text: string };
const EMPTY_EDITOR: Editor = { id: null, version: 0, imported: false, title: "", body: "" };
const errorText = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;

async function fetchGuides() {
  const result = await authFetch("/api/ai/knowledge");
  return {
    guides: ((result.sources as ListedSource[]) ?? []).filter(source => source.purpose === TECH_SUPPORT_PURPOSE),
    voiceEnabled: result.voiceEnabled === true,
    at: Date.now(),
  };
}

export function TechSupportBoard() {
  const agentLabel = useAgentName();
  const [guides, setGuides] = useState<ListedSource[]>([]);
  // Time of the last list refresh. Kept in state so render stays pure.
  const [now, setNow] = useState(0);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [editor, setEditor] = useState<Editor>(EMPTY_EDITOR);
  const [file, setFile] = useState<File | null>(null);
  const [question, setQuestion] = useState("");
  const [testing, setTesting] = useState(false);
  const [matches, setMatches] = useState<TestMatch[] | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const apply = useCallback((result: Awaited<ReturnType<typeof fetchGuides>>) => {
    setGuides(result.guides);
    setVoiceEnabled(result.voiceEnabled);
    setNow(result.at);
  }, []);
  const load = useCallback(() => fetchGuides().then(apply), [apply]);

  useEffect(() => {
    let cancelled = false;
    void fetchGuides()
      .then(result => { if (!cancelled) apply(result); })
      .catch(error => { if (!cancelled) setNotice({ tone: "error", text: errorText(error, "Could not load your guides.") }); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [apply]);

  // While a guide is being prepared, refresh so its status updates by itself.
  const anyPending = guides.some(guide => indexState(guide, now).pending);
  useEffect(() => {
    if (!anyPending) return;
    const timer = window.setInterval(() => { void load().catch(() => {}); }, 4000);
    return () => window.clearInterval(timer);
  }, [anyPending, load]);

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setNotice(null);
    try {
      setNotice({ tone: "info", text: await action() });
      await load();
    } catch (error) {
      setNotice({ tone: "error", text: errorText(error, "Something went wrong.") });
      // A save can succeed and a following publish fail, so show what is really stored.
      await load().catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  async function openGuide(id: string) {
    // The list only has a preview of long guides. Load the full text, or saving would cut it short.
    const source = (await authFetch(`/api/ai/knowledge/${id}`)).source as ListedSource;
    setEditor({ id: source.id, version: source.version, imported: source.kind === "document" || source.kind === "website",
      title: source.title, body: source.body });
    editorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const maxChars = editor.imported ? IMPORTED_BODY_MAX : OWNER_BODY_MAX;
  const valid = editor.title.trim().length >= 2 && editor.body.trim().length >= 10 && editor.body.trim().length <= maxChars;

  const save = (publish: boolean) => run(async () => {
    const text = { title: editor.title.trim(), body: editor.body.trim() };
    let id = editor.id, version = editor.version, held = false, published = false;
    if (id) {
      const result = await authFetch(`/api/ai/knowledge/${id}`, { method: "PATCH", body: JSON.stringify({ version, ...text }) });
      version = Number(result.version);
      held = result.status === "needs_review";
      published = result.status === "published";
    } else {
      const created = await authFetch("/api/ai/knowledge", {
        method: "POST", body: JSON.stringify({ kind: "note", purpose: TECH_SUPPORT_PURPOSE, ...text }),
      });
      id = String(created.id);
      version = 1;
      held = ((created.flags as string[]) ?? []).length > 0;
    }
    // Saved. Clear the form before publishing, so a failed publish can't create a second copy.
    setEditor(EMPTY_EDITOR);
    if (held) return "Saved, but held for review because it may contain contact details or AI instructions. Check it, then publish from the list.";
    if (publish && !published) {
      await authFetch(`/api/ai/knowledge/${id}`, { method: "PATCH", body: JSON.stringify({ version, status: "published" }) });
      published = true;
    }
    return published
      ? `Published. ${agentLabel} can use it on new calls once it shows Ready.`
      : `Saved as a draft. ${agentLabel} won't use it until you publish it.`;
  });

  const importFile = () => file && run(async () => {
    const title = file.name.replace(/\.[^.]+$/, "").slice(0, 120);
    const result = await uploadKnowledgeFile(file, title.length >= 2 ? title : "", TECH_SUPPORT_PURPOSE, "");
    setFile(null);
    if (fileRef.current) fileRef.current.value = "";
    await openGuide(String(result.id)).catch(() => {});
    return "Imported as a draft. Read the steps, fix anything wrong, then publish."
      + (result.truncated === true ? " Only the first 300,000 characters were kept." : "");
  });

  function setStatus(guide: ListedSource, status: "draft" | "published") {
    let acknowledgeFlags = false;
    if (status === "published" && guide.flags.length) {
      acknowledgeFlags = window.confirm(
        `"${guide.title}" ${guide.flags.map(flag => FLAG_LABEL[flag] ?? flag).join(" and ")}.\n\n${agentLabel} may say this text to callers. Publish anyway?`,
      );
      if (!acknowledgeFlags) return;
    }
    void run(async () => {
      await authFetch(`/api/ai/knowledge/${guide.id}`, {
        method: "PATCH", body: JSON.stringify({ version: guide.version, status, ...(acknowledgeFlags ? { acknowledgeFlags: true } : {}) }),
      });
      return status === "published" ? `Published. ${agentLabel} can use it on new calls.` : `Unpublished. ${agentLabel} will stop using it.`;
    });
  }

  function remove(guide: ListedSource) {
    if (!window.confirm(`Delete "${guide.title}"? ${agentLabel} will stop using it.`)) return;
    if (editor.id === guide.id) setEditor(EMPTY_EDITOR);
    void run(async () => {
      await authFetch(`/api/ai/knowledge/${guide.id}`, { method: "DELETE" });
      return "Deleted.";
    });
  }

  async function test() {
    if (question.trim().length < 3) return;
    setTesting(true);
    setMatches(null);
    setNotice(null);
    try {
      const result = await authFetch("/api/ai/knowledge/search", {
        method: "POST", body: JSON.stringify({ question: question.trim(), guidesOnly: true }),
      });
      setMatches((result.matches as TestMatch[]) ?? []);
    } catch (error) {
      setNotice({ tone: "error", text: errorText(error, "Search failed.") });
    } finally {
      setTesting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-80 items-center justify-center">
        <span className="material-symbols-outlined animate-spin text-[28px] text-primary">progress_activity</span>
      </div>
    );
  }

  const visible = filter === "all" ? guides : guides.filter(guide => guide.status === filter);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-on-surface">Tech support</h1>
        <p className="mt-1 max-w-2xl font-body text-[13px] text-on-surface-variant">
          {`Simple guides ${agentLabel} can talk a caller through, one step at a time. If that doesn't fix it, she offers a booking. Your business is responsible for what these guides say, so only include steps a customer can safely and legally do.`}
        </p>
      </div>

      {!voiceEnabled && (
        <div className="flex items-start gap-2 rounded-lg bg-surface-container-low px-3 py-2 font-body text-[13px] text-on-surface-variant">
          <span className="material-symbols-outlined text-[18px]">info</span>
          Phone calls aren&apos;t using these guides yet. You can add and test them now; they&apos;ll be used once AI knowledge is switched on for calls.
        </div>
      )}

      {notice && (
        <p role="status" className={`rounded-lg px-3 py-2 font-body text-[13px] ${notice.tone === "error" ? "bg-error-container/60 text-error" : "bg-primary/10 text-primary"}`}>
          {notice.text}
        </p>
      )}

      <div className={CARD_CLASS}>
        <h3 className="mb-3 font-display text-[17px] font-bold text-on-surface">Test a problem</h3>
        <form className="flex flex-col gap-2 sm:flex-row" onSubmit={event => { event.preventDefault(); void test(); }}>
          <input value={question} onChange={event => setQuestion(event.target.value)} maxLength={300} aria-label="A caller's problem"
            placeholder="e.g. My safety switch keeps tripping" className={INPUT_CLASS} />
          <button type="submit" disabled={testing || question.trim().length < 3} className={PRIMARY_BUTTON}>
            <span className={`material-symbols-outlined text-[18px] ${testing ? "animate-spin" : ""}`}>{testing ? "progress_activity" : "search"}</span>
            Test
          </button>
        </form>
        {matches && (
          <div className="mt-4 flex flex-col gap-2">
            {matches.length === 0 ? (
              <p className="rounded-lg bg-surface-container-low px-3 py-2 font-body text-[13px] text-on-surface-variant">
                {`No published guide matches. Add one, or add the caller's wording to a guide.`}
              </p>
            ) : matches.map((match, index) => (
              <div key={`${match.sourceId}-${index}`} className="rounded-xl border border-outline-variant p-3">
                <p className="font-body text-[13px] font-semibold text-on-surface">{match.title}</p>
                <p className="mt-1 line-clamp-4 whitespace-pre-wrap font-body text-[12px] text-on-surface-variant">{match.text}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      <div ref={editorRef} className={CARD_CLASS}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="font-display text-[17px] font-bold text-on-surface">{editor.id ? "Edit guide" : "Add a guide"}</h3>
          {editor.id && <button type="button" onClick={() => setEditor(EMPTY_EDITOR)} className={SECONDARY_BUTTON}>Cancel edit</button>}
        </div>

        {!editor.id && (
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg bg-surface-container-low px-3 py-3">
            <input ref={fileRef} id="tech-support-file" type="file" accept={IMPORT_ACCEPT} disabled={busy} className="hidden"
              onChange={event => setFile(event.target.files?.[0] ?? null)} />
            <label htmlFor="tech-support-file" className={`${SECONDARY_BUTTON} cursor-pointer`}>
              <span className="material-symbols-outlined text-[16px]">attach_file</span>
              Choose file…
            </label>
            <span className={`font-body text-[12px] ${file && file.size > MAX_IMPORT_BYTES ? "text-error" : "text-on-surface-variant"}`}>
              {file ? `${file.name}${file.size > MAX_IMPORT_BYTES ? " · over 25 MB" : ""}` : "Or type the guide below. One problem per file."}
            </span>
            <button type="button" disabled={busy || !file || file.size > MAX_IMPORT_BYTES} onClick={() => void importFile()} className={PRIMARY_BUTTON}>
              Import file
            </button>
          </div>
        )}

        <div className="flex flex-col gap-4">
          <div>
            <label htmlFor="guide-title" className="mb-1 block font-body text-[13px] font-semibold text-on-surface">Problem</label>
            <input id="guide-title" value={editor.title} onChange={event => setEditor({ ...editor, title: event.target.value })} maxLength={120}
              placeholder="Say it the way a caller would, e.g. Safety switch keeps tripping" className={INPUT_CLASS} />
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label htmlFor="guide-body" className="block font-body text-[13px] font-semibold text-on-surface">Steps</label>
              {!editor.body && <button type="button" onClick={() => setEditor({ ...editor, body: STARTER })} className={SECONDARY_BUTTON}>Use a starting layout</button>}
            </div>
            <textarea id="guide-body" value={editor.body} onChange={event => setEditor({ ...editor, body: event.target.value })} rows={12} maxLength={maxChars}
              placeholder="Danger signs first, then numbered steps with one action each, then when to stop and book." className={INPUT_CLASS} />
            <p className={`mt-1 font-body text-[11px] ${editor.body.length > GUIDE_ADVISED_CHARS ? "text-error" : "text-on-surface-variant"}`}>
              {editor.body.length.toLocaleString()} / {GUIDE_ADVISED_CHARS.toLocaleString()} characters
              {editor.body.length > GUIDE_ADVISED_CHARS ? ". This guide is long and may be split. Consider making two guides." : ""}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy || !valid} onClick={() => void save(true)} className={PRIMARY_BUTTON}>Save and publish</button>
            <button type="button" disabled={busy || !valid} onClick={() => void save(false)}
              className="inline-flex h-10 items-center rounded-lg border border-outline-variant px-4 font-body text-[13px] font-semibold text-on-surface-variant hover:bg-surface-container-low disabled:cursor-not-allowed disabled:opacity-50">
              {editor.id ? "Save changes" : "Save as draft"}
            </button>
          </div>
        </div>
      </div>

      <div className={CARD_CLASS}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-display text-[17px] font-bold text-on-surface">Your guides</h3>
          <div className="flex flex-wrap gap-1">
            {(["all", "published", "draft", "needs_review"] as const).map(key => (
              <button key={key} type="button" onClick={() => setFilter(key)}
                className={`rounded-full px-3 py-1 font-body text-[12px] font-medium ${filter === key ? "bg-primary text-on-primary" : "border border-outline-variant text-on-surface-variant hover:bg-surface-container-low"}`}>
                {key === "all" ? "All" : STATUS_STYLE[key].label} ({key === "all" ? guides.length : guides.filter(guide => guide.status === key).length})
              </button>
            ))}
          </div>
        </div>
        {visible.length === 0 ? (
          <p className="px-3 py-6 text-center font-body text-[13px] text-on-surface-variant">
            {guides.length === 0 ? "No guides yet. Add one for a problem customers often ring about." : "Nothing here."}
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {visible.map(guide => {
              const state = indexState(guide, now);
              const status = STATUS_STYLE[guide.status];
              return (
                <li key={guide.id} className={`rounded-xl border p-4 ${editor.id === guide.id ? "border-primary" : "border-outline-variant"}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-body text-[14px] font-semibold text-on-surface">{guide.title}</p>
                        <span className={`rounded-full px-2 py-0.5 font-body text-[11px] font-semibold ${status.className}`}>{status.label}</span>
                      </div>
                      <p className={`mt-1 font-body text-[11px] ${state.error ? "text-error" : "text-on-surface-variant"}`}>{state.label}</p>
                      {guide.flags.length > 0 && (
                        <p className="mt-1 font-body text-[11px] text-error">Check before publishing: {guide.flags.map(flag => FLAG_LABEL[flag] ?? flag).join("; ")}.</p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {state.error && (
                        <button type="button" disabled={busy} className={SECONDARY_BUTTON} onClick={() => void run(async () => {
                          await authFetch(`/api/ai/knowledge/${guide.id}/reindex`, { method: "POST" });
                          return `Preparing "${guide.title}" again.`;
                        })}>Retry</button>
                      )}
                      <button type="button" disabled={busy} className={SECONDARY_BUTTON}
                        onClick={() => void openGuide(guide.id).catch(error => setNotice({ tone: "error", text: errorText(error, "Could not open the guide.") }))}>Edit</button>
                      <button type="button" disabled={busy} className={SECONDARY_BUTTON}
                        onClick={() => setStatus(guide, guide.status === "published" ? "draft" : "published")}>
                        {guide.status === "published" ? "Unpublish" : "Publish"}
                      </button>
                      <button type="button" disabled={busy} className={SECONDARY_BUTTON} onClick={() => remove(guide)}>Delete</button>
                    </div>
                  </div>
                  <p className="mt-2 line-clamp-4 whitespace-pre-wrap font-body text-[13px] text-on-surface">{guide.body}</p>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
