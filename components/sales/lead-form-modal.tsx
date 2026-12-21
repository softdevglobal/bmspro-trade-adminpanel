"use client";

import { AnimatePresence, motion } from "framer-motion";
import { useMemo, useRef, useState } from "react";
import { z } from "zod";
import { BUSINESS_TYPES } from "@/lib/onboarding/types";
import { DateTimeFields, Icon, nowIn, selectArrowStyle, timeOptions, usePageScrollLock, type Lead, type LeadInput, type SalesApi } from "./sales-shared";

const AUSTRALIAN_ZONES = ["Australia/Sydney", "Australia/Melbourne", "Australia/Brisbane", "Australia/Adelaide", "Australia/Darwin", "Australia/Perth", "Australia/Hobart"];
const NEXT_ACTION_TIMES = timeOptions(0, 24 * 60, 1);
const TRADE_IDS: string[] = BUSINESS_TYPES.filter(type => type.id !== "Other").map(type => type.id);
const SOURCES = [
  { id: "Website", icon: "language" }, { id: "Referral", icon: "group" }, { id: "Phone call", icon: "call" }, { id: "Event", icon: "event" },
  { id: "Social media", icon: "share" }, { id: "Advertising", icon: "ads_click" }, { id: "Cold outreach", icon: "send" }, { id: "Other", icon: "more_horiz" },
];
const SOURCE_IDS = SOURCES.filter(source => source.id !== "Other").map(source => source.id);
const NEXT_ACTIONS = ["Review lead eligibility", "Call to qualify", "Book a demo", "Send pricing", "Follow up"];
const STEPS = [
  { eyebrow: "Step 1 · Business", title: "Who is the business?", text: "The prospect the Sales Agent will work with: their trade, where they work and how they found us.", icon: "storefront" },
  { eyebrow: "Step 2 · Contact", title: "Who do we talk to?", text: "Add a phone number or an email, or both, so the team can reach them.", icon: "contact_phone" },
  { eyebrow: "Step 3 · Next action", title: "What happens next?", text: "The next thing the team should do for this lead, and when it is due.", icon: "event_upcoming" },
] as const;
type Step = 0 | 1 | 2;

// The same field styles as the Services pop-up.
const FIELD_CLASS = "w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2.5 font-body text-[14px] text-on-surface placeholder:text-outline focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-60";
const SELECT_CLASS = "w-full min-w-0 appearance-none rounded-lg border border-outline-variant bg-surface-container-lowest bg-[length:1.25rem] bg-[right_0.95rem_center] bg-no-repeat py-2.5 pl-3 pr-10 font-body text-[14px] text-on-surface focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-60";
const TILE_CLASS = "relative flex flex-col items-center gap-2 rounded-xl p-3 text-center transition-all disabled:opacity-60";
const TILE_ON = "border-2 border-primary bg-primary-fixed/40", TILE_OFF = "border border-outline-variant bg-surface-container-lowest hover:bg-surface-container-low";

function otherZones(): string[] {
  try { return (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone").filter(zone => !AUSTRALIAN_ZONES.includes(zone)) ?? []; }
  catch { return []; }
}
const pad = (value: number) => String(value).padStart(2, "0");
const isoDate = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
/** Date and time on this device for an ISO instant. */
function localParts(value: string): { date: string; time: string } {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? { date: "", time: "" } : { date: isoDate(date), time: `${pad(date.getHours())}:${pad(date.getMinutes())}` };
}
function daysFromToday(days: number): string { const date = new Date(); date.setDate(date.getDate() + days); return isoDate(date); }
const DUE_PICKS: { label: string; pick: () => { date: string; time: string } }[] = [
  { label: "In 1 hour", pick: () => { const date = new Date(Date.now() + 60 * 60_000); date.setMinutes(Math.ceil(date.getMinutes() / 15) * 15, 0, 0); return localParts(date.toISOString()); } },
  { label: "Tomorrow 9 AM", pick: () => ({ date: daysFromToday(1), time: "09:00" }) },
  { label: "In 2 days", pick: () => ({ date: daysFromToday(2), time: "09:00" }) },
  { label: "Next Monday", pick: () => { const date = new Date(); date.setDate(date.getDate() + (((8 - date.getDay()) % 7) || 7)); return { date: isoDate(date), time: "09:00" }; } },
];

const blank = (): LeadInput => ({ businessName: "", contactName: "", email: "", phone: "", tradeType: "", location: "", timezone: "Australia/Sydney", source: "", notes: "", nextAction: "Review lead eligibility", nextActionAt: "" });
function draftFrom(lead: Lead | null): LeadInput {
  if (!lead) return blank();
  const { businessName, contactName, email, phone, tradeType, location, timezone, source, notes, nextAction, nextActionAt } = lead;
  return { businessName, contactName, email, phone, tradeType, location, timezone, source, notes, nextAction, nextActionAt };
}

/** A card with an icon header, like the sections of the Services pop-up. */
function Section({ icon, title, subtitle, children }: { icon: string; title: string; subtitle?: string; children: React.ReactNode }) {
  return <section className="overflow-hidden rounded-2xl border border-outline-variant/60 bg-surface-container-lowest shadow-sm">
    <div className="flex items-start gap-3 border-b border-outline-variant/50 bg-gradient-to-r from-primary-fixed/50 via-surface-container-low to-surface-container-lowest px-4 py-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary text-on-primary shadow-sm"><Icon name={icon} className="text-[20px]" /></span>
      <div className="min-w-0">
        <h4 className="font-display text-[15px] font-semibold text-on-surface">{title}</h4>
        {subtitle ? <p className="mt-0.5 font-body text-[12px] text-on-surface-variant">{subtitle}</p> : null}
      </div>
    </div>
    <div className="p-4">{children}</div>
  </section>;
}

function Field({ label, required, optional, children }: { label: string; required?: boolean; optional?: boolean; children: React.ReactNode }) {
  return <label className="flex min-w-0 flex-col">
    <span className="mb-2 block font-body text-[12px] font-semibold tracking-wide text-on-surface-variant">
      {label}{required ? <span className="text-error"> *</span> : null}{optional ? <span className="font-normal text-outline"> (optional)</span> : null}
    </span>
    {children}
  </label>;
}

function Tile({ active, icon, label, onClick, disabled }: { active: boolean; icon: string; label: string; onClick: () => void; disabled: boolean }) {
  return <button type="button" onClick={onClick} disabled={disabled} aria-pressed={active} className={`${TILE_CLASS} ${active ? TILE_ON : TILE_OFF}`}>
    {active ? <Icon name="check_circle" className="material-symbols-filled absolute right-1.5 top-1.5 text-[16px] text-primary" /> : null}
    <Icon name={icon} className={`text-[28px] ${active ? "text-primary" : "text-outline"}`} />
    <span className="font-body text-[11px] font-semibold leading-tight text-on-surface sm:text-[12px]">{label}</span>
  </button>;
}

function Chip({ active, icon, label, onClick, disabled }: { active: boolean; icon?: string; label: string; onClick: () => void; disabled: boolean }) {
  return <button type="button" onClick={onClick} disabled={disabled} aria-pressed={active}
    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 font-body text-[13px] font-semibold transition-all disabled:opacity-60 ${active ? "border-2 border-primary bg-primary-fixed/40 text-primary" : "border border-outline-variant bg-surface-container-lowest text-on-surface hover:bg-surface-container-low"}`}>
    {icon ? <Icon name={icon} className="text-[16px]" /> : null}{label}
  </button>;
}

/**
 * Add or edit a Sales lead in a three-step pop-up styled like the Services one. Mount it only while it is open (with a
 * new key each time), so it starts from the lead, or blank. Due times use this device's time; the business time zone
 * is stored separately.
 */
export function LeadFormModal({ lead, api, anyNumber = false, onClose, onSaved }: { lead: Lead | null; api: SalesApi; anyNumber?: boolean; onClose: () => void; onSaved: (lead: Lead) => void }) {
  usePageScrollLock();
  const [draft, setDraft] = useState<LeadInput>(() => draftFrom(lead));
  const [otherTrade, setOtherTrade] = useState(() => Boolean(lead && lead.tradeType && !TRADE_IDS.includes(lead.tradeType)));
  const [otherSource, setOtherSource] = useState(() => Boolean(lead && lead.source && !SOURCE_IDS.includes(lead.source)));
  const [dueDate, setDueDate] = useState(() => lead ? localParts(lead.nextActionAt).date : daysFromToday(1));
  const [dueTime, setDueTime] = useState(() => lead ? localParts(lead.nextActionAt).time : "09:00");
  const originalDue = useMemo(() => lead ? localParts(lead.nextActionAt) : null, [lead]);
  const [step, setStep] = useState<Step>(0), [direction, setDirection] = useState(1);
  const [saving, setSaving] = useState(false), [error, setError] = useState("");
  // The same key is reused if a new lead's save is retried, so it is never created twice.
  const [requestKey] = useState(() => crypto.randomUUID());
  const [today] = useState(() => nowIn().date);
  const zones = useMemo(() => otherZones(), []);
  const body = useRef<HTMLDivElement>(null);

  const set = (key: keyof LeadInput, value: string) => setDraft(previous => ({ ...previous, [key]: value }));
  const bind = (key: keyof LeadInput) => ({ value: draft[key], disabled: saving, onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => set(key, event.target.value) });

  function pickTrade(id: string) {
    if (id === "Other") { setOtherTrade(true); if (TRADE_IDS.includes(draft.tradeType)) set("tradeType", ""); }
    else { setOtherTrade(false); set("tradeType", id); }
  }
  function pickSource(id: string) {
    if (id === "Other") { setOtherSource(true); if (SOURCE_IDS.includes(draft.source)) set("source", ""); }
    else { setOtherSource(false); set("source", id); }
  }

  let phone = draft.phone.trim().replace(/[\s().-]/g, "");
  if (phone.startsWith("00")) phone = `+${phone.slice(2)}`;
  if (/^0[23478]\d{8}$/.test(phone)) phone = `+61${phone.slice(1)}`;
  if (/^61[23478]\d{8}$/.test(phone)) phone = `+${phone}`;
  const problems: [string | null, string | null, string | null] = [
    !draft.businessName.trim() ? "Add the business name." : draft.businessName.trim().length > 160 ? "Keep the business name within 160 characters." : !draft.location.trim() ? "Add the service area." : draft.location.trim().length > 160 ? "Keep the service area within 160 characters." : !draft.tradeType.trim() ? (otherTrade ? "Type the trade." : "Choose the trade.") : draft.tradeType.trim().length > 80 ? "Keep the trade within 80 characters." : !draft.source.trim() ? (otherSource ? "Type where the lead came from." : "Choose where the lead came from.") : draft.source.trim().length > 80 ? "Keep the lead source within 80 characters." : null,
    !phone && !draft.email.trim() ? "Add a phone number or an email." : draft.contactName.trim().length > 120 ? "Keep the contact name within 120 characters." : phone && !/^\+[1-9]\d{6,14}$/.test(phone) ? "Enter a valid international phone number, for example +61412345678." : draft.email.trim() && !z.string().email().max(254).safeParse(draft.email.trim()).success ? "Enter a valid email address." : null,
    !draft.nextAction.trim() ? "Say what to do next." : draft.nextAction.trim().length > 500 ? "Keep the next action within 500 characters." : draft.notes.trim().length > 4000 ? "Keep notes within 4,000 characters." : !dueDate || !dueTime ? "Choose when it is due." : null,
  ];

  function show(target: Step, message = "") {
    setError(message); setDirection(target >= step ? 1 : -1); setStep(target);
    body.current?.scrollTo({ top: 0, behavior: "smooth" });
  }
  function goTo(target: Step) {
    // Moving forward checks every step on the way; going back is always allowed.
    for (let index = step; index < target; index++) if (problems[index]) { show(index as Step, problems[index]!); return; }
    show(target);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (saving) return;
    if (step < 2) { goTo((step + 1) as Step); return; }
    const firstProblem = problems.findIndex(problem => problem !== null);
    if (firstProblem !== -1) { show(firstProblem as Step, problems[firstProblem]!); return; }
    const due = new Date(`${dueDate}T${dueTime}`);
    if (Number.isNaN(due.getTime())) { show(2, "Choose a valid due date and time."); return; }
    setSaving(true); setError("");
    try {
      // An unrelated edit must not round the original instant to the minute.
      const nextActionAt = lead && originalDue?.date === dueDate && originalDue.time === dueTime ? lead.nextActionAt : due.toISOString();
      const input = { ...draft, phone, email: draft.email.trim(), nextActionAt };
      const saved = await api.leads(lead ? `/${lead.id}` : "", {
        method: lead ? "PATCH" : "POST",
        body: JSON.stringify(lead ? { expectedVersion: lead.version, lead: input } : { requestKey, lead: input }),
      });
      onSaved(saved.lead);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the lead. Your changes are still here.");
      body.current?.scrollTo({ top: 0, behavior: "smooth" });
    } finally { setSaving(false); }
  }

  const info = STEPS[step];

  return <div className="fixed inset-0 z-[110] flex items-end justify-center overflow-hidden overscroll-contain p-0 sm:items-center sm:p-4">
    <motion.button type="button" aria-label="Close lead form" onClick={() => { if (!saving) onClose(); }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="absolute inset-0 bg-on-background/50 backdrop-blur-sm" />
    <motion.form role="dialog" aria-modal="true" aria-labelledby="lead-form-title" onSubmit={submit} noValidate
      initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ type: "spring", damping: 30, stiffness: 360 }}
      className="relative z-10 grid h-[94dvh] max-h-[94dvh] w-full max-w-4xl grid-rows-[auto_1fr_auto] overflow-hidden rounded-t-2xl border border-outline-variant bg-background shadow-2xl sm:h-[min(92dvh,calc(100dvh-2rem))] sm:max-h-[min(92dvh,calc(100dvh-2rem))] sm:rounded-2xl">

      <header className="flex items-start justify-between gap-4 border-b border-outline-variant bg-surface/90 px-5 py-4 backdrop-blur-md sm:px-6">
        <div className="min-w-0 flex-1">
          <p className="font-body text-[12px] font-semibold uppercase tracking-wider text-primary">Step {step + 1} of 3</p>
          <h2 id="lead-form-title" className="font-display text-headline-sm font-semibold text-on-surface">{lead ? "Edit lead" : "Add a lead"}</h2>
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-surface-variant sm:max-w-md">
            <div className="h-full rounded-full bg-primary transition-all duration-300" style={{ width: `${Math.round(((step + 1) / 3) * 100)}%` }} />
          </div>
        </div>
        <button type="button" onClick={onClose} disabled={saving} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-on-surface-variant transition-colors hover:bg-surface-container-low disabled:opacity-60" aria-label="Close"><Icon name="close" className="text-[24px]" /></button>
      </header>

      <div ref={body} className="min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain px-5 py-5 sm:px-6 sm:py-6">
        {error ? <div role="alert" className="mb-5 flex items-start gap-2 rounded-lg border border-error/30 bg-error-container/60 px-3 py-2.5 font-body text-[13px] text-on-error-container">
          <Icon name="error" className="material-symbols-filled mt-0.5 text-[18px] text-error" /><span>{error}</span>
        </div> : null}

        <AnimatePresence mode="wait" custom={direction} initial={false}>
          <motion.div key={step} initial={{ opacity: 0, x: direction * 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: direction * -24 }} transition={{ duration: 0.16, ease: "easeOut" }} className="flex flex-col gap-5">
            <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-[#00174b] via-primary-container to-primary px-4 py-5 text-on-primary">
              <div className="pointer-events-none absolute -right-4 top-0 opacity-[0.1]" aria-hidden><Icon name={info.icon} className="text-[6rem]" /></div>
              <p className="relative font-body text-[10px] font-bold uppercase tracking-[0.16em] text-white/80">{info.eyebrow}</p>
              <h3 className="relative mt-1 font-display text-[1.35rem] font-semibold leading-tight text-white">{info.title}</h3>
              <p className="relative mt-2 max-w-md font-body text-[13px] text-white/85">{info.text}</p>
            </div>

            {step === 0 ? <>
              <Section icon="storefront" title="Business details" subtitle="The business name and where it works">
                <div className="flex flex-col gap-4">
                  <Field label="Business name" required><input autoFocus className={FIELD_CLASS} maxLength={160} autoComplete="organization" placeholder="e.g. Smith Plumbing" {...bind("businessName")} /></Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Service area" required><input className={FIELD_CLASS} maxLength={160} placeholder="e.g. Melbourne VIC" {...bind("location")} /></Field>
                    <Field label="Business time zone" required>
                      <select className={SELECT_CLASS} style={selectArrowStyle} required {...bind("timezone")}>
                        <optgroup label="Australia">{AUSTRALIAN_ZONES.map(zone => <option key={zone} value={zone}>{zone.replace("Australia/", "")}</option>)}</optgroup>
                        {zones.length > 0 ? <optgroup label="Other time zones">{zones.map(zone => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}</optgroup> : null}
                        {!AUSTRALIAN_ZONES.includes(draft.timezone) && !zones.includes(draft.timezone) ? <option value={draft.timezone}>{draft.timezone}</option> : null}
                      </select>
                    </Field>
                  </div>
                </div>
              </Section>

              <Section icon="handyman" title="Trade" subtitle="The kind of work the business does">
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {BUSINESS_TYPES.map(type => <Tile key={type.id} icon={type.icon} label={type.id} disabled={saving} onClick={() => pickTrade(type.id)}
                    active={type.id === "Other" ? otherTrade : !otherTrade && draft.tradeType === type.id} />)}
                </div>
                {otherTrade ? <div className="mt-4"><Field label="Trade" required><input autoFocus className={FIELD_CLASS} maxLength={80} placeholder="e.g. Roofing" {...bind("tradeType")} /></Field></div> : null}
              </Section>

              <Section icon="campaign" title="Lead source" subtitle="How the business found us">
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {SOURCES.map(source => <Tile key={source.id} icon={source.icon} label={source.id} disabled={saving} onClick={() => pickSource(source.id)}
                    active={source.id === "Other" ? otherSource : !otherSource && draft.source === source.id} />)}
                </div>
                {otherSource ? <div className="mt-4"><Field label="Where did the lead come from?" required><input autoFocus className={FIELD_CLASS} maxLength={80} placeholder="e.g. Trade show in Sydney" {...bind("source")} /></Field></div> : null}
              </Section>
            </> : null}

            {step === 1 ? <>
              <Section icon="person" title="Contact person" subtitle="Who to ask for at the business">
                <Field label="Contact name" optional><input autoFocus className={FIELD_CLASS} maxLength={120} autoComplete="name" placeholder="e.g. Sam Smith" {...bind("contactName")} /></Field>
              </Section>
              <Section icon="contact_phone" title="How to reach them" subtitle="A phone number or an email, or both">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Phone"><input type="tel" className={FIELD_CLASS} maxLength={32} autoComplete="tel" placeholder="+61412345678" {...bind("phone")} /></Field>
                  <Field label="Email"><input type="email" className={FIELD_CLASS} maxLength={254} autoComplete="email" placeholder="name@business.com.au" {...bind("email")} /></Field>
                </div>
                <p className="mt-4 flex items-start gap-2 rounded-lg bg-primary-fixed/40 px-3 py-2.5 font-body text-[12px] leading-relaxed text-on-surface-variant">
                  <Icon name="info" className="mt-px text-[16px] text-primary" />
                  <span>Write phone numbers in the international format, starting with <strong className="text-on-surface">+</strong>. {anyNumber
                    ? "The Sales Agent calls only Australian numbers, and only after a super admin approves each call."
                    : "Calls to phone numbers are switched off in Command Center, so the Sales Agent calls no one yet."}</span>
                </p>
              </Section>
            </> : null}

            {step === 2 ? <>
              <Section icon="task_alt" title="Next action" subtitle="What the team should do next">
                <div className="flex flex-wrap gap-2">{NEXT_ACTIONS.map(action => <Chip key={action} label={action} active={draft.nextAction === action} disabled={saving} onClick={() => set("nextAction", action)} />)}</div>
                <div className="mt-4"><Field label="What to do next" required><input className={FIELD_CLASS} maxLength={500} placeholder="e.g. Call to book a demo" {...bind("nextAction")} /></Field></div>
              </Section>
              <Section icon="event" title="Due" subtitle="When it should be done, in your own time">
                <div className="mb-4 flex flex-wrap gap-2">{DUE_PICKS.map(pick => { const value = pick.pick(); return <Chip key={pick.label} icon="bolt" label={pick.label} active={dueDate === value.date && dueTime === value.time} disabled={saving} onClick={() => { setDueDate(value.date); setDueTime(value.time); }} />; })}</div>
                <DateTimeFields label="Due date and time" date={dueDate} time={dueTime} onDateChange={setDueDate} onTimeChange={setDueTime}
                  minDate={today} allowPast={Boolean(lead)} timeOptions={NEXT_ACTION_TIMES} disabled={saving} />
              </Section>
              <Section icon="sticky_note_2" title="Internal notes" subtitle="Only the team sees these">
                <Field label="Notes" optional><textarea className={`${FIELD_CLASS} resize-y`} rows={4} maxLength={4000} placeholder="Anything the team should know" {...bind("notes")} /></Field>
              </Section>
            </> : null}
          </motion.div>
        </AnimatePresence>
      </div>

      <footer className="flex items-center justify-between gap-3 border-t border-outline-variant bg-background px-5 py-4 shadow-[0_-8px_24px_rgba(0,42,150,0.08)] sm:px-6">
        <button type="button" onClick={step === 0 ? onClose : () => goTo((step - 1) as Step)} disabled={saving}
          className="rounded-lg border border-outline-variant px-4 py-2.5 font-body text-[13px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low disabled:opacity-60">{step === 0 ? "Cancel" : "Back"}</button>
        <div className="flex items-center gap-2">
          {/* Distinct keys prevent a Continue click from becoming a submit as the final step renders. */}
          {step < 2
            ? <button key="continue" type="button" onClick={() => goTo((step + 1) as Step)} disabled={saving} className="flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 font-body text-[13px] font-semibold text-on-primary disabled:opacity-60">Continue<Icon name="arrow_forward" className="text-[18px]" /></button>
            : <button key="save" type="submit" disabled={saving} className="flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 font-body text-[13px] font-semibold text-on-primary disabled:opacity-60">
              {saving ? <><Icon name="progress_activity" className="animate-spin text-[18px]" />Saving…</> : <><Icon name="save" className="text-[18px]" />{lead ? "Save changes" : "Add lead"}</>}
            </button>}
        </div>
      </footer>
    </motion.form>
  </div>;
}
