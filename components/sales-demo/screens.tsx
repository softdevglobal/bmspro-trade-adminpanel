"use client";

import { useState } from "react";

import {
  DEMO_FOLLOW_UP_CHOICES, DEMO_FOLLOW_UP_MESSAGE, DEMO_INVOICE, DEMO_INVOICE_OUTCOMES, DEMO_INVOICE_REMINDER, DEMO_JOB, DEMO_OVERFLOW, DEMO_OWNERS,
  DEMO_POLISHED_REPLY, DEMO_ROUGH_REPLY, DEMO_STALE_QUOTE, money,
} from "@/lib/sales/demo/fixtures";
import { Coach, Confetti, Drafting, NextUp, Spotlight, afterPause, motion, type NextTask } from "./guide";
import { Icon, Preview, Result, Task, field, label, primary, secondary, type Report } from "./ui";

/**
 * The practice screens beyond Enquiry and Quotes. Each takes the task's report state, a callback for "the key click was
 * made", and where to go next. All data is sample data from fixtures.ts. Nothing here fetches, saves or sends: the key
 * button shows a preview, then reports the task finished through the callback (the workspace sends that fact to Command Center).
 */
type Props = { state: Report; onDone: () => void; next: NextTask };

/** What every screen shows once its key button was pressed. */
function Finished({ state, onDone, next, children }: Props & { children: React.ReactNode }) {
  return <><Confetti /><Preview>{children}</Preview><Result state={state} retry={onDone} /><NextUp next={next} /></>;
}

export function InboxScreen({ state, onDone, next }: Props) {
  const [rough, setRough] = useState(DEMO_ROUGH_REPLY), [stage, setStage] = useState<"rough" | "polishing" | "polished" | "sent">("rough"), [draft, setDraft] = useState(DEMO_POLISHED_REPLY);
  const coachStep = { rough: 0, polishing: 0, polished: 1, sent: 2 }[stage];
  return <Task title="Turn a rough reply into a polished one" intro="You are in the van with a message from Priya waiting. Say what you would say, as roughly as you like. See the polished draft before anything goes anywhere."
    guide={<Coach step={coachStep} steps={["Change the rough reply if you like, then press Polish my reply.", "Check the polished draft (you can edit it), then press Send reply."]} />}
    side={<>
      <div className={`${motion.slideIn} flex items-start gap-3 rounded-xl bg-surface-container-low p-3`}>
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary font-body text-[13px] font-bold text-on-primary">P</span>
        <div><p className="font-body text-[13px] font-semibold text-on-surface">Priya N. <span className="font-normal text-on-surface-variant">· 2 min ago</span></p>
          <p className="mt-0.5 font-body text-[14px] text-on-surface">Can you come Thursday afternoon to look at the ceiling?</p></div>
      </div>
      <label className="mt-4 block"><span className={label}>Your rough reply</span>
        <textarea className={field} rows={3} value={rough} onChange={event => setRough(event.target.value)} disabled={stage !== "rough"} /></label>
      <div className="mt-3"><Spotlight on={stage === "rough"}><button type="button" className={secondary} disabled={stage !== "rough" || !rough.trim()} onClick={() => { setStage("polishing"); afterPause(1300, () => setStage("polished")); }}><Icon name="auto_awesome" />Polish my reply</button></Spotlight></div>
      {stage === "polishing" ? <Drafting label="Polishing your reply…" /> : null}
      {stage === "polished" || stage === "sent" ? <div className={motion.fadeUp}>
        <label className="mt-4 block"><span className={`${label} flex items-center gap-1`}><Icon name="auto_awesome" className="text-[14px] text-primary" />Polished draft (you can edit it)</span>
          <textarea className={field} rows={4} value={draft} onChange={event => setDraft(event.target.value)} disabled={stage === "sent"} /></label>
        <div className="mt-3"><Spotlight on={stage === "polished"}><button type="button" className={primary} disabled={stage === "sent" || !draft.trim()} onClick={() => { setStage("sent"); onDone(); }}><Icon name="send" />Send reply</button></Spotlight></div>
        {stage === "sent" ? <Finished state={state} onDone={onDone} next={next}>In your real workspace this reply would go to Priya now, after your review.</Finished> : null}
      </div> : null}
    </>} />;
}

export function FollowUpsScreen({ state, onDone, next }: Props) {
  const [when, setWhen] = useState(""), [scheduled, setScheduled] = useState(false);
  const coachStep = scheduled ? 2 : when ? 1 : 0;
  return <Task title="Follow up a quote that has gone quiet" intro="The quote below has been sitting for a week. Pick when to follow up, then see exactly what would go out."
    guide={<Coach step={coachStep} steps={["Choose when to follow up from the list.", "Read what would go out, then press Schedule follow-up."]} />}
    side={<>
      <div className={`${motion.slideIn} flex items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3`}>
        <Icon name="hourglass_top" className="text-[22px] text-amber-700" />
        <div><p className="font-body text-[14px] font-semibold text-on-surface">{DEMO_STALE_QUOTE.number}, {DEMO_STALE_QUOTE.customer}</p>
          <p className="font-body text-[13px] text-on-surface-variant">{DEMO_STALE_QUOTE.status}, sent {DEMO_STALE_QUOTE.sentAgo}</p></div>
      </div>
      <label className="mt-4 block"><span className={label}>Follow up</span>
        <Spotlight block on={!when}><select className={field} value={when} onChange={event => setWhen(event.target.value)} disabled={scheduled}>
          <option value="">Choose when</option>{DEMO_FOLLOW_UP_CHOICES.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}</select></Spotlight></label>
      {when ? <div className={motion.fadeUp}>
        <p className={`${label} mt-4`}>What would go out</p>
        <p className="mt-1 rounded-lg bg-surface-container-low p-3 font-body text-[14px] text-on-surface">{DEMO_FOLLOW_UP_MESSAGE}</p>
        <p className="mt-2 flex items-start gap-1.5 font-body text-[13px] text-on-surface-variant"><Icon name="block" className="mt-0.5 text-[16px]" />It stops by itself if Priya replies or accepts the quote.</p>
        <div className="mt-3"><Spotlight on={!scheduled}><button type="button" className={primary} disabled={scheduled} onClick={() => { setScheduled(true); onDone(); }}><Icon name="schedule_send" />Schedule follow-up</button></Spotlight></div>
        {scheduled ? <Finished state={state} onDone={onDone} next={next}>In your real workspace this follow-up would be scheduled for {DEMO_FOLLOW_UP_CHOICES.find(choice => choice.id === when)?.label.toLowerCase()}.</Finished> : null}
      </div> : null}
    </>} />;
}

export function AccountsScreen({ state, onDone, next }: Props) {
  const [view, setView] = useState<"reminder" | "paid" | "disputed">("reminder"), [peeked, setPeeked] = useState(false), [sent, setSent] = useState(false);
  const coachStep = sent ? 2 : peeked ? 1 : 0;
  return <Task title="Chase an overdue invoice" intro="Open the overdue invoice, read the reminder, and see what changes if it is paid or disputed."
    guide={<Coach step={coachStep} steps={["Read the reminder, then try the If paid and If disputed tabs.", "When you are ready, press Send reminder."]} />}
    side={<>
      <div className={`${motion.slideIn} flex items-center gap-3 rounded-xl border border-error/30 bg-error-container/30 p-3`}>
        <Icon name="error" className="text-[22px] text-error" />
        <div><p className="font-body text-[14px] font-semibold text-on-surface">{DEMO_INVOICE.number}, {DEMO_INVOICE.customer}</p>
          <p className="font-body text-[13px] text-on-surface-variant">{money(DEMO_INVOICE.amount)}, due {DEMO_INVOICE.dueOn}, {DEMO_INVOICE.daysOverdue} days overdue</p></div>
      </div>
      <div className="mt-3"><Spotlight on={!peeked && !sent}><div className="flex gap-1.5 rounded-xl" role="tablist" aria-label="Invoice view">
        {([["reminder", "Reminder"], ["paid", "If paid"], ["disputed", "If disputed"]] as const).map(([id, name]) => <button key={id} type="button" role="tab" aria-selected={view === id}
          onClick={() => { setView(id); if (id !== "reminder") setPeeked(true); }} className={`rounded-lg px-3 py-1.5 font-body text-[13px] font-semibold transition-colors ${view === id ? "bg-primary text-on-primary" : "border border-outline-variant/60 text-on-surface hover:bg-surface-container-low"}`}>{name}</button>)}
      </div></Spotlight></div>
      <div key={view} className={motion.fadeUp}>
        {view === "reminder" ? <><p className={`${label} mt-4`}>Reminder</p><p className="mt-1 rounded-lg bg-surface-container-low p-3 font-body text-[14px] text-on-surface">{DEMO_INVOICE_REMINDER}</p></>
          : <p className="mt-4 rounded-lg bg-surface-container-low p-3 font-body text-[14px] text-on-surface">{DEMO_INVOICE_OUTCOMES[view]}</p>}
      </div>
      <div className="mt-3"><Spotlight on={peeked && !sent}><button type="button" className={primary} disabled={sent} onClick={() => { setSent(true); onDone(); }}><Icon name="send" />Send reminder</button></Spotlight></div>
      {sent ? <Finished state={state} onDone={onDone} next={next}>No call, message or payment was made. In your real workspace the reminder would go to Dana now.</Finished> : null}
    </>} />;
}

export function CalendarScreen({ state, onDone, next }: Props) {
  const [step, setStep] = useState<"start" | "checking" | "conflict" | "moved" | "sent">("start");
  const coachStep = { start: 0, checking: 0, conflict: 1, moved: 2, sent: 3 }[step];
  const moved = step === "moved" || step === "sent";
  return <Task title="Move a job from Wednesday to Thursday" intro="The Lynbrook job is booked for Wednesday. Move it to Thursday, check for clashes, and see what the office and the technician would see."
    guide={<Coach step={coachStep} steps={["Press Move to Thursday.", "There is a clash. Press the button to use the free time instead.", "Check what the office and the technician see, then press Approve the change."]} />}
    side={<>
      <div className={`${motion.slideIn} flex items-center gap-3 rounded-xl border p-3 transition-colors duration-500 ${moved ? "border-emerald-300 bg-emerald-50/60" : "border-outline-variant/60"}`}>
        <Icon name={moved ? "event_available" : "event"} className={`text-[22px] ${moved ? "text-emerald-600" : "text-primary"}`} />
        <div><p className="font-body text-[14px] font-semibold text-on-surface">{DEMO_JOB.title}</p>
          <p key={String(moved)} className={`${motion.fadeUp} font-body text-[13px] text-on-surface-variant`}>{moved ? `Thursday 1:00 pm (was ${DEMO_JOB.from})` : DEMO_JOB.from}, with {DEMO_JOB.technician}</p></div>
      </div>
      {step === "start" ? <div className="mt-3"><Spotlight on><button type="button" className={secondary} onClick={() => { setStep("checking"); afterPause(1000, () => setStep("conflict")); }}><Icon name="event_repeat" />Move to Thursday</button></Spotlight></div> : null}
      {step === "checking" ? <Drafting label={`Checking ${DEMO_JOB.technician}'s Thursday…`} /> : null}
      {step === "conflict" ? <div className={motion.pop}>
        <p role="alert" className="mt-3 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 font-body text-[13px] text-amber-900"><Icon name="warning" className="mt-0.5 text-[16px]" />Clash: {DEMO_JOB.conflict.title} is at {DEMO_JOB.conflict.when}. {DEMO_JOB.technician} cannot be in both places.</p>
        <div className="mt-3"><Spotlight on><button type="button" className={secondary} onClick={() => setStep("moved")}><Icon name="schedule" />Use {DEMO_JOB.free} instead</button></Spotlight></div>
      </div> : null}
      {moved ? <div className={motion.fadeUp}>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <div className="rounded-lg bg-surface-container-low p-3"><p className={`${label} flex items-center gap-1`}><Icon name="apartment" className="text-[14px]" />The office sees</p><p className="mt-1 font-body text-[13px] text-on-surface">Job moved to Thursday 1:00 pm. Customer to be told.</p></div>
          <div className="rounded-lg bg-surface-container-low p-3"><p className={`${label} flex items-center gap-1`}><Icon name="engineering" className="text-[14px]" />{DEMO_JOB.technician} sees</p><p className="mt-1 font-body text-[13px] text-on-surface">Wednesday freed up. New job on Thursday 1:00 pm.</p></div>
        </div>
        <p className="mt-3 font-body text-[13px] text-on-surface-variant">A change like this needs your approval before the customer is told.</p>
        <div className="mt-3"><Spotlight on={step === "moved"}><button type="button" className={primary} disabled={step === "sent"} onClick={() => { setStep("sent"); onDone(); }}><Icon name="task_alt" />Approve the change</button></Spotlight></div>
        {step === "sent" ? <Finished state={state} onDone={onDone} next={next}>The customer was not told and no calendar was changed.</Finished> : null}
      </div> : null}
    </>} />;
}

export function OverflowScreen({ state, onDone, next }: Props) {
  const [owner, setOwner] = useState(""), [assigned, setAssigned] = useState(false);
  const coachStep = assigned ? 2 : owner ? 1 : 0;
  return <Task title="Keep your team and catch the second call" intro="Your team is on the first call and a second one comes in. See it land in the overflow queue and choose who calls back."
    guide={<Coach step={coachStep} steps={["Choose who calls back from the list.", "Press Assign callback."]} />}
    side={<>
      <div className={`${motion.slideIn} flex items-center gap-3 rounded-xl border border-primary/30 bg-primary/5 p-3`}>
        <span className="relative flex h-10 w-10 shrink-0 items-center justify-center">
          {assigned ? null : <span className="absolute inset-0 animate-ping rounded-full bg-primary/25 motion-reduce:animate-none" aria-hidden="true" />}
          <span className="relative flex h-10 w-10 items-center justify-center rounded-full bg-primary text-on-primary"><Icon name={assigned ? "assignment_ind" : "phone_callback"} className="text-[20px]" /></span>
        </span>
        <div><p className="font-body text-[14px] font-semibold text-on-surface">{DEMO_OVERFLOW.caller}, {DEMO_OVERFLOW.at}</p>
          <p className="font-body text-[13px] text-on-surface-variant">{DEMO_OVERFLOW.note}</p></div>
      </div>
      <label className="mt-4 block"><span className={label}>Callback owner</span>
        <Spotlight block on={!owner}><select className={field} value={owner} onChange={event => setOwner(event.target.value)} disabled={assigned}>
          <option value="">Choose who calls back</option>{DEMO_OWNERS.map(name => <option key={name} value={name}>{name}</option>)}</select></Spotlight></label>
      <div className="mt-3"><Spotlight on={Boolean(owner) && !assigned}><button type="button" className={primary} disabled={!owner || assigned} onClick={() => { setAssigned(true); onDone(); }}><Icon name="assignment_ind" />Assign callback</button></Spotlight></div>
      {assigned ? <div className={motion.fadeUp}>
        <p className="mt-3 rounded-lg bg-surface-container-low p-3 font-body text-[13px] text-on-surface"><span className="font-semibold">Receipt OVF-SAMPLE-1:</span> the 10:47 am call is assigned to {owner}.</p>
        <Finished state={state} onDone={onDone} next={next}>No call was placed and nobody was notified.</Finished>
      </div> : <Result state={state} retry={onDone} />}
    </>} />;
}
