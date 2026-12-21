"use client";

import {
  formatTenantDate,
  timezoneLabel,
  type TenantDetail,
} from "@/lib/onboarding/tenant-display";
import { formatTenantNumber } from "@/lib/reference-codes";
import {
  BUSINESS_MODULE_LABELS,
  OWNER_TOGGLEABLE_MODULES,
  type BusinessModuleKey,
} from "@/lib/business/module-settings";
import { iconForBusinessType } from "@/lib/onboarding/types";
import { useAuth } from "@/lib/auth/auth-context";
import { TenantNdisPanel } from "@/components/ndis/tenant-ndis-panel";
import { useRegisterRightDrawer } from "@/lib/ui/right-drawer-slot";
import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useState } from "react";

type Props = {
  tenant: TenantDetail | null;
  onClose: () => void;
  onTenantUpdated?: (tenant: TenantDetail) => void;
};

const STATUS_LABEL: Record<TenantDetail["status"], string> = {
  pending_review: "Pending review",
  active: "Active",
  suspended: "Suspended",
};

const STATUS_BADGE: Record<TenantDetail["status"], string> = {
  pending_review:
    "bg-tertiary-fixed text-on-tertiary-fixed-variant border border-on-tertiary-fixed-variant/30",
  active: "bg-primary-fixed text-on-primary-fixed-variant border border-primary/20",
  suspended:
    "bg-error-container text-on-error-container border border-error/30",
};

const panelTransition = {
  type: "spring" as const,
  damping: 32,
  stiffness: 340,
  mass: 0.85,
};

export function TenantDetailDrawer({
  tenant,
  onClose,
  onTenantUpdated,
}: Props) {
  const open = tenant !== null;
  useRegisterRightDrawer(open, "md");

  useEffect(() => {
    if (!open) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }

    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  return (
    <AnimatePresence mode="wait">
      {tenant ? (
        <DrawerPanel
          key={tenant.id}
          tenant={tenant}
          onClose={onClose}
          onTenantUpdated={onTenantUpdated}
        />
      ) : null}
    </AnimatePresence>
  );
}

function DrawerPanel({
  tenant,
  onClose,
  onTenantUpdated,
}: {
  tenant: TenantDetail;
  onClose: () => void;
  onTenantUpdated?: (tenant: TenantDetail) => void;
}) {
  const { user } = useAuth();
  const [statusUpdating, setStatusUpdating] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<
    "suspend" | "activate" | null
  >(null);
  const ownerName = tenant.owner?.fullName || "—";
  const ownerEmail = tenant.owner?.email || tenant.businessEmail || "—";
  const isSuspended = tenant.status === "suspended" || !tenant.isActive;

  async function updateTenantStatus(
    nextStatus: "active" | "suspended",
  ) {
    if (!user) return;
    setStatusUpdating(true);
    setStatusError(null);
    try {
      const token = await user.getIdToken();
      const response = await fetch(
        `/api/admin/tenants/${encodeURIComponent(tenant.id)}/status`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ status: nextStatus }),
        },
      );
      const payload = (await response.json()) as {
        ok?: boolean;
        error?: string;
      };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error ?? "Could not update tenant status.");
      }
      const updated: TenantDetail = {
        ...tenant,
        status: nextStatus,
        isActive: nextStatus === "active",
      };
      onTenantUpdated?.(updated);
      setConfirmAction(null);
    } catch (error) {
      setStatusError(
        error instanceof Error
          ? error.message
          : "Could not update tenant status.",
      );
    } finally {
      setStatusUpdating(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[100]">
      <motion.button
        type="button"
        aria-label="Close details"
        onClick={onClose}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.22, ease: "easeOut" }}
        className="absolute inset-0 bg-on-background/45 backdrop-blur-[2px]"
      />

      <motion.aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="tenant-detail-title"
        initial={{ x: "100%" }}
        animate={{ x: 0 }}
        exit={{ x: "100%" }}
        transition={panelTransition}
        className="absolute inset-y-0 right-0 flex w-[calc(100%-1.25rem)] max-w-[512px] flex-col overflow-hidden rounded-l-2xl border border-y-0 border-r-0 border-outline-variant bg-background shadow-2xl will-change-transform sm:w-full sm:rounded-none sm:border-y-0 sm:border-r-0 sm:border-l"
      >
        <motion.header
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.08, duration: 0.28, ease: "easeOut" }}
          className="flex shrink-0 items-start justify-between gap-3 border-b border-outline-variant px-5 py-4"
        >
          <div className="flex min-w-0 items-start gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-primary-fixed text-primary">
              <span className="material-symbols-outlined material-symbols-filled text-[24px]">
                {iconForBusinessType(tenant.businessType)}
              </span>
            </div>
            <div className="min-w-0">
              <h2
                id="tenant-detail-title"
                className="truncate font-display text-headline-sm font-semibold text-on-surface"
              >
                {tenant.businessName || "Business details"}
              </h2>
              <p className="mt-0.5 font-body text-[13px] text-on-surface-variant">
                {tenant.businessType}
              </p>
              <span
                className={`mt-2 inline-flex items-center rounded-full px-2.5 py-1 font-body text-[11px] font-semibold ${STATUS_BADGE[tenant.status]}`}
              >
                {STATUS_LABEL[tenant.status]}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-on-surface-variant transition-colors hover:bg-surface-container-low"
            aria-label="Close"
          >
            <span className="material-symbols-outlined">close</span>
          </button>
        </motion.header>

        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.12, duration: 0.32, ease: "easeOut" }}
          className="min-h-0 flex-1 overflow-y-auto px-5 py-5"
        >
          <DetailSection title="Business">
            <DetailRow
              label="Tenant no."
              value={
                tenant.tenantNumber
                  ? formatTenantNumber(tenant.tenantNumber)
                  : "—"
              }
            />
            <DetailRow label="Business name" value={tenant.businessName} />
            <DetailRow label="Trade type" value={tenant.businessType} />
            <DetailRow label="ABN" value={tenant.abn || "—"} />
            <DetailRow
              label="Structure"
              value={tenant.businessStructure || "—"}
            />
            <DetailRow
              label="Registered for GST"
              value={tenant.registeredForGst ? "Yes" : "No"}
            />
          </DetailSection>

          <DetailSection title="Owner & contact">
            <DetailRow label="Owner name" value={ownerName} />
            <DetailRow label="Email" value={ownerEmail} />
            <DetailRow
              label="Phone"
              value={
                tenant.businessPhone
                  ? `+61 ${tenant.businessPhone}`
                  : "—"
              }
            />
          </DetailSection>

          <DetailSection title="Location">
            <DetailRow
              label="Address"
              value={tenant.businessAddress || "—"}
            />
            <DetailRow
              label="State & postcode"
              value={
                tenant.state && tenant.postcode
                  ? `${tenant.state}, ${tenant.postcode}`
                  : tenant.mainSuburb || "—"
              }
            />
            <DetailRow
              label="Timezone"
              value={timezoneLabel(tenant.timezone)}
            />
          </DetailSection>

          <DetailSection title="Service areas">
            {tenant.serviceAreas && tenant.serviceAreas.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 px-4 py-3">
                {tenant.serviceAreas.map((area) => (
                  <span
                    key={area}
                    className="inline-flex items-center gap-1 rounded-full bg-primary-fixed px-2.5 py-1 font-body text-[12px] font-semibold text-primary"
                  >
                    <span className="material-symbols-outlined text-[14px]">
                      location_on
                    </span>
                    {area}
                  </span>
                ))}
              </div>
            ) : (
              <DetailRow label="Coverage" value="—" />
            )}
          </DetailSection>

          <DetailSection title="Booking engine">
            <BookingLinkRow tenant={tenant} />
          </DetailSection>

          <DetailSection title="Plan">
            {tenant.plan ? (
              <>
                <DetailRow label="Plan" value={tenant.plan.name} />
                <DetailRow
                  label="Price"
                  value={`AU$${tenant.plan.price}/${tenant.plan.period}`}
                />
                {tenant.plan.trialDays ? (
                  <DetailRow
                    label="Free trial"
                    value={`${tenant.plan.trialDays} days`}
                  />
                ) : null}
              </>
            ) : (
              <DetailRow label="Plan" value="—" />
            )}
          </DetailSection>

          <DetailSection title="Trade modules">
            <TenantModuleToggles
              tenant={tenant}
              onTenantUpdated={onTenantUpdated}
            />
          </DetailSection>

          <section className="mb-6">
            <h3 className="mb-3 font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
              NDIS with CarePlus
            </h3>
            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest">
              <TenantNdisPanel businessId={tenant.id} />
            </div>
          </section>

          <DetailSection title="Account">
            <DetailRow
              label="Source"
              value={
                tenant.source === "self_signup"
                  ? "Self sign-up"
                  : "Super admin"
              }
            />
            <DetailRow
              label="Account active"
              value={tenant.isActive ? "Yes" : "No"}
            />
            <DetailRow
              label="Onboarding"
              value={
                tenant.onboardingStep
                  ? `${tenant.onboardingStep}${tenant.onboardingProgress != null ? ` (${tenant.onboardingProgress}%)` : ""}`
                  : "—"
              }
            />
            <DetailRow
              label="Created"
              value={formatTenantDate(tenant.createdAt)}
            />
            <DetailRow
              label="Last updated"
              value={formatTenantDate(tenant.updatedAt)}
            />
          </DetailSection>
        </motion.div>

        <motion.footer
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.16, duration: 0.28, ease: "easeOut" }}
          className="shrink-0 border-t border-outline-variant bg-surface-container-lowest px-5 py-4"
        >
          {statusError ? (
            <p className="mb-3 rounded-lg border border-error/30 bg-error-container/60 px-3 py-2 font-body text-[12px] text-on-error-container">
              {statusError}
            </p>
          ) : null}

          {confirmAction ? (
            <div className="space-y-3">
              <p className="font-body text-[13px] text-on-surface">
                {confirmAction === "suspend"
                  ? "Suspend this tenant? Owners, staff, and public booking will be blocked on web and mobile until you reactivate the account."
                  : "Reactivate this tenant? Owners and active staff will be able to sign in again, and public booking will reopen."}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={statusUpdating}
                  onClick={() =>
                    void updateTenantStatus(
                      confirmAction === "suspend" ? "suspended" : "active",
                    )
                  }
                  className={`flex-1 rounded-xl px-4 py-2.5 font-body text-[13px] font-semibold text-on-primary transition-colors disabled:opacity-60 ${
                    confirmAction === "suspend"
                      ? "bg-error hover:bg-error/90"
                      : "bg-primary hover:bg-primary/90"
                  }`}
                >
                  {statusUpdating
                    ? "Updating…"
                    : confirmAction === "suspend"
                      ? "Yes, suspend tenant"
                      : "Yes, activate tenant"}
                </button>
                <button
                  type="button"
                  disabled={statusUpdating}
                  onClick={() => setConfirmAction(null)}
                  className="rounded-xl border border-outline-variant px-4 py-2.5 font-body text-[13px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() =>
                setConfirmAction(isSuspended ? "activate" : "suspend")
              }
              className={`flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 font-body text-[13px] font-semibold transition-colors ${
                isSuspended
                  ? "bg-primary text-on-primary hover:bg-primary/90"
                  : "border border-error/30 bg-error-container/40 text-error hover:bg-error-container/70"
              }`}
            >
              <span className="material-symbols-outlined text-[18px]">
                {isSuspended ? "play_circle" : "block"}
              </span>
              {isSuspended ? "Activate tenant" : "Suspend tenant"}
            </button>
          )}
        </motion.footer>
      </motion.aside>
    </div>
  );
}

function DetailSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mb-6 last:mb-0">
      <h3 className="mb-3 font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
        {title}
      </h3>
      <dl className="divide-y divide-outline-variant/60 rounded-xl border border-outline-variant bg-surface-container-lowest">
        {children}
      </dl>
    </section>
  );
}

function BookingLinkRow({ tenant }: { tenant: TenantDetail }) {
  const [copied, setCopied] = useState(false);

  const slug = tenant.bookingSlug;
  const path = tenant.bookingPath ?? (slug ? `/booknow/${slug}` : null);

  if (!slug || !path) {
    return (
      <DetailRow
        label="Booking link"
        value="Not generated"
      />
    );
  }

  const fullUrl =
    typeof window !== "undefined" ? `${window.location.origin}${path}` : path;
  const displayUrl = fullUrl.replace(/^https?:\/\//, "");

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard not available — silently ignore */
    }
  }

  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <dt className="font-body text-[12px] font-semibold text-on-surface-variant">
          Public URL
        </dt>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded-md bg-primary-fixed px-2 py-1 font-body text-[11px] font-semibold text-primary transition-colors hover:bg-primary-fixed-dim"
        >
          <span className="material-symbols-outlined text-[14px]">
            {copied ? "check" : "content_copy"}
          </span>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <a
        href={path}
        target="_blank"
        rel="noopener noreferrer"
        className="block break-all rounded-lg border border-outline-variant bg-surface-container-low px-3 py-2 font-mono text-[12px] text-primary hover:bg-surface-container"
      >
        {displayUrl}
      </a>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5 px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <dt className="shrink-0 font-body text-[12px] font-semibold text-on-surface-variant">
        {label}
      </dt>
      <dd className="font-body text-[13px] text-on-surface sm:max-w-[58%] sm:text-right">
        {value}
      </dd>
    </div>
  );
}

const MODULE_ICONS: Record<Exclude<BusinessModuleKey, "requests">, string> = {
  quotations: "request_quote",
  invoices: "receipt_long",
  jobs: "assignment",
  expenses: "payments",
};

function TenantModuleToggles({
  tenant,
  onTenantUpdated,
}: {
  tenant: TenantDetail;
  onTenantUpdated?: (tenant: TenantDetail) => void;
}) {
  const { user } = useAuth();
  const [modules, setModules] = useState(tenant.enabledModules);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    setModules(tenant.enabledModules);
    setError(null);
    setSuccess(false);
  }, [tenant.id, tenant.enabledModules]);

  const dirty = OWNER_TOGGLEABLE_MODULES.some(
    (key) => modules[key] !== tenant.enabledModules[key],
  );

  function toggleModule(
    key: Exclude<BusinessModuleKey, "requests">,
    next: boolean,
  ) {
    setModules((current) => ({ ...current, [key]: next }));
    setSuccess(false);
    setError(null);
  }

  async function handleSave() {
    if (!user) return;
    setSaving(true);
    setError(null);
    setSuccess(false);
    try {
      const token = await user.getIdToken();
      const response = await fetch(
        `/api/admin/tenants/${encodeURIComponent(tenant.id)}/modules`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            enabledModules: {
              quotations: modules.quotations,
              invoices: modules.invoices,
              jobs: modules.jobs,
              expenses: modules.expenses,
            },
          }),
        },
      );
      const payload = (await response.json()) as {
        ok?: boolean;
        error?: string;
        enabledModules?: TenantDetail["enabledModules"];
      };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error ?? "Could not update module settings.");
      }
      const nextModules = payload.enabledModules ?? modules;
      setModules(nextModules);
      onTenantUpdated?.({ ...tenant, enabledModules: nextModules });
      setSuccess(true);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not update module settings.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3 px-4 py-3">
      <DetailRow
        label={BUSINESS_MODULE_LABELS.requests}
        value="Always on"
      />
      {OWNER_TOGGLEABLE_MODULES.map((key) => (
        <div
          key={key}
          className="flex items-center justify-between gap-3 rounded-lg border border-outline-variant/70 bg-surface-container-low px-3 py-2.5"
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="material-symbols-outlined text-[16px] text-primary">
              {MODULE_ICONS[key]}
            </span>
            <span className="font-body text-[12px] font-semibold text-on-surface">
              {BUSINESS_MODULE_LABELS[key]}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span
              className={`font-body text-[10px] font-bold uppercase tracking-wide ${
                modules[key] ? "text-primary" : "text-outline"
              }`}
            >
              {modules[key] ? "On" : "Off"}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={modules[key]}
              aria-label={`Enable ${BUSINESS_MODULE_LABELS[key]}`}
              onClick={() => toggleModule(key, !modules[key])}
              className={`relative h-5 w-9 shrink-0 rounded-full transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${
                modules[key] ? "bg-primary" : "bg-outline-variant/80"
              }`}
            >
              <span
                className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-all duration-200 ${
                  modules[key] ? "left-[18px]" : "left-0.5"
                }`}
              />
            </button>
          </div>
        </div>
      ))}

      {error ? (
        <p className="rounded-lg border border-error/30 bg-error-container/60 px-3 py-2 font-body text-[11px] text-on-error-container">
          {error}
        </p>
      ) : null}
      {success ? (
        <p className="rounded-lg border border-primary/20 bg-primary-fixed/50 px-3 py-2 font-body text-[11px] text-primary">
          Module settings updated.
        </p>
      ) : null}

      <button
        type="button"
        disabled={saving || !dirty}
        onClick={() => void handleSave()}
        className="w-full rounded-lg bg-primary px-3 py-2 font-body text-[12px] font-semibold text-on-primary transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {saving ? "Saving…" : "Save module settings"}
      </button>
    </div>
  );
}
