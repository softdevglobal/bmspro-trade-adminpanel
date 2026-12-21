"use client";

import { AuPhoneInput } from "@/components/au-phone-input";
import { CareplusCaptureShortcut } from "@/components/careplus-capture-shortcut";
import { DeleteConfirmModal } from "@/components/delete-confirm-modal";
import {
  formatAuPhoneDisplay,
  toAuLocalPhoneDigits,
} from "@/lib/phone/au-phone";
import { useAuth } from "@/lib/auth/auth-context";
import { notifyStaffChanged } from "@/lib/team/staff-summary-cache";
import { useRegisterRightDrawer } from "@/lib/ui/right-drawer-slot";
import { emailTypoWarning } from "@/lib/validation/data-quality";
import {
  matchByName, parseWeekdays, STAFF_FORM_SECTIONS, staffFormVoice, staffPageVoice, type StaffFormArgs, type VoiceResult,
} from "@/lib/ai/owner-call/owner-team";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAgentName } from "@/lib/business/use-agent-name";

const STEPS = ["Details", "Role & schedule", "Review"] as const;

const WEEK_DAYS = [
  { id: "monday", label: "Monday" },
  { id: "tuesday", label: "Tuesday" },
  { id: "wednesday", label: "Wednesday" },
  { id: "thursday", label: "Thursday" },
  { id: "friday", label: "Friday" },
  { id: "saturday", label: "Saturday" },
  { id: "sunday", label: "Sunday" },
] as const;

type WeekDayId = (typeof WEEK_DAYS)[number]["id"];

type DayAvailability = {
  day: WeekDayId;
  isOff: boolean;
  serviceAreas: string[];
};

type StaffFormState = {
  serviceIds: string[];
  fullName: string;
  phone: string;
  email: string;
  staffType: string;
  availability: DayAvailability[];
  canget_qutaion: boolean;
  photoUrl: string | null;
};

type StaffStatus = "active" | "suspended";

type StaffMember = {
  serviceIds?: string[];
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
  staffType: string;
  availability: DayAvailability[];
  canget_qutaion: boolean;
  photoUrl: string | null;
  status: StaffStatus;
  createdAt: string | null;
};

type SetupMode = "create" | "edit";

function defaultAvailability(): DayAvailability[] {
  return WEEK_DAYS.map((day) => ({
    day: day.id,
    isOff: false,
    serviceAreas: [],
  }));
}

function emptyForm(): StaffFormState {
  return {
    serviceIds: [],
    fullName: "",
    phone: "",
    email: "",
    staffType: "",
    availability: defaultAvailability(),
    canget_qutaion: false,
    photoUrl: null,
  };
}

export function TeamStaffForm() {
  const { user } = useAuth();
  const [currentStep, setCurrentStep] = useState(1);
  const [form, setForm] = useState<StaffFormState>(() => emptyForm());
  const [error, setError] = useState<string | null>(null);
  const [successName, setSuccessName] = useState<string | null>(null);
  const [successMode, setSuccessMode] = useState<SetupMode>("create");
  const [welcomeEmailSent, setWelcomeEmailSent] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [staffMembers, setStaffMembers] = useState<StaffMember[]>([]);
  const [staffLimit, setStaffLimit] = useState<number | null>(null);
  const [isLoadingStaff, setIsLoadingStaff] = useState(false);
  const [staffListError, setStaffListError] = useState<string | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupMode, setSetupMode] = useState<SetupMode>("create");
  const [editTarget, setEditTarget] = useState<StaffMember | null>(null);
  const [viewTarget, setViewTarget] = useState<StaffMember | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<StaffMember | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [statusTarget, setStatusTarget] = useState<StaffMember | null>(null);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [search, setSearch] = useState("");
  const [showDetailsErrors, setShowDetailsErrors] = useState(false);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const [serviceChoices, setServiceChoices] = useState<Array<{ id: string; name: string }>>([]);
  const [serviceChoiceError, setServiceChoiceError] = useState<string | null>(null);

  useEffect(() => {
    if (!user || !setupOpen) return;
    let active = true;
    setServiceChoiceError(null);
    void user.getIdToken().then(token => fetch("/api/services", { headers: { Authorization: `Bearer ${token}` } })).then(async response => {
      const result = await response.json();
      if (!response.ok || !result.ok || !Array.isArray(result.services)) throw new Error("Could not load services. Reopen this staff member to try again.");
      if (active) setServiceChoices(result.services.filter((service: { isActive?: boolean }) => service.isActive !== false));
    }).catch(error => { if (active) setServiceChoiceError(error instanceof Error ? error.message : "Could not load services."); });
    return () => { active = false; };
  }, [user, setupOpen]);

  const canSubmit = useMemo(
    () => staffFormValidationError(form) === null,
    [form],
  );

  const filteredStaffMembers = useMemo(() => {
    const query = search.trim().toLowerCase();
    return staffMembers.filter((member) => {
      const matchesSearch =
        !query ||
        member.fullName.toLowerCase().includes(query) ||
        member.email.toLowerCase().includes(query) ||
        staffTypeLabel(member.staffType).toLowerCase().includes(query);

      return matchesSearch;
    });
  }, [search, staffMembers]);

  const atStaffLimit = useMemo(() => {
    if (staffLimit === null || staffLimit < 0) return false;
    return staffMembers.length >= staffLimit;
  }, [staffLimit, staffMembers.length]);

  const staffLimitMessage = useMemo(() => {
    if (!atStaffLimit || staffLimit === null) return null;
    if (staffLimit <= 0) {
      return "Your plan does not include staff seats. Upgrade your subscription to add team members.";
    }
    const seatLabel =
      staffLimit === 1 ? "1 staff member" : `${staffLimit} staff members`;
    return `Your plan allows ${seatLabel}. Upgrade your plan or remove a staff member to add another.`;
  }, [atStaffLimit, staffLimit]);

  function updateField(
    field: "fullName" | "phone" | "email",
    value: string,
  ) {
    const nextValue = field === "phone" ? toAuLocalPhoneDigits(value) : value;
    setForm((current) => ({ ...current, [field]: nextValue }));
    setError(null);
    setShowDetailsErrors(false);
  }

  function updateStaffType(staffType: string) {
    setForm((current) => ({ ...current, staffType }));
    setError(null);
  }

  function updateCanGetQuotation(value: boolean) {
    setForm((current) => ({ ...current, canget_qutaion: value }));
    setError(null);
  }

  async function uploadStaffPhoto(file: File) {
    if (!user) {
      setError("Please sign in again before uploading a photo.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError("Photo must be 5 MB or smaller.");
      return;
    }

    setIsUploadingPhoto(true);
    setError(null);
    try {
      const token = await user.getIdToken();
      const formData = new FormData();
      formData.append("file", file);
      if (setupMode === "edit" && editTarget) {
        formData.append("staffId", editTarget.id);
      }
      const response = await fetch("/api/uploads/staff-avatar", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      const data = (await response.json()) as {
        ok?: boolean;
        imageUrl?: string;
        error?: string;
      };
      if (!response.ok || !data.ok || !data.imageUrl) {
        throw new Error(data.error || "Could not upload photo.");
      }
      setForm((current) => ({ ...current, photoUrl: data.imageUrl ?? null }));
    } catch (uploadError) {
      setError(
        uploadError instanceof Error
          ? uploadError.message
          : "Could not upload photo.",
      );
    } finally {
      setIsUploadingPhoto(false);
    }
  }

  function removeStaffPhoto() {
    setForm((current) => ({ ...current, photoUrl: null }));
  }

  function toggleOffDay(day: WeekDayId) {
    setForm((current) => ({
      ...current,
      availability: current.availability.map((item) =>
        item.day === day ? { ...item, isOff: !item.isOff, serviceAreas: [] } : item,
      ),
    }));
    setError(null);
  }

  function resetFormState() {
    setForm(emptyForm());
    setCurrentStep(1);
    setError(null);
    setShowDetailsErrors(false);
    setIsSaving(false);
  }

  function openSetup() {
    if (atStaffLimit) {
      setStaffListError(
        staffLimitMessage ??
          "Your plan staff limit has been reached. Upgrade to add more team members.",
      );
      return;
    }
    resetFormState();
    setSetupMode("create");
    setEditTarget(null);
    setSetupOpen(true);
  }

  function openEditStaff(member: StaffMember) {
    setForm({
      serviceIds: member.serviceIds ?? [],
      fullName: member.fullName,
      phone: toAuLocalPhoneDigits(member.phone ?? ""),
      email: member.email,
      staffType: member.staffType,
      availability: normalizeAvailability(member.availability),
      canget_qutaion: member.canget_qutaion,
      photoUrl: member.photoUrl ?? null,
    });
    setCurrentStep(1);
    setError(null);
    setSetupMode("edit");
    setEditTarget(member);
    setSetupOpen(true);
  }

  function closeSetup() {
    resetFormState();
    setSetupOpen(false);
    setSetupMode("create");
    setEditTarget(null);
  }

  function addAnotherStaffMember() {
    setSuccessName(null);
    openSetup();
  }

  const loadStaffMembers = useCallback(async () => {
    if (!user) return;

    setIsLoadingStaff(true);
    setStaffListError(null);

    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/team/staff", {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const data = (await response.json()) as {
        ok?: boolean;
        staff?: StaffMember[];
        staffLimit?: number;
        error?: string;
      };

      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Could not load staff members.");
      }

      setStaffMembers(
        (data.staff ?? []).map((member) => ({
          ...member,
          canget_qutaion: member.canget_qutaion === true,
          photoUrl: member.photoUrl ?? null,
        })),
      );
      setStaffLimit(
        typeof data.staffLimit === "number" && Number.isFinite(data.staffLimit)
          ? data.staffLimit
          : null,
      );
    } catch (loadError) {
      setStaffListError(
        loadError instanceof Error
          ? loadError.message
          : "Could not load staff members.",
      );
    } finally {
      setIsLoadingStaff(false);
    }
  }, [user]);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      void loadStaffMembers();
    }, 0);

    return () => window.clearTimeout(timeoutId);
  }, [loadStaffMembers]);

  function goToNextStep() {
    if (currentStep === 1) {
      const detailsError = detailsStepError(form);
      if (detailsError) {
        setShowDetailsErrors(true);
        setError(detailsError);
        return;
      }
      setShowDetailsErrors(false);
    }

    if (currentStep === 2) {
      if (!form.staffType.trim()) {
        setError("Type a staff role, e.g. Plumber or Electrician.");
        return;
      }
      if (!availabilityIsValid(form.availability)) {
        setError("Mark at least one day as a working day.");
        return;
      }
    }

    setError(null);
    setCurrentStep((step) => Math.min(STEPS.length, step + 1));
  }

  /** Saves the open popup. Returns whether it saved, for Sophie (voice); errors also show in the popup. */
  async function saveStaff(): Promise<{ ok: true; welcomeEmailSent: boolean } | { ok: false; error: string }> {
    if (!user) {
      setError("Please sign in again before saving staff.");
      return { ok: false, error: "Please sign in again before saving staff." };
    }

    if (!canSubmit) {
      const problem = staffFormValidationError(form) ?? "Could not validate this staff member.";
      setError(problem);
      return { ok: false, error: problem };
    }

    setIsSaving(true);
    setError(null);

    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/team/staff", {
        method: setupMode === "edit" ? "PATCH" : "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ...(setupMode === "edit" && editTarget ? { id: editTarget.id } : {}),
          fullName: form.fullName.trim(),
          phone: form.phone.replace(/\D/g, ""),
          email: form.email.trim(),
          staffType: form.staffType.trim(),
          serviceIds: form.serviceIds,
          availability: form.availability.map((day) => ({
            ...day,
            serviceAreas: [],
          })),
          canget_qutaion: form.canget_qutaion,
          photoUrl: form.photoUrl ?? "",
        }),
      });
      const data = (await response.json()) as {
        ok?: boolean;
        error?: string;
        welcomeEmailSent?: boolean;
      };

      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Could not save this staff member.");
      }

      const savedName = form.fullName.trim();
      const savedMode = setupMode;
      await loadStaffMembers();
      notifyStaffChanged();
      setSetupOpen(false);
      resetFormState();
      setSetupMode("create");
      setEditTarget(null);
      setSuccessMode(savedMode);
      setWelcomeEmailSent(Boolean(data.welcomeEmailSent));
      setSuccessName(savedName);
      return { ok: true, welcomeEmailSent: Boolean(data.welcomeEmailSent) };
    } catch (saveError) {
      const message = saveError instanceof Error ? saveError.message : "Could not save this staff member.";
      setError(message);
      return { ok: false, error: message };
    } finally {
      setIsSaving(false);
    }
  }

  /** Returns null when deleted, otherwise the reason (also shown on the page). */
  async function deleteStaff(): Promise<string | null> {
    if (!user || !deleteTarget) return "Nothing is selected to delete.";
    if (isDeleting) return "Already deleting.";

    setIsDeleting(true);
    setStaffListError(null);

    try {
      const token = await user.getIdToken();
      const response = await fetch(
        `/api/team/staff?id=${encodeURIComponent(deleteTarget.id)}`,
        {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      );
      const data = (await response.json()) as {
        ok?: boolean;
        error?: string;
      };

      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Could not delete this staff member.");
      }

      setDeleteTarget(null);
      await loadStaffMembers();
      notifyStaffChanged();
      return null;
    } catch (deleteError) {
      const message = deleteError instanceof Error ? deleteError.message : "Could not delete this staff member.";
      setStaffListError(message);
      return message;
    } finally {
      setIsDeleting(false);
    }
  }

  /** Returns null when the status changed, otherwise the reason (also shown on the page). */
  async function updateStaffStatus(member: StaffMember): Promise<string | null> {
    if (!user) return "Please sign in again.";
    if (isUpdatingStatus) return "Already updating.";

    const nextStatus: StaffStatus =
      member.status === "suspended" ? "active" : "suspended";
    setIsUpdatingStatus(true);
    setStaffListError(null);

    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/team/staff", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          id: member.id,
          status: nextStatus,
        }),
      });
      const data = (await response.json()) as {
        ok?: boolean;
        error?: string;
      };

      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Could not update staff status.");
      }

      setStaffMembers((current) =>
        current.map((item) =>
          item.id === member.id ? { ...item, status: nextStatus } : item,
        ),
      );
      setViewTarget((current) =>
        current?.id === member.id ? { ...current, status: nextStatus } : current,
      );
      setStatusTarget(null);
      void loadStaffMembers();
      notifyStaffChanged();
      return null;
    } catch (statusError) {
      const message = statusError instanceof Error ? statusError.message : "Could not update staff status.";
      setStaffListError(message);
      return message;
    } finally {
      setIsUpdatingStatus(false);
    }
  }

  // ---- Sophie (voice): the same buttons, popups and dialogs as the owner, see lib/ai/owner-call/owner-team.ts ----
  const setupBodyRef = useRef<HTMLDivElement>(null);
  /** Where Sophie last worked: "top" or a section (data-voice-section). */
  const [voiceScroll, setVoiceScroll] = useState<{ to: string; at: number } | null>(null);
  const voice = useRef({
    staffMembers, atStaffLimit, staffLimitMessage, form, currentStep, setupMode, editTarget, serviceChoices,
    statusTarget, deleteTarget, openSetup, openEditStaff, saveStaff, deleteStaff, updateStaffStatus, closeSetup,
  });
  useEffect(() => {
    voice.current = {
      staffMembers, atStaffLimit, staffLimitMessage, form, currentStep, setupMode, editTarget, serviceChoices,
      statusTarget, deleteTarget, openSetup, openEditStaff, saveStaff, deleteStaff, updateStaffStatus, closeSetup,
    };
  });

  // Each step starts at its top; an error scrolls up so it is seen.
  useEffect(() => {
    setupBodyRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, [currentStep]);
  useEffect(() => {
    if (error) setupBodyRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, [error]);
  // Bring what Sophie is working on into view and outline it briefly.
  useEffect(() => {
    const body = setupBodyRef.current;
    if (!voiceScroll || !body) return;
    if (voiceScroll.to === "top") {
      body.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const target = body.querySelector(`[data-voice-section="${voiceScroll.to}"]`);
    if (!(target instanceof HTMLElement)) return;
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    const outline = ["ring-2", "ring-primary", "ring-offset-2"];
    target.classList.add(...outline);
    const timer = window.setTimeout(() => target.classList.remove(...outline), 2_000);
    return () => {
      window.clearTimeout(timer);
      target.classList.remove(...outline);
    };
  }, [voiceScroll]);

  // The staff list: open Add / Edit, suspend, reactivate, delete. Registered once the list has loaded.
  useEffect(() => {
    if (!user || isLoadingStaff) return;
    const find = (staffName: string) => matchByName(voice.current.staffMembers, (member) => member.fullName, staffName);
    return staffPageVoice.register({
      openAdd() {
        const v = voice.current;
        if (v.atStaffLimit) return { status: "LIMIT_REACHED", message: v.staffLimitMessage ?? "The plan's staff limit is reached." };
        setViewTarget(null);
        v.openSetup();
        return { status: "OPENED", message: "The Add staff popup is open on step 1. Ask for their full name, mobile number and email, one at a time." };
      },
      openEdit(staffName) {
        const found = find(staffName);
        if (!found.ok) return found.result;
        const member = found.item;
        setViewTarget(null);
        voice.current.openEditStaff(member);
        return {
          status: "OPENED",
          message: `Editing ${member.fullName}: ${staffTypeLabel(member.staffType)}, ${member.status}, works ` +
            `${member.availability.filter((day) => !day.isOff).map((day) => dayName(day.day)).join(", ") || "no days"}. Ask what to change.`,
        };
      },
      prepareStatus(staffName, to) {
        const found = find(staffName);
        if (!found.ok) return found.result;
        const member = found.item;
        if (member.status === to) return { status: "ALREADY", message: `${member.fullName} is already ${to}.` };
        setViewTarget(null);
        setDeleteTarget(null);
        setStatusTarget(member);
        const verb = to === "suspended" ? "suspend" : "reactivate";
        return { status: "CONFIRM", message: `The ${verb} confirmation for ${member.fullName} is on screen. Nothing changed yet. Ask: Should I ${verb} ${member.fullName}?` };
      },
      prepareDelete(staffName) {
        const found = find(staffName);
        if (!found.ok) return found.result;
        const member = found.item;
        setViewTarget(null);
        setStatusTarget(null);
        setDeleteTarget(member);
        return {
          status: "CONFIRM",
          message: `The delete confirmation for ${member.fullName} is on screen. Nothing changed yet. ` +
            `Ask: Should I delete ${member.fullName}? This removes them from the business.`,
        };
      },
      async confirm() {
        const v = voice.current;
        if (v.deleteTarget) {
          const name = v.deleteTarget.fullName;
          const failure = await v.deleteStaff();
          return failure ? { status: "FAILED", message: `Not deleted: ${failure}` } : { status: "DONE", message: `${name} is deleted.` };
        }
        if (v.statusTarget) {
          const member = v.statusTarget;
          const failure = await v.updateStaffStatus(member);
          const now = member.status === "suspended" ? "active again" : "suspended";
          return failure ? { status: "FAILED", message: `Not changed: ${failure}` } : { status: "DONE", message: `${member.fullName} is ${now}.` };
        }
        return { status: "NOTHING_TO_CONFIRM", message: "No confirmation is open on screen." };
      },
      cancel() {
        setStatusTarget(null);
        setDeleteTarget(null);
        return { status: "CANCELLED", message: "Nothing was changed." };
      },
    });
  }, [user, isLoadingStaff]);

  // The open Add / Edit staff popup: fill fields, days, services, scroll, continue, back, save.
  useEffect(() => {
    if (!setupOpen) return;
    const sectionStep: Record<string, number> = { details: 1, quotation: 1, role: 2, services: 2, schedule: 2 };
    // What the popup will show once React renders. Picks up the owner's own edits between Sophie's steps:
    // when the rendered form or step is no longer the one last seen, it was rendered or changed by hand.
    let liveForm = voice.current.form;
    let liveStep = voice.current.currentStep;
    let seenForm = liveForm;
    let seenStep = liveStep;
    const sync = () => {
      if (voice.current.form !== seenForm) liveForm = seenForm = voice.current.form;
      if (voice.current.currentStep !== seenStep) liveStep = seenStep = voice.current.currentStep;
    };
    const goToStep = (step: number) => {
      if (liveStep !== step) {
        liveStep = step;
        setCurrentStep(step);
      }
    };
    const update = (next: StaffFormState, section: string) => {
      liveForm = next;
      setForm(next);
      setError(null);
      setShowDetailsErrors(false);
      goToStep(sectionStep[section] ?? liveStep);
      setVoiceScroll({ to: section, at: Date.now() });
    };
    const serviceName = (id: string) => voice.current.serviceChoices.find((service) => service.id === id)?.name ?? "a service";
    const summary = (f: StaffFormState) =>
      `name ${f.fullName.trim() || "(none)"}, email ${f.email.trim() || "(none)"}, phone ${phoneDigits(f.phone) ? `ending ${phoneDigits(f.phone).slice(-3)}` : "(none)"}, ` +
      `role ${f.staffType.trim() || "(none)"}, can quote ${f.canget_qutaion ? "yes" : "no"}, works ` +
      `${f.availability.filter((day) => !day.isOff).map((day) => dayName(day.day)).join(", ") || "no days"}, ` +
      `services ${f.serviceIds.map(serviceName).join(", ") || "none"}`;

    return staffFormVoice.register({
      async step(args: StaffFormArgs): Promise<VoiceResult> {
        const body = setupBodyRef.current;
        sync();
        if (args.action === "cancel") {
          voice.current.closeSetup();
          return { status: "CANCELLED", message: "The popup is closed. Nothing was saved." };
        }
        if (args.action === "scroll_down" || args.action === "scroll_up") {
          if (!body) return { status: "NOT_OPEN", message: "The popup is not showing." };
          const down = args.action === "scroll_down";
          const atEdge = down ? body.scrollTop + body.clientHeight >= body.scrollHeight - 4 : body.scrollTop <= 4;
          if (atEdge) return { status: "OK", message: down ? "Already at the bottom." : "Already at the top." };
          body.scrollBy({ top: (down ? 1 : -1) * Math.round(body.clientHeight * 0.8), behavior: "smooth" });
          return { status: "OK", message: down ? "Scrolled down." : "Scrolled up." };
        }
        if (args.action === "show") {
          if (!args.section || !(STAFF_FORM_SECTIONS as readonly string[]).includes(args.section)) {
            return { status: "REJECTED", message: `section must be one of: ${STAFF_FORM_SECTIONS.join(", ")}.` };
          }
          goToStep(sectionStep[args.section]);
          setVoiceScroll({ to: args.section, at: Date.now() });
          return { status: "OK", message: `The ${args.section} section is on screen.` };
        }
        if (args.action === "fill") {
          const next: StaffFormState = { ...liveForm };
          let section = "";
          if (args.fullName !== undefined) { next.fullName = args.fullName.trim(); section ||= "details"; }
          if (args.phone !== undefined) { next.phone = toAuLocalPhoneDigits(args.phone); section ||= "details"; }
          if (args.email !== undefined) { next.email = args.email.trim().replace(/\s+/g, ""); section ||= "details"; }
          if (args.canQuote !== undefined) { next.canget_qutaion = args.canQuote; section ||= "quotation"; }
          if (args.role !== undefined) { next.staffType = args.role.trim(); section ||= "role"; }
          if (!section) return { status: "REJECTED", message: "Send at least one of fullName, phone, email, role or canQuote." };
          update(next, section);
          const warning = args.email !== undefined ? emailTypoWarning(next.email) : null;
          return { status: "OK", message: `Typed in. Now: ${summary(next)}.${warning ? ` Email warning: ${warning}` : ""} Ask for anything missing, or continue.` };
        }
        if (args.action === "set_days") {
          const working = parseWeekdays(args.workingDays);
          const off = parseWeekdays(args.offDays);
          const unknown = [...working.unknown, ...off.unknown];
          if (unknown.length) return { status: "INVALID", message: `Could not read these days: ${unknown.join(", ")}.` };
          if (!working.days.length && !off.days.length) return { status: "REJECTED", message: "Send workingDays and/or offDays." };
          const availability = liveForm.availability.map((day) => {
            let isOff = day.isOff;
            if (working.days.length) isOff = !working.days.includes(day.day);
            if (off.days.includes(day.day)) isOff = true;
            return { ...day, isOff, serviceAreas: [] };
          });
          if (!availabilityIsValid(availability)) return { status: "INVALID", message: "At least one day must be a working day." };
          const next = { ...liveForm, availability };
          update(next, "schedule");
          return { status: "OK", message: `Schedule set. Now: ${summary(next)}.` };
        }
        if (args.action === "services") {
          const choices = voice.current.serviceChoices;
          if (!choices.length) return { status: "INVALID", message: "There are no services to choose from yet, or they are still loading. Try again in a moment." };
          const ids = new Set(liveForm.serviceIds);
          for (const [names, add] of [[args.addServices ?? [], true], [args.removeServices ?? [], false]] as const) {
            for (const spoken of names) {
              const found = matchByName(choices, (service) => service.name, spoken, "service");
              if (!found.ok) return found.result;
              if (add) ids.add(found.item.id); else ids.delete(found.item.id);
            }
          }
          const next = { ...liveForm, serviceIds: [...ids] };
          update(next, "services");
          return { status: "OK", message: `Services set. Now: ${summary(next)}.` };
        }
        if (args.action === "back") {
          goToStep(Math.max(1, liveStep - 1));
          setError(null);
          return { status: "OK", message: `Went back to step ${liveStep} of ${STEPS.length}.` };
        }
        if (args.action === "continue") {
          const problem = liveStep === 1
            ? detailsStepError(liveForm)
            : liveStep === 2
              ? (!liveForm.staffType.trim() ? "Type a staff role, e.g. Plumber or Electrician." : !availabilityIsValid(liveForm.availability) ? "Mark at least one day as a working day." : null)
              : null;
          if (problem) {
            setError(problem);
            return { status: "INVALID", message: problem };
          }
          setError(null);
          goToStep(Math.min(STEPS.length, liveStep + 1));
          if (liveStep === STEPS.length) {
            return {
              status: "REVIEW",
              message: `Review step is open. Read back: ${summary(liveForm)}. Spell the email. ` +
                `Then ask: Should I save ${voice.current.setupMode === "edit" ? "these changes" : "this staff member"}? Save only after a clear yes.`,
            };
          }
          return { status: "OK", message: `Step ${liveStep} of ${STEPS.length} (${STEPS[liveStep - 1]}) is open. Ask for what is missing, then continue.` };
        }
        // save
        if (liveStep !== STEPS.length) return { status: "NOT_AT_REVIEW", message: "Continue to the review step first." };
        const result = await voice.current.saveStaff();
        if (!result.ok) return { status: "NOT_SAVED", message: result.error };
        return {
          status: "SAVED",
          message: voice.current.setupMode === "edit"
            ? "The changes are saved. Tell the owner."
            : `The staff member is added.${result.welcomeEmailSent ? " An invitation email was sent to them." : ""} Tell the owner.`,
        };
      },
    });
  }, [setupOpen]);

  return (
    <>
      <StaffMembersList
        members={filteredStaffMembers}
        totalCount={staffMembers.length}
        staffLimit={staffLimit}
        atStaffLimit={atStaffLimit}
        staffLimitMessage={staffLimitMessage}
        search={search}
        isLoading={isLoadingStaff}
        error={staffListError}
        onSearchChange={setSearch}
        onRefresh={() => void loadStaffMembers()}
        onSetup={openSetup}
        onView={setViewTarget}
        onEdit={openEditStaff}
        onDelete={setDeleteTarget}
        onToggleStatus={setStatusTarget}
      />

      {setupOpen && (
        <StaffSetupModal
          bodyRef={setupBodyRef}
          currentStep={currentStep}
          mode={setupMode}
          onClose={closeSetup}
          onBack={() => {
            setError(null);
            setCurrentStep((step) => Math.max(1, step - 1));
          }}
          onContinue={goToNextStep}
          onSave={() => void saveStaff()}
          isSaving={isSaving}
          error={error}
        >
          <form
            id="team-staff-setup-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (currentStep < STEPS.length) {
                goToNextStep();
                return;
              }
              void saveStaff();
            }}
            className="mx-auto flex max-w-3xl flex-col gap-5"
          >
            <StaffSetupStepContent
              currentStep={currentStep}
              form={form}
              showDetailsErrors={showDetailsErrors}
              isUploadingPhoto={isUploadingPhoto}
              onUpdateField={updateField}
              onStaffTypeChange={updateStaffType}
              serviceChoices={serviceChoices}
              serviceChoiceError={serviceChoiceError}
              onToggleService={(id) => setForm(current => ({ ...current, serviceIds: current.serviceIds.includes(id) ? current.serviceIds.filter(value => value !== id) : [...current.serviceIds, id] }))}
              onCanGetQuotationChange={updateCanGetQuotation}
              onToggleOffDay={toggleOffDay}
              onPhotoSelected={uploadStaffPhoto}
              onPhotoRemoved={removeStaffPhoto}
            />
          </form>
        </StaffSetupModal>
      )}

      <StaffDetailDrawer
        member={viewTarget}
        onClose={() => setViewTarget(null)}
        onEdit={(member) => {
          setViewTarget(null);
          openEditStaff(member);
        }}
        onToggleStatus={setStatusTarget}
      />

      <StaffStatusConfirmModal
        member={statusTarget}
        isLoading={isUpdatingStatus}
        onCancel={() => {
          if (!isUpdatingStatus) setStatusTarget(null);
        }}
        onConfirm={() => {
          if (statusTarget) void updateStaffStatus(statusTarget);
        }}
      />

      <DeleteConfirmModal
        open={deleteTarget !== null}
        title="Delete staff member?"
        description={
          deleteTarget
            ? `Are you sure you want to delete "${deleteTarget.fullName}"? This removes the staff user from this business.`
            : ""
        }
        confirmLabel="Yes, delete"
        cancelLabel="No, cancel"
        isLoading={isDeleting}
        onCancel={() => {
          if (!isDeleting) setDeleteTarget(null);
        }}
        onConfirm={() => void deleteStaff()}
      />

      {successName && (
        <SuccessModal
          name={successName}
          mode={successMode}
          welcomeEmailSent={welcomeEmailSent}
          canAddAnother={!atStaffLimit}
          addAnotherBlockedMessage={staffLimitMessage}
          onAddAnother={addAnotherStaffMember}
          onClose={() => {
            setSuccessName(null);
            setWelcomeEmailSent(false);
          }}
        />
      )}
    </>
  );
}

function StaffSetupStepContent({
  currentStep,
  form,
  showDetailsErrors,
  isUploadingPhoto,
  onUpdateField,
  onStaffTypeChange,
  serviceChoices,
  serviceChoiceError,
  onToggleService,
  onCanGetQuotationChange,
  onToggleOffDay,
  onPhotoSelected,
  onPhotoRemoved,
}: {
  currentStep: number;
  form: StaffFormState;
  showDetailsErrors: boolean;
  isUploadingPhoto: boolean;
  onUpdateField: (field: "fullName" | "phone" | "email", value: string) => void;
  onStaffTypeChange: (staffType: string) => void;
  serviceChoices: Array<{ id: string; name: string }>;
  serviceChoiceError: string | null;
  onToggleService: (id: string) => void;
  onCanGetQuotationChange: (value: boolean) => void;
  onToggleOffDay: (day: WeekDayId) => void;
  onPhotoSelected: (file: File) => void;
  onPhotoRemoved: () => void;
}) {
  const agentLabel = useAgentName();
  if (currentStep === 1) {
    const fieldErrors = getDetailsFieldErrors(form);

    return (
      <>
        <StaffSetupHero
          eyebrow="Step 1 · Staff profile"
          title="Who is joining your team?"
          description="Capture the staff member's contact details so bookings and job updates can be routed correctly."
          icon="badge"
        />

        <StaffWizardSection
          voiceSection="details"
          icon="person"
          title="Personal information"
          subtitle="These details are saved to the users table."
        >
          <StaffPhotoField
            photoUrl={form.photoUrl}
            uploading={isUploadingPhoto}
            seed={form.email || form.fullName}
            onSelect={onPhotoSelected}
            onRemove={onPhotoRemoved}
          />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <TextField
              label="Full Name"
              placeholder="e.g. Jordan Smith"
              value={form.fullName}
              onChange={(value) => onUpdateField("fullName", value)}
              error={showDetailsErrors ? fieldErrors.fullName : undefined}
              required
            />
            <label className="flex flex-col gap-2">
              <span className="font-body text-label-bold text-label-bold text-on-surface-variant">
                Mobile Number
                <RequiredMark />
              </span>
              <AuPhoneInput
                value={form.phone}
                onChange={(value) => onUpdateField("phone", value)}
                required
              />
              {showDetailsErrors && fieldErrors.phone ? (
                <span className="font-body text-[12px] font-medium text-error">
                  {fieldErrors.phone}
                </span>
              ) : null}
            </label>
            <div className="md:col-span-2">
              <TextField
                label="Email Address"
                placeholder="jordan@business.com"
                type="email"
                value={form.email}
                onChange={(value) => onUpdateField("email", value)}
                error={showDetailsErrors ? fieldErrors.email : undefined}
                warning={emailTypoWarning(form.email) ?? undefined}
                required
              />
            </div>
          </div>

          <div
            data-voice-section="quotation"
            className="mt-4 flex scroll-mt-2 items-center justify-between gap-4 rounded-xl border border-outline-variant/60 bg-surface-container-low px-4 py-3"
          >
            <div className="min-w-0">
              <p className="font-body text-[13px] font-semibold leading-snug text-on-surface">
                Quotation
              </p>
              <p className="mt-1 font-body text-[12px] leading-relaxed text-on-surface-variant">
                Allow this staff member to receive and handle quotation requests.
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <span
                className={`font-body text-[11px] font-bold uppercase tracking-wide ${
                  form.canget_qutaion ? "text-primary" : "text-outline"
                }`}
              >
                {form.canget_qutaion ? "Yes" : "No"}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={form.canget_qutaion}
                aria-label="Quotation"
                onClick={() => onCanGetQuotationChange(!form.canget_qutaion)}
                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${
                  form.canget_qutaion ? "bg-primary" : "bg-outline-variant/80"
                }`}
              >
                <span
                  className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-all duration-200 ${
                    form.canget_qutaion ? "left-[22px]" : "left-0.5"
                  }`}
                />
              </button>
            </div>
          </div>
        </StaffWizardSection>
      </>
    );
  }

  if (currentStep === 2) {
    return (
      <>
        <StaffSetupHero
          eyebrow="Step 2 · Role & schedule"
          title="Role and weekly schedule"
          description="Set their job role, then mark each day as a working day or off."
          icon="construction"
        />

        <StaffWizardSection
          voiceSection="role"
          icon="home_repair_service"
          title="Role"
          subtitle="Enter a role such as Plumber, Electrician, HVAC Technician or Supervisor."
        >
          <TextField
            label="Role"
            placeholder="e.g. Plumber, Electrician"
            value={form.staffType}
            onChange={onStaffTypeChange}
            required
          />
        </StaffWizardSection>

        <StaffWizardSection
          voiceSection="services"
          icon="calendar_month"
          title="Services this staff member can perform"
          subtitle={`Choose the services ${agentLabel} can assign to this person. Leave all unchecked to exclude them from automatic assignment.`}
        >
          {serviceChoiceError ? <p role="alert" className="text-sm text-red-600">{serviceChoiceError}</p> : null}
          <div className="grid gap-2 sm:grid-cols-2">
            {serviceChoices.map(service => <label key={service.id} className="flex cursor-pointer items-center gap-3 rounded-xl border border-outline-variant p-3 text-sm"><input type="checkbox" checked={form.serviceIds.includes(service.id)} onChange={() => onToggleService(service.id)} />{service.name}</label>)}
          </div>
          {!serviceChoiceError && serviceChoices.length === 0 ? <p className="text-sm text-on-surface-variant">Add a business service to configure staff assignments.</p> : null}
        </StaffWizardSection>

        <StaffWizardSection
          voiceSection="schedule"
          icon="calendar_month"
          title="Weekly schedule"
          subtitle="Mark each day as working or off."
        >
          <div className="grid grid-cols-1 gap-3" aria-required="true">
            {form.availability.map((day) => (
              <DayAvailabilityCard
                key={day.day}
                availability={day}
                onToggleOff={() => onToggleOffDay(day.day)}
              />
            ))}
          </div>
        </StaffWizardSection>
      </>
    );
  }

  return (
    <>
      <StaffSetupHero
        eyebrow="Step 3 · Review"
        title="Preview before saving"
        description="Check contact details, role and weekly schedule, then save this staff member."
        icon="fact_check"
      />

      <StaffReviewPanel form={form} detailed />
    </>
  );
}

function StaffSetupHero({
  eyebrow,
  title,
  description,
  icon,
}: {
  eyebrow: string;
  title: string;
  description: string;
  icon: string;
}) {
  return (
    <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-[#00174b] via-primary-container to-primary px-4 py-5 text-on-primary">
      <div
        className="pointer-events-none absolute -right-4 top-0 opacity-[0.1]"
        aria-hidden
      >
        <span className="material-symbols-outlined text-[6rem]">{icon}</span>
      </div>
      <p className="relative font-body text-[10px] font-bold uppercase tracking-[0.16em] text-white/80">
        {eyebrow}
      </p>
      <h3 className="relative mt-1 font-display text-[1.35rem] font-semibold leading-tight text-white">
        {title}
      </h3>
      <p className="relative mt-2 max-w-md font-body text-[13px] text-white/85">
        {description}
      </p>
    </div>
  );
}

function StaffWizardSection({
  icon,
  title,
  subtitle,
  voiceSection,
  children,
}: {
  icon: string;
  title: string;
  subtitle?: string;
  /** Lets Sophie (voice) scroll to this section. */
  voiceSection?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      data-voice-section={voiceSection}
      className="scroll-mt-2 overflow-hidden rounded-2xl border border-outline-variant/60 bg-surface-container-lowest shadow-sm"
    >
      <div className="flex items-start gap-3 border-b border-outline-variant/50 bg-gradient-to-r from-primary-fixed/50 via-surface-container-low to-surface-container-lowest px-4 py-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary text-on-primary shadow-sm">
          <span className="material-symbols-outlined text-[20px]">{icon}</span>
        </span>
        <div className="min-w-0">
          <h4 className="font-display text-[15px] font-semibold text-on-surface">
            {title}
          </h4>
          {subtitle ? (
            <p className="mt-0.5 font-body text-[12px] text-on-surface-variant">
              {subtitle}
            </p>
          ) : null}
        </div>
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

function StaffSetupModal({
  bodyRef,
  currentStep,
  mode,
  children,
  error,
  isSaving,
  onClose,
  onBack,
  onContinue,
  onSave,
}: {
  /** The scrolling body, so Sophie (voice) can keep what changed in view. */
  bodyRef: React.RefObject<HTMLDivElement | null>;
  currentStep: number;
  mode: SetupMode;
  children: React.ReactNode;
  error: string | null;
  isSaving: boolean;
  onClose: () => void;
  onBack: () => void;
  onContinue: () => void;
  onSave: () => void;
}) {
  const progressPercent = Math.round((currentStep / STEPS.length) * 100);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }

    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[100] flex items-end justify-center overflow-hidden overscroll-contain p-0 sm:items-center sm:p-4">
      <button
        type="button"
        aria-label="Close staff setup"
        onClick={onClose}
        className="absolute inset-0 bg-on-background/50 backdrop-blur-sm"
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="staff-setup-title"
        className="relative z-10 grid h-[94dvh] max-h-[94dvh] w-full max-w-4xl grid-rows-[auto_1fr_auto] overflow-hidden rounded-t-2xl border border-outline-variant bg-background shadow-2xl sm:h-[min(92dvh,calc(100dvh-2rem))] sm:max-h-[min(92dvh,calc(100dvh-2rem))] sm:rounded-2xl"
      >
        <header className="flex items-start justify-between gap-4 border-b border-outline-variant bg-surface/90 px-5 py-4 backdrop-blur-md sm:px-6">
          <div className="min-w-0 flex-1">
            <p className="font-body text-[12px] font-semibold uppercase tracking-wider text-primary">
              Step {currentStep} of {STEPS.length}
            </p>
            <h2
              id="staff-setup-title"
              className="font-display text-headline-sm font-semibold text-on-surface"
            >
              {mode === "edit" ? "Edit staff member" : "Setup staff member"}
            </h2>
            <p className="mt-1 font-body text-body-md text-on-surface-variant">
              {mode === "edit"
                ? "Update contact details, role, weekly schedule, then review."
                : "Add contact details, role and weekly schedule, then review."}
            </p>
            <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-surface-variant sm:max-w-md">
              <div
                className="h-full rounded-full bg-primary transition-all duration-300"
                style={{ width: `${progressPercent}%` }}
              />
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
        </header>

        <div ref={bodyRef} className="min-h-0 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6 sm:py-6">
          {error && (
            <div className="mb-5 flex items-start gap-2 rounded-lg border border-error/30 bg-error-container/60 px-3 py-2.5 font-body text-[13px] text-on-error-container">
              <span className="material-symbols-outlined material-symbols-filled mt-0.5 text-[18px] text-error">
                error
              </span>
              <span>{error}</span>
            </div>
          )}
          {children}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-outline-variant bg-background px-5 py-4 shadow-[0_-8px_24px_rgba(0,42,150,0.08)] sm:px-6">
          <button
            type="button"
            onClick={currentStep === 1 ? onClose : onBack}
            className="rounded-lg border border-outline-variant px-4 py-2.5 font-body text-[13px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low"
          >
            {currentStep === 1 ? "Cancel" : "Back"}
          </button>

          {currentStep < STEPS.length ? (
            <button
              type="button"
              onClick={onContinue}
              className="flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 font-body text-[13px] font-semibold text-on-primary"
            >
              Continue
              <span className="material-symbols-outlined text-[18px]">
                arrow_forward
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onSave}
              disabled={isSaving}
              className="flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 font-body text-[13px] font-semibold text-on-primary disabled:opacity-60"
            >
              {isSaving ? (
                <>
                  <span className="material-symbols-outlined animate-spin text-[18px]">
                    progress_activity
                  </span>
                  Saving...
                </>
              ) : (
                <>
                  <span className="material-symbols-outlined text-[18px]">
                    save
                  </span>
                  {mode === "edit" ? "Save changes" : "Save staff"}
                </>
              )}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}

function TextField({
  label,
  value,
  onChange,
  placeholder,
  type = "text",
  inputMode,
  hint,
  error,
  warning,
  maxLength,
  required = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  type?: "text" | "email" | "tel";
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
  hint?: string;
  error?: string;
  /** Advisory message (e.g. a likely typo). Does not block saving. */
  warning?: string;
  maxLength?: number;
  required?: boolean;
}) {
  return (
    <label className="flex flex-col gap-2">
      <span className="font-body text-label-bold text-label-bold text-on-surface-variant">
        {label}
        {required && <RequiredMark />}
      </span>
      <input
        type={type}
        inputMode={inputMode}
        maxLength={maxLength}
        required={required}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-invalid={Boolean(error)}
        className={`min-h-12 rounded-lg border bg-surface px-4 font-body text-body-md text-on-surface transition-all placeholder:text-outline focus:outline-none focus:ring-0 ${
          error
            ? "border-error focus:border-error"
            : "border-outline-variant focus:border-primary"
        }`}
      />
      {error ? (
        <span className="font-body text-[12px] font-semibold text-error">
          {error}
        </span>
      ) : warning ? (
        <span className="flex items-start gap-1.5 font-body text-[12px] font-semibold text-amber-800">
          <span className="material-symbols-outlined shrink-0 text-[14px] leading-none">
            info
          </span>
          {warning}
        </span>
      ) : hint ? (
        <span className="font-body text-[12px] text-on-surface-variant">
          {hint}
        </span>
      ) : null}
    </label>
  );
}

function RequiredMark() {
  return (
    <span className="ml-1 text-error" aria-label="required">
      *
    </span>
  );
}

function DayAvailabilityCard({
  availability,
  onToggleOff,
}: {
  availability: DayAvailability;
  onToggleOff: () => void;
}) {
  const dayLabel = dayName(availability.day);

  return (
    <div
      className={`relative overflow-hidden rounded-2xl border p-4 text-left transition-all duration-200 ${
        availability.isOff
          ? "border-outline-variant bg-surface-container-lowest opacity-80"
          : "border-primary/30 bg-primary-fixed/20 shadow-sm"
      }`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span
            className={`flex h-11 w-11 items-center justify-center rounded-xl ${
              availability.isOff
                ? "bg-surface-container-high text-outline"
                : "bg-primary text-on-primary"
            }`}
          >
            <span className="material-symbols-outlined text-[24px]">
              {availability.isOff ? "event_busy" : "event_available"}
            </span>
          </span>
          <div>
            <p className="font-body text-[15px] font-semibold text-on-surface">
              {dayLabel}
            </p>
            <p className="mt-1 font-body text-[12px] leading-relaxed text-on-surface-variant">
              {availability.isOff ? "Off day" : "Working day"}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onToggleOff}
          className={`rounded-lg px-3 py-2 font-body text-[12px] font-semibold transition-colors ${
            availability.isOff
              ? "bg-primary text-on-primary hover:bg-primary/90"
              : "border border-outline-variant bg-surface-container-lowest text-on-surface hover:bg-surface-container"
          }`}
        >
          {availability.isOff ? "Mark working" : "Mark off"}
        </button>
      </div>
    </div>
  );
}

function StaffReviewPanel({
  form,
  detailed = false,
}: {
  form: StaffFormState;
  detailed?: boolean;
}) {
  return (
    <section className="overflow-hidden rounded-2xl border border-outline-variant bg-surface-container-lowest shadow-sm">
      <div className="flex flex-col gap-4 border-b border-outline-variant/60 bg-surface-container-low p-4 sm:flex-row sm:items-center sm:gap-5">
        <span className="mx-auto flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-primary-fixed text-primary sm:mx-0">
          <span className="material-symbols-outlined material-symbols-filled text-[32px]">
            person
          </span>
        </span>
        <div className="min-w-0 flex-1 text-center sm:text-left">
          <h4 className="font-display text-headline-sm font-semibold text-on-surface">
            {form.fullName.trim() || "New staff member"}
          </h4>
          <p className="mt-1 font-body text-[13px] text-on-surface-variant">
            {form.email.trim() || "No email yet"}
          </p>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2 sm:justify-start">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary-fixed/50 px-3 py-1 font-body text-[12px] font-semibold text-on-primary-fixed-variant">
              <span className="material-symbols-outlined text-[16px] text-primary">
                call
              </span>
              {formatAuPhoneDisplay(form.phone) || "No mobile"}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-primary-fixed px-3 py-1 font-body text-[12px] font-semibold text-on-primary-fixed-variant">
              <span className="material-symbols-outlined material-symbols-filled text-[14px] text-primary">
                check_circle
              </span>
              Staff
            </span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2 p-4 sm:grid-cols-2">
        <ReviewMetaRow
          icon={staffTypeIcon(form.staffType)}
          label="Role"
          value={staffTypeLabel(form.staffType)}
        />
        <ReviewMetaRow
          icon="event_available"
          label="Availability"
          value={formatWorkingDaysLabel(workingDayCount(form.availability))}
        />
        <ReviewMetaRow
          icon="request_quote"
          label="Quotation"
          value={form.canget_qutaion ? "Yes" : "No"}
        />
      </div>

      {detailed ? (
        <div className="border-t border-outline-variant/60 px-4 py-4">
          <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
            Weekly schedule
          </p>
          <ul className="mt-3 space-y-2">
            {form.availability.map((day) => (
              <li
                key={day.day}
                className="flex items-center justify-between gap-3 rounded-lg bg-surface-container-low/80 px-3 py-2.5"
              >
                <span className="font-body text-[13px] font-semibold text-on-surface">
                  {dayName(day.day)}
                </span>
                <span className="font-body text-[12px] text-on-surface-variant">
                  {day.isOff ? "Off" : "Working"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function ReviewMetaRow({
  icon,
  label,
  value,
}: {
  icon: string;
  label: string;
  value: string;
}) {
  return (
    <div className="flex items-start gap-3 rounded-lg bg-surface-container-lowest/80 px-3 py-2.5">
      <span className="material-symbols-outlined mt-0.5 shrink-0 text-[20px] text-primary">
        {icon}
      </span>
      <div className="min-w-0">
        <p className="font-body text-[11px] font-semibold uppercase tracking-wide text-on-surface-variant">
          {label}
        </p>
        <p className="mt-0.5 font-body text-[14px] font-semibold text-on-surface">
          {value}
        </p>
      </div>
    </div>
  );
}

function StaffMembersList({
  members,
  totalCount,
  staffLimit,
  atStaffLimit,
  staffLimitMessage,
  search,
  isLoading,
  error,
  onSearchChange,
  onRefresh,
  onSetup,
  onView,
  onEdit,
  onDelete,
  onToggleStatus,
}: {
  members: StaffMember[];
  totalCount: number;
  staffLimit: number | null;
  atStaffLimit: boolean;
  staffLimitMessage: string | null;
  search: string;
  isLoading: boolean;
  error: string | null;
  onSearchChange: (search: string) => void;
  onRefresh: () => void;
  onSetup: () => void;
  onView: (member: StaffMember) => void;
  onEdit: (member: StaffMember) => void;
  onDelete: (member: StaffMember) => void;
  onToggleStatus: (member: StaffMember) => void;
}) {
  return (
    <section className="flex flex-col gap-4">
      <CareplusCaptureShortcut context="Staff can be named as complaint owners or risk owners" />
      <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h3 className="font-display text-headline-sm text-headline-sm font-semibold text-on-surface">
            Staff members
          </h3>
          <p className="font-body text-body-md text-on-surface-variant">
            {staffLimit !== null && staffLimit >= 0
              ? `${totalCount} of ${staffLimit} plan seats used.`
              : `${totalCount} ${totalCount === 1 ? "person" : "people"} saved as staff.`}
          </p>
        </div>

        <div className="flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
          <label className="relative flex h-11 w-full items-center sm:h-10 sm:w-56">
            <span className="material-symbols-outlined pointer-events-none absolute left-3 text-[18px] text-outline">
              search
            </span>
            <input
              type="search"
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder="Search staff..."
              className="h-full w-full rounded-lg border border-outline-variant bg-surface-container-lowest pl-10 pr-3 font-body text-[13px] text-on-surface placeholder:text-outline focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </label>
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body text-[14px] font-semibold text-on-surface transition-colors hover:bg-surface-container-low disabled:cursor-not-allowed disabled:opacity-60 sm:h-10 sm:w-auto sm:text-[13px]"
          >
            <span
              className={`material-symbols-outlined text-[18px] ${
                isLoading ? "animate-spin" : ""
              }`}
            >
              refresh
            </span>
            Refresh
          </button>
          <button
            type="button"
            onClick={onSetup}
            disabled={atStaffLimit}
            title={atStaffLimit ? (staffLimitMessage ?? undefined) : undefined}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 font-body text-[14px] font-semibold text-on-primary shadow-md shadow-primary/20 transition-all hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60 sm:h-10 sm:w-auto sm:text-[13px]"
          >
            <span className="material-symbols-outlined text-[18px]">add</span>
            Setup staff
          </button>
        </div>
      </div>

      {atStaffLimit && staffLimitMessage ? (
        <div className="flex items-start gap-2 rounded-lg border border-primary/25 bg-primary-fixed/40 px-3 py-2.5 font-body text-[13px] text-on-surface">
          <span className="material-symbols-outlined mt-0.5 text-[18px] text-primary">
            info
          </span>
          <span>
            {staffLimitMessage}{" "}
            <a
              href="/dashboard/subscription"
              className="font-semibold text-primary underline-offset-2 hover:underline"
            >
              View subscription
            </a>
          </span>
        </div>
      ) : null}

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-error/30 bg-error-container/60 px-3 py-2.5 font-body text-[13px] text-on-error-container">
          <span className="material-symbols-outlined material-symbols-filled mt-0.5 text-[18px] text-error">
            error
          </span>
          {error}
        </div>
      )}

      {isLoading ? (
        <div className="flex min-h-32 items-center justify-center rounded-xl border border-dashed border-outline-variant/60 bg-surface-container-low">
          <div className="flex items-center gap-3 font-body text-body-md text-on-surface-variant">
            <span className="material-symbols-outlined animate-spin text-primary">
              progress_activity
            </span>
            Loading staff members...
          </div>
        </div>
      ) : members.length === 0 ? (
        <div className="flex min-h-52 flex-col items-center justify-center rounded-xl border border-dashed border-outline-variant bg-surface-container-lowest px-6 py-14 text-center">
          <span className="material-symbols-outlined mb-3 text-[40px] text-outline">
            groups
          </span>
          <h4 className="font-body text-body-lg font-bold text-on-surface">
            {totalCount === 0 ? "No staff members yet" : "No staff match your filters"}
          </h4>
          <p className="mt-1 font-body text-body-md text-on-surface-variant">
            {totalCount === 0
              ? "Setup your first staff member to start assigning jobs."
              : "Try a different staff name, email or role."}
          </p>
          {totalCount === 0 ? (
            <button
              type="button"
              onClick={onSetup}
              disabled={atStaffLimit}
              className="mt-4 inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 font-body text-[13px] font-semibold text-on-primary disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span className="material-symbols-outlined text-[18px]">add</span>
              Setup staff
            </button>
          ) : null}
        </div>
      ) : (
        <div className="grid grid-cols-1 justify-items-stretch gap-5 sm:grid-cols-[repeat(auto-fill,20rem)] sm:justify-items-start sm:gap-4">
          {members.map((member) => (
            <StaffMemberCard
              key={member.id}
              member={member}
              onView={() => onView(member)}
              onEdit={() => onEdit(member)}
              onDelete={() => onDelete(member)}
              onToggleStatus={() => onToggleStatus(member)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function StaffMemberCard({
  member,
  onView,
  onEdit,
  onDelete,
  onToggleStatus,
}: {
  member: StaffMember;
  onView: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onToggleStatus: () => void;
}) {
  const roleLabel = staffTypeLabel(member.staffType);
  const workingDayLabels = member.availability
    .filter((day) => !day.isOff)
    .map((day) => dayName(day.day).slice(0, 3));
  const isSuspended = member.status === "suspended";

  return (
    <article className="flex w-full max-w-none flex-col overflow-hidden rounded-2xl shadow-[0_6px_20px_rgba(0,42,150,0.08)] ring-1 ring-outline-variant/40 transition-all duration-300 hover:-translate-y-0.5 hover:shadow-[0_14px_32px_rgba(0,74,198,0.14)] hover:ring-primary/25 sm:mx-auto sm:max-w-[20rem]">
      <div className="relative w-full overflow-hidden bg-gradient-to-br from-[#00174b] via-primary-container to-primary">
        <div
          className="pointer-events-none absolute -right-4 -top-2 opacity-[0.12]"
          aria-hidden
        >
          <span className="material-symbols-outlined text-[7rem]">groups</span>
        </div>
        <div
          className="pointer-events-none absolute -left-6 bottom-0 h-28 w-28 rounded-full bg-inverse-primary/25 blur-2xl"
          aria-hidden
        />

        <span
          className={`absolute left-2 top-2 inline-flex items-center gap-1 rounded-md px-2 py-1 font-body text-[9px] font-bold uppercase tracking-wider backdrop-blur-sm ${
            isSuspended
              ? "bg-error/80 text-on-error"
              : "bg-white/15 text-white/95"
          }`}
        >
          <span className="relative flex h-1.5 w-1.5">
            {!isSuspended ? (
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white opacity-60" />
            ) : null}
            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-white" />
          </span>
          {isSuspended ? "Suspended" : "Active"}
        </span>

        <div className="absolute right-2 top-2 z-10 flex items-center gap-2.5">
          {(
            [
              [
                isSuspended ? "person" : "person_off",
                isSuspended ? "Reactivate staff" : "Suspend staff",
                onToggleStatus,
              ],
              ["edit", "Edit staff", onEdit],
              ["delete", "Delete staff", onDelete],
            ] as const
          ).map(([icon, label, action]) => (
            <button
              key={icon}
              type="button"
              title={label}
              onClick={action}
              className={`flex h-8 w-8 items-center justify-center transition-opacity hover:opacity-80 ${
                icon === "delete"
                  ? "text-white/90 hover:text-rose-200"
                  : "text-white"
              }`}
            >
              <span className="material-symbols-outlined text-[20px]">
                {icon}
              </span>
            </button>
          ))}
        </div>

        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-0 bg-[linear-gradient(180deg,rgba(0,23,75,0.02)_0%,transparent_50%,rgba(0,23,75,0.35)_100%)]"
        />

        <div className="relative z-[1] flex flex-col items-center gap-2 px-4 pb-5 pt-11 text-center sm:gap-1.5 sm:px-3.5 sm:pb-4 sm:pt-10">
          {/* Generated SVG avatars are intentionally remote and lightweight. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={avatarUrlFor(member)}
            alt={`${member.fullName} profile avatar`}
            className="h-[5.5rem] w-[5.5rem] shrink-0 rounded-full border-4 border-white/80 bg-white object-cover shadow-lg sm:h-20 sm:w-20"
          />
          <h3 className="max-w-full px-1 font-display text-[1.2rem] font-semibold leading-tight text-white [text-wrap:balance] sm:text-[1.125rem]">
            {member.fullName}
          </h3>
          <p className="line-clamp-2 max-w-full px-1 font-body text-[12px] leading-snug text-white/90 sm:text-[11px]">
            {roleLabel}
          </p>
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-3.5 bg-gradient-to-b from-primary-fixed/40 via-surface-container-low to-surface-container-low px-4 py-4 sm:gap-3 sm:px-3.5 sm:py-3.5">
        <div className="flex flex-wrap items-center gap-2 font-body text-[12px] font-semibold text-on-surface-variant sm:gap-1.5 sm:text-[11px]">
          <span className="inline-flex items-center gap-0.5 text-on-surface">
            <span className="material-symbols-outlined text-[13px] text-primary">
              call
            </span>
            {formatAuPhoneDisplay(member.phone) || "No phone"}
          </span>
          <span aria-hidden className="text-outline-variant">
            ·
          </span>
          <span className="inline-flex items-center gap-0.5 text-on-surface">
            <span className="material-symbols-outlined text-[13px] text-primary">
              event_available
            </span>
            {formatWorkingDaysLabel(workingDayCount(member.availability))}
          </span>
        </div>

        <div className="min-h-[5.25rem] rounded-lg border border-primary-fixed/50 bg-surface-container-lowest/75 px-3 py-2.5 backdrop-blur-sm">
          <p className="mb-2 line-clamp-1 font-body text-[11px] font-semibold text-on-surface-variant">
            {member.email || "No email"}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {workingDayLabels.length > 0 ? (
              workingDayLabels.map((label) => (
                <span
                  key={label}
                  className="rounded-full bg-primary/10 px-2 py-0.5 font-body text-[10px] font-bold text-primary"
                >
                  {label}
                </span>
              ))
            ) : (
              <span className="font-body text-[11px] italic text-outline">
                No working days
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-primary-fixed/50 pt-2">
          <span className="font-body text-[11px] font-semibold text-on-surface-variant">
            Registered {formatDate(member.createdAt)}
          </span>
          <span className="text-right font-body text-[11px] font-bold text-primary">
            {formatWorkingDaysLabel(workingDayCount(member.availability))}
          </span>
        </div>

        <button
          type="button"
          onClick={onView}
          className="inline-flex min-h-11 w-full items-center justify-center gap-0.5 py-2 font-body text-[14px] font-bold text-primary transition-colors hover:text-primary/80 sm:min-h-0 sm:py-1 sm:text-[13px]"
        >
          View details
          <span className="material-symbols-outlined text-[16px]">
            arrow_forward
          </span>
        </button>
      </div>
    </article>
  );
}

function StaffDetailDrawer({
  member,
  onClose,
  onEdit,
  onToggleStatus,
}: {
  member: StaffMember | null;
  onClose: () => void;
  onEdit: (member: StaffMember) => void;
  onToggleStatus: (member: StaffMember) => void;
}) {
  const open = member !== null;
  useRegisterRightDrawer(open, "md");

  useEffect(() => {
    if (!member) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }

    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [member, onClose]);

  if (!member) return null;
  const isSuspended = member.status === "suspended";

  return (
    <div className="fixed inset-0 z-[100]">
      <button
        type="button"
        aria-label="Close staff details"
        onClick={onClose}
        className="absolute inset-0 bg-on-background/45 backdrop-blur-[2px]"
      />

      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="staff-detail-title"
        className="absolute inset-y-0 right-0 flex w-[calc(100%-1.25rem)] max-w-[512px] flex-col overflow-hidden rounded-l-2xl border border-y-0 border-r-0 border-outline-variant bg-background shadow-2xl sm:w-full sm:rounded-none sm:border-y-0 sm:border-r-0 sm:border-l"
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-outline-variant px-5 py-4">
          <div className="flex min-w-0 items-start gap-3">
            {/* Generated SVG avatars are intentionally remote and lightweight. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={avatarUrlFor(member)}
              alt=""
              className="h-14 w-14 shrink-0 rounded-2xl border border-outline-variant bg-white object-cover"
            />
            <div className="min-w-0">
              <h2
                id="staff-detail-title"
                className="truncate font-display text-headline-sm font-semibold text-on-surface"
              >
                {member.fullName || "Staff details"}
              </h2>
              <p className="mt-0.5 font-body text-[13px] text-on-surface-variant">
                Staff member
              </p>
              <span
                className={`mt-2 inline-flex items-center rounded-full px-2.5 py-1 font-body text-[11px] font-semibold uppercase ${
                  isSuspended
                    ? "bg-error-container text-on-error-container"
                    : "border border-primary/20 bg-primary-fixed text-on-primary-fixed-variant"
                }`}
              >
                {isSuspended ? "Suspended" : "Active"}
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
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
          <DetailSection title="Contact">
            <DetailRow label="Name" value={member.fullName || "—"} />
            <DetailRow label="Email" value={member.email || "—"} />
            <DetailRow
              label="Mobile"
              value={formatAuPhoneDisplay(member.phone) || "—"}
            />
          </DetailSection>

          <DetailSection title="Work profile">
            <DetailRow
              label="Role"
              value={staffTypeLabel(member.staffType)}
            />
            <DetailRow
              label="Working days"
              value={`${workingDayCount(member.availability)} of 7`}
            />
            <DetailRow
              label="Quotation"
              value={member.canget_qutaion ? "Yes" : "No"}
            />
          </DetailSection>

          <DetailSection title="Weekly schedule">
            {member.availability.map((day) => (
              <DetailRow
                key={day.day}
                label={dayName(day.day)}
                value={day.isOff ? "Off day" : "Working"}
              />
            ))}
          </DetailSection>

          <DetailSection title="Record">
            <DetailRow
              label="Status"
              value={isSuspended ? "Suspended" : "Active"}
            />
            <DetailRow
              label="Registered"
              value={formatDate(member.createdAt)}
            />
          </DetailSection>
        </div>

        <footer className="flex shrink-0 justify-end gap-2 border-t border-outline-variant bg-surface-container-low px-5 py-4">
          <button
            type="button"
            onClick={() => onToggleStatus(member)}
            className={`flex h-10 items-center gap-2 rounded-lg px-4 font-body text-[13px] font-semibold transition-colors ${
              isSuspended
                ? "bg-primary text-on-primary hover:bg-primary/90"
                : "border border-[#fed7aa] bg-[#fff8eb] text-[#b45309] hover:bg-[#ffedd5] hover:text-[#9a3412]"
            }`}
          >
            <span className="material-symbols-outlined text-[18px]">
              {isSuspended ? "person" : "person_off"}
            </span>
            {isSuspended ? "Reactivate" : "Suspend"}
          </button>
          <button
            type="button"
            onClick={() => onEdit(member)}
            className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 font-body text-[13px] font-semibold text-on-primary transition-colors hover:bg-primary/90"
          >
            <span className="material-symbols-outlined text-[18px]">edit</span>
            Edit staff
          </button>
        </footer>
      </aside>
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

function staffTypeLabel(value: string) {
  return value.trim() || "No role";
}

function staffTypeIcon(value: string) {
  const normalized = value.trim().toLowerCase();
  if (normalized.includes("plumb")) return "plumbing";
  if (normalized.includes("electric")) return "bolt";
  return "badge";
}

function dayName(day: WeekDayId) {
  return WEEK_DAYS.find((item) => item.id === day)?.label ?? day;
}

function phoneDigits(value: string) {
  return value.replace(/\D/g, "");
}

function isValidEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function getDetailsFieldErrors(form: StaffFormState) {
  const phone = phoneDigits(form.phone);
  return {
    fullName: !form.fullName.trim() ? "Full name is required." : undefined,
    phone: !phone ? "Mobile number is required." : undefined,
    email: !form.email.trim()
      ? "Email address is required."
      : !isValidEmail(form.email)
        ? "Enter a valid email address."
        : undefined,
  };
}

function detailsStepError(form: StaffFormState): string | null {
  const errors = getDetailsFieldErrors(form);
  return errors.fullName ?? errors.phone ?? errors.email ?? null;
}

function normalizeAvailability(availability: unknown): DayAvailability[] {
  if (Array.isArray(availability)) {
    const byDay = new Map<string, unknown>();
    for (const item of availability) {
      if (item && typeof item === "object") {
        const rawDay = (item as Record<string, unknown>).day;
        if (typeof rawDay === "string") byDay.set(rawDay, item);
      }
    }

    return WEEK_DAYS.map((day) => {
      const raw = byDay.get(day.id);
      if (!raw || typeof raw !== "object") {
        return {
          day: day.id,
          isOff: false,
          serviceAreas: [],
        };
      }

      const record = raw as Record<string, unknown>;
      return {
        day: day.id,
        isOff: record.isOff === true,
        serviceAreas: [],
      };
    });
  }

  return defaultAvailability();
}

function staffFormValidationError(form: StaffFormState) {
  const phone = phoneDigits(form.phone);

  if (!form.fullName.trim() || !phone || !isValidEmail(form.email)) {
    return (
      detailsStepError(form) ??
      "Enter a name, mobile number and valid email address."
    );
  }

  if (!form.staffType.trim()) {
    return "Type a staff role, e.g. Plumber or Electrician.";
  }

  if (!availabilityIsValid(form.availability)) {
    return "Mark at least one day as a working day.";
  }

  return null;
}

function availabilityIsValid(availability: DayAvailability[]) {
  return availability.some((day) => !day.isOff);
}

function workingDayCount(availability: DayAvailability[]) {
  return availability.filter((day) => !day.isOff).length;
}

function formatWorkingDaysLabel(count: number) {
  return `${count} working day${count === 1 ? "" : "s"}`;
}

function StaffStatusConfirmModal({
  member,
  isLoading,
  onCancel,
  onConfirm,
}: {
  member: StaffMember | null;
  isLoading: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const isSuspended = member?.status === "suspended";
  const actionLabel = isSuspended ? "reactivate" : "suspend";

  useEffect(() => {
    if (!member) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !isLoading) onCancel();
    }

    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [member, isLoading, onCancel]);

  if (!member) return null;

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Close dialog"
        onClick={onCancel}
        disabled={isLoading}
        className="absolute inset-0 bg-on-background/50 backdrop-blur-sm"
      />

      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="staff-status-confirm-title"
        aria-describedby="staff-status-confirm-desc"
        className="relative w-full max-w-[420px] overflow-hidden rounded-2xl border border-outline-variant bg-surface-container-lowest shadow-2xl"
      >
        <div className="px-6 pt-6 text-center">
          <div
            className={`mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full ${
              isSuspended
                ? "bg-primary-fixed text-primary"
                : "bg-[#fff8eb] text-[#b45309]"
            }`}
          >
            <span className="material-symbols-outlined text-[28px]">
              {isSuspended ? "person" : "person_off"}
            </span>
          </div>
          <h2
            id="staff-status-confirm-title"
            className="font-display text-headline-sm font-semibold text-on-surface"
          >
            {isSuspended ? "Reactivate staff member?" : "Suspend staff member?"}
          </h2>
          <p
            id="staff-status-confirm-desc"
            className="mt-2 font-body text-body-md text-on-surface-variant"
          >
            Are you sure you want to {actionLabel}{" "}
            <span className="font-semibold text-on-surface">{member.fullName}</span>
            ?
          </p>
        </div>

        <div className="mt-6 flex flex-col-reverse gap-2 border-t border-outline-variant bg-surface-container-low px-6 py-4 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onCancel}
            disabled={isLoading}
            className="flex h-11 items-center justify-center rounded-lg border border-outline-variant bg-surface-container-lowest px-5 font-body text-[14px] font-semibold text-on-surface transition-colors hover:bg-surface-container disabled:opacity-60"
          >
            No, cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isLoading}
            className={`flex h-11 items-center justify-center gap-2 rounded-lg px-5 font-body text-[14px] font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-70 ${
              isSuspended
                ? "bg-primary text-on-primary hover:bg-primary/90"
                : "bg-[#b45309] text-white hover:bg-[#9a3412]"
            }`}
          >
            {isLoading ? (
              <>
                <span className="material-symbols-outlined animate-spin text-[18px]">
                  progress_activity
                </span>
                Updating...
              </>
            ) : isSuspended ? (
              "Yes, reactivate"
            ) : (
              "Yes, suspend"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

function avatarUrlFor(member: StaffMember) {
  const photo = member.photoUrl?.trim();
  if (photo && (photo.startsWith("http://") || photo.startsWith("https://"))) {
    return photo;
  }
  const seed = encodeURIComponent(member.id || member.email || member.fullName);
  return `https://api.dicebear.com/9.x/notionists/svg?seed=${seed}&backgroundColor=b6e3f4,c0aede,d1d4f9,ffd5dc,ffdfbf`;
}

function staffPhotoPreviewUrl(photoUrl: string | null, seed: string) {
  const photo = photoUrl?.trim();
  if (photo && (photo.startsWith("http://") || photo.startsWith("https://"))) {
    return photo;
  }
  const safeSeed = encodeURIComponent(seed.trim() || "staff");
  return `https://api.dicebear.com/9.x/notionists/svg?seed=${safeSeed}&backgroundColor=b6e3f4,c0aede,d1d4f9,ffd5dc,ffdfbf`;
}

function StaffPhotoField({
  photoUrl,
  uploading,
  seed,
  onSelect,
  onRemove,
}: {
  photoUrl: string | null;
  uploading: boolean;
  seed: string;
  onSelect: (file: File) => void;
  onRemove: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const hasPhoto = Boolean(photoUrl?.trim());

  return (
    <div className="mb-4 flex items-center gap-4 rounded-xl border border-outline-variant/60 bg-surface-container-low px-4 py-3">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={staffPhotoPreviewUrl(photoUrl, seed)}
        alt="Staff profile photo"
        className="h-16 w-16 shrink-0 rounded-full border-2 border-white bg-white object-cover shadow-sm ring-1 ring-outline-variant/30"
      />
      <div className="min-w-0 flex-1">
        <p className="font-body text-[13px] font-semibold leading-snug text-on-surface">
          Profile photo
          <span className="ml-1 font-normal text-on-surface-variant">
            (optional)
          </span>
        </p>
        <p className="mt-0.5 font-body text-[12px] leading-relaxed text-on-surface-variant">
          Shown across the team page, mobile app, and to customers so they know
          who is coming.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-lg border border-primary/30 bg-primary/[0.06] px-3 py-1.5 font-body text-[12px] font-semibold text-primary transition-colors hover:bg-primary/10 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span className="material-symbols-outlined text-[16px]">
              {uploading ? "progress_activity" : "photo_camera"}
            </span>
            {uploading
              ? "Uploading…"
              : hasPhoto
                ? "Change photo"
                : "Upload photo"}
          </button>
          {hasPhoto ? (
            <button
              type="button"
              disabled={uploading}
              onClick={onRemove}
              className="inline-flex items-center gap-1 rounded-lg border border-outline-variant/70 bg-white px-3 py-1.5 font-body text-[12px] font-semibold text-on-surface-variant transition-colors hover:bg-surface-container disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span className="material-symbols-outlined text-[16px]">delete</span>
              Remove
            </button>
          ) : null}
        </div>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onSelect(file);
          event.target.value = "";
        }}
      />
    </div>
  );
}

function formatDate(value: string | null) {
  if (!value) return "Not available";

  return new Intl.DateTimeFormat("en-AU", {
    dateStyle: "medium",
  }).format(new Date(value));
}

function SuccessModal({
  name,
  mode,
  welcomeEmailSent,
  canAddAnother = true,
  addAnotherBlockedMessage = null,
  onAddAnother,
  onClose,
}: {
  name: string;
  mode: SetupMode;
  welcomeEmailSent?: boolean;
  canAddAnother?: boolean;
  addAnotherBlockedMessage?: string | null;
  onAddAnother: () => void;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center px-4">
      <button
        type="button"
        aria-label="Close success modal"
        onClick={onClose}
        className="absolute inset-0 bg-on-surface/40 backdrop-blur-sm"
      />
      <div className="relative w-full max-w-md rounded-2xl bg-surface p-8 text-center shadow-2xl">
        <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-full bg-primary-fixed">
          <span className="material-symbols-outlined material-symbols-filled text-[40px] text-primary">
            check_circle
          </span>
        </div>
        <h2 className="mb-2 font-display text-display-md text-display-md text-on-surface">
          {mode === "edit" ? "Staff Updated" : "Staff Added"}
        </h2>
        <p className="mb-4 font-body text-body-lg text-on-surface-variant">
          You have successfully {mode === "edit" ? "updated" : "added"}{" "}
          <span className="font-bold text-on-surface">{name}</span>
          {mode === "edit" ? "." : " to your team."}
        </p>
        {mode === "create" && welcomeEmailSent ? (
          <p className="mb-8 flex items-center justify-center gap-1.5 font-body text-[13px] text-primary">
            <span className="material-symbols-outlined text-[18px]">mail</span>
            A welcome email with sign-in details was sent to their inbox.
          </p>
        ) : (
          <div className="mb-8" />
        )}
        {mode === "create" && canAddAnother ? (
          <button
            type="button"
            onClick={onAddAnother}
            className="w-full rounded-xl bg-primary py-4 font-body text-body-lg font-bold text-on-primary transition-all hover:bg-primary/90"
          >
            Add Another Member
          </button>
        ) : null}
        {mode === "create" && !canAddAnother && addAnotherBlockedMessage ? (
          <p className="mb-4 font-body text-[13px] text-on-surface-variant">
            {addAnotherBlockedMessage}
          </p>
        ) : null}
        <button
          type="button"
          onClick={onClose}
          className={`${mode === "create" && canAddAnother ? "mt-4" : ""} w-full rounded-xl py-3 font-body font-bold text-primary transition-all hover:bg-surface-container-low`}
        >
          Back to Team
        </button>
      </div>
    </div>
  );
}
