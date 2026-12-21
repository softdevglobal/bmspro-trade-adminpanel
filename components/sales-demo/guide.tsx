"use client";

import { useEffect, useState } from "react";

import styles from "./demo.module.css";
import { Icon, primary } from "./ui";

/**
 * The guide that walks a visitor through each practice task: which step they are on, what to click next, a glow around
 * that button, and a small celebration when the task is finished. Presentation only: nothing here fetches, saves or sends.
 */

export const motion = styles;

export const prefersReducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/** Waits about `ms` (no wait when the device asks for less motion), then runs `then`. For the short "working on it" moments. */
export function afterPause(ms: number, then: () => void) {
  if (prefersReducedMotion()) then(); else window.setTimeout(then, ms);
}

/** "Step 2 of 3" with the instruction for that step. `step` equal to the number of steps means the task is finished. */
export function Coach({ steps, step }: { steps: readonly string[]; step: number }) {
  const total = steps.length, finished = step >= total;
  return <div aria-live="polite" className="mt-4 rounded-xl border border-primary/20 bg-gradient-to-br from-primary/10 via-primary/5 to-transparent p-3.5">
    <div className="flex items-center justify-between gap-2">
      <span className="inline-flex items-center gap-1.5 font-body text-[11px] font-bold uppercase tracking-wider text-primary">
        <Icon name="explore" className="text-[16px]" />Guide
      </span>
      <span className="font-body text-[12px] font-semibold text-on-surface-variant">{finished ? "Finished" : `Step ${step + 1} of ${total}`}</span>
    </div>
    <div className="mt-2 flex gap-1" aria-hidden="true">
      {steps.map((_, index) => <span key={index} className={`h-1.5 flex-1 rounded-full transition-colors duration-500 ${index < step ? "bg-primary" : index === step ? "bg-primary/50" : "bg-outline-variant/40"}`} />)}
    </div>
    <p key={step} className={`${styles.slideIn} mt-2.5 flex items-start gap-2 font-body text-[14px] font-medium text-on-surface`}>
      {finished
        ? <><Icon name="task_alt" className="mt-0.5 text-[18px] text-primary" />Task done. Have a look at the result, then try the next one.</>
        : <><Icon name="touch_app" className={`${styles.nudge} mt-0.5 text-[18px] text-primary`} />{steps[step]}</>}
    </p>
  </div>;
}

/** Wraps the button the guide is pointing at with a soft, pulsing ring. */
export function Spotlight({ on, block = false, children }: { on: boolean; block?: boolean; children: React.ReactNode }) {
  return <span className={`${block ? "flex w-full" : "inline-flex"} ${on ? styles.spotlight : ""}`}>{children}</span>;
}

const CONFETTI_COLOURS = ["#004ac6", "#6c9cff", "#f59e0b", "#10b981", "#ef4444", "#a855f7"];

/** A short burst of confetti across the card it sits in. The card needs `relative`. */
export function Confetti() {
  return <div className={styles.confetti} aria-hidden="true">
    {Array.from({ length: 22 }, (_, index) => <span key={index} style={{
      "--x": `${(index * 37) % 100}%`, "--dx": `${((index * 53) % 120) - 60}px`, "--r": `${360 + ((index * 97) % 540)}deg`,
      "--delay": `${(index % 7) * 60}ms`, "--c": CONFETTI_COLOURS[index % CONFETTI_COLOURS.length],
    } as React.CSSProperties} />)}
  </div>;
}

export type NextTask = { label: string; title: string; go: () => void } | null;

/** After a task: where to go next, or a thank-you once every task is done. */
export function NextUp({ next }: { next: NextTask }) {
  return <div className={`${styles.pop} mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-on-background p-4 text-inverse-on-surface`}>
    {next ? <>
      <div><p className="font-body text-[11px] font-bold uppercase tracking-wider text-inverse-on-surface/60">Up next</p>
        <p className="font-display text-[15px] font-semibold">{next.title}</p></div>
      <button type="button" className={primary} onClick={next.go}>Go to {next.label}<Icon name="arrow_forward" /></button>
    </> : <div className="flex items-center gap-2"><Icon name="celebration" className="text-[22px] text-amber-400" />
      <p className="font-body text-[14px] font-semibold">That is every practice task. Thanks for trying BMS Pro Trade.</p></div>}
  </div>;
}

/** Types `text` out a few characters at a time. Screen readers get the whole text at once. */
export function Typewriter({ text, speed = 14 }: { text: string; speed?: number }) {
  const [count, setCount] = useState(() => (prefersReducedMotion() ? text.length : 0));
  useEffect(() => {
    if (count >= text.length) return;
    const timer = window.setTimeout(() => setCount(current => Math.min(text.length, current + 2)), speed);
    return () => window.clearTimeout(timer);
  }, [count, text.length, speed]);
  return <>
    <span aria-hidden="true">{text.slice(0, count)}{count < text.length ? <span className={styles.caret} /> : null}</span>
    <span className="sr-only">{text}</span>
  </>;
}

/** Placeholder lines while a draft is "being written". */
export function Drafting({ label }: { label: string }) {
  return <div role="status" className="mt-3 rounded-lg border border-primary/20 bg-primary/5 p-3">
    <p className="flex items-center gap-1.5 font-body text-[13px] font-semibold text-primary"><Icon name="auto_awesome" className={`${styles.nudge} text-[16px]`} />{label}</p>
    <div className="mt-2.5 space-y-2" aria-hidden="true">
      {["92%", "78%", "86%", "54%"].map(width => <div key={width} className={`${styles.shimmer} h-2.5 rounded-full`} style={{ width }} />)}
    </div>
  </div>;
}
