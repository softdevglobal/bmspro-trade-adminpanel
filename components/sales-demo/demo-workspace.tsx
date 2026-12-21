"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

import { DEMO_ENQUIRY, DEMO_OWNER, DEMO_QUOTE, DEMO_SITE_NOTES, money, quoteTotals, screenForRoute, type DemoScreenId } from "@/lib/sales/demo/fixtures";
import { post } from "./api";
import { DemoGate } from "./demo-gate";
import { DemoShell, Hero, type NavEntry } from "./demo-shell";
import { Coach, Confetti, Drafting, NextUp, Spotlight, Typewriter, afterPause, motion, type NextTask } from "./guide";
import { AccountsScreen, CalendarScreen, FollowUpsScreen, InboxScreen, OverflowScreen } from "./screens";
import { Icon, Preview, Result, Task, card, field, label, primary, secondary, type Report } from "./ui";

/**
 * The practice workspace Tinara's demo link opens. Seven practice tasks with sample data, in a frame shaped like Trade's own
 * dashboard, with a guide that shows what to click next. It is its own page: it has no sign-in, reads and writes no real
 * record, and has nothing it could send a message with. Every "send" shows a preview. Only a task finished on a computer is
 * reported (through /api/demo/event) and counts as a demo.
 */
type Task = "sample_job" | "draft_reply" | "quote_draft" | "follow_up_task" | "invoice_reminder" | "reschedule_job" | "overflow_callback";
type ScreenId = "today" | DemoScreenId;

const SCREENS: { id: DemoScreenId; nav: string; icon: string; task: Task; title: string; blurb: string }[] = [
  { id: "enquiry", nav: "Enquiries", icon: "call_missed", task: "sample_job", title: "Catch a missed enquiry", blurb: "A missed call turns into an enquiry with a reply ready to go." },
  { id: "inbox", nav: "Emails", icon: "forward_to_inbox", task: "draft_reply", title: "Polish a rough reply", blurb: "Say it roughly. Get a clear, friendly reply to check and send." },
  { id: "quotes", nav: "Quotations", icon: "request_quote", task: "quote_draft", title: "Turn site notes into a quote", blurb: "Your notes become a draft quote, with any gaps flagged for you." },
  { id: "followups", nav: "Follow-ups", icon: "schedule_send", task: "follow_up_task", title: "Follow up a quiet quote", blurb: "Schedule a follow-up that stops by itself when they reply." },
  { id: "accounts", nav: "Invoices", icon: "receipt_long", task: "invoice_reminder", title: "Chase an overdue invoice", blurb: "A polite reminder, and what changes if it is paid or disputed." },
  { id: "calendar", nav: "Calendar", icon: "calendar_month", task: "reschedule_job", title: "Move a job without a clash", blurb: "Move a booking, spot the clash and approve the change." },
  { id: "overflow", nav: "Calls", icon: "phone_in_talk", task: "overflow_callback", title: "Catch the second call", blurb: "A call your team cannot take lands in a queue with an owner." },
];

export function DemoWorkspace() {
  const params = useSearchParams();
  const token = params.get("t")?.trim() ?? "";
  if (!token) return <div className="flex min-h-dvh items-center justify-center bg-background px-4">
    <div className={`${card} ${motion.pop} max-w-lg`}>
      <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-error-container text-on-error-container"><Icon name="link_off" className="text-[22px]" /></span>
      <h1 className="mt-3 font-display text-headline-sm font-semibold text-on-surface">This link is missing its code</h1>
      <p className="mt-2 font-body text-[14px] text-on-surface-variant">Open the link exactly as it was sent to you, or ask your contact for a new one.</p>
    </div>
  </div>;
  return <Experience token={token} recommended={screenForRoute(params.get("r"))} />;
}

function Experience({ token, recommended }: { token: string; recommended: DemoScreenId }) {
  const [opened, setOpened] = useState(false);
  const [screen, setScreen] = useState<ScreenId>("today");
  const [done, setDone] = useState<Partial<Record<Task, Report>>>({});

  // Tell Command Center the session started. The page width is sent so a phone is not counted as a desktop.
  useEffect(() => { if (opened) void post("/api/demo/event", { token, event: "session_started", viewportWidth: window.innerWidth }); }, [opened, token]);

  async function complete(task: Task) {
    setDone(previous => ({ ...previous, [task]: "sending" }));
    const result = await post("/api/demo/event", { token, event: "task_completed", task, viewportWidth: window.innerWidth });
    setDone(previous => ({ ...previous, [task]: result.status === 200 ? "recorded" : result.body.code === "NOT_DESKTOP" ? "not_desktop" : "failed" }));
  }

  // The recommended task first, then the rest in order. A task counts as finished here once its key button was pressed.
  const order = [recommended, ...SCREENS.map(item => item.id).filter(id => id !== recommended)];
  const finished = (id: DemoScreenId) => { const state = done[SCREENS.find(item => item.id === id)!.task]; return Boolean(state) && state !== "failed"; };
  const finishedCount = SCREENS.filter(item => finished(item.id)).length;
  const upNext = order.find(id => !finished(id)) ?? null;
  const go = (id: ScreenId) => { setScreen(id); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const nextAfter = (id: DemoScreenId): NextTask => {
    const target = order.find(other => other !== id && !finished(other));
    const meta = SCREENS.find(item => item.id === target);
    return meta ? { label: meta.nav, title: meta.title, go: () => go(meta.id) } : null;
  };

  const nav: NavEntry[] = [
    { id: "today", label: "Today", icon: "calendar_today", done: false, next: false },
    ...SCREENS.map(item => ({ id: item.id, label: item.nav, icon: item.icon, done: finished(item.id), next: item.id === upNext && screen !== item.id })),
  ];
  const meta = SCREENS.find(item => item.id === screen);
  const first = SCREENS.find(item => item.id === recommended)!;

  if (!opened) return <DemoGate token={token} recommended={{ title: first.title, icon: first.icon }} onOpened={() => afterPause(420, () => setOpened(true))} />;

  return <DemoShell nav={nav} current={screen} onPick={id => go(id as ScreenId)} progress={{ done: finishedCount, total: SCREENS.length }} owner={{ name: DEMO_OWNER.name, business: DEMO_OWNER.business }}>
    <div className="relative mx-auto max-w-6xl">
      <div className={motion.enter}>
        {meta ? <Hero icon={meta.icon} title={meta.nav} subtitle={`Practice task: ${meta.title}`} chip="Preview only" />
          : <Hero icon="waving_hand" title={`Welcome, ${DEMO_OWNER.name}`} subtitle={`${DEMO_OWNER.business} · a practice day with sample jobs, customers and invoices.`} chip="Preview only" />}

        <div hidden={screen !== "today"}><Today order={order} recommended={recommended} finished={finished} finishedCount={finishedCount} go={go} /></div>
        {SCREENS.map(item => {
          const props = { state: done[item.task] ?? "idle", onDone: () => void complete(item.task), next: nextAfter(item.id) };
          return <div key={item.id} hidden={screen !== item.id}>
            {item.id === "enquiry" ? <Enquiry {...props} /> : null}
            {item.id === "inbox" ? <InboxScreen {...props} /> : null}
            {item.id === "quotes" ? <Quotes {...props} /> : null}
            {item.id === "followups" ? <FollowUpsScreen {...props} /> : null}
            {item.id === "accounts" ? <AccountsScreen {...props} /> : null}
            {item.id === "calendar" ? <CalendarScreen {...props} /> : null}
            {item.id === "overflow" ? <OverflowScreen {...props} /> : null}
          </div>;
        })}
      </div>
    </div>
  </DemoShell>;
}

function Today({ order, recommended, finished, finishedCount, go }: {
  order: DemoScreenId[]; recommended: DemoScreenId; finished: (id: DemoScreenId) => boolean; finishedCount: number; go: (id: ScreenId) => void;
}) {
  const first = SCREENS.find(item => item.id === (order.find(id => !finished(id)) ?? recommended))!;
  const allDone = finishedCount === SCREENS.length;
  return <div className="grid gap-5">
    {allDone ? <section className={`${card} ${motion.pop} relative overflow-hidden`}>
      <Confetti />
      <div className="flex items-center gap-3"><Icon name="celebration" className="text-[30px] text-amber-500" />
        <div><h2 className="font-display text-[1.2rem] font-semibold text-on-surface">All seven tasks done</h2>
          <p className="font-body text-[14px] text-on-surface-variant">Thanks for trying BMS Pro Trade. Your BMS Pro contact will be in touch about next steps.</p></div></div>
    </section> : <section className={`${motion.fadeUp} relative overflow-hidden rounded-2xl border border-primary/25 bg-gradient-to-br from-primary/10 via-surface-container-lowest to-amber-50 p-5 shadow-sm sm:p-6`}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-xl">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2.5 py-1 font-body text-[11px] font-bold uppercase tracking-wider text-amber-800">
            <span className={motion.beacon} aria-hidden="true" />{finishedCount === 0 ? (first.id === recommended ? "Recommended for you" : "Start here") : "Keep going"}</span>
          <h2 className="mt-3 font-display text-[1.35rem] font-semibold text-on-surface">{first.title}</h2>
          <p className="mt-1 font-body text-[14px] text-on-surface-variant">{first.blurb}</p>
        </div>
        <span className={`${motion.float} hidden h-16 w-16 items-center justify-center rounded-2xl bg-on-background text-inverse-primary shadow-xl sm:flex`}><Icon name={first.icon} className="text-[32px]" /></span>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Spotlight on><button type="button" className={`${primary} px-5 py-3 text-[14px]`} onClick={() => go(first.id)}><Icon name="play_arrow" />{finishedCount === 0 ? "Start this task" : "Continue"}</button></Spotlight>
        <span className="font-body text-[13px] text-on-surface-variant">or pick any task on the left</span>
      </div>
    </section>}

    <section aria-labelledby="today-tasks">
      <div className="mb-3 flex items-end justify-between gap-2">
        <h2 id="today-tasks" className="font-display text-[1.1rem] font-semibold text-on-surface">Your practice tasks</h2>
        <span className="font-body text-[13px] font-semibold text-on-surface-variant">{finishedCount} of {SCREENS.length} done</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {order.map((id, index) => {
          const item = SCREENS.find(screen => screen.id === id)!, complete = finished(id);
          return <button key={id} type="button" onClick={() => go(id)} style={{ "--delay": `${120 + index * 70}ms` } as React.CSSProperties}
            className={`${motion.fadeUp} group flex items-start gap-3 rounded-xl border p-4 text-left transition-all duration-300 hover:-translate-y-0.5 hover:shadow-md ${complete ? "border-emerald-300 bg-emerald-50/60" : "border-outline-variant/60 bg-surface-container-lowest hover:border-primary/40"}`}>
            <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors ${complete ? "bg-emerald-500 text-white" : "bg-primary/10 text-primary group-hover:bg-primary group-hover:text-on-primary"}`}>
              <Icon name={complete ? "check" : item.icon} className="text-[20px]" /></span>
            <span className="min-w-0"><span className="block font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">{item.nav}</span>
              <span className="block font-body text-[14px] font-semibold text-on-surface">{item.title}</span>
              <span className="mt-0.5 block font-body text-[13px] text-on-surface-variant">{complete ? "Done. Open it again any time." : item.blurb}</span></span>
          </button>;
        })}
      </div>
    </section>

    <section className={`${card} ${motion.fadeUp}`} style={{ "--delay": "500ms" } as React.CSSProperties} aria-labelledby="how-it-works">
      <h2 id="how-it-works" className="font-display text-[1.05rem] font-semibold text-on-surface">How the practice works</h2>
      <ol className="mt-3 grid gap-3 sm:grid-cols-3">
        {[["ads_click", "Pick a task", "Use the menu on the left or the cards above. The one marked Next is a good place to start."],
          ["touch_app", "Follow the guide", "Each task tells you what to click, step by step, and the button glows."],
          ["visibility", "See the result", "Anything that would send shows a preview instead. Nothing real is sent or changed."]].map(([icon, title, text], index) =>
          <li key={title} className="flex gap-3 rounded-xl bg-surface-container-low p-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-on-background font-body text-[13px] font-bold text-inverse-primary">{index + 1}</span>
            <span><span className="flex items-center gap-1 font-body text-[14px] font-semibold text-on-surface"><Icon name={icon} className="text-[17px] text-primary" />{title}</span>
              <span className="mt-0.5 block font-body text-[13px] text-on-surface-variant">{text}</span></span>
          </li>)}
      </ol>
      <p className="mt-4 rounded-lg bg-surface-container-low p-3 font-body text-[13px] text-on-surface-variant"><span className="font-semibold text-on-surface">Where this fits.</span> Nothing needs to move for this demo. It uses sample data and runs on its own. It does not connect to any system you already use, and we have not said it would.</p>
    </section>
  </div>;
}

type ScreenProps = { state: Report; onDone: () => void; next: NextTask };

function Enquiry({ state, onDone, next }: ScreenProps) {
  const [step, setStep] = useState<"start" | "ringing" | "missed" | "open" | "previewed">("start");
  const coachStep = { start: 0, ringing: 0, missed: 1, open: 2, previewed: 3 }[step];
  return <Task title="Catch a missed enquiry" intro="You are on a roof and the phone rings. By the time you reach the van there is a missed call. Play the caller and watch the enquiry appear by itself."
    guide={<Coach step={coachStep} steps={["Press Play the caller and watch the phone.", "The enquiry has appeared. Click it to open it.", "Read the reply we drafted, then press Send reply."]} />}
    side={<>
      <div className="flex items-center justify-between gap-2"><h3 className="font-display text-[1.1rem] font-semibold text-on-surface">Enquiries</h3>
        {step !== "start" && step !== "ringing" ? <span className={`${motion.pop} rounded-full bg-primary px-2 py-0.5 font-body text-[11px] font-bold text-on-primary`}>1 new</span> : null}</div>

      {step === "start" ? <div className="mt-4 flex flex-col items-center rounded-xl border border-dashed border-outline-variant/70 px-4 py-8 text-center">
        <span className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant"><Icon name="phone_iphone" className="text-[28px]" /></span>
        <p className="mt-3 font-body text-[14px] text-on-surface-variant">No enquiries yet. Your phone is quiet… for now.</p>
        <div className="mt-4"><Spotlight on><button type="button" className={primary} onClick={() => { setStep("ringing"); afterPause(1800, () => setStep("missed")); }}><Icon name="call" />Play the caller</button></Spotlight></div>
      </div> : null}

      {step === "ringing" ? <div className={`${motion.pop} mt-4 flex flex-col items-center rounded-xl bg-on-background px-4 py-8 text-center text-inverse-on-surface`} role="status">
        <span className="relative flex h-16 w-16 items-center justify-center">
          <span className="absolute inset-0 animate-ping rounded-full bg-emerald-400/40 motion-reduce:animate-none" aria-hidden="true" />
          <span className={`${motion.ringing} relative flex h-16 w-16 items-center justify-center rounded-full bg-emerald-500 text-white`}><Icon name="call" className="text-[30px]" /></span>
        </span>
        <p className="mt-4 font-display text-[1.1rem] font-semibold">{DEMO_ENQUIRY.customer} is calling…</p>
        <p className="font-body text-[13px] text-inverse-on-surface/70">You are up a ladder. Nobody can pick up.</p>
      </div> : null}

      {step !== "start" && step !== "ringing" ? <div className="mt-3"><Spotlight block on={step === "missed"}><button type="button" onClick={() => setStep(current => (current === "missed" ? "open" : current))}
        className={`${motion.slideIn} flex w-full items-start gap-3 rounded-xl border border-primary/30 bg-primary/5 p-3 text-left transition-colors hover:bg-primary/10`}>
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-error-container text-on-error-container"><Icon name="call_missed" className="text-[20px]" /></span>
        <span><span className="block font-body text-[14px] font-semibold text-on-surface">{DEMO_ENQUIRY.customer}, {DEMO_ENQUIRY.suburb}</span>
          <span className="block font-body text-[13px] text-on-surface-variant">{DEMO_ENQUIRY.summary}</span>
          <span className="block font-body text-[12px] text-on-surface-variant">Missed call, {DEMO_ENQUIRY.receivedAt}. Added automatically.</span></span>
      </button></Spotlight></div> : null}

      {step === "open" || step === "previewed" ? <div className={`${motion.fadeUp} mt-4 border-t border-outline-variant/60 pt-4`}>
        <p className={label}>Their message</p>
        <p className="mt-1 font-body text-[14px] text-on-surface">{DEMO_ENQUIRY.message}</p>
        <p className={`${label} mt-4 flex items-center gap-1`}><Icon name="auto_awesome" className="text-[14px] text-primary" />Suggested reply</p>
        <p className="mt-1 rounded-lg bg-surface-container-low p-3 font-body text-[14px] text-on-surface"><Typewriter text={DEMO_ENQUIRY.suggestedReply} /></p>
        <div className="mt-3"><Spotlight on={step === "open"}><button type="button" className={primary} disabled={step === "previewed"} onClick={() => { setStep("previewed"); onDone(); }}><Icon name="send" />Send reply</button></Spotlight></div>
        {step === "previewed" ? <><Confetti /><Preview>In your real workspace this reply would go to {DEMO_ENQUIRY.customer} now.</Preview><Result state={state} retry={onDone} /><NextUp next={next} /></> : null}
      </div> : null}
    </>} />;
}

function Quotes({ state, onDone, next }: ScreenProps) {
  const [stage, setStage] = useState<"notes" | "drafting" | "drafted" | "previewed">("notes");
  const totals = quoteTotals(DEMO_QUOTE.lines);
  const coachStep = { notes: 0, drafting: 0, drafted: 1, previewed: 2 }[stage];
  return <Task title="Turn site notes into a quote" intro="You looked at the Lynbrook job and made these notes on your phone. Turn them into a draft quote, and see what still needs your price."
    guide={<Coach step={coachStep} steps={["Read the site notes, then press Draft the quote.", "Check the line marked Needs your price, then press Send quote."]} />}
    side={<>
      <h3 className="font-display text-[1.1rem] font-semibold text-on-surface">Quote {stage === "drafted" || stage === "previewed" ? DEMO_QUOTE.number : ""}</h3>
      {stage === "notes" ? <p className="mt-3 font-body text-[14px] text-on-surface-variant">No draft yet. It will appear here.</p> : null}
      {stage === "drafting" ? <Drafting label="Reading your notes and pricing the job…" /> : null}
      {stage === "drafted" || stage === "previewed" ? <div className={motion.fadeUp}>
        <p className="mt-1 font-body text-[12px] text-on-surface-variant">Sample figures for the practice job only.</p>
        <table className="mt-3 w-full font-body text-[13px]"><thead><tr className="text-left text-on-surface-variant"><th className="py-1 font-semibold">Item</th><th className="py-1 text-right font-semibold">Qty</th><th className="py-1 text-right font-semibold">Each</th><th className="py-1 text-right font-semibold">Total</th></tr></thead>
          <tbody>{DEMO_QUOTE.lines.map((line, index) => <tr key={line.description} className={`${motion.fadeUp} border-t border-outline-variant/40`} style={{ "--delay": `${index * 90}ms` } as React.CSSProperties}>
            <td className="py-1.5 text-on-surface">{line.description}</td><td className="py-1.5 text-right">{line.qty}</td><td className="py-1.5 text-right">{money(line.unit)}</td><td className="py-1.5 text-right">{money(line.qty * line.unit)}</td></tr>)}
            <tr className={`${motion.fadeUp} border-t border-amber-300 bg-amber-50`} style={{ "--delay": `${DEMO_QUOTE.lines.length * 90}ms` } as React.CSSProperties}>
              <td className="py-1.5 pl-1 text-amber-900" colSpan={4}><span className="inline-flex items-center gap-1"><Icon name="flag" className="text-[16px]" />Needs your price: switchboard check (not in your notes)</span></td></tr></tbody>
          <tfoot><tr className="border-t border-outline-variant/60"><td colSpan={3} className="py-1 text-right text-on-surface-variant">Subtotal</td><td className="py-1 text-right">{money(totals.subtotal)}</td></tr>
            <tr><td colSpan={3} className="py-1 text-right text-on-surface-variant">GST</td><td className="py-1 text-right">{money(totals.gst)}</td></tr>
            <tr><td colSpan={3} className="py-1 text-right font-semibold text-on-surface">Total</td><td className="py-1 text-right font-semibold text-on-surface">{money(totals.total)}</td></tr></tfoot></table>
        <div className="mt-3"><Spotlight on={stage === "drafted"}><button type="button" className={primary} disabled={stage === "previewed"} onClick={() => { setStage("previewed"); onDone(); }}><Icon name="send" />Send quote</button></Spotlight></div>
        {stage === "previewed" ? <><Confetti /><Preview>In your real workspace this quote would go to the customer now, after your review.</Preview><Result state={state} retry={onDone} /><NextUp next={next} /></> : null}
      </div> : null}
    </>}>
    <label className="mt-4 block"><span className={label}>Site notes (sample)</span>
      <textarea readOnly value={DEMO_SITE_NOTES} rows={5} className={`${field} bg-surface-container-low`} /></label>
    <div className="mt-3"><Spotlight on={stage === "notes"}><button type="button" className={secondary} disabled={stage !== "notes"} onClick={() => { setStage("drafting"); afterPause(1400, () => setStage("drafted")); }}><Icon name="auto_awesome" />Draft the quote</button></Spotlight></div>
  </Task>;
}
