"use client";

import { useState } from "react";

import styles from "./demo.module.css";
import { Icon } from "./ui";

/**
 * The frame of the practice workspace, shaped like Trade's own dashboard: the dark side panel on the left and the dark
 * title banner on top. The side panel doubles as the tour: a tick on each finished task and a "Next" marker on the one to
 * try now.
 */
export type NavEntry = { id: string; label: string; icon: string; done: boolean; next: boolean };

export function DemoShell({ nav, current, onPick, progress, owner, children }: {
  nav: NavEntry[]; current: string; onPick: (id: string) => void;
  progress: { done: number; total: number }; owner: { name: string; business: string }; children: React.ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const pick = (id: string) => { setMenuOpen(false); onPick(id); };
  const panel = <SidePanel nav={nav} current={current} onPick={pick} progress={progress} owner={owner} onClose={() => setMenuOpen(false)} />;

  const ribbon = <div className="relative z-30 flex items-center justify-center gap-2 bg-tertiary-container px-4 py-2 text-center font-body text-[13px] font-semibold text-on-tertiary-container">
    <Icon name="science" className="text-[16px]" />DEMO. Practice workspace with sample data. Nothing here is real and nothing is sent.
  </div>;

  return <div className="flex min-h-dvh bg-background">
    <div className="hidden w-[256px] shrink-0 lg:block"><div className="sticky top-0 h-dvh">{panel}</div></div>

    <div className="flex min-w-0 flex-1 flex-col">
    {ribbon}
    {/* Small screens: a top bar with a menu button, like the real dashboard. */}
    <div className="sticky top-0 z-20 flex items-center gap-3 bg-on-background px-4 py-3 text-inverse-on-surface lg:hidden">
      <button type="button" className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-on-secondary-fixed-variant" aria-label="Open menu" onClick={() => setMenuOpen(true)}>
        <Icon name="menu" className="text-[22px]" />
      </button>
      <Brand compact />
      <span className="ml-auto font-body text-[12px] font-semibold text-inverse-on-surface/70">{progress.done}/{progress.total} done</span>
    </div>
    <div className={`fixed inset-0 z-40 lg:hidden ${menuOpen ? "" : "pointer-events-none"}`} aria-hidden={!menuOpen}>
      <button type="button" aria-label="Close menu" tabIndex={menuOpen ? 0 : -1} onClick={() => setMenuOpen(false)}
        className={`absolute inset-0 bg-on-background/60 backdrop-blur-sm transition-opacity ${menuOpen ? "opacity-100" : "opacity-0"}`} />
      <div className={`absolute inset-y-0 left-0 w-[264px] transition-transform duration-300 ${menuOpen ? "translate-x-0" : "-translate-x-full"}`}>{panel}</div>
    </div>

    <main className="min-w-0 flex-1 px-4 py-5 sm:px-6 sm:py-7 lg:px-8">{children}</main>
    </div>
  </div>;
}

function Brand({ compact = false }: { compact?: boolean }) {
  return <div className="flex min-w-0 items-center gap-3">
    <div className={`flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-primary-container text-on-primary ${compact ? "h-8 w-8" : "h-11 w-11"}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/bms_pro_blue.jpeg" alt="" className="h-full w-full object-cover" />
    </div>
    <div className="min-w-0">
      <p className="truncate font-display text-[15px] font-bold text-inverse-primary">BMS Pro Trade</p>
      {compact ? null : <p className="truncate font-body text-[11px] font-semibold uppercase tracking-wider text-outline-variant">Practice workspace</p>}
    </div>
  </div>;
}

function SidePanel({ nav, current, onPick, progress, owner, onClose }: {
  nav: NavEntry[]; current: string; onPick: (id: string) => void;
  progress: { done: number; total: number }; owner: { name: string; business: string }; onClose: () => void;
}) {
  const percent = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  return <aside className="flex h-full flex-col bg-on-background py-4 text-inverse-on-surface" aria-label="Practice workspace">
    <div className="mb-5 flex items-center justify-between gap-2 px-4">
      <Brand />
      <button type="button" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-outline-variant hover:bg-on-secondary-fixed-variant lg:hidden" aria-label="Close menu" onClick={onClose}>
        <Icon name="close" className="text-[22px]" />
      </button>
    </div>

    <p className="px-5 pb-2 font-body text-[11px] font-bold uppercase tracking-wider text-outline-variant">Practice tour</p>
    <nav className="sidebar-scrollbar flex flex-1 flex-col gap-0.5 overflow-y-auto px-3" aria-label="Demo screens">
      {nav.map((item, index) => {
        const active = current === item.id;
        return <button key={item.id} type="button" onClick={() => onPick(item.id)} aria-current={active ? "page" : undefined}
          style={{ "--delay": `${index * 45}ms` } as React.CSSProperties}
          className={`${styles.fadeUp} group flex h-11 w-full shrink-0 items-center gap-2.5 rounded-xl px-3 text-left transition-[background-color,color,box-shadow] duration-300 ${
            active ? "bg-on-primary-fixed-variant text-primary-fixed-dim shadow-sm" : "text-outline-variant hover:bg-on-secondary-fixed-variant/80 hover:text-surface-bright"
          }`}>
          <span className={`material-symbols-outlined block shrink-0 text-[22px] ${active ? "material-symbols-filled" : ""}`} aria-hidden="true">{item.icon}</span>
          <span className="min-w-0 flex-1 truncate font-body text-[14px] font-medium">{item.label}</span>
          {item.done ? <span className={`${styles.pop} flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500 text-white`} title="Done"><Icon name="check" className="text-[14px]" /><span className="sr-only">, done</span></span>
            : item.next ? <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2 py-0.5 font-body text-[10px] font-bold uppercase tracking-wide text-amber-300"><span className={styles.beacon} aria-hidden="true" />Next</span>
            : null}
        </button>;
      })}
    </nav>

    <div className="mt-3 border-t border-on-secondary-fixed-variant/30 px-4 pt-4">
      <div className="flex items-center justify-between font-body text-[12px] font-semibold text-inverse-on-surface/80">
        <span>Your progress</span><span className="tabular-nums">{progress.done} of {progress.total}</span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-on-secondary-fixed-variant/50" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} aria-label="Tasks done">
        <div className={`${styles.progressBar} h-full rounded-full bg-gradient-to-r from-primary-container to-emerald-400`} style={{ width: `${percent}%` }} />
      </div>
      <div className="mt-4 flex items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-outline-variant bg-primary-container font-body text-[14px] font-bold text-on-primary">{owner.name.slice(0, 1)}</div>
        <div className="min-w-0"><p className="truncate font-body text-[13px] font-semibold text-inverse-on-surface">{owner.name} (sample)</p>
          <p className="truncate font-body text-[11px] text-outline-variant">{owner.business}</p></div>
      </div>
    </div>
  </aside>;
}

/** The dark title banner at the top of each screen, like the one on Trade's own pages. */
export function Hero({ icon, title, subtitle, chip }: { icon: string; title: string; subtitle: string; chip?: string }) {
  return <div key={title} className={`${styles.fadeUp} relative mb-5 min-w-0 overflow-hidden rounded-2xl bg-on-background shadow-[0_10px_28px_-12px_rgba(25,27,35,0.45)] sm:mb-6 sm:rounded-[20px]`}>
    <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-primary/30 via-primary/5 to-transparent" aria-hidden="true" />
    <div className="pointer-events-none absolute -right-10 -top-16 h-48 w-48 rounded-full bg-primary/25 blur-3xl" aria-hidden="true" />
    <div className="relative flex min-w-0 flex-wrap items-start gap-3 px-4 py-4 sm:gap-4 sm:px-6 sm:py-5">
      <span className={`${styles.float} flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary-container text-on-primary shadow-[0_4px_14px_rgba(0,74,198,0.35)] sm:h-12 sm:w-12`}>
        <span className="material-symbols-outlined material-symbols-filled text-[24px] sm:text-[26px]" aria-hidden="true">{icon}</span>
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <h1 className="font-display text-[20px] font-bold leading-tight text-inverse-on-surface sm:text-[26px]">{title}</h1>
        <p className="mt-1 font-body text-[13px] leading-snug text-inverse-on-surface/75 sm:text-[15px]">{subtitle}</p>
      </div>
      {chip ? <span className="inline-flex items-center gap-1.5 rounded-full border border-inverse-on-surface/15 bg-inverse-on-surface/10 px-3 py-1 font-body text-[12px] font-semibold text-inverse-on-surface/85">
        <Icon name="visibility" className="text-[15px]" />{chip}</span> : null}
    </div>
  </div>;
}
