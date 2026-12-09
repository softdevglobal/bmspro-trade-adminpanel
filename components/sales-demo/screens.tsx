"use client";

import { useState } from "react";

import {
  DEMO_FOLLOW_UP_CHOICES, DEMO_FOLLOW_UP_MESSAGE, DEMO_INVOICE, DEMO_INVOICE_OUTCOMES, DEMO_INVOICE_REMINDER, DEMO_JOB, DEMO_OVERFLOW, DEMO_OWNERS,
  DEMO_POLISHED_REPLY, DEMO_ROUGH_REPLY, DEMO_STALE_QUOTE, money,
} from "@/lib/sales/demo/fixtures";
import { Icon, Preview, Result, Task, field, label, primary, secondary, type Report } from "./ui";

/**
 * The practice screens beyond Enquiry and Quotes. Each takes the task's report state and a callback for "the key click was made".
 * All data is sample data from fixtures.ts. Nothing here fetches, saves or sends: the key button shows a preview, then reports
 * the task finished through the callback (the workspace sends that fact to Command Center).
 */
type Props = { state: Report; onDone: () => void };

export function InboxScreen({ state, onDone }: Props) {
  const [rough, setRough] = useState(DEMO_ROUGH_REPLY), [polished, setPolished] = useState(false), [draft, setDraft] = useState(DEMO_POLISHED_REPLY), [sent, setSent] = useState(false);
  return <Task title="Turn a rough reply into a polished one" intro="You are in the van with a message from Priya waiting. Say what you would say, as roughly as you like. See the polished draft before anything goes anywhere."
    side={<>
      <p className={label}>Priya N. wrote</p>
      <p className="mt-1 font-body text-[14px] text-on-surface">Can you come Thursday afternoon to look at the ceiling?</p>
      <label className="mt-4 block"><span className={label}>Your rough reply</span>
        <textarea className={field} rows={3} value={rough} onChange={event => setRough(event.target.value)} disabled={polished} /></label>
      <div className="mt-3"><button type="button" className={secondary} disabled={polished || !rough.trim()} onClick={() => setPolished(true)}><Icon name="auto_awesome" />Polish my reply</button></div>
      {polished ? <>
        <label className="mt-4 block"><span className={label}>Polished draft (you can edit it)</span>
          <textarea className={field} rows={4} value={draft} onChange={event => setDraft(event.target.value)} disabled={sent} /></label>
        <div className="mt-3"><button type="button" className={primary} disabled={sent || !draft.trim()} onClick={() => { setSent(true); onDone(); }}><Icon name="send" />Send reply</button></div>
        {sent ? <Preview>In your real workspace this reply would go to Priya now, after your review.</Preview> : null}
        <Result state={state} retry={onDone} />
      </> : null}
    </>} />;
}

export function FollowUpsScreen({ state, onDone }: Props) {
  const [when, setWhen] = useState(""), [scheduled, setScheduled] = useState(false);
  return <Task title="Follow up a quote that has gone quiet" intro="The quote below has been sitting for a week. Pick when to follow up, then see exactly what would go out."
    side={<>
      <div className="rounded-lg border border-amber-300 bg-amber-50 p-3">
        <p className="font-body text-[14px] font-semibold text-on-surface">{DEMO_STALE_QUOTE.number}, {DEMO_STALE_QUOTE.customer}</p>
        <p className="font-body text-[13px] text-on-surface-variant">{DEMO_STALE_QUOTE.status}, sent {DEMO_STALE_QUOTE.sentAgo}</p>
      </div>
      <label className="mt-4 block"><span className={label}>Follow up</span>
        <select className={field} value={when} onChange={event => setWhen(event.target.value)} disabled={scheduled}>
          <option value="">Choose when</option>{DEMO_FOLLOW_UP_CHOICES.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}</select></label>
      {when ? <>
        <p className={`${label} mt-4`}>What would go out</p>
        <p className="mt-1 rounded-lg bg-surface-container-low p-3 font-body text-[14px] text-on-surface">{DEMO_FOLLOW_UP_MESSAGE}</p>
        <p className="mt-2 flex items-start gap-1.5 font-body text-[13px] text-on-surface-variant"><Icon name="block" className="mt-0.5 text-[16px]" />It stops by itself if Priya replies or accepts the quote.</p>
        <div className="mt-3"><button type="button" className={primary} disabled={scheduled} onClick={() => { setScheduled(true); onDone(); }}><Icon name="schedule_send" />Schedule follow-up</button></div>
        {scheduled ? <Preview>In your real workspace this follow-up would be scheduled for {DEMO_FOLLOW_UP_CHOICES.find(choice => choice.id === when)?.label.toLowerCase()}.</Preview> : null}
        <Result state={state} retry={onDone} />
      </> : null}
    </>} />;
}

export function AccountsScreen({ state, onDone }: Props) {
  const [view, setView] = useState<"reminder" | "paid" | "disputed">("reminder"), [sent, setSent] = useState(false);
  return <Task title="Chase an overdue invoice" intro="Open the overdue invoice, read the reminder, and see what changes if it is paid or disputed."
    side={<>
      <div className="rounded-lg border border-error/30 bg-error-container/30 p-3">
        <p className="font-body text-[14px] font-semibold text-on-surface">{DEMO_INVOICE.number}, {DEMO_INVOICE.customer}</p>
        <p className="font-body text-[13px] text-on-surface-variant">{money(DEMO_INVOICE.amount)}, due {DEMO_INVOICE.dueOn}, {DEMO_INVOICE.daysOverdue} days overdue</p>
      </div>
      <div className="mt-3 flex gap-1.5" role="tablist" aria-label="Invoice view">
        {([["reminder", "Reminder"], ["paid", "If paid"], ["disputed", "If disputed"]] as const).map(([id, name]) => <button key={id} type="button" role="tab" aria-selected={view === id}
          onClick={() => setView(id)} className={`rounded-lg px-3 py-1.5 font-body text-[13px] font-semibold ${view === id ? "bg-primary text-on-primary" : "border border-outline-variant/60 text-on-surface"}`}>{name}</button>)}
      </div>
      {view === "reminder" ? <><p className={`${label} mt-4`}>Reminder</p><p className="mt-1 rounded-lg bg-surface-container-low p-3 font-body text-[14px] text-on-surface">{DEMO_INVOICE_REMINDER}</p></>
        : <p className="mt-4 rounded-lg bg-surface-container-low p-3 font-body text-[14px] text-on-surface">{DEMO_INVOICE_OUTCOMES[view]}</p>}
      <div className="mt-3"><button type="button" className={primary} disabled={sent} onClick={() => { setSent(true); onDone(); }}><Icon name="send" />Send reminder</button></div>
      {sent ? <Preview>No call, message or payment was made. In your real workspace the reminder would go to Dana now.</Preview> : null}
      <Result state={state} retry={onDone} />
    </>} />;
}

export function CalendarScreen({ state, onDone }: Props) {
  const [step, setStep] = useState<"start" | "conflict" | "moved" | "sent">("start");
  return <Task title="Move a job from Wednesday to Thursday" intro="The Lynbrook job is booked for Wednesday. Move it to Thursday, check for clashes, and see what the office and the technician would see."
    side={<>
      <div className="rounded-lg border border-outline-variant/60 p-3">
        <p className="font-body text-[14px] font-semibold text-on-surface">{DEMO_JOB.title}</p>
        <p className="font-body text-[13px] text-on-surface-variant">{step === "moved" || step === "sent" ? `Thursday 1:00 pm (was ${DEMO_JOB.from})` : DEMO_JOB.from}, with {DEMO_JOB.technician}</p>
      </div>
      {step === "start" ? <div className="mt-3"><button type="button" className={secondary} onClick={() => setStep("conflict")}><Icon name="event_repeat" />Move to Thursday</button></div> : null}
      {step === "conflict" ? <>
        <p role="alert" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 font-body text-[13px] text-amber-900">Clash: {DEMO_JOB.conflict.title} is at {DEMO_JOB.conflict.when}. {DEMO_JOB.technician} cannot be in both places.</p>
        <div className="mt-3"><button type="button" className={secondary} onClick={() => setStep("moved")}><Icon name="schedule" />Use {DEMO_JOB.free} instead</button></div>
      </> : null}
      {step === "moved" || step === "sent" ? <>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <div className="rounded-lg bg-surface-container-low p-3"><p className={label}>The office sees</p><p className="mt-1 font-body text-[13px] text-on-surface">Job moved to Thursday 1:00 pm. Customer to be told.</p></div>
          <div className="rounded-lg bg-surface-container-low p-3"><p className={label}>{DEMO_JOB.technician} sees</p><p className="mt-1 font-body text-[13px] text-on-surface">Wednesday freed up. New job on Thursday 1:00 pm.</p></div>
        </div>
        <p className="mt-3 font-body text-[13px] text-on-surface-variant">A change like this needs your approval before the customer is told.</p>
        <div className="mt-3"><button type="button" className={primary} disabled={step === "sent"} onClick={() => { setStep("sent"); onDone(); }}><Icon name="task_alt" />Approve the change</button></div>
        {step === "sent" ? <Preview>The customer was not told and no calendar was changed.</Preview> : null}
        <Result state={state} retry={onDone} />
      </> : null}
    </>} />;
}

export function OverflowScreen({ state, onDone }: Props) {
  const [owner, setOwner] = useState(""), [assigned, setAssigned] = useState(false);
  return <Task title="Keep your team and catch the second call" intro="Your team is on the first call and a second one comes in. See it land in the overflow queue and choose who calls back."
    side={<>
      <div className="rounded-lg border border-primary/30 bg-primary/5 p-3">
        <p className="font-body text-[14px] font-semibold text-on-surface">{DEMO_OVERFLOW.caller}, {DEMO_OVERFLOW.at}</p>
        <p className="font-body text-[13px] text-on-surface-variant">{DEMO_OVERFLOW.note}</p>
      </div>
      <label className="mt-4 block"><span className={label}>Callback owner</span>
        <select className={field} value={owner} onChange={event => setOwner(event.target.value)} disabled={assigned}>
          <option value="">Choose who calls back</option>{DEMO_OWNERS.map(name => <option key={name} value={name}>{name}</option>)}</select></label>
      <div className="mt-3"><button type="button" className={primary} disabled={!owner || assigned} onClick={() => { setAssigned(true); onDone(); }}><Icon name="assignment_ind" />Assign callback</button></div>
      {assigned ? <>
        <p className="mt-3 rounded-lg bg-surface-container-low p-3 font-body text-[13px] text-on-surface"><span className="font-semibold">Receipt OVF-SAMPLE-1:</span> the 10:47 am call is assigned to {owner}.</p>
        <Preview>No call was placed and nobody was notified.</Preview>
      </> : null}
      <Result state={state} retry={onDone} />
    </>} />;
}
