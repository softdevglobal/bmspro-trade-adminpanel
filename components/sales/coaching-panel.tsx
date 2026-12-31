"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { BookOpenCheck, Plus, RefreshCw, Save, ShieldAlert, Trash2 } from "lucide-react";
import { DeleteConfirmModal } from "@/components/delete-confirm-modal";
import type { CoachingTranscriptSeed } from "./call-history";
import { Icon, inputClass, labelClass, primaryButtonClass, secondaryButtonClass, type SalesApi } from "./sales-shared";

type Lesson = {
  id: string; lessonId: string; version: number; revision: number; title: string; sourceRef: string;
  consentRef: string; consentConfirmed: boolean; excerpt: string | null; issue: string; lesson: string; state: "draft" | "published" | "archived";
  createdBy: string; updatedBy: string; publishedBy: string | null; createdAt: string; updatedAt: string; publishedAt: string | null;
};
type Overview = { lessons: Lesson[]; recordingReady: boolean; viewerId: string };
type Input = { title: string; sourceRef: string; consentRef: string; consentConfirmed: boolean; excerpt: string; issue: string; lesson: string };
type FormState = {
  title: string; sourceRef: string; consentRef: string; consentConfirmed: boolean; excerpt: string;
  issue: string; lesson: string;
};

const blankForm = (): FormState => ({ title: "", sourceRef: "", consentRef: "", consentConfirmed: false, excerpt: "", issue: "", lesson: "" });
const formFrom = (row: Lesson): FormState => ({ title: row.title, sourceRef: row.sourceRef, consentRef: row.consentRef, consentConfirmed: row.consentConfirmed,
  excerpt: row.excerpt ?? "", issue: row.issue, lesson: row.lesson });
const dateTime = (value: string | null) => value ? new Date(value).toLocaleString() : "—";
const status = (row: Lesson) => row.state === "archived" ? "Archived" : row.state === "published" ? "Published" : "Draft";

function toInput(form: FormState): Input {
  return { title: form.title.trim(), sourceRef: form.sourceRef.trim(), consentRef: form.consentRef.trim(), consentConfirmed: form.consentConfirmed,
    excerpt: form.excerpt, issue: form.issue, lesson: form.lesson };
}

export function SalesCoachingPanel({ api, onOpenCallHistory, seed, onSeedConsumed }: { api: SalesApi; onOpenCallHistory: () => void; seed: CoachingTranscriptSeed | null; onSeedConsumed: () => void }) {
  const [overview, setOverview] = useState<Overview | null>(null), [selected, setSelected] = useState<Lesson | null>(null);
  const [form, setForm] = useState<FormState>(blankForm), [editing, setEditing] = useState(false), [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Lesson | null>(null), [showArchived, setShowArchived] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const data = await api.coaching("") as Overview;
      setOverview(data);
      setSelected(current => current ? data.lessons.find(row => row.id === current.id) ?? null : null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load coaching lessons."); }
    finally { setLoading(false); }
  }, [api]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (selected && !editing) setForm(formFrom(selected)); else if (!selected && !editing) setForm(blankForm()); }, [selected, editing]);
  useEffect(() => {
    if (!seed) return;
    setSelected(null);
    setForm({ ...blankForm(), sourceRef: seed.sourceRef, excerpt: seed.excerpt });
    setEditing(true);
    setDirty(true);
    setError("");
    setNotice(seed.truncated ? "Transcript copied into a new unsaved draft and shortened to 10,000 characters. Review the full call, remove identifying details, and add consent evidence before saving." : "Transcript copied into a new unsaved draft. Review speech errors and remove identifying details. Add consent evidence only if you keep this excerpt.");
    onSeedConsumed();
  }, [seed, onSeedConsumed]);

  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm(current => {
      const next: FormState = { ...current, [key]: value };
      if (key === "excerpt" && typeof value === "string" && !value.trim()) next.consentConfirmed = false;
      return next;
    });
    setDirty(true); setNotice("");
  }
  function upsert(row: Lesson) { setOverview(current => current ? { ...current, lessons: [row, ...current.lessons.filter(item => item.id !== row.id)] } : current); }
  function choose(row: Lesson) { setSelected(row); setForm(formFrom(row)); setEditing(row.state === "draft"); setDirty(false); setNotice(""); setError(""); }
  function newLesson() { setSelected(null); setForm(blankForm()); setEditing(true); setDirty(true); setNotice(""); setError(""); }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (form.excerpt.trim() && !overview?.recordingReady) { setError("Call excerpts are locked until Compliance approval is enabled. Clear the excerpt to save this lesson without a call transcript."); return; }
    if (form.excerpt.trim() && !form.consentRef.trim()) { setError("Add the consent evidence reference, or clear the call excerpt to save without it."); return; }
    if (form.excerpt.trim() && !form.consentConfirmed) { setError("Confirm that caller consent was checked and identifying details were removed, or clear the call excerpt."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const input = toInput(form);
      const result = selected?.state === "draft"
        ? await api.coaching(`drafts/${selected.id}`, { method: "PUT", body: JSON.stringify({ expectedRevision: selected.revision, input }) }) as { lesson: Lesson }
        : await api.coaching("drafts", { method: "POST", body: JSON.stringify(input) }) as { lesson: Lesson };
      setSelected(result.lesson); setForm(formFrom(result.lesson)); setEditing(true); setDirty(false); upsert(result.lesson);
      setNotice("Draft saved. You can send it to the Training Centre when it is ready.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save the coaching draft."); }
    finally { setBusy(false); }
  }

  async function makeVersion(row: Lesson) {
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await api.coaching(`lessons/${row.lessonId}/new-version`, { method: "POST" }) as { lesson: Lesson };
      setSelected(result.lesson); setForm(formFrom(result.lesson)); setEditing(true); setDirty(false); upsert(result.lesson);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not create a new lesson version."); }
    finally { setBusy(false); }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await api.coaching(`lessons/${deleteTarget.id}`, { method: "DELETE" });
      setOverview(current => current ? { ...current, lessons: current.lessons.filter(row => row.id !== deleteTarget.id) } : current);
      setNotice("Lesson permanently deleted. Its deletion event remains in the audit history.");
      if (selected?.id === deleteTarget.id) { setSelected(null); setEditing(false); setDirty(false); }
      setDeleteTarget(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not delete this coaching lesson.");
      setDeleteTarget(null);
    } finally { setBusy(false); }
  }

  async function publish() {
    if ((selected && selected.state !== "draft") || sendDisabledReason) return;
    setBusy(true); setError(""); setNotice("");
    let draft = selected?.state === "draft" ? selected : null;
    try {
      if (!draft) {
        const created = await api.coaching("drafts", { method: "POST", body: JSON.stringify(toInput(form)) }) as { lesson: Lesson };
        draft = created.lesson;
      } else if (dirty) {
        const saved = await api.coaching(`drafts/${draft.id}`, { method: "PUT", body: JSON.stringify({ expectedRevision: draft.revision, input: toInput(form) }) }) as { lesson: Lesson };
        draft = saved.lesson;
      }
      const result = await api.coaching(`drafts/${draft.id}/publish`, { method: "POST", body: JSON.stringify({ expectedRevision: draft.revision }) }) as { lesson: Lesson };
      setSelected(result.lesson); setForm(formFrom(result.lesson)); setEditing(false); upsert(result.lesson);
      setNotice("Lesson sent to Training Centre. A super admin can publish it to Tinara there.");
    } catch (cause) {
      if (draft) { setSelected(draft); setForm(formFrom(draft)); setEditing(true); setDirty(false); upsert(draft); }
      setError(cause instanceof Error ? cause.message : "Could not send this lesson to the Training Centre.");
    }
    finally { setBusy(false); }
  }

  const field = (label: string, key: keyof FormState, props: { rows?: number; maxLength?: number; placeholder?: string; required?: boolean } = {}) => {
    const base = <><span className={labelClass}>{label}</span>{props.rows
      ? <textarea rows={props.rows} maxLength={props.maxLength} className={inputClass} disabled={!editing || busy} value={form[key] as string} placeholder={props.placeholder} required={props.required} onChange={event => update(key, event.target.value)} />
      : <input maxLength={props.maxLength} className={inputClass} disabled={!editing || busy} value={form[key] as string} placeholder={props.placeholder} required={props.required} onChange={event => update(key, event.target.value)} />}</>;
    return <label className="block min-w-0">{base}</label>;
  };
  const hasExcerpt = Boolean(form.excerpt.trim());
  const sendDisabledReason = form.title.trim().length < 3
    ? "Add a lesson title of at least 3 characters."
    : form.lesson.trim().length < 20
      ? "Add at least 20 characters of lesson guidance."
      : "";

  return <section aria-labelledby="sales-coaching-title" className="space-y-4">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex items-start gap-3"><span className="mt-0.5 flex h-10 w-10 items-center justify-center rounded-xl bg-primary-fixed text-primary"><BookOpenCheck className="h-5 w-5" /></span><div>
        <h2 id="sales-coaching-title" className="font-display text-[18px] font-semibold text-on-surface">Sales Agent Coaching</h2>
        <p className="mt-1 max-w-3xl font-body text-[13px] text-on-surface-variant">Create a lesson with or without a call excerpt, then send it to the Command Center Training Centre. A super admin can publish it to Tinara from there.</p>
      </div></div>
      <div className="flex flex-wrap gap-2"><button type="button" className={secondaryButtonClass} disabled={loading || busy} onClick={() => void load()}><RefreshCw className="h-4 w-4" />Refresh</button>
        <button type="button" className={secondaryButtonClass} onClick={onOpenCallHistory}>Open recordings &amp; responses</button>
        <button type="button" className={primaryButtonClass} onClick={newLesson} disabled={busy}><Plus className="h-4 w-4" />New lesson</button></div>
    </header>

    {overview && !overview.recordingReady && <div role="status" className="flex gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 font-body text-[13px] text-amber-950"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" /><p>You can create and save lessons without a transcript. Call excerpts are locked until Compliance approval is recorded in the backend with <code>AI_SALES_RECORDING_MODE=on</code> and <code>AI_SALES_RECORDING_APPROVAL_REF</code>.</p></div>}
    <div className="rounded-xl border border-outline-variant/60 bg-surface-container-low p-3 font-body text-[12px] text-on-surface-variant">All fields are optional when saving a draft. Send a completed lesson to the Command Center Training Centre to publish it to Tinara. If you attach a call excerpt, check caller consent, enter its evidence reference, and remove names, business names and addresses.</div>
    {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 font-body text-[13px] text-rose-800">{error}</div>}
    {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 font-body text-[13px] text-emerald-800">{notice}</div>}

    <div className="grid gap-4 xl:grid-cols-[18rem_minmax(0,1fr)]">
      <section className="rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4">
        <h3 className="font-display text-[14px] font-semibold text-on-surface">Lessons</h3>
        <div className="mt-1 flex items-center justify-between gap-2"><p className="font-body text-[12px] text-on-surface-variant">Send completed drafts to Training Centre for publication to Tinara.</p><button type="button" className="shrink-0 font-body text-[11px] font-semibold text-primary underline" onClick={() => { const next = !showArchived; setShowArchived(next); if (!next && selected?.state === "archived") setSelected(null); }}>{showArchived ? "Hide archived" : "Show archived"}</button></div>
        {loading ? <p role="status" className="mt-3 text-sm text-on-surface-variant">Loading lessons…</p> : null}
        {!loading && !(overview?.lessons.filter(row => showArchived || row.state !== "archived").length) ? <p className="mt-3 text-sm text-on-surface-variant">No coaching lessons yet.</p> : null}
        <ul className="mt-3 space-y-2">{overview?.lessons.filter(row => showArchived || row.state !== "archived").map(row => <li key={row.id} className={`flex items-start gap-1 rounded-lg border p-2 ${selected?.id === row.id ? "border-primary bg-primary/5" : "border-outline-variant/60"}`}>
          <button type="button" onClick={() => choose(row)} className="min-w-0 flex-1 rounded-md p-1 text-left transition hover:bg-surface-container-low">
            <span className="block truncate font-body text-[13px] font-semibold text-on-surface">{row.title || "Untitled draft"}</span><span className="mt-1 block font-body text-[11px] text-on-surface-variant">v{row.version} · {status(row)}</span><span className="mt-1 block font-body text-[11px] text-on-surface-variant">Updated {dateTime(row.updatedAt)}</span>
          </button>
          <button type="button" className="mt-1 inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 font-body text-[11px] font-semibold text-error hover:bg-error-container/40" aria-label={`Delete ${row.title || "untitled lesson"}`} title="Delete lesson permanently" disabled={busy} onClick={() => setDeleteTarget(row)}><Trash2 className="h-3.5 w-3.5" />Delete</button>
        </li>)}</ul>
      </section>

      <section className="min-w-0 rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4 sm:p-5">
        <div className="mb-4"><h3 className="font-display text-[15px] font-semibold text-on-surface">{selected ? `${selected.state === "published" ? "Published lesson" : selected.state === "archived" ? "Archived lesson" : "Lesson draft"} · v${selected.version}` : editing ? "New lesson draft" : "Choose a lesson"}</h3><p className="mt-1 font-body text-[12px] text-on-surface-variant">{selected ? `${selected.sourceRef ? `Call reference ${selected.sourceRef}` : "No call reference"} · ${selected.state === "published" ? `published by ${selected.publishedBy ?? "—"}` : `revision ${selected.revision}`}` : "A coaching lesson captures one mistake and the safe response Tinara should give next time."}</p></div>
        {selected?.state === "archived" ? <p className="mb-3 rounded-lg border border-outline-variant/60 bg-surface-container-low p-3 font-body text-[12px] text-on-surface-variant">This lesson is archived and cannot be published again. Create a new version to send updated guidance.</p> : null}
        {(selected?.state === "published" || selected?.state === "archived") && !editing ? <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-variant/60 bg-surface-container-low p-3"><p className="font-body text-[12px] text-on-surface-variant">{selected.state === "published" ? `Published ${dateTime(selected.publishedAt)} · published by ${selected.publishedBy ?? "—"}` : `Archived · last updated ${dateTime(selected.updatedAt)}`}{!selected.excerpt ? " · excerpt removed after publication" : ""}</p><button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => void makeVersion(selected)}><Plus className="h-4 w-4" />Create new version</button></div> : null}
        {!editing && !selected ? <p className="rounded-lg border border-dashed border-outline-variant/60 p-6 text-center font-body text-[13px] text-on-surface-variant">Select a lesson or choose New lesson.</p> : null}
        {(editing || selected) && <form className="space-y-3" onSubmit={event => void save(event)}>
          <div className="grid gap-3 md:grid-cols-2">{field("Lesson title (optional in draft; required to send)", "title", { maxLength: 120, placeholder: "Answer questions about plan billing" })}{field("Internal call reference (optional)", "sourceRef", { maxLength: 100, placeholder: "Call reference ID" })}</div>
          {field("Consent evidence reference (needed with excerpt)", "consentRef", { maxLength: 120, placeholder: "Internal consent record reference", required: hasExcerpt })}
          {field("De-identified call excerpt (optional)", "excerpt", { rows: 6, maxLength: 10000, placeholder: "Review an imported transcript, correct speech errors, and remove identifying details." })}
          {selected?.state === "published" && !selected.excerpt ? <p className="text-xs text-on-surface-variant">The excerpt was removed after publication. Add a newly consented excerpt if you create another version.</p> : null}
          {field("What went wrong? (optional)", "issue", { rows: 2, maxLength: 400, placeholder: "Describe the incorrect or unhelpful answer." })}
          {field("Proposed lesson (optional in draft)", "lesson", { rows: 3, maxLength: 1200, placeholder: "Write the verified behaviour Tinara should follow." })}

          {editing && hasExcerpt && <label className="flex items-start gap-2 rounded-lg border border-outline-variant/60 p-3 font-body text-[12px] text-on-surface"><input type="checkbox" checked={form.consentConfirmed} disabled={busy} onChange={event => update("consentConfirmed", event.target.checked)} className="mt-0.5" /><span>I checked caller consent and removed names and contact details from this excerpt.</span></label>}

          <div className="flex flex-wrap items-center gap-2">
            {editing && <button type="submit" className={primaryButtonClass} disabled={busy}><Save className="h-4 w-4" />{busy ? "Saving…" : "Save draft"}</button>}
            {editing && (!selected || selected.state === "draft") && <button type="button" className={primaryButtonClass} onClick={() => void publish()} disabled={busy || Boolean(sendDisabledReason)}>{busy ? "Sending…" : "Send to Training Centre"}</button>}
          </div>
          {editing && (!selected || selected.state === "draft") && sendDisabledReason && <p className="font-body text-[11px] text-on-surface-variant">To send this lesson: {sendDisabledReason}</p>}
        </form>}
      </section>
    </div>
    <DeleteConfirmModal
      open={deleteTarget !== null}
      title="Delete lesson permanently?"
      description={deleteTarget?.state === "published" ? "This permanently deletes the published lesson, removes it from Tinara instructions, and deletes its Training Centre rollout. A deletion event remains in the audit history. This cannot be undone." : "This permanently deletes the lesson and keeps a deletion event in the audit history. This cannot be undone."}
      confirmLabel="Delete permanently"
      cancelLabel="Keep lesson"
      onCancel={() => { if (!busy) setDeleteTarget(null); }}
      onConfirm={() => void confirmDelete()}
      isLoading={busy}
    />
  </section>;
}
