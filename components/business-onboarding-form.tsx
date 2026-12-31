"use client";

import {
  AU_STATES,
  AU_TIMEZONES,
  BUSINESS_STRUCTURES,
  BUSINESS_TYPES,
  DEFAULT_AU_TIMEZONE,
  iconForBusinessType,
  formatAbn,
  normaliseServiceAreas,
  passwordStrength,
  titleCaseServiceArea,
  validateAccountStep,
  validateBusinessStep,
  validatePlanStep,
  validateWorkspaceStep,
  type AuState,
  type AuTimezone,
  type BusinessStructure,
  type BusinessType,
  type PlanId,
} from "@/lib/onboarding/types";
import { ServiceAreasField } from "@/components/service-areas-field";
import { NdisGroupPicker } from "@/components/ndis/group-picker";
import { coverageFromCataloguePayload, type NdisItemCoverage } from "@/lib/care-funding/catalogue-versions";
import { NDIS_GROUPS } from "@/lib/ndis/catalogue";
import {
  EMPTY_SERVICES_INPUT,
  parseNdisServicesInput,
  type NdisOperatingPath,
  type NdisServicesInput,
} from "@/lib/ndis/types";
import {
  clearSignupDraft,
  mergeSignupDraft,
  readSignupDraft,
  saveSignupDraft,
  SIGNUP_EMAIL_KEY,
  withoutSecrets,
} from "@/lib/onboarding/signup-draft";
import {
  formatLimitLabel,
  formatRenewalLabel,
  planThemeGradient,
  planThemeSurface,
} from "@/lib/subscription-plans/theme";
import type { SubscriptionPlanDisplay } from "@/lib/subscription-plans/display";
import { onboardingPlanGroups } from "@/lib/subscription-plans/offers";
import { PlanBundleDetails } from "@/components/plan-bundle-details";
import { formatMessageQuotaLabel } from "@/lib/sms-packages/helpers";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  FormEvent,
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useState,
} from "react";

type Mode = "self_signup" | "super_admin_create";
/** 1-based position in the current step list (3 steps, or up to 5 with NDIS). */
export type OnboardingWizardStep = number;
type Step = OnboardingWizardStep;
export type OnboardingStepKey = "business" | "workspace" | "ndis" | "account" | "plan";
export type OnboardingStepInfo = {
  id: number;
  key: OnboardingStepKey;
  label: string;
  icon: string;
};
export type OnboardingStepMeta = {
  key: OnboardingStepKey;
  total: number;
  steps: OnboardingStepInfo[];
};

export type BusinessOnboardingFormHandle = {
  goContinue: () => void;
  goBack: () => void;
};

type Props = {
  mode: Mode;
  endpoint: string;
  submitLabel?: string;
  compact?: boolean;
  /** When true with compact, footer is rendered by the parent modal (service-template style). */
  externalFooter?: boolean;
  onSuccess?: (tenantId: string) => void;
  onStepChange?: (step: OnboardingWizardStep, meta: OnboardingStepMeta) => void;
  onSubmittingChange?: (isSubmitting: boolean) => void;
  getRequestHeaders?: () => Promise<Record<string, string> | null>;
  /** Pre-select a plan from `/onboard?planId=...`. */
  initialPlanId?: string;
  /** Sales lead id from `/onboard?salesRef=...`, sent with a self sign-up. */
  salesRef?: string;
};

type FormState = {
  businessType: BusinessType;
  businessName: string;
  abn: string;
  businessStructure: BusinessStructure;
  registeredForGst: boolean;
  businessAddress: string;
  state: AuState;
  postcode: string;
  timezone: AuTimezone;
  businessPhone: string;
  ownerFullName: string;
  accountEmail: string;
  password: string;
  confirmPassword: string;
  selectedPlanId: PlanId | undefined;
  serviceAreas: string[];
  logoUrl: string | null;
  workspacePath: NdisOperatingPath;
  ndisSetup: NdisServicesInput;
};

const INITIAL_STATE: FormState = {
  businessType: "Plumbing",
  businessName: "",
  abn: "",
  businessStructure: "Pty Ltd",
  registeredForGst: false,
  businessAddress: "",
  state: "NSW",
  postcode: "",
  timezone: DEFAULT_AU_TIMEZONE,
  businessPhone: "",
  ownerFullName: "",
  accountEmail: "",
  password: "",
  confirmPassword: "",
  selectedPlanId: undefined,
  serviceAreas: [""],
  logoUrl: null,
  workspacePath: "standard",
  ndisSetup: EMPTY_SERVICES_INPUT,
};

/** Rebuilds the form from a browser draft; anything malformed keeps its default. */
function formFromDraft(saved: Record<string, unknown>): FormState {
  return mergeSignupDraft(INITIAL_STATE, saved, {
    workspacePath: (value) => (value === "ndis" || value === "standard" ? value : undefined),
    ndisSetup: (value) => {
      const parsed = parseNdisServicesInput(value);
      return parsed.ok ? parsed.value : undefined;
    },
  });
}

/** True when the owner has typed or chosen something worth keeping. */
function hasDraftContent(form: FormState): boolean {
  const comparable = (value: FormState) =>
    JSON.stringify({ ...withoutSecrets(value), selectedPlanId: null });
  return comparable(form) !== comparable(INITIAL_STATE);
}

const STEP_DEFINITIONS: Record<OnboardingStepKey, { label: string; icon: string }> = {
  business: { label: "Business", icon: "storefront" },
  workspace: { label: "Workspace", icon: "hub" },
  ndis: { label: "NDIS services", icon: "health_and_safety" },
  account: { label: "Account", icon: "person" },
  plan: { label: "Plan", icon: "workspace_premium" },
};

/**
 * Standard signup keeps its three steps. When NDIS setup is available, a
 * separate "How will you use BMS Pro Trade?" step follows Business, and the
 * NDIS services step appears only if the owner chooses NDIS.
 */
export function onboardingWizardSteps(
  ndisAvailable: boolean,
  path: NdisOperatingPath,
): OnboardingStepInfo[] {
  const keys: OnboardingStepKey[] = ["business"];
  if (ndisAvailable) keys.push("workspace");
  if (ndisAvailable && path === "ndis") keys.push("ndis");
  keys.push("account", "plan");
  return keys.map((key, index) => ({ id: index + 1, key, ...STEP_DEFINITIONS[key] }));
}

export const ONBOARDING_WIZARD_STEPS = onboardingWizardSteps(false, "standard");

/** Step intro — plain text in tenant modal; gradient banner in other compact layouts. */
function OnboardingStepIntro({
  step,
  total,
  stepLabel,
  title,
  subtitle,
  compact,
  externalFooter,
}: {
  step: Step;
  total: number;
  stepLabel: string;
  title: string;
  subtitle: string;
  compact: boolean;
  externalFooter: boolean;
}) {
  if (compact && externalFooter) {
    return (
      <>
        <p className="font-body text-[12px] font-semibold uppercase tracking-wider text-primary">
          Step {step} of {total}
        </p>
        <header>
          <h3 className="font-display text-headline-sm font-semibold text-on-surface">
            {title}
          </h3>
          <p className="mt-1 font-body text-body-md text-on-surface-variant">
            {subtitle}
          </p>
        </header>
      </>
    );
  }

  if (compact) {
    return (
      <div className="relative overflow-hidden rounded-xl bg-gradient-to-br from-[#00174b] via-primary-container to-primary px-3.5 py-3 text-on-primary">
        <p className="font-body text-[10px] font-bold uppercase tracking-[0.14em] text-white/80">
          Step {step} · {stepLabel}
        </p>
        <h3 className="mt-0.5 font-display text-[1.05rem] font-semibold leading-tight text-white">
          {title}
        </h3>
        <p className="mt-1 font-body text-[12px] leading-snug text-white/85">
          {subtitle}
        </p>
      </div>
    );
  }

  return (
    <header>
      <h2 className="font-display text-headline-sm font-semibold text-on-surface">
        {title}
      </h2>
      <p className="mt-1 font-body text-body-md text-on-surface-variant">
        {subtitle}
      </p>
    </header>
  );
}

/** Scrollable step body in compact modals; plain fragment on full-page onboarding. */
function OnboardingFormScrollArea({
  compact,
  externalFooter,
  children,
}: {
  compact: boolean;
  externalFooter: boolean;
  children: React.ReactNode;
}) {
  if (!compact) return <>{children}</>;

  if (externalFooter) {
    return (
      <div className="h-full min-h-0 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6 sm:py-6">
        <div className="flex flex-col gap-5">{children}</div>
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="flex flex-col gap-5">{children}</div>
    </div>
  );
}

export const BusinessOnboardingForm = forwardRef<
  BusinessOnboardingFormHandle,
  Props
>(function BusinessOnboardingForm(
  {
    mode,
    endpoint,
    submitLabel,
    compact = false,
    externalFooter = false,
    onSuccess,
    onStepChange,
    onSubmittingChange,
    getRequestHeaders,
    initialPlanId,
    salesRef,
  },
  ref,
) {
  const router = useRouter();
  const [step, setStep] = useState<Step>(1);
  const [form, setForm] = useState<FormState>(INITIAL_STATE);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [plans, setPlans] = useState<SubscriptionPlanDisplay[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [plansError, setPlansError] = useState<string | null>(null);
  const [ndisAvailable, setNdisAvailable] = useState(false);
  const [ndisCoverage, setNdisCoverage] = useState<NdisItemCoverage | null>(null);
  /** Browser drafts are for owners signing themselves up only. */
  const draftEnabled = mode === "self_signup";
  const [draftReady, setDraftReady] = useState(!draftEnabled);
  const [draftRestoredAt, setDraftRestoredAt] = useState<number | null>(null);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);

  const steps = useMemo(
    () => onboardingWizardSteps(ndisAvailable, form.workspacePath),
    [ndisAvailable, form.workspacePath],
  );
  const maxStep = steps.length;
  const stepKey: OnboardingStepKey = steps[step - 1]?.key ?? "business";
  const stepLabel = steps[step - 1]?.label ?? "Business";

  useEffect(() => {
    let active = true;
    let available = false;
    fetch("/api/ndis/catalogue", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { enabled?: boolean } | null) => {
        available = data?.enabled === true;
        if (active) {
          setNdisAvailable(available);
          setNdisCoverage(coverageFromCataloguePayload(data));
        }
      })
      .catch(() => {
        if (active) setNdisAvailable(false);
      })
      .finally(() => {
        // Restore a saved signup draft once we know which steps exist.
        if (!active || !draftEnabled) return;
        const saved = readSignupDraft(window.localStorage);
        if (saved) {
          const restored = formFromDraft(saved.form);
          // Keep a plan picked from the link (?planId=) over the saved one.
          setForm((current) => ({
            ...restored,
            selectedPlanId: current.selectedPlanId ?? restored.selectedPlanId,
          }));
          const index = onboardingWizardSteps(available, restored.workspacePath).findIndex(
            (s) => s.key === saved.stepKey,
          );
          if (index >= 0) setStep(index + 1);
          setDraftRestoredAt(saved.savedAt);
        }
        setDraftReady(true);
      });
    return () => {
      active = false;
    };
  }, [draftEnabled]);

  // Keep the draft up to date while the owner works. Passwords are never saved.
  useEffect(() => {
    if (!draftEnabled || !draftReady) return;
    const timer = window.setTimeout(() => {
      if (hasDraftContent(form)) saveSignupDraft(window.localStorage, form, stepKey);
      else clearSignupDraft(window.localStorage);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [draftEnabled, draftReady, form, stepKey]);

  const requirePassword = mode === "self_signup";
  const strength = passwordStrength(form.password);
  const strengthPercent = { weak: 25, fair: 50, good: 75, strong: 100 }[strength];
  const strengthColor = {
    weak: "bg-error",
    fair: "bg-tertiary",
    good: "bg-primary",
    strong: "bg-primary",
  }[strength];

  const planIds = useMemo(() => plans.map((plan) => plan.id), [plans]);
  const selectedPlan = plans.find((p) => p.id === form.selectedPlanId);

  useEffect(() => {
    let active = true;

    async function loadPlans() {
      setPlansLoading(true);
      setPlansError(null);
      try {
        const headers: Record<string, string> = {};
        if (getRequestHeaders) {
          const extra = await getRequestHeaders();
          if (extra) Object.assign(headers, extra);
        }
        const url =
          mode === "super_admin_create" && headers.Authorization
            ? "/api/packages"
            : "/api/packages/public";
        const res = await fetch(url, {
          headers,
          cache: "no-store",
        });
        const data = (await res.json()) as {
          ok?: boolean;
          plans?: SubscriptionPlanDisplay[];
          error?: string;
        };
        if (!active) return;
        if (!res.ok || !data.ok) {
          setPlans([]);
          setPlansError(data.error ?? "Could not load subscription plans.");
          return;
        }
        const loaded = data.plans ?? [];
        setPlans(loaded);
        const preferred =
          initialPlanId?.trim() &&
          loaded.some((plan) => plan.id === initialPlanId.trim())
            ? initialPlanId.trim()
            : loaded.length === 1
              ? loaded[0].id
              : null;
        if (preferred) {
          setForm((current) =>
            current.selectedPlanId
              ? current
              : { ...current, selectedPlanId: preferred },
          );
        }
      } catch {
        if (active) {
          setPlans([]);
          setPlansError("Could not load subscription plans.");
        }
      } finally {
        if (active) setPlansLoading(false);
      }
    }

    void loadPlans();
    return () => {
      active = false;
    };
  }, [mode, getRequestHeaders, initialPlanId]);

  useEffect(() => {
    onStepChange?.(step, { key: stepKey, total: maxStep, steps });
  }, [step, stepKey, maxStep, steps, onStepChange]);

  useEffect(() => {
    onSubmittingChange?.(isSubmitting);
  }, [isSubmitting, onSubmittingChange]);

  const completion = useMemo(() => {
    const stepSpan = Math.floor(100 / maxStep);
    const stepBase = (step - 1) * stepSpan;

    if (stepKey === "workspace") {
      return stepBase + stepSpan;
    }

    if (stepKey === "ndis") {
      const picked = form.ndisSetup.selections.length > 0 || form.ndisSetup.helpRequested;
      return stepBase + (picked ? stepSpan : Math.round(stepSpan / 3));
    }

    if (stepKey === "business") {
      const fields = [
        form.businessName.trim().length >= 2,
        form.abn.replace(/\D/g, "").length >= 2,
        form.businessPhone.trim().length >= 6,
        form.businessAddress.trim().length >= 2,
        form.postcode.length === 4,
        form.registeredForGst,
      ];
      const filled = fields.filter(Boolean).length;
      return stepBase + Math.round((filled / fields.length) * stepSpan);
    }

    if (stepKey === "account") {
      const fields = [
        form.ownerFullName.trim().length >= 2,
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.accountEmail.trim()),
        !requirePassword || form.password.length >= 8,
        !requirePassword || form.confirmPassword.length >= 8,
      ];
      const filled = fields.filter(Boolean).length;
      return stepBase + Math.round((filled / fields.length) * stepSpan);
    }

    return form.selectedPlanId ? 100 : stepBase + 10;
  }, [form, step, stepKey, maxStep, requirePassword]);

  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function selectPlan(planId: string) {
    setForm((current) => ({ ...current, selectedPlanId: planId }));
    setErrorMessage((current) =>
      current === "Please select a subscription plan." ||
      current === "Please select a valid subscription plan."
        ? null
        : current,
    );
  }

  function updateServiceArea(index: number, value: string) {
    setForm((current) => {
      const next = [...current.serviceAreas];
      next[index] = titleCaseServiceArea(value);
      return { ...current, serviceAreas: next };
    });
  }

  function addServiceArea() {
    setForm((current) => ({
      ...current,
      serviceAreas: [...current.serviceAreas, ""],
    }));
  }

  function removeServiceArea(index: number) {
    setForm((current) => {
      if (current.serviceAreas.length <= 1) {
        return { ...current, serviceAreas: [""] };
      }
      const next = current.serviceAreas.filter((_, i) => i !== index);
      return { ...current, serviceAreas: next };
    });
  }

  const [logoUploading, setLogoUploading] = useState(false);

  async function handleLogoFile(file: File) {
    setErrorMessage(null);
    setLogoUploading(true);
    try {
      const headers: Record<string, string> = {};
      if (getRequestHeaders) {
        const extra = await getRequestHeaders();
        if (extra) Object.assign(headers, extra);
      }
      const body = new FormData();
      body.append("file", file);
      const response = await fetch("/api/uploads/business-logo", {
        method: "POST",
        headers,
        body,
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        imageUrl?: string;
        error?: string;
      };
      if (!response.ok || !payload.ok || !payload.imageUrl) {
        throw new Error(payload.error ?? "Could not upload logo.");
      }
      update("logoUrl", payload.imageUrl);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Could not upload logo.",
      );
    } finally {
      setLogoUploading(false);
    }
  }

  function validateCurrentStep(): string | null {
    if (stepKey === "business") {
      const result = validateBusinessStep(form);
      return result.ok ? null : result.error;
    }
    if (stepKey === "workspace" || stepKey === "ndis") {
      // NDIS services may be left incomplete: the owner finishes after activation.
      const result = validateWorkspaceStep(form);
      return result.ok ? null : result.error;
    }
    if (stepKey === "account") {
      const result = validateAccountStep(form, { requirePassword });
      return result.ok ? null : result.error;
    }
    const result = validatePlanStep(form, planIds);
    if (!result.ok) return result.error;
    // Re-check every earlier step, e.g. after going back and changing the path.
    const workspace = validateWorkspaceStep(form);
    return workspace.ok ? null : workspace.error;
  }

  function handleContinue() {
    setErrorMessage(null);
    const error = validateCurrentStep();
    if (error) {
      setErrorMessage(error);
      return;
    }
    if (step < maxStep) setStep((s) => s + 1);
  }

  function handleBack() {
    setErrorMessage(null);
    if (step > 1) setStep((s) => s - 1);
  }

  function saveAndFinishLater() {
    const saved = saveSignupDraft(window.localStorage, form, stepKey);
    setDraftNotice(
      saved
        ? "Saved on this device. Open this page again in this browser within 7 days to carry on from here. Your password is not saved."
        : "This browser would not save your progress (private browsing may block it). Keep this page open to finish.",
    );
  }

  function startOver() {
    clearSignupDraft(window.localStorage);
    setForm(INITIAL_STATE);
    setStep(1);
    setDraftRestoredAt(null);
    setDraftNotice(null);
    setErrorMessage(null);
  }

  function choosePath(path: NdisOperatingPath) {
    setErrorMessage(null);
    setForm((current) => ({ ...current, workspacePath: path }));
  }

  useImperativeHandle(ref, () => ({
    goContinue: handleContinue,
    goBack: handleBack,
  }));

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    const error = validateCurrentStep();
    if (error) {
      setErrorMessage(error);
      return;
    }

    setIsSubmitting(true);

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (getRequestHeaders) {
        const extra = await getRequestHeaders();
        if (extra === null) {
          setErrorMessage("Your session expired. Please sign in again.");
          setIsSubmitting(false);
          return;
        }
        Object.assign(headers, extra);
      }

      const { password, confirmPassword, ...rest } = form;
      const ndisChosen = ndisAvailable && rest.workspacePath === "ndis";
      const cleanedRest = {
        ...rest,
        serviceAreas: normaliseServiceAreas(rest.serviceAreas),
        workspacePath: ndisChosen ? "ndis" : "standard",
        ndisSetup: ndisChosen ? rest.ndisSetup : null,
      };
      const body = requirePassword
        ? { ...cleanedRest, password, confirmPassword, ...(salesRef ? { salesRef } : {}) }
        : cleanedRest;

      const response = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      const data = (await response.json()) as {
        ok?: boolean;
        error?: string;
        tenantId?: string;
      };

      if (!response.ok || !data.ok) {
        setErrorMessage(data.error ?? "Could not submit your details.");
        return;
      }

      if (draftEnabled) clearSignupDraft(window.localStorage);
      setDraftRestoredAt(null);
      setDraftNotice(null);

      if (mode === "self_signup") {
        // Go to the login page, which says the account was created and to verify the email first. Staying here and
        // resetting to step 1 looked as if nothing had been created.
        try {
          window.sessionStorage.setItem(SIGNUP_EMAIL_KEY, form.accountEmail.trim());
        } catch {
          // Storage can be blocked (private browsing); the login page then just leaves the email empty.
        }
        router.replace(`/login?created=${ndisChosen ? "ndis" : "1"}`);
        return;
      }

      setSuccessMessage(
        ndisChosen
          ? "Tenant created. The owner's NDIS request is saved; they confirm it after activating their account."
          : "Tenant created successfully.",
      );
      setForm(INITIAL_STATE);
      setStep(1);

      if (onSuccess && data.tenantId) {
        onSuccess(data.tenantId);
      } else if (mode === "super_admin_create") {
        router.push("/dashboard/tenants");
        router.refresh();
      }
    } catch {
      setErrorMessage("Network error. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  }

  const useExternalFooter = compact && externalFooter;

  return (
    <div
      className={
        compact && !externalFooter
          ? "flex h-full min-h-0 flex-col"
          : compact
            ? "h-full min-h-0"
            : "grid grid-cols-1 gap-6 lg:grid-cols-[1fr_320px]"
      }
    >
      <form
        id={useExternalFooter ? "tenant-onboard-form" : undefined}
        onSubmit={handleSubmit}
        className={
          useExternalFooter
            ? "h-full min-h-0 overflow-hidden"
            : compact
              ? "flex min-h-0 flex-1 flex-col overflow-hidden"
              : "flex flex-col gap-5"
        }
        noValidate
      >
        <OnboardingFormScrollArea
          compact={compact}
          externalFooter={externalFooter}
        >
        {/* Stepper — full-page only; compact modals use header step pills */}
        {!compact ? (
        <nav
          aria-label="Onboarding progress"
          className="flex items-center justify-center gap-2 sm:gap-4"
        >
          {steps.map((s, index) => {
            const isComplete = step > s.id;
            const isActive = step === s.id;
            return (
              <div key={s.id} className="flex items-center gap-2 sm:gap-4">
                <div className="flex flex-col items-center gap-1.5">
                  <div
                    className={`flex h-10 w-10 items-center justify-center rounded-full border-2 transition-all ${
                      isComplete
                        ? "border-primary bg-primary text-on-primary"
                        : isActive
                          ? "border-primary bg-primary text-on-primary"
                          : "border-outline-variant bg-surface-container-low text-on-surface-variant"
                    }`}
                  >
                    {isComplete ? (
                      <span className="material-symbols-outlined text-[20px]">
                        check
                      </span>
                    ) : (
                      <span className="material-symbols-outlined text-[20px]">
                        {s.icon}
                      </span>
                    )}
                  </div>
                  <span
                    className={`hidden font-body text-[12px] font-semibold sm:block ${
                      isActive || isComplete ? "text-primary" : "text-on-surface-variant"
                    }`}
                  >
                    {s.label}
                  </span>
                </div>
                {index < steps.length - 1 && (
                  <div
                    className={`mb-5 h-0.5 w-8 sm:w-16 ${
                      step > s.id ? "bg-primary" : "bg-outline-variant"
                    }`}
                  />
                )}
              </div>
            );
          })}
        </nav>
        ) : null}

        {errorMessage &&
        !(
          stepKey === "plan" &&
          form.selectedPlanId &&
          (errorMessage === "Please select a subscription plan." ||
            errorMessage === "Please select a valid subscription plan.")
        ) ? (
          <div className="flex items-start gap-2 rounded-lg border border-error/30 bg-error-container/60 px-3 py-2.5 font-body text-[13px] text-on-error-container">
            <span className="material-symbols-outlined material-symbols-filled mt-0.5 text-[18px] text-error">
              error
            </span>
            <span>{errorMessage}</span>
          </div>
        ) : null}
        {draftRestoredAt && !successMessage ? (
          <div className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-primary/30 bg-primary-fixed/40 px-3 py-2.5 font-body text-[13px] text-on-primary-fixed-variant">
            <span className="flex items-start gap-2">
              <span className="material-symbols-outlined material-symbols-filled mt-0.5 text-[18px] text-primary">
                history
              </span>
              <span>
                Welcome back. We restored what you saved on{" "}
                {new Date(draftRestoredAt).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" })}.
                {form.password ? "" : " Enter your password again when you reach it."}
              </span>
            </span>
            <button type="button" onClick={startOver} className="font-semibold text-primary underline">
              Start over
            </button>
          </div>
        ) : null}
        {successMessage && (
          <div className="flex items-start gap-2 rounded-lg border border-primary/30 bg-primary-fixed/40 px-3 py-2.5 font-body text-[13px] text-on-primary-fixed-variant">
            <span className="material-symbols-outlined material-symbols-filled mt-0.5 text-[18px] text-primary">
              check_circle
            </span>
            <span>{successMessage}</span>
          </div>
        )}

        {/* Step 1 — Business */}
        {stepKey === "business" && (
          <div className="flex flex-col gap-5">
            <OnboardingStepIntro
              step={step}
              total={maxStep}
              stepLabel={stepLabel}
              compact={compact}
              externalFooter={externalFooter}
              title={
                compact && externalFooter
                  ? "Business details"
                  : "Tell us about your trade business"
              }
              subtitle="What trade do you specialise in?"
            />

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {BUSINESS_TYPES.map((type) => {
                const isActive = form.businessType === type.id;
                return (
                  <button
                    type="button"
                    key={type.id}
                    onClick={() => update("businessType", type.id)}
                    className={`relative flex flex-col items-center gap-2 rounded-xl p-3 text-center transition-all ${
                      isActive
                        ? "border-2 border-primary bg-primary-fixed/40"
                        : "border border-outline-variant bg-surface-container-lowest hover:bg-surface-container-low"
                    }`}
                  >
                    {isActive && (
                      <span className="material-symbols-outlined material-symbols-filled absolute right-1.5 top-1.5 text-[16px] text-primary">
                        check_circle
                      </span>
                    )}
                    <span
                      className={`material-symbols-outlined text-[28px] ${
                        isActive ? "text-primary" : "text-outline"
                      }`}
                    >
                      {type.icon}
                    </span>
                    <span className="font-body text-[11px] font-semibold leading-tight text-on-surface sm:text-[12px]">
                      {type.id}
                    </span>
                  </button>
                );
              })}
            </div>

            <Field label="Business Name" required>
              <input
                type="text"
                required
                value={form.businessName}
                onChange={(e) => update("businessName", e.target.value)}
                placeholder="e.g. FlowState Plumbing"
                className={INPUT_CLASS}
              />
            </Field>

            <div className="flex flex-col gap-2">
              <span className="flex items-center gap-1.5 font-body text-[13px] font-semibold tracking-wide text-on-surface-variant">
                <span className="material-symbols-outlined text-[16px] text-primary">
                  imagesmode
                </span>
                Business Logo
                <span className="font-normal text-outline">(optional)</span>
              </span>
              <div
                className={`flex items-center gap-4 rounded-2xl border bg-gradient-to-br from-surface-container-lowest to-surface-container-low p-4 transition-colors ${
                  form.logoUrl
                    ? "border-primary/30"
                    : "border-dashed border-outline-variant"
                }`}
              >
                <label
                  className={`group relative flex h-20 w-20 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-2xl border-2 bg-surface-container shadow-sm transition-all ${
                    form.logoUrl
                      ? "border-white ring-1 ring-primary/20"
                      : "border-dashed border-outline-variant hover:border-primary/50 hover:bg-primary-fixed/20"
                  } ${logoUploading ? "pointer-events-none" : ""}`}
                >
                  {form.logoUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={form.logoUrl}
                      alt="Business logo"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="flex flex-col items-center text-outline transition-colors group-hover:text-primary">
                      <span className="material-symbols-outlined text-[26px]">
                        add_photo_alternate
                      </span>
                    </span>
                  )}
                  {logoUploading ? (
                    <span className="absolute inset-0 flex items-center justify-center bg-black/40 text-white">
                      <span className="material-symbols-outlined animate-spin text-[24px]">
                        progress_activity
                      </span>
                    </span>
                  ) : null}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    className="sr-only"
                    disabled={logoUploading}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (file) void handleLogoFile(file);
                    }}
                  />
                </label>
                <div className="min-w-0 flex-1">
                  <p className="font-body text-[13px] font-semibold text-on-surface">
                    {form.logoUrl ? "Logo added" : "Add your logo"}
                  </p>
                  <p className="mt-0.5 font-body text-[12px] leading-snug text-on-surface-variant">
                    Shown on your booking page, dashboard, and customer emails.
                    PNG, JPG, WebP or GIF · up to 5 MB.
                  </p>
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <label
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 font-body text-[12px] font-semibold text-on-primary shadow-sm transition-colors hover:bg-primary/90 ${
                        logoUploading ? "pointer-events-none opacity-60" : ""
                      }`}
                    >
                      <span
                        className={`material-symbols-outlined text-[16px] ${
                          logoUploading ? "animate-spin" : ""
                        }`}
                      >
                        {logoUploading ? "progress_activity" : "upload"}
                      </span>
                      {logoUploading
                        ? "Uploading…"
                        : form.logoUrl
                          ? "Replace"
                          : "Upload logo"}
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/gif"
                        className="sr-only"
                        disabled={logoUploading}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (file) void handleLogoFile(file);
                        }}
                      />
                    </label>
                    {form.logoUrl ? (
                      <button
                        type="button"
                        onClick={() => update("logoUrl", null)}
                        className="inline-flex items-center gap-1 rounded-lg border border-outline-variant px-2.5 py-1.5 font-body text-[12px] font-semibold text-on-surface-variant transition-colors hover:border-error/40 hover:text-error"
                      >
                        <span className="material-symbols-outlined text-[16px]">
                          delete
                        </span>
                        Remove
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <Field label="ABN" optional>
                <input
                  type="text"
                  inputMode="numeric"
                  value={form.abn}
                  onChange={(e) => update("abn", formatAbn(e.target.value))}
                  placeholder="12 345 678 901"
                  className={INPUT_CLASS}
                />
              </Field>
              <div className="flex flex-col gap-2">
                <span className="font-body text-[13px] font-semibold tracking-wide text-on-surface-variant">
                  Business Structure
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {BUSINESS_STRUCTURES.map((structure) => {
                    const isActive = form.businessStructure === structure.id;
                    return (
                      <button
                        type="button"
                        key={structure.id}
                        onClick={() => update("businessStructure", structure.id)}
                        className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 font-body text-[12px] font-semibold transition-all ${
                          isActive
                            ? "border-2 border-primary bg-primary-fixed/30 text-primary"
                            : "border-outline-variant bg-surface-container-lowest text-on-surface hover:bg-surface-container-low"
                        }`}
                      >
                        <span className="material-symbols-outlined text-[18px]">
                          {structure.icon}
                        </span>
                        {structure.id}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest px-4 py-3.5">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 flex-1 pr-2">
                  <p className="font-body text-[13px] font-semibold leading-snug text-on-surface">
                    Registered for GST?
                  </p>
                  <p className="mt-1 font-body text-[12px] leading-relaxed text-on-surface-variant">
                    Required for businesses with turnover over AU$75,000
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1.5 pt-0.5">
                  <span
                    className={`font-body text-[11px] font-bold uppercase tracking-wide ${
                      form.registeredForGst ? "text-primary" : "text-outline"
                    }`}
                  >
                    {form.registeredForGst ? "Yes" : "No"}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={form.registeredForGst}
                    aria-label="Registered for GST"
                    onClick={() =>
                      update("registeredForGst", !form.registeredForGst)
                    }
                    className={`relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${
                      form.registeredForGst ? "bg-primary" : "bg-outline-variant/80"
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-all duration-200 ${
                        form.registeredForGst ? "left-[22px]" : "left-0.5"
                      }`}
                    />
                  </button>
                </div>
              </div>
            </div>

            <SectionDivider label="Location details" />

            <Field label="Business Address" optional>
              <input
                type="text"
                value={form.businessAddress}
                onChange={(e) => update("businessAddress", e.target.value)}
                placeholder="Street address"
                className={INPUT_CLASS}
              />
            </Field>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Field label="State" required>
                <SelectInput
                  value={form.state}
                  onChange={(e) => update("state", e.target.value as AuState)}
                >
                  {AU_STATES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </SelectInput>
              </Field>
              <Field label="Postcode" required>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  required
                  value={form.postcode}
                  onChange={(e) =>
                    update("postcode", e.target.value.replace(/\D/g, ""))
                  }
                  placeholder="2000"
                  className={INPUT_CLASS}
                />
              </Field>
              <Field label="Timezone" required>
                <SelectInput
                  value={form.timezone}
                  onChange={(e) =>
                    update("timezone", e.target.value as AuTimezone)
                  }
                >
                  {AU_TIMEZONES.map((tz) => (
                    <option key={tz.id} value={tz.id}>
                      {tz.label}
                    </option>
                  ))}
                </SelectInput>
              </Field>
            </div>

            <Field label="Business Phone" required>
              <div className="flex overflow-hidden rounded-lg border border-outline-variant bg-surface-container-low focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
                <span className="flex items-center border-r border-outline-variant bg-surface-container px-3 font-body text-[13px] font-semibold text-on-surface-variant">
                  +61
                </span>
                <input
                  type="tel"
                  required
                  value={form.businessPhone}
                  onChange={(e) => update("businessPhone", e.target.value)}
                  placeholder="400 000 000"
                  className="h-12 min-w-0 flex-1 bg-transparent px-4 font-body text-body-md text-on-surface placeholder:text-outline focus:outline-none"
                />
              </div>
            </Field>

            <SectionDivider label="Service areas" />

            <ServiceAreasField
              values={form.serviceAreas}
              onUpdate={updateServiceArea}
              onAdd={addServiceArea}
              onRemove={removeServiceArea}
            />
          </div>
        )}

        {/* Workspace path — separate from business type */}
        {stepKey === "workspace" && (
          <div className="flex flex-col gap-5">
            <OnboardingStepIntro
              step={step}
              total={maxStep}
              stepLabel={stepLabel}
              compact={compact}
              externalFooter={externalFooter}
              title="How will you use BMS Pro Trade?"
              subtitle={`Your business type stays ${form.businessType}. This is a separate workspace choice you can change later in Settings.`}
            />
            <div role="radiogroup" aria-label="Workspace use" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(
                [
                  {
                    path: "standard" as const,
                    icon: "handyman",
                    title: "Standard Trade",
                    body: "Work as BMS Pro Trade does today: requests, quotes, jobs, invoices and bookings.",
                  },
                  {
                    path: "ndis" as const,
                    icon: "health_and_safety",
                    title: "Set up NDIS with CarePlus",
                    body: "Keep your normal Trade work in this workspace. Connect CarePlus to turn on NDIS visit evidence for the services you choose.",
                  },
                ]
              ).map((option) => {
                const active = form.workspacePath === option.path;
                return (
                  <button
                    key={option.path}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => choosePath(option.path)}
                    className={`flex flex-col items-start gap-2 rounded-2xl border-2 p-4 text-left transition-all ${
                      active
                        ? "border-primary bg-primary-fixed/40 shadow-sm"
                        : "border-outline-variant bg-surface-container-lowest hover:border-primary/40"
                    }`}
                  >
                    <span className="flex w-full items-center justify-between">
                      <span className={`material-symbols-outlined text-[26px] ${active ? "material-symbols-filled text-primary" : "text-on-surface-variant"}`}>
                        {option.icon}
                      </span>
                      {active ? (
                        <span className="material-symbols-outlined material-symbols-filled text-[20px] text-primary">
                          check_circle
                        </span>
                      ) : null}
                    </span>
                    <span className="font-display text-[16px] font-semibold text-on-surface">
                      {option.title}
                    </span>
                    <span className="font-body text-[13px] leading-relaxed text-on-surface-variant">
                      {option.body}
                    </span>
                  </button>
                );
              })}
            </div>
            {form.workspacePath === "ndis" ? (
              <div className="flex items-start gap-2 rounded-lg border border-primary/25 bg-primary-fixed/35 px-3 py-2.5 font-body text-[13px] text-on-primary-fixed-variant">
                <span className="material-symbols-outlined material-symbols-filled mt-0.5 shrink-0 text-[18px] text-primary">
                  info
                </span>
                <p>
                  Choosing NDIS opens setup only. It does not change quotes, invoices, normal jobs or
                  pricing, does not turn on any NDIS tool and does not charge you.{" "}
                  {mode === "self_signup"
                    ? "After you activate your account you confirm your services and connect CarePlus."
                    : "This is recorded as an owner-requested setup. The owner confirms it after verifying their email; it is never activated on their behalf."}
                </p>
              </div>
            ) : null}
          </div>
        )}

        {/* NDIS services — only when the NDIS path is chosen */}
        {stepKey === "ndis" && (
          <div className="flex flex-col gap-5">
            <OnboardingStepIntro
              step={step}
              total={maxStep}
              stepLabel={stepLabel}
              compact={compact}
              externalFooter={externalFooter}
              title="Which NDIS services do you provide or plan to provide?"
              subtitle={`Choose from all ${NDIS_GROUPS.length} registration groups. Not sure? Continue and finish this after you activate your account, or ask for help.`}
            />
            <NdisGroupPicker
              mode="signup"
              coverage={ndisCoverage}
              value={form.ndisSetup}
              onChange={(next) => {
                update("ndisSetup", next);
                setDraftNotice(null);
              }}
            />
            {draftEnabled ? (
              <div className="flex flex-col gap-2 rounded-xl border border-outline-variant bg-surface-container-low px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="font-body text-[12px] text-on-surface-variant">
                  Not finished? Save your choices on this device and come back to this step.
                </p>
                <button
                  type="button"
                  onClick={saveAndFinishLater}
                  className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-outline-variant bg-surface-container-lowest px-4 py-2 font-body text-[13px] font-semibold text-on-surface transition-colors hover:bg-surface-container"
                >
                  <span className="material-symbols-outlined text-[18px]">bookmark</span>
                  Save and finish later
                </button>
              </div>
            ) : null}
            {draftNotice ? (
              <p role="status" className="flex items-start gap-2 rounded-lg border border-primary/30 bg-primary-fixed/40 px-3 py-2.5 font-body text-[13px] text-on-primary-fixed-variant">
                <span className="material-symbols-outlined material-symbols-filled mt-0.5 text-[18px] text-primary">
                  check_circle
                </span>
                {draftNotice}
              </p>
            ) : null}
          </div>
        )}

        {/* Step 2 — Account */}
        {stepKey === "account" && (
          <div className="flex flex-col gap-5">
            <OnboardingStepIntro
              step={step}
              total={maxStep}
              stepLabel={stepLabel}
              compact={compact}
              externalFooter={externalFooter}
              title={
                compact && externalFooter ? "Account details" : "Create your account"
              }
              subtitle={
                requirePassword
                  ? "Set up login credentials for your admin portal."
                  : "Enter the business owner contact details."
              }
            />

            <Field label="Your Full Name" required>
              <input
                type="text"
                required
                value={form.ownerFullName}
                onChange={(e) => update("ownerFullName", e.target.value)}
                placeholder="e.g. John Smith"
                className={INPUT_CLASS}
              />
            </Field>

            <Field label="Email Address" required>
              <input
                type="email"
                required
                value={form.accountEmail}
                onChange={(e) => update("accountEmail", e.target.value)}
                placeholder="admin@business.com"
                className={INPUT_CLASS}
              />
            </Field>

            {!requirePassword && (
              <div className="flex items-start gap-2 rounded-lg border border-primary/25 bg-primary-fixed/35 px-3 py-2.5 font-body text-[13px] text-on-primary-fixed-variant">
                <span className="material-symbols-outlined material-symbols-filled mt-0.5 shrink-0 text-[18px] text-primary">
                  lock
                </span>
                <p>
                  A secure activation link will be emailed to the business owner so they can choose their password.
                </p>
              </div>
            )}

            {requirePassword && (
              <>
                <Field label="Password" required>
                  <div className="relative">
                    <input
                      type={showPassword ? "text" : "password"}
                      required
                      value={form.password}
                      onChange={(e) => update("password", e.target.value)}
                      placeholder="Create a password"
                      className={`${INPUT_CLASS} pr-12`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-on-surface-variant"
                      aria-label={showPassword ? "Hide password" : "Show password"}
                    >
                      <span className="material-symbols-outlined text-[20px]">
                        {showPassword ? "visibility_off" : "visibility"}
                      </span>
                    </button>
                  </div>
                  {form.password.length > 0 && (
                    <div className="mt-2 flex items-center gap-2">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-variant">
                        <div
                          className={`h-full rounded-full transition-all ${strengthColor}`}
                          style={{ width: `${strengthPercent}%` }}
                        />
                      </div>
                      <span className="font-body text-[12px] font-semibold capitalize text-on-surface-variant">
                        {strength}
                      </span>
                    </div>
                  )}
                </Field>

                <Field label="Confirm Password" required>
                  <input
                    type={showPassword ? "text" : "password"}
                    required
                    value={form.confirmPassword}
                    onChange={(e) => update("confirmPassword", e.target.value)}
                    placeholder="Re-enter your password"
                    className={INPUT_CLASS}
                  />
                </Field>
              </>
            )}

            <BusinessSummaryCard form={form} />
          </div>
        )}

        {/* Step 3 — Plan */}
        {stepKey === "plan" && (
          <div className="flex flex-col gap-5">
            <OnboardingStepIntro
              step={step}
              total={maxStep}
              stepLabel={stepLabel}
              compact={compact}
              externalFooter={externalFooter}
              title={compact && externalFooter ? "Plan details" : "Choose your plan"}
              subtitle="Choose an AI Agent bundle with software included free, or the standalone software package."
            />

            {plansLoading ? (
              <div className="flex min-h-[160px] items-center justify-center rounded-xl border border-outline-variant bg-surface-container-lowest">
                <span className="material-symbols-outlined animate-spin text-[28px] text-primary">
                  progress_activity
                </span>
              </div>
            ) : plansError ? (
              <p className="rounded-xl border border-error/30 bg-error-container/40 px-4 py-3 font-body text-[13px] text-on-error-container">
                {plansError}
              </p>
            ) : plans.length === 0 ? (
              <p className="rounded-xl border border-outline-variant bg-surface-container-lowest px-4 py-3 font-body text-[13px] text-on-surface-variant">
                No subscription plans are available yet. Ask your platform admin to
                create packages first.
              </p>
            ) : (
              <div className="space-y-6">
                {onboardingPlanGroups(plans).map(group => <section key={group.type}>
                  <h3 className="font-display text-lg font-bold text-on-surface">{group.title}</h3>
                  <p className="mb-4 mt-1 font-body text-[13px] text-on-surface-variant">{group.description}</p>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 lg:items-stretch">
                {group.plans.map((plan) => {
                  const isActive = form.selectedPlanId === plan.id;
                  const gradient = planThemeGradient(plan.color);
                  const featurePreview = plan.features.slice(0, 3);
                  const sms = plan.bundledSmsPackage;
                  return (
                    <div
                      key={plan.id}
                      className={`flex flex-col overflow-hidden rounded-2xl transition-all ${
                        isActive
                          ? "border-2 border-primary shadow-lg shadow-primary/15 ring-2 ring-primary/10"
                          : "border border-outline-variant hover:border-primary/30 hover:shadow-md"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => selectPlan(plan.id)}
                        className="flex h-full flex-col p-0 text-left"
                      >
                        <div
                          className={`shrink-0 bg-gradient-to-br ${gradient} px-4 py-4 text-white`}
                        >
                          <div className="mb-2 h-5">
                            {plan.popular ? (
                              <span className="inline-flex rounded-full bg-white/20 px-2 py-0.5 font-body text-[10px] font-bold uppercase">
                                Most Popular
                              </span>
                            ) : null}
                          </div>
                        <h3 className="font-display text-[16px] font-bold leading-tight">
                          {plan.name}
                        </h3>
                        <p className="mt-2 font-display text-[22px] font-bold">
                          {plan.priceLabel}
                        </p>
                        <p className="mt-1 font-body text-[11px] text-white/85">
                          {formatRenewalLabel(
                            plan.billingCycle,
                            plan.validityDays,
                          )}
                        </p>
                        <div className="mt-3 space-y-1.5 font-body text-[11px] text-white/90">
                          <span className="flex items-center gap-1">
                            <span className="material-symbols-outlined text-[14px]">
                              groups
                            </span>
                            {formatLimitLabel(plan.staff, "Staff", "Staff")}
                          </span>
                          {sms ? (
                            <span className="flex items-center gap-1">
                              <span className="material-symbols-outlined text-[14px]">
                                sms
                              </span>
                              <span className="font-semibold">{sms.name}</span>
                              <span className="text-white/75">
                                · {formatMessageQuotaLabel(sms.messageQuota)}
                              </span>
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div
                        className={`flex min-h-0 flex-1 flex-col ${planThemeSurface(plan.color)} px-4 py-3`}
                      >
                        <div className="flex-1">
                          <div className="mb-3"><PlanBundleDetails plan={plan} /></div>
                          <div className="min-h-[1.125rem]">
                            {plan.trialDays > 0 ? (
                              <p className="font-body text-[11px] font-semibold text-primary">
                                {plan.trialDays}-day free trial included
                              </p>
                            ) : null}
                          </div>
                          {sms ? (
                            <p className="mt-2 font-body text-[11px] font-semibold text-teal-700">
                              Includes {sms.name}
                            </p>
                          ) : null}
                          <div className="mt-2">
                            {plan.description ? (
                              <p className="line-clamp-3 font-body text-[12px] leading-relaxed text-on-surface-variant">
                                {plan.description}
                              </p>
                            ) : null}
                          </div>
                          <ul className="mt-2 space-y-1.5">
                            {sms ? (
                              <li className="flex items-start gap-1.5 font-body text-[11px] text-on-surface-variant">
                                <span className="material-symbols-outlined text-[14px] text-teal-600">
                                  sms
                                </span>
                                <span>
                                  <span className="font-semibold text-on-surface">
                                    {sms.name}
                                  </span>
                                  {" — "}
                                  {formatMessageQuotaLabel(sms.messageQuota)} included
                                </span>
                              </li>
                            ) : null}
                            {featurePreview.map((feature) => (
                              <li
                                key={feature}
                                className="flex items-start gap-1.5 font-body text-[11px] text-on-surface-variant"
                              >
                                <span className="material-symbols-outlined text-[14px] text-primary">
                                  check_circle
                                </span>
                                <span>{feature}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                        <span
                          className={`mt-3 inline-flex h-9 w-full shrink-0 items-center justify-center rounded-lg font-body text-[13px] font-semibold ${
                            isActive
                              ? "bg-primary text-on-primary"
                              : "bg-white/80 text-on-surface shadow-sm"
                          }`}
                        >
                          {isActive ? "Selected" : "Select Plan"}
                        </span>
                      </div>
                    </button>
                    </div>
                  );
                })}
                  </div>
                </section>)}
                {selectedPlan && <div aria-live="polite" className="rounded-xl border border-primary/20 bg-primary/5 p-4"><p className="mb-3 font-body text-[14px] font-bold text-on-surface">Selected: {selectedPlan.name} — {selectedPlan.priceLabel}</p><PlanBundleDetails plan={selectedPlan} /></div>}
              </div>
            )}
          </div>
        )}
        </OnboardingFormScrollArea>

        {!useExternalFooter ? (
        /* Footer actions — inline when not using modal footer */
        <div
          className={
            compact
              ? `flex shrink-0 items-center gap-3 border-t border-outline-variant bg-background py-3 shadow-[0_-8px_24px_rgba(0,42,150,0.08)] -mx-5 px-5 sm:-mx-6 sm:px-6 ${
                  step === 1 && mode !== "self_signup"
                    ? "justify-end"
                    : "justify-between"
                }`
              : "flex flex-col-reverse items-stretch justify-between gap-3 border-t border-outline-variant pt-4 sm:flex-row sm:items-center"
          }
        >
          {step === 1 ? (
            mode === "self_signup" ? (
              <Link
                href="/login"
                className="inline-flex items-center gap-1 font-body text-[13px] font-semibold text-on-surface-variant hover:text-primary"
              >
                <span className="material-symbols-outlined text-[18px]">
                  arrow_back
                </span>
                Back to Sign In
              </Link>
            ) : compact ? null : (
              <span />
            )
          ) : (
            <button
              type="button"
              onClick={handleBack}
              className={
                compact
                  ? "rounded-lg border border-outline-variant px-4 py-2.5 font-body text-[13px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low"
                  : "inline-flex items-center gap-1 font-body text-[13px] font-semibold text-on-surface-variant hover:text-primary"
              }
            >
              {compact ? (
                "Back"
              ) : (
                <>
                  <span className="material-symbols-outlined text-[18px]">
                    arrow_back
                  </span>
                  Back
                </>
              )}
            </button>
          )}

          {step < maxStep ? (
            <button
              type="button"
              onClick={handleContinue}
              className={
                compact
                  ? "flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 font-body text-[13px] font-semibold text-on-primary"
                  : "flex items-center justify-center gap-2 rounded-lg bg-primary px-8 py-3 font-body text-label-bold text-on-primary shadow-md shadow-primary/20 transition-all hover:bg-primary/90"
              }
            >
              Continue
              <span className="material-symbols-outlined text-[18px]">
                arrow_forward
              </span>
            </button>
          ) : (
            <button
              type="submit"
              disabled={isSubmitting}
              className={
                compact
                  ? "flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 font-body text-[13px] font-semibold text-on-primary disabled:opacity-60"
                  : "flex items-center justify-center gap-2 rounded-lg bg-primary px-8 py-3 font-body text-label-bold text-on-primary shadow-md shadow-primary/20 transition-all hover:bg-primary/90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-70"
              }
            >
              {isSubmitting ? (
                <>
                  <span className="material-symbols-outlined animate-spin text-[18px]">
                    progress_activity
                  </span>
                  Submitting...
                </>
              ) : (
                <>
                  {submitLabel ??
                    (mode === "self_signup" ? "Submit Request" : "Create Tenant")}
                  <span className="material-symbols-outlined text-[18px]">
                    arrow_forward
                  </span>
                </>
              )}
            </button>
          )}
        </div>
        ) : null}

        {mode === "self_signup" && stepKey === "plan" && !useExternalFooter && (
          <p
            className={
              compact
                ? "shrink-0 text-center font-body text-[11px] text-on-surface-variant -mt-1 pb-1"
                : "text-center font-body text-[12px] text-on-surface-variant"
            }
          >
            By creating an account, you agree to our Terms of Service and Privacy
            Policy.
          </p>
        )}
      </form>

      {!compact && (
        <aside className="lg:sticky lg:top-24 lg:self-start">
          <PreviewPanel form={form} step={step} stepKey={stepKey} total={maxStep} ndisAvailable={ndisAvailable} completion={completion} mode={mode} selectedPlan={selectedPlan} />
        </aside>
      )}
    </div>
  );
});

function PreviewPanel({
  form,
  step,
  stepKey,
  total,
  ndisAvailable,
  completion,
  mode,
  selectedPlan,
}: {
  form: FormState;
  step: Step;
  stepKey: OnboardingStepKey;
  total: number;
  ndisAvailable: boolean;
  completion: number;
  mode: Mode;
  selectedPlan: SubscriptionPlanDisplay | undefined;
}) {
  return (
    <>
      <div className="relative overflow-hidden rounded-2xl border border-outline-variant bg-surface-container-lowest p-6 shadow-sm">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-primary opacity-5"
        />
        <p className="mb-4 font-body text-[10px] font-bold uppercase tracking-[0.1em] text-primary">
          Live Preview
        </p>

        <div className="relative z-10 mb-6 flex flex-col items-center">
          <div className="mb-3 flex h-20 w-20 items-center justify-center overflow-hidden rounded-2xl border-4 border-white bg-surface-container text-primary shadow-sm">
            {form.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={form.logoUrl}
                alt={form.businessName || "Business logo"}
                className="h-full w-full object-cover"
              />
            ) : (
              <span className="material-symbols-outlined material-symbols-filled text-[36px]">
                {iconForBusinessType(form.businessType)}
              </span>
            )}
          </div>
          <h3 className="text-center font-display text-headline-sm font-semibold text-on-surface">
            {form.businessName || "Your Business Name"}
          </h3>
          {form.abn.trim() ? (
            <p className="mt-1 font-body text-[12px] text-on-surface-variant">
              ABN {form.abn}
            </p>
          ) : null}
          <span className="mt-2 inline-block rounded-full bg-primary-fixed px-3 py-1 font-body text-[12px] font-semibold text-primary">
            {form.businessType}
          </span>
        </div>

        <div className="space-y-3 border-t border-outline-variant pt-5 font-body text-body-md text-on-surface-variant">
          <PreviewRow
            icon="badge"
            value={form.abn}
            placeholder="No ABN added"
          />
          <PreviewRow icon="call" value={form.businessPhone ? `+61 ${form.businessPhone}` : ""} placeholder="No phone added" />
          <PreviewRow icon="mail" value={form.accountEmail} placeholder="No email added" />
          <PreviewRow
            icon="location_on"
            value={
              form.state && form.postcode
                ? `${form.state}, ${form.postcode}`
                : ""
            }
            placeholder="No location set"
          />
          <PreviewRow
            icon="person"
            value={form.ownerFullName}
            placeholder="No name added"
          />
          {ndisAvailable && (
            <PreviewRow
              icon="hub"
              value={
                form.workspacePath === "ndis"
                  ? `NDIS with CarePlus · ${form.ndisSetup.selections.length} group${form.ndisSetup.selections.length === 1 ? "" : "s"} selected`
                  : "Standard Trade"
              }
              placeholder=""
            />
          )}
          {selectedPlan && stepKey === "plan" && (
            <><PreviewRow icon="workspace_premium" value={`${selectedPlan.name} · ${selectedPlan.priceLabel}`} placeholder="" /><div className="mt-3"><PlanBundleDetails plan={selectedPlan} /></div></>
          )}
        </div>

        {(() => {
          const areas = form.serviceAreas
            .map((a) => a.trim())
            .filter(Boolean);
          if (areas.length === 0) return null;
          return (
            <div className="mt-5 border-t border-outline-variant pt-4">
              <p className="mb-2 flex items-center gap-1.5 font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
                <span className="material-symbols-outlined text-[14px] text-primary">
                  radar
                </span>
                Service areas
              </p>
              <div className="flex flex-wrap gap-1.5">
                {areas.slice(0, 8).map((area) => (
                  <span
                    key={area}
                    className="inline-flex items-center rounded-full bg-primary-fixed px-2.5 py-0.5 font-body text-[11px] font-semibold text-primary"
                  >
                    {area}
                  </span>
                ))}
                {areas.length > 8 && (
                  <span className="inline-flex items-center rounded-full bg-surface-container px-2.5 py-0.5 font-body text-[11px] font-semibold text-on-surface-variant">
                    +{areas.length - 8}
                  </span>
                )}
              </div>
            </div>
          );
        })()}

        <div className="mt-6">
          <div className="mb-2 flex items-center justify-between font-body text-[12px] font-semibold text-on-surface-variant">
            <span>Step {step} of {total}</span>
            <span className="text-primary">{completion}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-surface-variant">
            <div
              className="h-full rounded-full bg-primary transition-all duration-300"
              style={{ width: `${completion}%` }}
            />
          </div>
        </div>
      </div>

      <ContextualProTip form={form} step={step} stepKey={stepKey} mode={mode} />
    </>
  );
}

function ContextualProTip({
  form,
  step,
  stepKey,
  mode,
}: {
  form: FormState;
  step: Step;
  stepKey: OnboardingStepKey;
  mode: Mode;
}) {
  const tip = useMemo(() => {
    if (stepKey === "workspace") {
      return form.workspacePath === "ndis"
        ? {
            icon: "health_and_safety",
            label: `Step ${step} · Workspace`,
            title: "NDIS stays separate",
            message:
              "Ordinary jobs, quotes and pricing stay as they are. Only visits you explicitly scope to an NDIS group ever use the NDIS checklist.",
          }
        : {
            icon: "handyman",
            label: `Step ${step} · Workspace`,
            title: "Standard Trade",
            message: "Onboarding continues exactly as today. You can add NDIS later from Settings.",
          };
    }
    if (stepKey === "ndis") {
      return {
        icon: "checklist",
        label: `Step ${step} · NDIS services`,
        title: "Pick what you actually provide",
        message:
          "Search by service or code. Selections are saved as a draft; you confirm them and connect CarePlus after activation.",
      };
    }
    if (stepKey === "business") {
      if (form.businessName.trim().length < 2) {
        return {
          icon: "storefront",
          label: `Step ${step} · Business`,
          title: "Start with your business name",
          message:
            "Pick the trade you specialise in and add your registered business name first.",
        };
      }
      if (form.postcode.length !== 4 || !form.businessAddress.trim()) {
        return {
          icon: "location_on",
          label: `Step ${step} · Location`,
          title: "Add your base location",
          message:
            "We use your address and postcode to set the centre of your service area.",
        };
      }
      const filledAreas = form.serviceAreas.filter(
        (a) => a.trim().length >= 2
      ).length;
      if (filledAreas === 0) {
        return {
          icon: "radar",
          label: `Step ${step} · Service areas`,
          title: "List the suburbs you cover",
          message:
            "Reception will use these to confirm whether a customer is inside your service area.",
        };
      }
      return {
        icon: "check_circle",
        label: `Step ${step} · Looking good`,
        title: "Business details complete",
        message: "Tap Continue to set up your owner account.",
      };
    }

    if (stepKey === "account") {
      if (form.ownerFullName.trim().length < 2) {
        return {
          icon: "person",
          label: `Step ${step} · Account`,
          title: "Tell us who's in charge",
          message:
            "Add the business owner's full name — it appears on every invoice and booking.",
        };
      }
      if (mode === "self_signup") {
        if (form.password.length < 8) {
          return {
            icon: "lock",
            label: `Step ${step} · Security`,
            title: "Pick a strong password",
            message:
              "At least 8 characters. Mix letters, numbers, and a symbol for the best protection.",
          };
        }
        if (form.password !== form.confirmPassword) {
          return {
            icon: "rule",
            label: `Step ${step} · Confirm`,
            title: "Re-enter your password",
            message:
              "Both passwords must match before you can continue to your plan.",
          };
        }
      }
      return {
        icon: "mark_email_read",
        label: `Step ${step} · Almost there`,
        title: "Account ready",
        message:
          mode === "self_signup"
            ? "Continue to choose the plan that fits your team."
            : "The owner will receive an email to activate their account.",
      };
    }

    // Step 3 — Plan
    if (!form.selectedPlanId) {
      return {
        icon: "workspace_premium",
        label: `Step ${step} · Plan`,
        title: "Choose what suits your team",
        message:
          "Trade Pro is the most popular — full job tracking, quotes, and invoices.",
      };
    }
    return {
      icon: "rocket_launch",
      label: `Step ${step} · Ready to launch`,
      title:
        mode === "self_signup"
          ? "You're one tap away"
          : "Tenant ready to create",
      message:
        mode === "self_signup"
          ? "Submit to activate your dashboard and sign in straight away."
          : "Submit to provision the business — the owner can sign in immediately.",
    };
  }, [form, step, stepKey, mode]);

  return (
    <div
      key={tip.title}
      className="mt-4 overflow-hidden rounded-2xl bg-primary p-5 text-on-primary"
    >
      <div className="flex items-center gap-2 opacity-90">
        <span className="material-symbols-outlined material-symbols-filled text-[18px]">
          {tip.icon}
        </span>
        <p className="font-body text-[11px] font-bold uppercase tracking-wider">
          {tip.label}
        </p>
      </div>
      <p className="mt-2 font-display text-[16px] font-semibold leading-tight">
        {tip.title}
      </p>
      <p className="mt-1.5 font-body text-[13px] leading-relaxed opacity-90">
        {tip.message}
      </p>
    </div>
  );
}

function BusinessSummaryCard({ form }: { form: FormState }) {
  return (
    <div className="rounded-xl bg-on-surface p-4 text-surface-container-lowest">
      <div className="mb-3 flex items-center gap-2">
        <span className="material-symbols-outlined text-[20px]">store</span>
        <span className="font-body text-[13px] font-semibold">
          Business Summary
        </span>
      </div>
      <dl className="space-y-2 font-body text-[13px]">
        <div className="flex justify-between gap-4">
          <dt className="text-surface-container-high">Business</dt>
          <dd className="font-semibold">{form.businessName || "—"}</dd>
        </div>
        {form.abn.trim() ? (
          <div className="flex justify-between gap-4">
            <dt className="text-surface-container-high">ABN</dt>
            <dd className="font-semibold">{form.abn}</dd>
          </div>
        ) : null}
        <div className="flex justify-between gap-4">
          <dt className="text-surface-container-high">Type</dt>
          <dd className="text-right font-semibold">{form.businessType}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-surface-container-high">Location</dt>
          <dd className="font-semibold">
            {form.state && form.postcode
              ? `${form.state}, ${form.postcode}`
              : "—"}
          </dd>
        </div>
      </dl>
    </div>
  );
}

const INPUT_CLASS =
  "h-12 w-full rounded-lg border border-outline-variant bg-surface-container-low px-4 font-body text-body-md text-on-surface placeholder:text-outline focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all";

const SELECT_CLASS =
  "h-12 w-full appearance-none rounded-lg border border-outline-variant bg-surface-container-low pl-4 pr-10 font-body text-body-md text-on-surface focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all";

function SelectInput({
  value,
  onChange,
  children,
}: {
  value: string;
  onChange: (event: React.ChangeEvent<HTMLSelectElement>) => void;
  children: React.ReactNode;
}) {
  return (
    <div className="relative">
      <select value={value} onChange={onChange} className={SELECT_CLASS}>
        {children}
      </select>
      <span className="material-symbols-outlined pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[22px] text-outline">
        expand_more
      </span>
    </div>
  );
}

function Field({
  label,
  required,
  optional,
  children,
}: {
  label: string;
  required?: boolean;
  optional?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-2">
      <span className="font-body text-[13px] font-semibold tracking-wide text-on-surface-variant">
        {label}
        {required && <span className="text-error"> *</span>}
        {optional && (
          <span className="font-normal text-outline"> (Optional)</span>
        )}
      </span>
      {children}
    </label>
  );
}

function SectionDivider({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3">
      <div className="h-px flex-1 bg-outline-variant" />
      <span className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
        {label}
      </span>
      <div className="h-px flex-1 bg-outline-variant" />
    </div>
  );
}

function PreviewRow({
  icon,
  value,
  placeholder,
}: {
  icon: string;
  value: string;
  placeholder: string;
}) {
  return (
    <div className="flex items-start gap-3">
      <span className="material-symbols-outlined mt-0.5 text-[18px] text-on-surface-variant">
        {icon}
      </span>
      <span
        className={`min-w-0 truncate font-body text-[13px] ${
          value ? "text-on-surface" : "text-on-surface-variant"
        }`}
      >
        {value || placeholder}
      </span>
    </div>
  );
}
