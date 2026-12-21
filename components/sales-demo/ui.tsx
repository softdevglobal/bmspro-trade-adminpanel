"use client";

/** Small shared pieces for the demo screens. Presentation only: nothing here fetches, saves or sends. */
export type Report = "idle" | "sending" | "recorded" | "failed" | "not_desktop";

export const card = "rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4 shadow-sm sm:p-5";
export const label = "font-body text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant";
export const primary = "inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary px-4 py-2.5 font-body text-[13px] font-semibold text-on-primary shadow-sm transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50";
export const secondary = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-outline-variant/60 bg-surface-container-lowest px-4 py-2.5 font-body text-[13px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low disabled:cursor-not-allowed disabled:opacity-50";
export const field = "mt-1 w-full rounded-xl border border-outline-variant/60 bg-surface-container-lowest px-3 py-2.5 font-body text-[14px] text-on-surface focus:border-primary/40 focus:outline-none focus:ring-2 focus:ring-primary/10";

export const Icon = ({ name, className = "text-[18px]" }: { name: string; className?: string }) => <span className={`material-symbols-outlined leading-none ${className}`} aria-hidden="true">{name}</span>;

/** Every action that would send, charge or change something real ends here: a clearly labelled preview. */
export function Preview({ children }: { children: React.ReactNode }) {
  return <p className="mt-3 rounded-lg border border-outline-variant/60 bg-surface-container-low px-3 py-2 font-body text-[13px] font-semibold text-on-surface">Preview: nothing was sent. {children}</p>;
}

export function Result({ state, retry }: { state: Report; retry: () => void }) {
  if (state === "idle") return null;
  if (state === "sending") return <p className="mt-3 font-body text-[13px] text-on-surface-variant">Saving your progress…</p>;
  if (state === "recorded") return <p role="status" className="mt-3 flex items-center gap-1.5 rounded-lg bg-primary/10 px-3 py-2 font-body text-[13px] font-semibold text-on-surface"><Icon name="check_circle" className="text-[18px] text-primary" />Done. That is the task finished. Your BMS Pro contact will be in touch.</p>;
  if (state === "not_desktop") return <p role="alert" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 font-body text-[13px] text-amber-900">You can look around on this device, but the demo only counts when it is finished on a computer. Open this same link on a desktop or laptop.</p>;
  return <p role="alert" className="mt-3 rounded-lg border border-error/30 bg-error-container/50 px-3 py-2 font-body text-[13px] text-on-error-container">That could not be saved. <button type="button" className="font-semibold underline" onClick={retry}>Try again</button></p>;
}

/**
 * The two-column layout every screen uses: the task and its guide on the left, the practice screen on the right.
 * The right card is `relative` so a finished task can show confetti across it.
 */
export function Task({ title, intro, guide, children, side }: { title: string; intro: string; guide?: React.ReactNode; children?: React.ReactNode; side: React.ReactNode }) {
  return <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
    <section className={`${card} h-fit lg:sticky lg:top-6`}>
      <p className={label}>Your task</p>
      <h2 className="mt-1 font-display text-[1.15rem] font-semibold text-on-surface">{title}</h2>
      <p className="mt-2 font-body text-[14px] text-on-surface-variant">{intro}</p>
      {guide}
      {children}
    </section>
    <section className={`${card} relative`}>{side}</section>
  </div>;
}
