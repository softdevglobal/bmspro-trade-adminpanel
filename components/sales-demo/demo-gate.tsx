"use client";

import { useState } from "react";

import { post } from "./api";
import styles from "./demo.module.css";
import { Icon, field, label, primary } from "./ui";

/**
 * The entry screen of a demo link, laid out like Trade's own sign-in page: a dark panel that shows what the practice day
 * holds, and the form that checks the mobile number or email the link was sent to. Nothing behind it is shown until the
 * link is opened.
 */

const DAY = [
  { time: "7:58 am", icon: "call_missed", title: "Missed call from Priya N.", detail: "Enquiry added, reply drafted" },
  { time: "9:15 am", icon: "forward_to_inbox", title: "Rough reply polished", detail: "Ready to check and send" },
  { time: "10:30 am", icon: "request_quote", title: "Site notes into a quote", detail: "Gaps flagged for your price" },
  { time: "12:05 pm", icon: "schedule_send", title: "Quiet quote followed up", detail: "Stops when they reply" },
  { time: "2:40 pm", icon: "receipt_long", title: "Overdue invoice chased", detail: "Polite reminder ready" },
  { time: "3:20 pm", icon: "event_repeat", title: "Job moved to Thursday", detail: "Clash spotted first" },
  { time: "4:47 pm", icon: "phone_callback", title: "Second call caught", detail: "Callback owner assigned" },
] as const;

export function DemoGate({ token, recommended, onOpened }: { token: string; recommended: { title: string; icon: string }; onOpened: () => void }) {
  const [contact, setContact] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(""), [leaving, setLeaving] = useState(false);

  async function open(event: React.FormEvent) {
    event.preventDefault(); if (busy || leaving) return;
    setBusy(true); setError("");
    const result = await post("/api/demo/open", { token, contact });
    setBusy(false);
    if (result.status === 200) { setLeaving(true); onOpened(); } else setError(result.body.error ?? "Could not open the demo.");
  }

  return <div className={`${leaving ? styles.gateOut : ""} flex min-h-dvh w-full flex-col overflow-x-hidden bg-background lg:h-dvh lg:flex-row lg:overflow-hidden`}>
    {/* The dark panel: what the practice day holds. */}
    <aside className="relative flex flex-col justify-between overflow-hidden bg-on-background px-6 pb-8 pt-6 text-inverse-on-surface sm:px-10 lg:h-dvh lg:w-[52%] lg:px-10 lg:py-8 xl:px-12">
      <div className={`${styles.blob} pointer-events-none absolute -left-32 -top-32 h-[420px] w-[420px] rounded-full bg-primary-container/25 blur-3xl`} aria-hidden="true" />
      <div className={`${styles.blob} pointer-events-none absolute -bottom-40 -right-24 h-[380px] w-[380px] rounded-full bg-secondary/25 blur-3xl`} style={{ animationDelay: "-7s" }} aria-hidden="true" />
      <div className="pointer-events-none absolute inset-0 opacity-[0.06]" aria-hidden="true"
        style={{ backgroundImage: "linear-gradient(rgb(255 255 255) 1px, transparent 1px), linear-gradient(90deg, rgb(255 255 255) 1px, transparent 1px)", backgroundSize: "32px 32px" }} />

      <div className="relative">
        <div className={`${styles.fadeUp} flex items-center gap-3`}>
          <div className="flex h-11 w-11 items-center justify-center overflow-hidden rounded-xl bg-primary-container shadow-lg shadow-primary/30">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/bms_pro_blue.jpeg" alt="" className="h-full w-full object-cover" />
          </div>
          <span className="font-display text-[22px] font-bold tracking-tight text-inverse-primary">BMS Pro Trade</span>
          <span className="ml-1 inline-flex items-center gap-1 rounded-full border border-amber-400/40 bg-amber-400/10 px-2.5 py-0.5 font-body text-[11px] font-bold uppercase tracking-wider text-amber-300">
            <Icon name="science" className="text-[14px]" />Demo</span>
        </div>
        <h1 className={`${styles.fadeUp} mt-6 max-w-lg font-display text-[28px] font-bold leading-[1.15] tracking-tight sm:text-[32px] xl:text-[36px]`} style={{ "--delay": "80ms" } as React.CSSProperties}>
          Your practice day,<br /><span className="text-inverse-primary">ready when you are.</span>
        </h1>
        <p className={`${styles.fadeUp} mt-3 max-w-md font-body text-[14px] leading-relaxed text-outline-variant`} style={{ "--delay": "160ms" } as React.CSSProperties}>
          Seven quick jobs from a tradie&apos;s day, on sample data. A guide shows you what to click, and nothing real is ever sent.
        </p>
      </div>

      {/* The day, one moment lighting up at a time. Hidden on phones to keep the form close. */}
      <div className="relative mt-6 hidden min-h-0 sm:block [@media(max-height:640px)]:hidden">
        <div className={`${styles.fadeUp} mb-3 inline-flex items-center gap-2 rounded-full [@media(max-height:760px)]:mb-2 bg-amber-400/10 px-3 py-1 font-body text-[12px] font-semibold text-amber-200`} style={{ "--delay": "240ms" } as React.CSSProperties}>
          <span className={styles.beacon} aria-hidden="true" />Recommended for you: {recommended.title}
        </div>
        <ol className="relative grid gap-1.5 border-l border-white/10 pl-5" aria-label="What the practice day holds">
          {DAY.map((moment, index) => <li key={moment.time} style={{ "--delay": `${320 + index * 110}ms`, "--glow": `${2000 + index * 1500}ms` } as React.CSSProperties}
            className={`${styles.tick} relative flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 backdrop-blur-sm [@media(max-height:760px)]:py-1`}>
            <span className={`${styles.tickDot} absolute -left-[26px] top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full bg-inverse-primary/50`} aria-hidden="true" />
            <span className="flex h-7 w-7 shrink-0 [@media(max-height:760px)]:h-6 [@media(max-height:760px)]:w-6 items-center justify-center rounded-lg bg-white/10 text-inverse-primary"><Icon name={moment.icon} className="text-[18px]" /></span>
            <span className="min-w-0 flex-1"><span className="block truncate font-body text-[13px] font-semibold text-inverse-on-surface">{moment.title}</span>
              <span className="block truncate font-body text-[12px] text-outline-variant [@media(max-height:760px)]:hidden">{moment.detail}</span></span>
            <span className="shrink-0 font-body text-[11px] font-semibold tabular-nums text-outline-variant">{moment.time}</span>
          </li>)}
        </ol>
      </div>

      <div className={`${styles.fadeUp} relative mt-6 flex flex-wrap gap-2`} style={{ "--delay": "1100ms" } as React.CSSProperties}>
        {[["checklist", "7 quick tasks"], ["timer", "About 5 minutes"], ["visibility", "Nothing is sent"]].map(([icon, text]) =>
          <span key={text} className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 font-body text-[12px] font-semibold text-inverse-on-surface/85">
            <Icon name={icon} className="text-[16px] text-inverse-primary" />{text}</span>)}
      </div>
    </aside>

    {/* The form. */}
    <main className="relative flex flex-1 items-center justify-center px-4 py-8 sm:px-6 lg:h-dvh lg:py-6">
      <div className="w-full max-w-[440px]">
        <header className={`${styles.fadeUp} mb-5`} style={{ "--delay": "120ms" } as React.CSSProperties}>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-outline-variant bg-surface-container-low px-3 py-1 font-body text-[12px] font-semibold uppercase tracking-wider text-on-surface-variant">
            <span className="h-1.5 w-1.5 rounded-full bg-primary" />Your private demo</span>
          <h2 className="mt-3 font-display text-[26px] font-semibold text-on-surface">Open your workspace</h2>
          <p className="mt-1 font-body text-[15px] text-on-surface-variant">Confirm it is you, and your practice day starts straight away.</p>
        </header>

        <form onSubmit={open} className={`${styles.gateCard} isolate`}>
          <div className="rounded-[1.3rem] border border-outline-variant/60 bg-surface-container-lowest p-5 shadow-[0_10px_40px_-12px_rgba(15,23,42,0.18)] sm:p-6">
            <div className="flex items-center gap-3">
              <span className={`${styles.float} flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-on-background text-inverse-primary shadow-lg`}>
                <Icon name={leaving ? "lock_open" : "lock"} className="text-[24px]" /></span>
              <p className="font-body text-[13px] text-on-surface-variant">The link only opens for the person it was sent to.</p>
            </div>
            <label className="mt-5 block"><span className={label}>The mobile number or email this link was sent to</span>
              <input className={field} value={contact} onChange={event => setContact(event.target.value)} autoComplete="off" autoFocus required maxLength={254} placeholder="0412 345 678 or you@business.com.au" /></label>
            <p className="mt-2 font-body text-[12px] text-on-surface-variant">Type it exactly as we have it: a wrong entry switches the link off, and your contact will send a new one.</p>
            {error ? <p role="alert" className={`${styles.pop} mt-3 rounded-lg border border-error/30 bg-error-container/50 px-3 py-2 font-body text-[13px] text-on-error-container`}>{error}</p> : null}
            <button type="submit" className={`${primary} mt-5 w-full py-3 text-[14px]`} disabled={busy || leaving || !contact.trim()}>
              {busy ? "Checking…" : leaving ? "Opening your workspace…" : <>Open the demo<Icon name="arrow_forward" /></>}
            </button>
          </div>
        </form>

        <ol className="mt-4 grid grid-cols-3 gap-2" aria-label="What happens next">
          {[["key", "Confirm it is you"], ["touch_app", "Follow the guide"], ["task_alt", "See each result"]].map(([icon, text], index) =>
            <li key={text} className={`${styles.fadeUp} flex flex-col items-center gap-1.5 rounded-xl bg-surface-container-low px-2 py-3 text-center`} style={{ "--delay": `${300 + index * 120}ms` } as React.CSSProperties}>
              <span className="relative flex h-8 w-8 items-center justify-center rounded-full bg-primary/10 text-primary"><Icon name={icon} className="text-[18px]" />
                <span className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-on-background font-body text-[9px] font-bold text-inverse-primary">{index + 1}</span></span>
              <span className="font-body text-[12px] font-semibold text-on-surface">{text}</span>
            </li>)}
        </ol>
        <p className="mt-3 flex items-center justify-center gap-1.5 font-body text-[12px] text-on-surface-variant"><Icon name="laptop_mac" className="text-[16px]" />Works best on a computer.</p>
      </div>
    </main>
  </div>;
}
