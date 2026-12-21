"use client";

import {
  BusinessOnboardingForm,
  ONBOARDING_WIZARD_STEPS,
  type OnboardingStepInfo,
  type OnboardingStepKey,
  type OnboardingStepMeta,
} from "@/components/business-onboarding-form";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useState } from "react";

const STEP_COPY: Record<
  OnboardingStepKey,
  { title: string; description: string }
> = {
  business: {
    title: "Tell us about your trade business",
    description:
      "Add your business details — trade type, location and contact info.",
  },
  workspace: {
    title: "How will you use BMS Pro Trade?",
    description:
      "Keep working as today, or set up NDIS workflows with CarePlus. Your business type stays the same.",
  },
  ndis: {
    title: "Choose your NDIS services",
    description:
      "Pick the registration groups you provide or plan to provide. You can finish this after activation.",
  },
  account: {
    title: "Create your account",
    description:
      "Set up login credentials. You'll be signed in when onboarding is complete.",
  },
  plan: {
    title: "Choose your plan",
    description: "Choose an AI Agent package with software included free, or software only.",
  },
};

export function OnboardShell() {
  const searchParams = useSearchParams();
  const initialPlanId = searchParams.get("planId")?.trim() || undefined;
  // A Sales sign-up link (?salesRef=<lead id>) links the new business to its Sales lead.
  const salesRef = /^[a-f0-9]{64}$/.test(searchParams.get("salesRef")?.trim() ?? "")
    ? searchParams.get("salesRef")!.trim()
    : undefined;
  const [step, setStep] = useState(1);
  const [stepKey, setStepKey] = useState<OnboardingStepKey>("business");
  const [steps, setSteps] = useState<OnboardingStepInfo[]>(ONBOARDING_WIZARD_STEPS);
  const total = steps.length;
  const copy = STEP_COPY[stepKey];
  const progressPercent = Math.round((step / total) * 100);
  const handleStepChange = useCallback((next: number, meta: OnboardingStepMeta) => {
    setStep(next);
    setStepKey(meta.key);
    setSteps(meta.steps);
  }, []);

  return (
    <div className="min-h-dvh bg-background text-on-background">
      <header className="sticky top-0 z-40 border-b border-outline-variant bg-surface/80 backdrop-blur-md">
        <div className="mx-auto flex h-16 w-full max-w-container-max items-center justify-between px-4 sm:px-gutter">
          <Link href="/" className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-container text-on-primary">
              <span className="material-symbols-outlined material-symbols-filled text-[22px]">
                architecture
              </span>
            </div>
            <span className="font-display text-headline-sm text-headline-sm font-bold text-primary">
              BMS Pro Trade
            </span>
          </Link>
          <div className="flex items-center gap-3">
            <div className="hidden items-center gap-2 rounded-full bg-surface-container-low px-4 py-2 sm:flex">
              <div className="h-2 w-24 overflow-hidden rounded-full bg-surface-variant">
                <div
                  className="h-full rounded-full bg-primary transition-all duration-300"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <span className="font-body text-[12px] font-semibold text-primary">
                Step {step} of {total}
              </span>
            </div>
            <Link
              href="/login"
              className="font-body text-[13px] font-semibold text-primary hover:text-primary-container"
            >
              Sign in
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-container-max gap-gutter px-4 py-8 sm:px-gutter sm:py-10">
        <aside className="hidden w-[260px] shrink-0 flex-col gap-4 lg:flex">
          <div>
            <h3 className="mb-2 px-3 font-body text-[12px] font-semibold uppercase tracking-wider text-on-surface-variant">
              Onboarding Steps
            </h3>
            <nav className="flex flex-col gap-1">
              {steps.map((item) => {
                const isComplete = step > item.id;
                const isActive = step === item.id;

                return (
                  <div
                    key={item.label}
                    className={
                      isActive
                        ? "flex items-center gap-3 rounded-xl border border-primary/20 bg-secondary-fixed px-3 py-3 text-on-secondary-fixed-variant"
                        : isComplete
                          ? "flex items-center gap-3 rounded-xl px-3 py-3 text-on-surface"
                          : "flex items-center gap-3 rounded-xl px-3 py-3 text-on-surface-variant opacity-60"
                    }
                  >
                    <span
                      className={`material-symbols-outlined ${
                        isActive || isComplete
                          ? "material-symbols-filled text-primary"
                          : "text-on-surface-variant"
                      }`}
                    >
                      {isComplete ? "check_circle" : item.icon}
                    </span>
                    <span className="font-body text-[14px] font-semibold">
                      {item.label}
                    </span>
                    {isActive && (
                      <span className="material-symbols-outlined ml-auto text-[16px] text-primary">
                        arrow_forward_ios
                      </span>
                    )}
                  </div>
                );
              })}
            </nav>
          </div>

          <div className="mt-auto rounded-xl border border-outline-variant bg-surface-container-high p-4">
            <p className="font-body text-[14px] font-semibold text-on-surface">
              Need help?
            </p>
            <p className="mt-1 font-body text-[13px] leading-relaxed text-on-surface-variant">
              Our team is available 24/7 to help you set up your trade account.
            </p>
            <a
              href="mailto:support@bmsprotrade.com"
              className="mt-3 inline-flex w-full items-center justify-center rounded-lg border border-outline-variant bg-surface-container-lowest px-4 py-2 font-body text-[13px] font-semibold text-primary hover:bg-white"
            >
              Contact support
            </a>
          </div>
        </aside>

        <section className="min-w-0 flex-1">
          <header className="mb-6">
            <p className="font-body text-[12px] font-semibold uppercase tracking-wider text-primary sm:hidden">
              Step {step} of {total}
            </p>
            <h1 className="font-display text-[28px] font-bold leading-[1.15] tracking-tight text-on-surface sm:text-display-lg">
              {copy.title}
            </h1>
            <p className="mt-2 font-body text-body-md text-on-surface-variant sm:text-body-lg">
              {copy.description}
            </p>
          </header>

          <BusinessOnboardingForm
            mode="self_signup"
            endpoint="/api/onboarding/submit"
            submitLabel="Finish & sign in"
            onStepChange={handleStepChange}
            initialPlanId={initialPlanId}
            salesRef={salesRef}
          />
        </section>
      </main>
    </div>
  );
}
