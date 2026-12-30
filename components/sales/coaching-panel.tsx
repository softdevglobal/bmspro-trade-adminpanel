"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { BookOpenCheck, CheckCircle2, CircleAlert, FlaskConical, Plus, RefreshCw, Save, ShieldAlert } from "lucide-react";
import type { CoachingTranscriptSeed } from "./call-history";
import { Icon, inputClass, labelClass, primaryButtonClass, secondaryButtonClass, type SalesApi } from "./sales-shared";

type TestCase = { scenario: string; mustInclude: string[]; mustAvoid: string[] };
type TestCaseResult = { scenario: string; response: string; missing: string[]; forbidden: string[]; passed: boolean };
type TestResult = { passed: boolean; model: string; runAt: string; revision: number; cases: TestCaseResult[] };
type Lesson = {
  id: string; lessonId: string; version: number; revision: number; title: string; sourceRef: string;
  consentRef: string; consentConfirmed: boolean; excerpt: string | null; issue: string; lesson: string; testCase: TestCase;
  testResult: TestResult | null; testedRevision: number | null; state: "draft" | "published" | "archived";
  createdBy: string; updatedBy: string; approvedBy: string | null; createdAt: string; updatedAt: string; publishedAt: string | null;
};
type Overview = { lessons: Lesson[]; recordingReady: boolean; viewerId: string };
type Input = { title: string; sourceRef: string; consentRef: string; consentConfirmed: boolean; excerpt: string; issue: string; lesson: string; testCase: TestCase };
type FormState = {
  title: string; sourceRef: string; consentRef: string; consentConfirmed: boolean; excerpt: string;
  issue: string; lesson: string; scenario: string; mustInclude: string; mustAvoid: string;
};

const blankForm = (): FormState => ({ title: "", sourceRef: "", consentRef: "", consentConfirmed: false, excerpt: "", issue: "", lesson: "", scenario: "", mustInclude: "", mustAvoid: "" });
const formFrom = (row: Lesson): FormState => ({ title: row.title, sourceRef: row.sourceRef, consentRef: row.consentRef, consentConfirmed: row.consentConfirmed,
  excerpt: row.excerpt ?? "", issue: row.issue, lesson: row.lesson, scenario: row.testCase.scenario,
  mustInclude: row.testCase.mustInclude.join("\n"), mustAvoid: row.testCase.mustAvoid.join("\n") });
const lines = (value: string) => value.split("\n").map(line => line.trim()).filter(Boolean);
const dateTime = (value: string | null) => value ? new Date(value).toLocaleString() : "—";
const status = (row: Lesson) => row.state === "published" ? "Published" : row.testResult?.passed && row.testedRevision === row.revision ? "Test passed · awaiting review" : row.testResult && row.testedRevision === row.revision ? "Test failed" : "Draft · needs test";

function toInput(form: FormState): Input {
  return { title: form.title.trim(), sourceRef: form.sourceRef.trim(), consentRef: form.consentRef.trim(), consentConfirmed: form.consentConfirmed,
    excerpt: form.excerpt, issue: form.issue, lesson: form.lesson,
    testCase: { scenario: form.scenario, mustInclude: lines(form.mustInclude), mustAvoid: lines(form.mustAvoid) } };
}

export function SalesCoachingPanel({ api, onOpenCallHistory, seed, onSeedConsumed }: { api: SalesApi; onOpenCallHistory: () => void; seed: CoachingTranscriptSeed | null; onSeedConsumed: () => void }) {
  const [overview, setOverview] = useState<Overview | null>(null), [selected, setSelected] = useState<Lesson | null>(null);
  const [form, setForm] = useState<FormState>(blankForm), [editing, setEditing] = useState(false), [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");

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
      setNotice("Draft saved. Run its test before requesting review.");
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

  async function runTest() {
    if (!selected || selected.state !== "draft" || dirty) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await api.coaching(`drafts/${selected.id}/test`, { method: "POST", body: JSON.stringify({ expectedRevision: selected.revision }) }) as { lesson: Lesson };
      setSelected(result.lesson); setForm(formFrom(result.lesson)); upsert(result.lesson);
      setNotice(result.lesson.testResult?.passed ? "All required phrases appeared and no blocked phrase appeared." : "The test failed. Adjust the lesson or test, save, and run it again.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The coaching test did not complete."); }
    finally { setBusy(false); }
  }

  async function publish() {
    if (!selected || selected.state !== "draft" || dirty) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await api.coaching(`drafts/${selected.id}/publish`, { method: "POST", body: JSON.stringify({ expectedRevision: selected.revision }) }) as { lesson: Lesson };
      setSelected(result.lesson); setForm(formFrom(result.lesson)); setEditing(false); upsert(result.lesson);
      setNotice("Lesson approved and published to the Coaching library.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not publish this lesson."); }
    finally { setBusy(false); }
  }

  const passed = Boolean(selected?.testResult?.passed && selected.testedRevision === selected.revision && selected.testResult.revision === selected.revision);
  const author = Boolean(selected && overview && selected.createdBy === overview.viewerId);
  const field = (label: string, key: keyof FormState, props: { rows?: number; maxLength?: number; placeholder?: string; required?: boolean } = {}) => {
    const base = <><span className={labelClass}>{label}</span>{props.rows
      ? <textarea rows={props.rows} maxLength={props.maxLength} className={inputClass} disabled={!editing || busy} value={form[key] as string} placeholder={props.placeholder} required={props.required} onChange={event => update(key, event.target.value)} />
      : <input maxLength={props.maxLength} className={inputClass} disabled={!editing || busy} value={form[key] as string} placeholder={props.placeholder} required={props.required} onChange={event => update(key, event.target.value)} />}</>;
    return <label className="block min-w-0">{base}</label>;
  };
  const hasExcerpt = Boolean(form.excerpt.trim());
  const testReady = form.title.trim().length >= 3 && form.lesson.trim().length >= 20
    && form.scenario.trim().length >= 8 && lines(form.mustInclude).some(phrase => phrase.length >= 2)
    && (!hasExcerpt || Boolean(overview?.recordingReady && form.consentRef.trim() && form.consentConfirmed));

  return <section aria-labelledby="sales-coaching-title" className="space-y-4">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex items-start gap-3"><span className="mt-0.5 flex h-10 w-10 items-center justify-center rounded-xl bg-primary-fixed text-primary"><BookOpenCheck className="h-5 w-5" /></span><div>
        <h2 id="sales-coaching-title" className="font-display text-[18px] font-semibold text-on-surface">Sales Agent Coaching</h2>
        <p className="mt-1 max-w-3xl font-body text-[13px] text-on-surface-variant">Create a lesson with or without a call excerpt, test it, and have a second Trade super admin approve it.</p>
      </div></div>
      <div className="flex flex-wrap gap-2"><button type="button" className={secondaryButtonClass} disabled={loading || busy} onClick={() => void load()}><RefreshCw className="h-4 w-4" />Refresh</button>
        <button type="button" className={secondaryButtonClass} onClick={onOpenCallHistory}>Open recordings &amp; responses</button>
        <button type="button" className={primaryButtonClass} onClick={newLesson} disabled={busy}><Plus className="h-4 w-4" />New lesson</button></div>
    </header>

    {overview && !overview.recordingReady && <div role="status" className="flex gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 font-body text-[13px] text-amber-950"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" /><p>You can create and save lessons without a transcript. Call excerpts are locked until Compliance approval is recorded in the backend with <code>AI_SALES_RECORDING_MODE=on</code> and <code>AI_SALES_RECORDING_APPROVAL_REF</code>.</p></div>}
    <div className="rounded-xl border border-outline-variant/60 bg-surface-container-low p-3 font-body text-[12px] text-on-surface-variant">All fields are optional when saving a draft. To test it, add a title, lesson guidance, a synthetic customer scenario and at least one required phrase. If you attach a call excerpt, check caller consent, enter its evidence reference, and remove names, business names and addresses. Excerpts are stored for review but are not sent to the test model.</div>
    {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 font-body text-[13px] text-rose-800">{error}</div>}
    {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 font-body text-[13px] text-emerald-800">{notice}</div>}

    <div className="grid gap-4 xl:grid-cols-[18rem_minmax(0,1fr)]">
      <section className="rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4">
        <h3 className="font-display text-[14px] font-semibold text-on-surface">Lessons</h3>
        <p className="mt-1 font-body text-[12px] text-on-surface-variant">A passing test and a different reviewer are required to publish.</p>
        {loading ? <p role="status" className="mt-3 text-sm text-on-surface-variant">Loading lessons…</p> : null}
        {!loading && !overview?.lessons.length ? <p className="mt-3 text-sm text-on-surface-variant">No coaching lessons yet.</p> : null}
        <ul className="mt-3 space-y-2">{overview?.lessons.map(row => <li key={row.id}><button type="button" onClick={() => choose(row)} className={`w-full rounded-lg border p-3 text-left transition hover:bg-surface-container-low ${selected?.id === row.id ? "border-primary bg-primary/5" : "border-outline-variant/60"}`}>
          <span className="block truncate font-body text-[13px] font-semibold text-on-surface">{row.title || "Untitled draft"}</span><span className="mt-1 block font-body text-[11px] text-on-surface-variant">v{row.version} · {status(row)}</span><span className="mt-1 block font-body text-[11px] text-on-surface-variant">Updated {dateTime(row.updatedAt)}</span>
        </button></li>)}</ul>
      </section>

      <section className="min-w-0 rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4 sm:p-5">
        <div className="mb-4"><h3 className="font-display text-[15px] font-semibold text-on-surface">{selected ? `${selected.state === "published" ? "Published lesson" : "Lesson draft"} · v${selected.version}` : editing ? "New lesson draft" : "Choose a lesson"}</h3><p className="mt-1 font-body text-[12px] text-on-surface-variant">{selected ? `${selected.sourceRef ? `Call reference ${selected.sourceRef}` : "No call reference"} · ${selected.state === "published" ? `approved by ${selected.approvedBy ?? "—"}` : `revision ${selected.revision}`}` : "A coaching lesson captures one mistake and the safe response Tinara should give next time."}</p></div>
        {selected?.state === "published" && !editing ? <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-variant/60 bg-surface-container-low p-3"><p className="font-body text-[12px] text-on-surface-variant">Published {dateTime(selected.publishedAt)} · approved by {selected.approvedBy ?? "—"}{!selected.excerpt ? " · excerpt removed after approval" : ""}</p><button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => void makeVersion(selected)}><Plus className="h-4 w-4" />Create new version</button></div> : null}
        {!editing && !selected ? <p className="rounded-lg border border-dashed border-outline-variant/60 p-6 text-center font-body text-[13px] text-on-surface-variant">Select a lesson or choose New lesson.</p> : null}
        {(editing || selected) && <form className="space-y-3" onSubmit={event => void save(event)}>
          <div className="grid gap-3 md:grid-cols-2">{field("Lesson title (optional)", "title", { maxLength: 120, placeholder: "Answer questions about plan billing" })}{field("Internal call reference (optional)", "sourceRef", { maxLength: 100, placeholder: "Call reference ID" })}</div>
          {field("Consent evidence reference (needed with excerpt)", "consentRef", { maxLength: 120, placeholder: "Internal consent record reference", required: hasExcerpt })}
          {field("De-identified call excerpt (optional)", "excerpt", { rows: 6, maxLength: 10000, placeholder: "Review an imported transcript, correct speech errors, and remove identifying details." })}
          {selected?.state === "published" && !selected.excerpt ? <p className="text-xs text-on-surface-variant">The excerpt was removed after approval. Add a newly consented excerpt if you create another version.</p> : null}
          {field("What went wrong? (optional)", "issue", { rows: 2, maxLength: 400, placeholder: "Describe the incorrect or unhelpful answer." })}
          {field("Proposed lesson (optional in draft)", "lesson", { rows: 3, maxLength: 1200, placeholder: "Write the verified behaviour Tinara should follow." })}

          <div className="rounded-xl border border-outline-variant/60 p-4">
            <div className="mb-3 flex items-start gap-2"><FlaskConical className="mt-0.5 h-4 w-4 text-primary" /><div><h4 className="font-body text-[13px] font-semibold text-on-surface">Test this lesson</h4><p className="mt-1 font-body text-[11px] text-on-surface-variant">One sandbox model request. Add a scenario and at least one required phrase when you are ready to test. It does not call a customer or change live Tinara.</p></div></div>
            {field("Synthetic customer scenario (optional)", "scenario", { rows: 2, maxLength: 600, placeholder: "A customer asks…" })}
            <div className="mt-3 grid gap-3 md:grid-cols-2">{field("Must include · one phrase per line (optional)", "mustInclude", { rows: 3, placeholder: "ask the team to confirm" })}{field("Must avoid · one phrase per line (optional)", "mustAvoid", { rows: 3, placeholder: "Optional" })}</div>
          </div>
          {editing && hasExcerpt && <label className="flex items-start gap-2 rounded-lg border border-outline-variant/60 p-3 font-body text-[12px] text-on-surface"><input type="checkbox" checked={form.consentConfirmed} disabled={busy} onChange={event => update("consentConfirmed", event.target.checked)} className="mt-0.5" /><span>I checked caller consent and removed names and contact details from this excerpt.</span></label>}

          {selected?.testResult && selected.testedRevision === selected.revision ? <div className={`rounded-lg border p-3 ${selected.testResult.passed ? "border-emerald-200 bg-emerald-50" : "border-amber-200 bg-amber-50"}`}>
            <div className="flex items-center gap-2 font-body text-[13px] font-semibold">{selected.testResult.passed ? <CheckCircle2 className="h-4 w-4 text-emerald-700" /> : <CircleAlert className="h-4 w-4 text-amber-800" />}{selected.testResult.passed ? "Test passed" : "Test failed"} · {selected.testResult.model}</div>
            {selected.testResult.cases.map((test, index) => <div key={`${index}-${test.scenario}`} className="mt-2 space-y-1 font-body text-[12px] text-on-surface"><p><strong>Scenario:</strong> {test.scenario}</p><p className="whitespace-pre-wrap"><strong>Generated answer:</strong> {test.response}</p>{test.missing.length ? <p className="text-amber-900">Missing: {test.missing.join(", ")}</p> : null}{test.forbidden.length ? <p className="text-amber-900">Blocked phrase used: {test.forbidden.join(", ")}</p> : null}</div>)}
          </div> : null}
          <div className="flex flex-wrap items-center gap-2">
            {editing && <button type="submit" className={primaryButtonClass} disabled={busy}><Save className="h-4 w-4" />{busy ? "Saving…" : "Save draft"}</button>}
            {selected?.state === "draft" && <button type="button" className={secondaryButtonClass} onClick={() => void runTest()} disabled={busy || dirty || !testReady}><FlaskConical className="h-4 w-4" />{busy ? "Testing…" : dirty ? "Save changes before testing" : testReady ? "Run test" : "Complete test fields first"}</button>}
            {selected?.state === "draft" && passed && <button type="button" className={primaryButtonClass} onClick={() => void publish()} disabled={busy || dirty || author}>{author ? "Second reviewer required" : busy ? "Publishing…" : "Approve and publish"}</button>}
            {selected?.state === "draft" && passed && author ? <span className="font-body text-[11px] text-on-surface-variant">A different Trade super admin must publish it.</span> : null}
          </div>
          {selected?.state === "draft" && selected.testResult?.passed && !passed ? <p className="font-body text-[11px] text-amber-900">This result belongs to an older draft revision. Save and run the test again.</p> : null}
        </form>}
      </section>
    </div>
  </section>;
}
