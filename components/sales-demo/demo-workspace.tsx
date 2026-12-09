"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

import { DEMO_ENQUIRY, DEMO_OWNER, DEMO_QUOTE, DEMO_SITE_NOTES, money, quoteTotals, screenForRoute, type DemoScreenId } from "@/lib/sales/demo/fixtures";
import { AccountsScreen, CalendarScreen, FollowUpsScreen, InboxScreen, OverflowScreen } from "./screens";
import { Icon, Preview, Result, Task, card, field, label, primary, secondary, type Report } from "./ui";

/**
 * The practice workspace Tinara's demo link opens. Seven screens with sample data, shaped like Trade's own. It is its own page:
 * it has no sign-in, reads and writes no real record, and has nothing it could send a message with. Every "send" shows a preview.
 * Only a task finished on a computer is reported (through /api/demo/event) and counts as a demo.
 */
type Task = "sample_job" | "draft_reply" | "quote_draft" | "follow_up_task" | "invoice_reminder" | "reschedule_job" | "overflow_callback";

const SCREENS: { id: DemoScreenId; name: string; icon: string; task: Task }[] = [
  { id: "enquiry", name: "Enquiry", icon: "inbox", task: "sample_job" },
  { id: "inbox", name: "Inbox", icon: "mail", task: "draft_reply" },
  { id: "quotes", name: "Quotes", icon: "request_quote", task: "quote_draft" },
  { id: "followups", name: "Follow-ups", icon: "schedule_send", task: "follow_up_task" },
  { id: "accounts", name: "Accounts", icon: "receipt_long", task: "invoice_reminder" },
  { id: "calendar", name: "Calendar", icon: "calendar_month", task: "reschedule_job" },
  { id: "overflow", name: "Overflow", icon: "phone_in_talk", task: "overflow_callback" },
];

async function post(url: string, body: Record<string, unknown>): Promise<{ status: number; body: { error?: string; code?: string } }> {
  try {
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  } catch {
    return { status: 0, body: { error: "No connection. Check your internet and try again.", code: "TRY_AGAIN" } };
  }
}

export function DemoWorkspace() {
  const params = useSearchParams();
  const token = params.get("t")?.trim() ?? "";
  const [opened, setOpened] = useState(false);

  if (!token) return <Shell><Notice title="This link is missing its code" text="Open the link exactly as it was sent to you, or ask your contact for a new one." /></Shell>;
  return <Shell>{opened ? <Workspace token={token} start={screenForRoute(params.get("r"))} /> : <Gate token={token} onOpened={() => setOpened(true)} />}</Shell>;
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="min-h-dvh bg-background">
    <div className="bg-tertiary-container px-4 py-2 text-center font-body text-[13px] font-semibold text-on-tertiary-container">
      DEMO. Practice workspace with sample data. Nothing here is real and nothing is sent.
    </div>
    <div className="mx-auto max-w-5xl px-4 py-6 sm:py-10">{children}</div>
  </div>;
}

function Notice({ title, text }: { title: string; text: string }) {
  return <div className={`${card} mx-auto max-w-lg`}><h1 className="font-display text-headline-sm font-semibold text-on-surface">{title}</h1><p className="mt-2 font-body text-[14px] text-on-surface-variant">{text}</p></div>;
}

function Gate({ token, onOpened }: { token: string; onOpened: () => void }) {
  const [contact, setContact] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function open(event: React.FormEvent) {
    event.preventDefault(); if (busy) return;
    setBusy(true); setError("");
    const result = await post("/api/demo/open", { token, contact });
    setBusy(false);
    if (result.status === 200) onOpened(); else setError(result.body.error ?? "Could not open the demo.");
  }
  return <form onSubmit={open} className={`${card} mx-auto max-w-lg`}>
    <h1 className="font-display text-headline-sm font-semibold text-on-surface">Try BMS Pro Trade</h1>
    <p className="mt-2 font-body text-[14px] text-on-surface-variant">A short practice job on sample data. It takes about five minutes and works best on a computer.</p>
    <label className="mt-5 block"><span className={label}>The mobile number or email this link was sent to</span>
      <input className={field} value={contact} onChange={event => setContact(event.target.value)} autoComplete="off" required maxLength={254} placeholder="0412 345 678 or you@business.com.au" /></label>
    <p className="mt-2 font-body text-[12px] text-on-surface-variant">This keeps the link private to you. Type it exactly as we have it: a wrong entry switches the link off, and your contact will send a new one.</p>
    {error ? <p role="alert" className="mt-3 rounded-lg border border-error/30 bg-error-container/50 px-3 py-2 font-body text-[13px] text-on-error-container">{error}</p> : null}
    <div className="mt-5"><button type="submit" className={primary} disabled={busy || !contact.trim()}>{busy ? "Opening…" : "Open the demo"}</button></div>
  </form>;
}

function Workspace({ token, start }: { token: string; start: DemoScreenId }) {
  const [screen, setScreen] = useState<DemoScreenId>(start);
  const [done, setDone] = useState<Partial<Record<Task, Report>>>({});

  // Tell Command Center the session started. The page width is sent so a phone is not counted as a desktop.
  useEffect(() => { void post("/api/demo/event", { token, event: "session_started", viewportWidth: window.innerWidth }); }, [token]);

  async function complete(task: Task) {
    setDone(previous => ({ ...previous, [task]: "sending" }));
    const result = await post("/api/demo/event", { token, event: "task_completed", task, viewportWidth: window.innerWidth });
    setDone(previous => ({ ...previous, [task]: result.status === 200 ? "recorded" : result.body.code === "NOT_DESKTOP" ? "not_desktop" : "failed" }));
  }

  const current = SCREENS.find(item => item.id === screen)!;
  const props = { state: done[current.task] ?? "idle", onDone: () => void complete(current.task) };
  return <div>
    <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div><p className={label}>{DEMO_OWNER.business}</p><h1 className="font-display text-headline-sm font-semibold text-on-surface">Your practice workspace</h1></div>
      <nav className="flex flex-wrap gap-1.5" aria-label="Demo screens">{SCREENS.map(tab => <button key={tab.id} type="button" onClick={() => setScreen(tab.id)} aria-current={screen === tab.id ? "page" : undefined}
        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 font-body text-[13px] font-semibold ${screen === tab.id ? "bg-primary text-on-primary" : "border border-outline-variant/60 text-on-surface hover:bg-surface-container-low"}`}>
        <Icon name={tab.icon} />{tab.name}</button>)}</nav>
    </header>
    {screen === "enquiry" ? <Enquiry {...props} /> : null}
    {screen === "inbox" ? <InboxScreen {...props} /> : null}
    {screen === "quotes" ? <Quotes {...props} /> : null}
    {screen === "followups" ? <FollowUpsScreen {...props} /> : null}
    {screen === "accounts" ? <AccountsScreen {...props} /> : null}
    {screen === "calendar" ? <CalendarScreen {...props} /> : null}
    {screen === "overflow" ? <OverflowScreen {...props} /> : null}
  </div>;
}

function Enquiry({ state, onDone }: { state: Report; onDone: () => void }) {
  const [step, setStep] = useState<"start" | "missed" | "open" | "previewed">("start");
  return <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
    <section className={card} aria-labelledby="enq-task">
      <p className={label}>Your task</p>
      <h2 id="enq-task" className="mt-1 font-display text-[1.1rem] font-semibold text-on-surface">Catch a missed enquiry</h2>
      <p className="mt-2 font-body text-[14px] text-on-surface-variant">You are on a roof and the phone rings. By the time you reach the van there is a missed call. Press the button to play the caller and watch the enquiry appear.</p>
      <div className="mt-4"><button type="button" className={secondary} disabled={step !== "start"} onClick={() => setStep("missed")}><Icon name="call_missed" />Play the caller</button></div>
      <p className="mt-5 rounded-lg bg-surface-container-low p-3 font-body text-[13px] text-on-surface-variant"><span className="font-semibold text-on-surface">Where this fits.</span> Nothing needs to move for this demo. It uses sample data and runs on its own. It does not connect to any system you already use, and we have not said it would.</p>
    </section>
    <section className={card} aria-labelledby="enq-list">
      <h2 id="enq-list" className="font-display text-[1.1rem] font-semibold text-on-surface">Enquiries</h2>
      {step === "start" ? <p className="mt-3 font-body text-[14px] text-on-surface-variant">No enquiries yet.</p> : null}
      {step !== "start" ? <button type="button" onClick={() => setStep(current => (current === "missed" ? "open" : current))}
        className="mt-3 flex w-full items-start gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3 text-left">
        <Icon name="mark_email_unread" className="mt-0.5 text-[22px] text-primary" />
        <span><span className="block font-body text-[14px] font-semibold text-on-surface">{DEMO_ENQUIRY.customer}, {DEMO_ENQUIRY.suburb}</span>
          <span className="block font-body text-[13px] text-on-surface-variant">{DEMO_ENQUIRY.summary}</span>
          <span className="block font-body text-[12px] text-on-surface-variant">Missed call, {DEMO_ENQUIRY.receivedAt}. Added automatically.</span></span>
      </button> : null}
      {step === "missed" ? <p className="mt-3 font-body text-[13px] text-on-surface-variant">The enquiry has appeared. Click it to open it.</p> : null}
      {step === "open" || step === "previewed" ? <div className="mt-4 border-t border-outline-variant/60 pt-4">
        <p className={label}>Their message</p>
        <p className="mt-1 font-body text-[14px] text-on-surface">{DEMO_ENQUIRY.message}</p>
        <p className={`${label} mt-4`}>Suggested reply</p>
        <p className="mt-1 rounded-lg bg-surface-container-low p-3 font-body text-[14px] text-on-surface">{DEMO_ENQUIRY.suggestedReply}</p>
        <div className="mt-3"><button type="button" className={primary} disabled={step === "previewed"} onClick={() => { setStep("previewed"); onDone(); }}><Icon name="send" />Send reply</button></div>
        {step === "previewed" ? <Preview>In your real workspace this reply would go to {DEMO_ENQUIRY.customer} now.</Preview> : null}
        <Result state={state} retry={onDone} />
      </div> : null}
    </section>
  </div>;
}

function Quotes({ state, onDone }: { state: Report; onDone: () => void }) {
  const [drafted, setDrafted] = useState(false), [previewed, setPreviewed] = useState(false);
  const totals = quoteTotals(DEMO_QUOTE.lines);
  return <Task title="Turn site notes into a quote" intro="You looked at the Lynbrook job and made these notes on your phone. Press the button to turn them into a draft quote, and see what still needs your price."
    side={<>
      <h3 className="font-display text-[1.05rem] font-semibold text-on-surface">Quote {drafted ? DEMO_QUOTE.number : ""}</h3>
      {!drafted ? <p className="mt-3 font-body text-[14px] text-on-surface-variant">No draft yet.</p> : <>
        <p className="mt-1 font-body text-[12px] text-on-surface-variant">Sample figures for the practice job only.</p>
        <table className="mt-3 w-full font-body text-[13px]"><thead><tr className="text-left text-on-surface-variant"><th className="py-1 font-semibold">Item</th><th className="py-1 text-right font-semibold">Qty</th><th className="py-1 text-right font-semibold">Each</th><th className="py-1 text-right font-semibold">Total</th></tr></thead>
          <tbody>{DEMO_QUOTE.lines.map(line => <tr key={line.description} className="border-t border-outline-variant/40"><td className="py-1.5 text-on-surface">{line.description}</td><td className="py-1.5 text-right">{line.qty}</td><td className="py-1.5 text-right">{money(line.unit)}</td><td className="py-1.5 text-right">{money(line.qty * line.unit)}</td></tr>)}
            <tr className="border-t border-amber-300 bg-amber-50"><td className="py-1.5 text-amber-900" colSpan={4}>Needs your price: switchboard check (not in your notes)</td></tr></tbody>
          <tfoot><tr className="border-t border-outline-variant/60"><td colSpan={3} className="py-1 text-right text-on-surface-variant">Subtotal</td><td className="py-1 text-right">{money(totals.subtotal)}</td></tr>
            <tr><td colSpan={3} className="py-1 text-right text-on-surface-variant">GST</td><td className="py-1 text-right">{money(totals.gst)}</td></tr>
            <tr><td colSpan={3} className="py-1 text-right font-semibold text-on-surface">Total</td><td className="py-1 text-right font-semibold text-on-surface">{money(totals.total)}</td></tr></tfoot></table>
        <div className="mt-3"><button type="button" className={primary} disabled={previewed} onClick={() => { setPreviewed(true); onDone(); }}><Icon name="send" />Send quote</button></div>
        {previewed ? <Preview>In your real workspace this quote would go to the customer now, after your review.</Preview> : null}
        <Result state={state} retry={onDone} />
      </>}
    </>}>
    <label className="mt-4 block"><span className={label}>Site notes (sample)</span>
      <textarea readOnly value={DEMO_SITE_NOTES} rows={5} className={`${field} bg-surface-container-low`} /></label>
    <div className="mt-3"><button type="button" className={secondary} disabled={drafted} onClick={() => setDrafted(true)}><Icon name="auto_awesome" />Draft the quote</button></div>
  </Task>;
}
