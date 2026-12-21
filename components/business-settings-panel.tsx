"use client";

import { BusinessModuleSettings } from "@/components/business-module-settings";
import { BusinessDataExportSettings } from "@/components/business-data-export-settings";
import { BusinessSlotCapacitySettings } from "@/components/business-slot-capacity-settings";
import { BusinessWorkingHoursSettings } from "@/components/business-working-hours-settings";
import { BookingLinkCard } from "@/components/booking-link-card";
import { BusinessGstSettings } from "@/components/business-gst-settings";
import { BusinessPaymentsSettings } from "@/components/business-payments-settings";
import { EmailConnectionSettings } from "@/components/email-connection-settings";
import { EmailSophieSettings } from "@/components/email-sophie-settings";
import { BusinessProfileSettings } from "@/components/business-profile-settings";
import { BusinessServiceAreasSettings } from "@/components/business-service-areas-settings";
import { BusinessSecuritySettings } from "@/components/business-security-settings";
import { BusinessTermsSettings } from "@/components/business-terms-settings";
import { BusinessAiBookingSettings } from "@/components/business-ai-booking-settings";
import { BusinessNdisSettings } from "@/components/business-ndis-settings";
import { BusinessTimezoneSettings } from "@/components/business-timezone-settings";
import { SettingsIdentityHero } from "@/components/settings-identity-hero";
import { useAuth } from "@/lib/auth/auth-context";
import { useBusinessProfile } from "@/lib/business/use-business-profile";
import { SophieVoicePermissions } from "@/components/sophie-voice-permissions";
import { AiSettingsGate } from "@/components/ai-settings-gate";
import { SettingsSection } from "@/components/settings-section";
import type { BusinessProfilePlan } from "@/lib/onboarding/server";
import type { BusinessWorkingHours } from "@/lib/calendar/working-hours";
import { writeBusinessWorkingHoursCache } from "@/lib/calendar/use-business-working-hours";
import type { BusinessModuleSettings as BusinessModuleSettingsType } from "@/lib/business/module-settings";
import type { AuTimezone } from "@/lib/onboarding/types";
import { useEffect, useMemo, useState } from "react";
import { useAgentName } from "@/lib/business/use-agent-name";

export type ProfileFormState = {
  businessName: string;
  businessAddress: string;
  businessEmail: string;
  businessPhone: string;
  abn: string;
  googleReviewUrl: string;
};

type ProfileMeta = {
  businessType: string | null;
  state: string | null;
  timezone: string | null;
  plan: BusinessProfilePlan | null;
  logoUrl: string | null;
  slotCapacityJobs: number | null;
  slotCapacityInspectionRequests: number | null;
  sophieBookingAuthority: boolean;
  sophieJobAuthority: boolean;
  workingHours: BusinessWorkingHours | null;
  openDays: number[] | null;
  serviceAreas: string[];
  enabledModules: BusinessModuleSettingsType | null;
};

export function BusinessSettingsPanel() {
  const agentLabel = useAgentName();
  const { user, businessId } = useAuth();
  const liveProfile = useBusinessProfile();
  const [metaLoading, setMetaLoading] = useState(true);
  const [meta, setMeta] = useState<ProfileMeta>({
    businessType: null,
    state: null,
    timezone: null,
    plan: null,
    logoUrl: null,
    slotCapacityJobs: null,
    slotCapacityInspectionRequests: null,
    sophieBookingAuthority: false,
    sophieJobAuthority: false,
    workingHours: null,
    openDays: null,
    serviceAreas: [],
    enabledModules: null,
  });
  const [form, setForm] = useState<ProfileFormState>({
    businessName: "",
    businessAddress: "",
    businessEmail: "",
    businessPhone: "",
    abn: "",
    googleReviewUrl: "",
  });

  useEffect(() => {
    let active = true;

    async function load() {
      if (!user) {
        setMetaLoading(false);
        return;
      }

      setMetaLoading(true);
      try {
        const token = await user.getIdToken();
        const response = await fetch("/api/business/profile", {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        const payload = (await response.json()) as {
          ok?: boolean;
          profile?: {
            businessName?: string | null;
            businessAddress?: string | null;
            businessEmail?: string | null;
            businessPhone?: string | null;
            abn?: string | null;
            googleReviewUrl?: string | null;
            businessType?: string | null;
            state?: string | null;
            timezone?: string | null;
            plan?: BusinessProfilePlan | null;
            logoUrl?: string | null;
            slotCapacityJobs?: number | null;
            slotCapacityInspectionRequests?: number | null;
            sophieBookingAuthority?: boolean;
            sophieJobAuthority?: boolean;
            workingHours?: BusinessWorkingHours | null;
            openDays?: number[] | null;
            serviceAreas?: string[];
            enabledModules?: BusinessModuleSettingsType | null;
          };
        };
        if (!response.ok || !payload.ok || !payload.profile || !active) return;

        const p = payload.profile;
        setForm({
          businessName: p.businessName ?? "",
          businessAddress: p.businessAddress ?? "",
          businessEmail: p.businessEmail ?? "",
          businessPhone: p.businessPhone ?? "",
          abn: p.abn ?? "",
          googleReviewUrl: p.googleReviewUrl ?? "",
        });
        setMeta({
          businessType: p.businessType ?? null,
          state: p.state ?? null,
          timezone: p.timezone ?? null,
          plan: p.plan ?? null,
          logoUrl: p.logoUrl ?? null,
          slotCapacityJobs:
            typeof p.slotCapacityJobs === "number" ? p.slotCapacityJobs : null,
          slotCapacityInspectionRequests:
            typeof p.slotCapacityInspectionRequests === "number"
              ? p.slotCapacityInspectionRequests
              : null,
          sophieBookingAuthority: p.sophieBookingAuthority === true,
          sophieJobAuthority: p.sophieJobAuthority === true,
          workingHours:
            p.workingHours?.startTime && p.workingHours?.endTime
              ? {
                  startTime: p.workingHours.startTime,
                  endTime: p.workingHours.endTime,
                }
              : null,
          openDays: Array.isArray(p.openDays) ? p.openDays : null,
          serviceAreas: Array.isArray(p.serviceAreas) ? p.serviceAreas : [],
          enabledModules: p.enabledModules ?? null,
        });
      } catch {
        /* keep defaults */
      } finally {
        if (active) setMetaLoading(false);
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [user]);

  const heroData = useMemo(
    () => ({
      businessName: form.businessName,
      businessEmail: user?.email?.trim() || form.businessEmail,
      abn: form.abn,
      businessPhone: form.businessPhone,
      businessAddress: form.businessAddress,
      state: meta.state,
      timezone: meta.timezone,
      plan: meta.plan,
      logoUrl: liveProfile?.logoUrl ?? meta.logoUrl,
    }),
    [form, user?.email, liveProfile?.logoUrl, meta],
  );

  function handleProfileSaved(next: ProfileFormState) {
    setForm(next);
  }

  function handleTimezoneSaved(timezone: AuTimezone) {
    setMeta((current) => ({ ...current, timezone }));
  }

  function handleSlotCapacitySaved(capacity: {
    slotCapacityJobs: number;
    slotCapacityInspectionRequests: number;
  }) {
    setMeta((current) => ({ ...current, ...capacity }));
  }

  function handleWorkingHoursSaved(workingHours: BusinessWorkingHours, openDays?: number[] | null) {
    setMeta((current) => ({ ...current, workingHours, ...(openDays !== undefined ? { openDays } : {}) }));
    if (businessId) {
      writeBusinessWorkingHoursCache(businessId, workingHours);
    }
  }

  function handleServiceAreasSaved(serviceAreas: string[]) {
    setMeta((current) => ({ ...current, serviceAreas }));
  }

  function handleModulesSaved(enabledModules: BusinessModuleSettingsType) {
    setMeta((current) => ({ ...current, enabledModules }));
  }

  function handleSophieBookingAuthoritySaved(saved: { inspections: boolean; jobs: boolean }) {
    setMeta((current) => ({
      ...current,
      sophieBookingAuthority: saved.inspections,
      sophieJobAuthority: saved.jobs,
    }));
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-4 sm:gap-6">
      <SettingsIdentityHero {...heroData} loading={metaLoading} />

      <BookingLinkCard variant="permanent" />

      <BusinessDataExportSettings />

      <BusinessModuleSettings
        enabledModules={meta.enabledModules}
        loading={metaLoading}
        onSaved={handleModulesSaved}
      />

      <BusinessProfileSettings
        form={form}
        loading={metaLoading}
        onFormChange={setForm}
        onSaved={handleProfileSaved}
      />

      <BusinessServiceAreasSettings
        serviceAreas={meta.serviceAreas}
        loading={metaLoading}
        onSaved={handleServiceAreasSaved}
      />

      <BusinessTimezoneSettings
        key={meta.timezone ?? "default-timezone"}
        timezone={meta.timezone}
        loading={metaLoading}
        onSaved={handleTimezoneSaved}
      />

      <BusinessWorkingHoursSettings
        workingHours={meta.workingHours}
        openDays={meta.openDays}
        loading={metaLoading}
        onSaved={handleWorkingHoursSaved}
      />

      <BusinessSlotCapacitySettings
        slotCapacityJobs={meta.slotCapacityJobs}
        slotCapacityInspectionRequests={meta.slotCapacityInspectionRequests}
        loading={metaLoading}
        onSaved={handleSlotCapacitySaved}
      />

      <SettingsSection title={`${agentLabel} settings`} icon="smart_toy">
        <AiSettingsGate>
          <div className="space-y-5">
            <BusinessAiBookingSettings
              enabled={meta.sophieBookingAuthority}
              jobsEnabled={meta.sophieJobAuthority}
              loading={metaLoading}
              onSaved={handleSophieBookingAuthoritySaved}
            />
            <div className="border-t border-outline-variant/50 pt-5">
              <SophieVoicePermissions />
            </div>
            <EmailSophieSettings />
          </div>
        </AiSettingsGate>
      </SettingsSection>

      <BusinessNdisSettings />

      <BusinessGstSettings />
      <BusinessPaymentsSettings />
      <EmailConnectionSettings />
      <BusinessSecuritySettings />

      <BusinessTermsSettings />
    </div>
  );
}
