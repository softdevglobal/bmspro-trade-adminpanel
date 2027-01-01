"use client";

import { CareplusCaptureShortcut } from "@/components/careplus-capture-shortcut";
import { CustomerFormModal } from "@/components/customer-form-modal";
import { DeleteConfirmModal } from "@/components/delete-confirm-modal";
import {
  consumeOpenCustomerForm,
  OPEN_CUSTOMER_FORM_EVENT,
  type OpenCustomerRequest,
} from "@/lib/ai/owner-call/owner-customer";
import { CUSTOMERS_CHANGED_EVENT } from "@/lib/customer/form";
import { InspectionRequestCode } from "@/components/inspection-request-code";
import { useAuth } from "@/lib/auth/auth-context";
import { useBookings } from "@/lib/bookings/use-bookings";
import type { BookingDetail } from "@/lib/bookings/types";
import { useBusinessProfile } from "@/lib/business/use-business-profile";
import {
  CUSTOMER_WORK_STATUS_LABELS,
  customerWorkInvoiceSummary,
  isCustomerWorkFullyComplete,
  resolveCustomerWorkStatus,
  type CustomerWorkContext,
  type CustomerWorkDisplayStatus,
} from "@/lib/customer/work-status";
import type { CustomerProfile } from "@/lib/customer/types";
import type { InvoiceDetail } from "@/lib/invoices/types";
import {
  BOOKING_STATUS_LABELS,
  BOOKING_STATUS_TONE,
} from "@/lib/bookings/types";
import { useInspectionRequests } from "@/lib/inspection/use-inspection-requests";
import {
  TIME_RANGE_LABELS,
  formatAddressForDisplay,
  formatSlotDate,
  formatVisitWindow,
  type InspectionRequestDetail,
  type InspectionRequestStatus,
} from "@/lib/inspection/types";
import { formatAuPhoneDisplay } from "@/lib/phone/au-phone";
import {
  displayBookingCode,
  displayQuotationCode,
} from "@/lib/reference-codes";
import { useRegisterRightDrawer } from "@/lib/ui/right-drawer-slot";
import { AnimatePresence, motion } from "framer-motion";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type CustomerSummary = {
  id: string;
  registeredUid?: string;
  fullName: string;
  email: string;
  phone: string;
  mobile?: string;
  landline?: string;
  phoneType?: CustomerProfile["phoneType"];
  requestCount: number;
  lastActivity: number;
  requests: InspectionRequestDetail[];
};

const STATUS_TONE: Record<InspectionRequestStatus, string> = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  owner_proposed: "bg-violet-50 text-violet-700 border-violet-200",
  scheduled: "bg-emerald-50 text-emerald-700 border-emerald-200",
  awaiting_decision: "bg-orange-50 text-orange-800 border-orange-200",
  cancelled: "bg-stone-100 text-stone-600 border-stone-200",
  completed: "bg-sky-50 text-sky-700 border-sky-200",
};

const WORK_STATUS_TONE: Record<CustomerWorkDisplayStatus, string> = {
  ...STATUS_TONE,
  pending_payment: "bg-amber-50 text-amber-800 border-amber-200",
  job_completed: "bg-sky-50 text-sky-700 border-sky-200",
};

function customerKeyFromContact(input: {
  fullName?: string | null;
  email?: string | null;
  phone?: string | null;
}): string {
  const email = input.email?.trim().toLowerCase();
  if (email) return `email:${email}`;
  const phone = input.phone?.replace(/\D/g, "");
  if (phone) return `phone:${phone}`;
  return `name:${(input.fullName ?? "").trim().toLowerCase() || "unknown"}`;
}

function customerKey(request: InspectionRequestDetail): string {
  return customerKeyFromContact(request.customer);
}

function buildCustomerSummaries(
  requests: InspectionRequestDetail[],
  registeredCustomers: CustomerProfile[] = [],
): CustomerSummary[] {
  const map = new Map<string, CustomerSummary>();

  for (const request of requests) {
    const key = customerKey(request);
    const existing = map.get(key);
    const activity = request.updatedAt ?? request.createdAt ?? 0;

    if (!existing) {
      map.set(key, {
        id: key,
        fullName: request.customer.fullName?.trim() || "Unknown customer",
        email: request.customer.email?.trim() || "",
        phone: request.customer.phone?.trim() || "",
        requestCount: 1,
        lastActivity: activity,
        requests: [request],
      });
      continue;
    }

    existing.requestCount += 1;
    existing.requests.push(request);
    if (activity > existing.lastActivity) {
      existing.lastActivity = activity;
    }
    if (!existing.fullName && request.customer.fullName) {
      existing.fullName = request.customer.fullName.trim();
    }
    if (!existing.email && request.customer.email) {
      existing.email = request.customer.email.trim();
    }
    if (!existing.phone && request.customer.phone) {
      existing.phone = request.customer.phone.trim();
    }
  }

  for (const profile of registeredCustomers) {
    const key = profile.contactOnly ? `contact:${profile.uid}` : customerKeyFromContact(profile);
    const existing = map.get(key);
    const activity = profile.updatedAt ?? profile.createdAt ?? 0;

    if (!existing) {
      map.set(key, {
        id: key,
        registeredUid: profile.uid,
        fullName: profile.fullName?.trim() || "Unknown customer",
        email: profile.email?.trim() || "",
        phone: profile.phone?.trim() || "",
        mobile: profile.mobile || "",
        landline: profile.landline || "",
        phoneType: profile.phoneType,
        requestCount: 0,
        lastActivity: activity,
        requests: [],
      });
      continue;
    }

    existing.registeredUid = profile.uid;

    if (!existing.fullName && profile.fullName) {
      existing.fullName = profile.fullName.trim();
    }
    if (!existing.email && profile.email) {
      existing.email = profile.email.trim();
    }
    if (!existing.phone && profile.phone) {
      existing.phone = profile.phone.trim();
    }
    existing.mobile = profile.mobile || existing.mobile;
    existing.landline = profile.landline || existing.landline;
    existing.phoneType = profile.phoneType || existing.phoneType;
    if (activity > existing.lastActivity) {
      existing.lastActivity = activity;
    }
  }

  return Array.from(map.values()).sort(
    (a, b) => b.lastActivity - a.lastActivity,
  );
}

function formatWhen(timestamp: number): string {
  if (!timestamp) return "—";
  return new Date(timestamp).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function requestTitle(request: InspectionRequestDetail): string {
  if (request.requestType === "existing_service") {
    return request.serviceName ?? "Service request";
  }
  return request.customRequest?.title ?? "Custom quotation";
}

function formatAud(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-AU", {
    style: "currency",
    currency: "AUD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(value);
}

type JourneyStep = {
  id: string;
  icon: string;
  title: string;
  detail: string | null;
  badge: string | null;
  badgeTone: string | null;
  done: boolean;
};

function buildJourneySteps(
  ctx: CustomerWorkContext,
  timeZone: string | null | undefined,
): JourneyStep[] {
  const { request, booking } = ctx;
  const workStatus = resolveCustomerWorkStatus(ctx);
  const invoiceSummary = customerWorkInvoiceSummary(ctx);
  const jobStatus = booking?.status ?? request.bookingStatus ?? null;
  const steps: JourneyStep[] = [];

  steps.push({
    id: "request",
    icon: "assignment",
    title: "Site inspection requested",
    detail: requestTitle(request),
    badge: CUSTOMER_WORK_STATUS_LABELS[workStatus],
    badgeTone: WORK_STATUS_TONE[workStatus],
    done: true,
  });

  const inspectionComplete =
    request.status === "completed" ||
    request.status === "awaiting_decision" ||
    !!request.visitEndedAt;
  const inspectionScheduled = !!request.scheduledSlot;

  if (inspectionScheduled || inspectionComplete || request.status === "scheduled") {
    const visitWindow = formatVisitWindow(
      request.scheduledStartTime,
      request.scheduledEndTime,
    );
    const slotLabel = request.scheduledSlot
      ? `${formatSlotDate(request.scheduledSlot.date, timeZone)} · ${TIME_RANGE_LABELS[request.scheduledSlot.timeRange]}`
      : null;

    steps.push({
      id: "inspection",
      icon: inspectionComplete ? "task_alt" : "event_available",
      title: inspectionComplete
        ? "Inspection completed"
        : inspectionScheduled
          ? "Inspection scheduled"
          : "Inspection pending",
      detail: [slotLabel, visitWindow].filter(Boolean).join(" · ") || null,
      badge: inspectionComplete
        ? "Completed"
        : inspectionScheduled
          ? "Scheduled"
          : "Pending",
      badgeTone: inspectionComplete
        ? STATUS_TONE.completed
        : inspectionScheduled
          ? STATUS_TONE.scheduled
          : STATUS_TONE.pending,
      done: inspectionComplete,
    });
  }

  if (request.quotation) {
    const decision = request.quotation.customerDecision;
    const quotationTitle =
      decision === "accepted"
        ? "Quotation accepted"
        : decision === "rejected"
          ? "Quotation rejected"
          : request.quotation.status === "sent"
            ? "Quotation sent"
            : "Quotation created";

    steps.push({
      id: "quotation",
      icon: "request_quote",
      title: quotationTitle,
      detail: [
        displayQuotationCode(request.quotation),
        formatAud(request.quotation.finalPriceAud),
      ]
        .filter((part) => part && part !== "—")
        .join(" · "),
      badge:
        decision === "accepted"
          ? "Accepted"
          : decision === "rejected"
            ? "Rejected"
            : request.quotation.status === "sent"
              ? "Awaiting customer"
              : request.quotation.status ?? null,
      badgeTone:
        decision === "accepted"
          ? "bg-emerald-50 text-emerald-700 border-emerald-200"
          : decision === "rejected"
            ? "bg-stone-100 text-stone-600 border-stone-200"
            : "bg-violet-50 text-violet-700 border-violet-200",
      done: decision === "accepted" || decision === "rejected",
    });
  }

  if (request.bookingId || jobStatus) {
    const jobDone = jobStatus === "completed";
    steps.push({
      id: "job",
      icon: "handyman",
      title: jobDone ? "Job completed" : "Job booked",
      detail: request.bookingCode
        ? displayBookingCode({
            id: request.bookingId ?? "",
            bookingCode: request.bookingCode,
          })
        : null,
      badge: jobStatus ? BOOKING_STATUS_LABELS[jobStatus] : null,
      badgeTone: jobStatus ? BOOKING_STATUS_TONE[jobStatus] : null,
      done: jobDone,
    });
  }

  if (invoiceSummary) {
    const paid = invoiceSummary.status === "paid";
    steps.push({
      id: "invoice",
      icon: paid ? "check_circle" : "receipt_long",
      title: paid ? "Work completed" : "Invoice issued",
      detail: [
        paid ? "Invoice paid" : null,
        invoiceSummary.invoiceCode,
        formatAud(invoiceSummary.finalPriceAud),
      ]
        .filter((part) => part && part !== "—")
        .join(" · "),
      badge: paid
        ? "Completed"
        : invoiceSummary.status === "sent"
          ? "Payment pending"
          : invoiceSummary.status,
      badgeTone: paid
        ? STATUS_TONE.completed
        : "bg-amber-50 text-amber-800 border-amber-200",
      done: paid,
    });
  }

  return steps;
}

function resolveDetailLink(ctx: CustomerWorkContext): {
  href: string;
  label: string;
  icon: string;
} {
  const { request } = ctx;
  const jobStatus = ctx.booking?.status ?? request.bookingStatus ?? null;

  if (request.bookingId) {
    return {
      href: `/dashboard/jobs?job=${encodeURIComponent(request.bookingId)}`,
      label: isCustomerWorkFullyComplete(ctx)
        ? "Open completed job"
        : jobStatus === "completed"
          ? "Open job — awaiting payment"
          : "Open job",
      icon: "handyman",
    };
  }
  return {
    href: `/dashboard/requests?request=${encodeURIComponent(request.id)}`,
    label: "Open request",
    icon: "assignment",
  };
}

function buildWorkContext(
  request: InspectionRequestDetail,
  bookingById: ReadonlyMap<string, BookingDetail>,
  invoiceByRequestId: ReadonlyMap<string, InvoiceDetail>,
): CustomerWorkContext {
  const bookingId = request.bookingId?.trim();
  return {
    request,
    booking: bookingId ? bookingById.get(bookingId) ?? null : null,
    invoice: invoiceByRequestId.get(request.id) ?? null,
  };
}

const CUSTOMERS_PER_PAGE = 25;
const PAGE_BUTTON_CLASS = "rounded-lg border border-outline-variant/60 bg-surface-container-lowest px-3 py-1.5 font-semibold text-on-surface hover:bg-surface-container disabled:opacity-50";

export function CustomersBoard() {
  const { user } = useAuth();
  const { requests, loading, error } = useInspectionRequests();
  const { bookings } = useBookings();
  const [invoices, setInvoices] = useState<InvoiceDetail[]>([]);
  const [registeredCustomers, setRegisteredCustomers] = useState<
    CustomerProfile[]
  >([]);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedCustomerIds, setSelectedCustomerIds] = useState<Set<string>>(new Set());
  const [deletingCustomers, setDeletingCustomers] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteMessage, setDeleteMessage] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadInvoices = useCallback(async () => {
    if (!user) return;
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/invoices", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = (await response.json()) as {
        ok?: boolean;
        invoices?: InvoiceDetail[];
      };
      if (response.ok && data.ok) {
        setInvoices(data.invoices ?? []);
      }
    } catch {
      // Keep request-mirrored invoice data when the invoice list cannot load.
    }
  }, [user]);

  // Saved customers load one page at a time. Search, "Select all" and an edit request need the whole list.
  const [page, setPage] = useState(1);
  const listTopRef = useRef<HTMLDivElement>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingCustomers, setLoadingCustomers] = useState(false);
  const wantAllRef = useRef(false);
  const loadedCountRef = useRef(0);
  const latestLoadRef = useRef(0);

  const fetchCustomers = useCallback(async (params: string) => {
    if (!user) return null;
    const token = await user.getIdToken();
    const response = await fetch(`/api/customers${params}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const data = (await response.json()) as {
      ok?: boolean;
      customers?: CustomerProfile[];
      nextCursor?: string | null;
    };
    return response.ok && data.ok ? { customers: data.customers ?? [], nextCursor: data.nextCursor ?? null } : null;
  }, [user]);

  /** "more" adds the next page, "all" loads everyone, "reload" refreshes what is already on screen. */
  const loadRegisteredCustomers = useCallback(async (mode: "reload" | "more" | "all" = "reload", cursor: string | null = null) => {
    if (!user) return;
    if (mode === "all") wantAllRef.current = true;
    const load = ++latestLoadRef.current;
    setLoadingCustomers(true);
    try {
      let list: CustomerProfile[] = [];
      let next: string | null = cursor;
      let failed = false;
      if (!wantAllRef.current) {
        const wanted = mode === "more" ? CUSTOMERS_PER_PAGE : Math.max(CUSTOMERS_PER_PAGE, loadedCountRef.current);
        do {
          const size = Math.min(100, wanted - list.length);
          const page = await fetchCustomers(`?limit=${size}${next ? `&cursor=${encodeURIComponent(next)}` : ""}`);
          if (!page) { failed = true; break; }
          list = list.concat(page.customers);
          next = page.nextCursor;
        } while (next && list.length < wanted);
      }
      // The full list is also the fallback when a page cannot be read (for example, the index is not deployed yet).
      if (wantAllRef.current || failed) {
        const full = await fetchCustomers("");
        if (!full || load !== latestLoadRef.current) return null;
        wantAllRef.current = true;
        loadedCountRef.current = full.customers.length;
        setRegisteredCustomers(full.customers);
        setNextCursor(null);
        return full.customers;
      }
      if (load !== latestLoadRef.current) return null;
      loadedCountRef.current = (mode === "more" ? loadedCountRef.current : 0) + list.length;
      setRegisteredCustomers((current) => mode === "more" ? [...current, ...list] : list);
      setNextCursor(next);
    } catch {
      // Keep request-derived customers when the registry cannot load.
    } finally {
      if (load === latestLoadRef.current) setLoadingCustomers(false);
    }
    return null;
  }, [user, fetchCustomers]);

  useEffect(() => {
    void loadInvoices();
  }, [loadInvoices]);

  useEffect(() => {
    void loadRegisteredCustomers();
  }, [loadRegisteredCustomers]);

  useEffect(() => {
    if (selectedId) {
      void loadInvoices();
    }
  }, [selectedId, loadInvoices]);

  const bookingById = useMemo(
    () => new Map(bookings.map((booking) => [booking.id, booking])),
    [bookings],
  );
  const invoiceByRequestId = useMemo(
    () =>
      new Map(
        invoices.map((invoice) => [invoice.inspectionRequestId, invoice] as const),
      ),
    [invoices],
  );

  const customers = useMemo(
    () => buildCustomerSummaries(requests, registeredCustomers),
    [requests, registeredCustomers],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (customer) => {
        const displayPhone = formatAuPhoneDisplay(customer.phone).toLowerCase();
        return (
          customer.fullName.toLowerCase().includes(q) ||
          customer.email.toLowerCase().includes(q) ||
          customer.phone.includes(q) ||
          displayPhone.includes(q)
        );
      },
    );
  }, [customers, query]);

  const selected = useMemo(
    () => customers.find((c) => c.id === selectedId) ?? null,
    [customers, selectedId],
  );

  // Add / Edit customer popup. Sophie (voice) can also open it.
  const [formTarget, setFormTarget] = useState<
    { mode: "add" } | { mode: "edit"; customer: CustomerProfile } | null
  >(null);
  // A request made before this page mounted (Sophie navigated here) is picked up on first render.
  const [openRequest, setOpenRequest] = useState<OpenCustomerRequest | null>(() => consumeOpenCustomerForm());

  useEffect(() => {
    const take = () => {
      const request = consumeOpenCustomerForm();
      if (request) setOpenRequest(request);
    };
    window.addEventListener(OPEN_CUSTOMER_FORM_EVENT, take);
    return () => window.removeEventListener(OPEN_CUSTOMER_FORM_EVENT, take);
  }, []);

  // List pages carry only the list fields, so the form always gets the full saved record.
  const openEditForm = useCallback(async (uid: string) => {
    if (!user) return;
    try {
      const token = await user.getIdToken();
      const response = await fetch(`/api/customers/${encodeURIComponent(uid)}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = (await response.json()) as { ok?: boolean; error?: string; customer?: CustomerProfile };
      if (!response.ok || !data.ok || !data.customer) throw new Error(data.error ?? "Could not open the customer.");
      setFormTarget({ mode: "edit", customer: data.customer });
    } catch (cause) {
      setDeleteError(cause instanceof Error ? cause.message : "Could not open the customer.");
    }
    setOpenRequest(null);
  }, [user]);

  // A popup Sophie asked for: Add opens at once; Edit opens when the record has loaded.
  const requestedTarget = useMemo<typeof formTarget>(
    () => (openRequest?.mode === "add" ? { mode: "add" } : null),
    [openRequest],
  );
  useEffect(() => {
    const uid = openRequest?.mode === "edit" ? openRequest.customerId : undefined;
    if (uid) queueMicrotask(() => void openEditForm(uid));
  }, [openRequest, openEditForm]);

  // Search covers every customer, so typing loads the rest of the list.
  const searching = query.trim().length > 0;
  useEffect(() => {
    if (searching && !wantAllRef.current) void loadRegisteredCustomers("all");
  }, [searching, loadRegisteredCustomers]);
  const activeTarget = formTarget ?? requestedTarget;

  // The Add form warns about a phone number already on file, so it needs every customer.
  const adding = activeTarget?.mode === "add";
  useEffect(() => {
    if (adding && !wantAllRef.current) queueMicrotask(() => void loadRegisteredCustomers("all"));
  }, [adding, loadRegisteredCustomers]);
  const closeForm = () => {
    setFormTarget(null);
    setOpenRequest(null);
  };

  // Reload the list after a customer is added or changed (by hand or by Sophie).
  useEffect(() => {
    const reload = () => { void loadRegisteredCustomers(); };
    window.addEventListener(CUSTOMERS_CHANGED_EVENT, reload);
    return () => window.removeEventListener(CUSTOMERS_CHANGED_EVENT, reload);
  }, [loadRegisteredCustomers]);

  /** The saved profile behind the open preview, if there is one (request-only customers cannot be edited). */
  const selectedProfile = useMemo(
    () =>
      selected
        ? registeredCustomers.find((c) => selected.registeredUid ? c.uid === selected.registeredUid : Boolean(selected.email.trim()) && c.email.trim().toLowerCase() === selected.email.trim().toLowerCase()) ?? null
        : null,
    [selected, registeredCustomers],
  );

  // While more saved customers are on the server, the last page is not known yet.
  const loadedPages = Math.max(1, Math.ceil(filtered.length / CUSTOMERS_PER_PAGE));
  const currentPage = nextCursor ? page : Math.min(page, loadedPages);
  const pageStart = (currentPage - 1) * CUSTOMERS_PER_PAGE;
  const pageRows = filtered.slice(pageStart, pageStart + CUSTOMERS_PER_PAGE);
  // Do not show a half-filled page while its saved customers are still arriving.
  const pageLoading = loadingCustomers && nextCursor !== null && registeredCustomers.length < currentPage * CUSTOMERS_PER_PAGE;
  const shown = pageLoading ? [] : pageRows;
  const hasNext = filtered.length > pageStart + CUSTOMERS_PER_PAGE || nextCursor !== null;

  function goToPage(target: number) {
    setPage(target);
    if (nextCursor && !loadingCustomers && registeredCustomers.length < target * CUSTOMERS_PER_PAGE) {
      void loadRegisteredCustomers("more", nextCursor);
    }
    listTopRef.current?.scrollIntoView({ block: "start" });
  }

  async function selectAllSaved() {
    const everyone = nextCursor ? await loadRegisteredCustomers("all") : registeredCustomers;
    if (everyone) setSelectedCustomerIds(new Set(everyone.map((customer) => customer.uid)));
  }

  const savedCustomerIds = useMemo(() => registeredCustomers.map((customer) => customer.uid), [registeredCustomers]);

  async function deleteSelectedCustomers() {
    if (!user || selectedCustomerIds.size === 0 || deletingCustomers) return;
    const count = selectedCustomerIds.size;
    setDeletingCustomers(true);
    setDeleteError(null);
    setDeleteMessage(null);
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/customers", {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids: [...selectedCustomerIds] }),
      });
      const payload = await response.json() as {
        ok?: boolean;
        error?: string;
        deleted?: Array<{ uid: string; fullName: string }>;
        failed?: Array<{ uid: string; error: string }>;
      };
      if (!response.ok || !payload.ok) throw new Error(payload.error ?? "Could not delete customers.");
      const deletedIds = new Set((payload.deleted ?? []).map((item) => item.uid));
      setRegisteredCustomers((current) => current.filter((customer) => !deletedIds.has(customer.uid)));
      setSelectedCustomerIds((current) => new Set([...current].filter((id) => !deletedIds.has(id))));
      if (selectedProfile && deletedIds.has(selectedProfile.uid)) setSelectedId(null);
      window.dispatchEvent(new Event(CUSTOMERS_CHANGED_EVENT));
      setDeleteMessage(`${deletedIds.size} customer${deletedIds.size === 1 ? "" : "s"} deleted.${payload.failed?.length ? ` ${payload.failed.length} could not be deleted; review the error and retry.` : ""}`);
      if (payload.failed?.length) setDeleteError(payload.failed.slice(0, 3).map((item) => item.error).join(" "));
      setDeleteDialogOpen(false);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Could not delete customers.");
      setDeleteDialogOpen(false);
    } finally {
      setDeletingCustomers(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[320px] items-center justify-center">
        <span className="material-symbols-outlined animate-spin text-[28px] text-primary">
          progress_activity
        </span>
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 font-body text-[13px] text-rose-700"
      >
        {error}
      </div>
    );
  }

  return (
    <>
      <div ref={listTopRef} className="w-full min-w-0 space-y-4">
        <CareplusCaptureShortcut context="Link a participant when known, or leave blank for anonymous feedback" />
        <div className="rounded-xl border border-outline-variant/60 bg-surface-container-lowest p-4 sm:rounded-2xl">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="font-display text-[18px] font-semibold text-on-surface">Customers</h2>
            <button
              type="button"
              onClick={() => setFormTarget({ mode: "add" })}
              className="flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 font-body text-[13px] font-semibold text-on-primary hover:opacity-90"
            >
              <span className="material-symbols-outlined text-[18px]">person_add</span>
              Add customer
            </button>
          </div>
          {savedCustomerIds.length > 0 ? (
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void selectAllSaved()}
                disabled={loadingCustomers}
                className="rounded-lg border border-outline-variant/60 px-3 py-2 font-body text-[12px] font-semibold text-on-surface hover:bg-surface-container"
              >Select all saved{nextCursor ? "" : ` (${savedCustomerIds.length})`}</button>
              <button
                type="button"
                onClick={() => setSelectedCustomerIds(new Set())}
                disabled={selectedCustomerIds.size === 0}
                className="rounded-lg border border-outline-variant/60 px-3 py-2 font-body text-[12px] font-semibold text-on-surface disabled:opacity-50"
              >Clear selection</button>
              <button
                type="button"
                onClick={() => setDeleteDialogOpen(true)}
                disabled={selectedCustomerIds.size === 0 || deletingCustomers}
                className="rounded-lg bg-error px-3 py-2 font-body text-[12px] font-semibold text-on-error disabled:opacity-50"
              >{deletingCustomers ? "Deleting…" : `Delete selected (${selectedCustomerIds.size})`}</button>
            </div>
          ) : null}
          {deleteError ? <p role="alert" className="mb-2 rounded-lg bg-error-container px-3 py-2 font-body text-[12px] text-error">{deleteError}</p> : null}
          {deleteMessage ? <p role="status" className="mb-2 rounded-lg bg-primary/10 px-3 py-2 font-body text-[12px] text-primary">{deleteMessage}</p> : null}
          <label className="sr-only" htmlFor="customer-search">
            Search customers
          </label>
          <div className="relative">
            <span className="material-symbols-outlined pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[20px] text-on-surface-variant">
              search
            </span>
            <input
              id="customer-search"
              type="search"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setPage(1); }}
              placeholder="Search name, email or phone"
              className="w-full rounded-xl border border-outline-variant/60 bg-surface-container-low py-2.5 pl-10 pr-3 font-body text-[14px] text-on-surface placeholder:text-outline focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>
          <p className="mt-2 font-body text-[12px] text-on-surface-variant">
            {nextCursor
              ? `Page ${currentPage} of customers`
              : `${filtered.length} customer${filtered.length === 1 ? "" : "s"}`} · tap a row to open the side preview
          </p>
        </div>

        {filtered.length === 0 && !pageLoading ? (
          <div className="rounded-xl border border-dashed border-outline-variant/60 bg-surface-container-lowest p-8 text-center sm:rounded-2xl sm:p-10">
            <span className="material-symbols-outlined text-[36px] text-outline-variant">
              group_off
            </span>
            <p className="mt-3 font-display text-[18px] font-semibold text-on-surface">
              No customers yet
            </p>
            <p className="mt-1 font-body text-body-md text-on-surface-variant">
              Add a customer with the button above, or customers appear here
              when they submit a request or you import them from Settings.
            </p>
          </div>
        ) : (
          <ul className="space-y-2">
            {shown.map((customer) => (
              <li key={customer.id}>
                <CustomerRow
                  customer={customer}
                  isPreviewOpen={selectedId === customer.id}
                  onOpen={() => {
                    setSelectedId(customer.id);
                    // Its saved record may be on a later page; load it so Edit can show.
                    if (!customer.registeredUid && nextCursor) void loadRegisteredCustomers("all");
                  }}
                  selected={customer.registeredUid ? selectedCustomerIds.has(customer.registeredUid) : false}
                  onToggleSelection={customer.registeredUid ? () => {
                    const uid = customer.registeredUid!;
                    setSelectedCustomerIds((current) => {
                      const next = new Set(current);
                      if (next.has(uid)) next.delete(uid); else next.add(uid);
                      return next;
                    });
                  } : undefined}
                />
              </li>
            ))}
          </ul>
        )}
        {pageLoading ? (
          <p role="status" className="text-center font-body text-[13px] text-on-surface-variant">Loading customers…</p>
        ) : null}
        {currentPage > 1 || hasNext ? (
          <nav aria-label="Customer pages" className="flex items-center justify-center gap-3 font-body text-[13px] text-on-surface-variant">
            <button type="button" onClick={() => goToPage(currentPage - 1)} disabled={currentPage <= 1} className={PAGE_BUTTON_CLASS}>Previous</button>
            <span>Page {currentPage}{nextCursor ? "" : ` of ${loadedPages}`}</span>
            <button type="button" onClick={() => goToPage(currentPage + 1)} disabled={!hasNext || loadingCustomers} className={PAGE_BUTTON_CLASS}>Next</button>
          </nav>
        ) : null}
      </div>

      <CustomerPreviewDrawer
        customer={selected}
        bookingById={bookingById}
        invoiceByRequestId={invoiceByRequestId}
        onClose={() => setSelectedId(null)}
        onEdit={
          selectedProfile
            ? () => {
                setSelectedId(null);
                void openEditForm(selectedProfile.uid);
              }
            : undefined
        }
      />

      <DeleteConfirmModal
        open={deleteDialogOpen}
        title={`Delete ${selectedCustomerIds.size} customer${selectedCustomerIds.size === 1 ? "" : "s"}?`}
        description="Saved contact records will be removed. Portal customers will lose account access. Requests, jobs, quotations, and invoices will keep their historical details."
        confirmLabel={`Delete ${selectedCustomerIds.size} customer${selectedCustomerIds.size === 1 ? "" : "s"}`}
        cancelLabel="Keep customers"
        isLoading={deletingCustomers}
        onCancel={() => { if (!deletingCustomers) setDeleteDialogOpen(false); }}
        onConfirm={() => void deleteSelectedCustomers()}
      />

      {activeTarget ? (
        <CustomerFormModal
          key={activeTarget.mode === "edit" ? activeTarget.customer.uid : "add"}
          customer={activeTarget.mode === "edit" ? activeTarget.customer : null}
          existing={registeredCustomers}
          onClose={closeForm}
          onSaved={() => { void loadRegisteredCustomers(); }}
        />
      ) : null}
    </>
  );
}

function CustomerRow({
  customer,
  isPreviewOpen,
  onOpen,
  selected,
  onToggleSelection,
}: {
  customer: CustomerSummary;
  isPreviewOpen: boolean;
  onOpen: () => void;
  selected: boolean;
  onToggleSelection?: () => void;
}) {
  const displayPhone = formatAuPhoneDisplay(customer.phone);
  const phoneLabel = customer.mobile
    ? `Mobile ${formatAuPhoneDisplay(customer.mobile)}`
    : customer.landline
      ? `Landline ${formatAuPhoneDisplay(customer.landline)}`
      : displayPhone
        ? `${customer.phoneType === "unverified" ? "Unverified" : customer.phoneType === "mobile" ? "Mobile" : customer.phoneType === "landline" ? "Landline" : "Phone"} ${displayPhone}`
        : "";
  const contactLine = [customer.email, phoneLabel].filter(Boolean).join(" · ") || "No contact on file";

  return (
    <div className={`group flex w-full min-w-0 items-center gap-2 rounded-lg border bg-surface-container-lowest px-2 text-left shadow-sm transition-all ${
        isPreviewOpen
          ? "border-primary/40 ring-2 ring-primary/15"
          : "border-outline-variant/60 hover:border-primary/30 hover:shadow-md"
      }`}>
      {onToggleSelection ? <input type="checkbox" aria-label={`Select ${customer.fullName}`} checked={selected} onChange={onToggleSelection} className="ml-2 h-4 w-4 shrink-0 accent-primary" /> : null}
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 px-1 py-1.5 text-left">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary-container font-body text-[13px] font-bold text-on-primary">
        {(customer.fullName[0] ?? "?").toUpperCase()}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-display text-[14px] font-semibold leading-tight text-on-surface">
          {customer.fullName}
        </span>
        <span className="flex flex-wrap items-center gap-x-2 font-body text-[12px] text-on-surface-variant">
          <span className="max-w-full truncate">{contactLine}</span>
          <span aria-hidden>·</span>
          <span className="font-semibold text-primary">
            {customer.requestCount} request
            {customer.requestCount === 1 ? "" : "s"}
          </span>
          <span aria-hidden>·</span>
          <span>Active {formatWhen(customer.lastActivity)}</span>
        </span>
      </span>
      <span
        className={`material-symbols-outlined shrink-0 text-[18px] transition-colors ${
          isPreviewOpen ? "text-primary" : "text-on-surface-variant group-hover:text-primary"
        }`}
        aria-hidden
      >
        chevron_right
      </span>
      </button>
    </div>
  );
}

function CustomerPreviewDrawer({
  customer,
  bookingById,
  invoiceByRequestId,
  onClose,
  onEdit,
}: {
  customer: CustomerSummary | null;
  bookingById: ReadonlyMap<string, BookingDetail>;
  invoiceByRequestId: ReadonlyMap<string, InvoiceDetail>;
  onClose: () => void;
  onEdit?: () => void;
}) {
  const open = customer !== null;
  useRegisterRightDrawer(open, "sm");

  return (
    <AnimatePresence>
      {open && customer ? (
        <motion.div
          key="customer-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-40 overflow-hidden bg-black/40 backdrop-blur-sm"
          onClick={onClose}
        >
          <motion.aside
            key="customer-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={`Customer preview: ${customer.fullName}`}
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "tween", duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-y-0 right-0 flex h-full w-[calc(100%-1.25rem)] max-w-full flex-col overflow-hidden rounded-l-2xl border border-y-0 border-r-0 border-l border-outline-variant bg-surface-container-lowest shadow-2xl will-change-transform sm:max-w-[520px]"
          >
            <CustomerPreviewContent
              customer={customer}
              bookingById={bookingById}
              invoiceByRequestId={invoiceByRequestId}
              onClose={onClose}
              onEdit={onEdit}
            />
          </motion.aside>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

function CustomerPreviewContent({
  customer,
  bookingById,
  invoiceByRequestId,
  onClose,
  onEdit,
}: {
  customer: CustomerSummary;
  bookingById: ReadonlyMap<string, BookingDetail>;
  invoiceByRequestId: ReadonlyMap<string, InvoiceDetail>;
  onClose: () => void;
  onEdit?: () => void;
}) {
  const profile = useBusinessProfile();
  const timeZone = profile?.timezone ?? null;
  const [expandedRequestId, setExpandedRequestId] = useState<string | null>(null);
  const sortedRequests = [...customer.requests].sort(
    (a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0),
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-outline-variant/60 px-4 py-3 sm:px-5">
        <p className="font-body text-[12px] font-bold uppercase tracking-wider text-on-surface-variant">
          Customer preview
        </p>
        {onEdit ? (
          <button
            type="button"
            onClick={onEdit}
            className="ml-auto mr-1 flex items-center gap-1.5 rounded-lg border border-outline-variant px-3 py-1.5 font-body text-[13px] font-semibold text-on-surface hover:bg-surface-container-high"
          >
            <span className="material-symbols-outlined text-[18px]">edit</span>
            Edit
          </button>
        ) : null}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close preview"
          className="flex h-9 w-9 items-center justify-center rounded-full text-on-surface-variant transition-colors hover:bg-surface-container-high hover:text-on-surface"
        >
          <span className="material-symbols-outlined text-[22px]">close</span>
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="border-b border-outline-variant/60 px-4 py-5 sm:px-5">
          <div className="flex items-start gap-4">
            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-primary-container font-display text-[22px] font-bold text-on-primary">
              {(customer.fullName[0] ?? "?").toUpperCase()}
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="font-display text-[20px] font-semibold text-on-surface">
                {customer.fullName}
              </h3>
              <p className="mt-1 font-body text-[13px] text-on-surface-variant">
                Last activity · {formatWhen(customer.lastActivity)}
              </p>
            </div>
          </div>

          <dl className="mt-5 space-y-3">
            <div className="rounded-xl border border-outline-variant/50 bg-surface-container-low px-3 py-2.5">
              <dt className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
                Email
              </dt>
              <dd className="mt-1 break-all font-body text-[14px] font-medium text-on-surface">
                {customer.email || "—"}
              </dd>
            </div>
            {customer.mobile ? <ContactPhoneCard label="Mobile" value={customer.mobile} /> : null}
            {customer.landline ? <ContactPhoneCard label="Landline" value={customer.landline} /> : null}
            {!customer.mobile && !customer.landline && customer.phone ? (
              <ContactPhoneCard label={customer.phoneType === "unverified" ? "Unverified phone" : customer.phoneType === "mobile" ? "Mobile" : customer.phoneType === "landline" ? "Landline" : "Phone"} value={customer.phone} />
            ) : null}
          </dl>
        </div>

        <div className="px-4 py-4 sm:px-5">
          <h4 className="mb-3 font-body text-[13px] font-bold uppercase tracking-wider text-on-surface-variant">
            Work history
          </h4>

          {sortedRequests.length === 0 ? (
            <div className="rounded-xl border border-dashed border-outline-variant/60 bg-surface-container-low px-4 py-6 text-center">
              <p className="font-body text-[13px] font-semibold text-on-surface">
                No work history yet
              </p>
              <p className="mt-1 font-body text-[12px] text-on-surface-variant">
                This customer was imported or registered, but has no requests yet.
              </p>
            </div>
          ) : (
          <ul className="space-y-2">
            {sortedRequests.map((request) => {
              const expanded = expandedRequestId === request.id;
              const workCtx = buildWorkContext(
                request,
                bookingById,
                invoiceByRequestId,
              );
              const journeySteps = buildJourneySteps(workCtx, timeZone);
              const detailLink = resolveDetailLink(workCtx);
              const workStatus = resolveCustomerWorkStatus(workCtx);

              return (
                <li key={request.id}>
                  <div
                    className={`overflow-hidden rounded-xl border bg-white transition-colors ${
                      expanded
                        ? "border-primary/30 ring-1 ring-primary/10"
                        : "border-outline-variant/60"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedRequestId((current) =>
                          current === request.id ? null : request.id,
                        )
                      }
                      className="block w-full p-3 text-left transition-colors hover:bg-primary/[0.02]"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex rounded-full border px-2 py-0.5 font-body text-[10px] font-bold uppercase tracking-wider ${WORK_STATUS_TONE[workStatus]}`}
                            >
                              {CUSTOMER_WORK_STATUS_LABELS[workStatus]}
                            </span>
                            <span className="font-body text-[11px] text-on-surface-variant">
                              {formatWhen(request.createdAt ?? 0)}
                            </span>
                          </div>
                          <p className="mt-2 font-body text-[14px] font-semibold text-on-surface">
                            {requestTitle(request)}
                          </p>
                          <p className="mt-0.5 line-clamp-2 font-body text-[12px] text-on-surface-variant">
                            {formatAddressForDisplay(request.address)}
                          </p>
                          <p className="mt-2">
                            <InspectionRequestCode request={request} />
                          </p>
                        </div>
                        <span
                          className={`material-symbols-outlined shrink-0 text-[22px] text-on-surface-variant transition-transform ${
                            expanded ? "rotate-90 text-primary" : ""
                          }`}
                          aria-hidden
                        >
                          chevron_right
                        </span>
                      </div>
                    </button>

                    {expanded ? (
                      <div className="border-t border-outline-variant/60 bg-surface-container-low/40 px-3 py-3">
                        <p className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
                          Full journey
                        </p>
                        <ol className="mt-3 space-y-0">
                          {journeySteps.map((step, index) => (
                            <li key={step.id} className="flex gap-3">
                              <div className="flex flex-col items-center">
                                <span
                                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border ${
                                    step.done
                                      ? "border-primary/30 bg-primary/10 text-primary"
                                      : "border-outline-variant/70 bg-surface-container-lowest text-on-surface-variant"
                                  }`}
                                >
                                  <span className="material-symbols-outlined text-[16px]">
                                    {step.icon}
                                  </span>
                                </span>
                                {index < journeySteps.length - 1 ? (
                                  <span
                                    className={`my-1 w-px flex-1 min-h-[20px] ${
                                      step.done ? "bg-primary/25" : "bg-outline-variant/50"
                                    }`}
                                    aria-hidden
                                  />
                                ) : null}
                              </div>
                              <div className="min-w-0 flex-1 pb-4">
                                <div className="flex flex-wrap items-center gap-2">
                                  <p className="font-body text-[13px] font-semibold text-on-surface">
                                    {step.title}
                                  </p>
                                  {step.badge ? (
                                    <span
                                      className={`inline-flex rounded-full border px-2 py-0.5 font-body text-[10px] font-bold uppercase tracking-wider ${
                                        step.badgeTone ?? STATUS_TONE.pending
                                      }`}
                                    >
                                      {step.badge}
                                    </span>
                                  ) : null}
                                </div>
                                {step.detail ? (
                                  <p className="mt-0.5 font-body text-[12px] text-on-surface-variant">
                                    {step.detail}
                                  </p>
                                ) : null}
                              </div>
                            </li>
                          ))}
                        </ol>

                        <Link
                          href={detailLink.href}
                          onClick={onClose}
                          className="mt-1 flex w-full items-center justify-center gap-2 rounded-xl border border-primary/25 bg-primary/5 px-4 py-2.5 font-body text-[13px] font-semibold text-primary transition-colors hover:bg-primary/10"
                        >
                          <span className="material-symbols-outlined text-[18px]">
                            {detailLink.icon}
                          </span>
                          {detailLink.label}
                        </Link>
                      </div>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function ContactPhoneCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-outline-variant/50 bg-surface-container-low px-3 py-2.5">
      <dt className="font-body text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">{label}</dt>
      <dd className="mt-1 font-body text-[14px] font-medium text-on-surface">{formatAuPhoneDisplay(value) || value || "—"}</dd>
    </div>
  );
}
