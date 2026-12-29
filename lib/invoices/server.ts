import { getIndexedQuery } from "@/lib/firebase/indexed-query";
import {invoiceContactBlock} from "@/lib/ai/calls/invoice-contact-guard";
import "server-only";

import { adminDb } from "@/lib/firebase/admin";
import { createHash } from "node:crypto";
import { INVOICE_CALL_ATTEMPTS_COLLECTION } from "@/lib/ai/calls/invoice-call-history";
import { getBusinessProfile } from "@/lib/onboarding/server";
import {
  completeBookingForInvoicedQuotation,
  type InvoicedBookingAudit,
} from "@/lib/bookings/server";
import { logAuditEvent } from "@/lib/audit/server";
import { actorRoleFromClaim, type AuditActor } from "@/lib/audit/types";
import { parseBookingStatus } from "@/lib/bookings/types";
import {
  getBusinessQuotationById,
  QUOTATION_COLLECTION,
  parseLineItems,
  serializeLineItemsForFirestore,
} from "@/lib/quotations/server";
import type {
  QuotationDepositRequest,
  QuotationLineItem,
} from "@/lib/quotations/types";
import { formatDepositPaymentNote } from "@/lib/quotations/document";
import {
  checkDocumentTotals,
  type StoredDocumentTotal,
} from "@/lib/quotations/document-check";
import {
  parseInvoicePaymentEntries,
} from "@/lib/payments/types";
import { resolveInvoicePayUrl } from "@/lib/payments/document-pay-link";
import { allocateInvoiceCode } from "@/lib/reference-codes.server";
import { REQUESTS_COLLECTION } from "@/lib/inspection/types";
import { resolveInvoiceCustomer } from "@/lib/invoices/customer";
import { FieldPath, FieldValue, Timestamp } from "firebase-admin/firestore";
import { resolveInvoicePaymentDue } from "@/lib/invoices/payment-due";
import type {
  CreateDirectInvoiceInput,
  CreateInvoiceInput,
  InvoiceDetail,
} from "@/lib/invoices/types";

export const INVOICE_COLLECTION = "invoices";
export const INVOICE_LIST_LIMIT = 80;

export type InvoiceAuthor = {
  uid: string;
  email?: string | null;
  role?: string | null;
};

async function resolveInvoiceAuthorActor(
  author: InvoiceAuthor,
): Promise<AuditActor> {
  const userSnap = await adminDb.collection("users").doc(author.uid).get();
  const userData = userSnap.exists ? userSnap.data() : null;
  const role = actorRoleFromClaim(author.role ?? userData?.role);
  return {
    uid: author.uid,
    role,
    name:
      userData && typeof userData.fullName === "string"
        ? userData.fullName
        : author.email ?? null,
    email: author.email ?? null,
  };
}

async function resolveInvoiceBookingAudit(
  author: InvoiceAuthor,
  invoiceCode: string | null,
  quotationCode: string | null,
): Promise<InvoicedBookingAudit> {
  return {
    actor: await resolveInvoiceAuthorActor(author),
    source: "admin_panel",
    invoiceCode,
    quotationCode,
  };
}

async function logInvoiceAuditEvent(
  businessId: string,
  author: InvoiceAuthor,
  invoice: InvoiceDetail,
  action: "invoice.created" | "invoice.sent",
): Promise<void> {
  const actor = await resolveInvoiceAuthorActor(author);
  const customerName = invoice.customer.fullName?.trim() || "a customer";
  const summary =
    action === "invoice.sent"
      ? `Invoice ${invoice.invoiceCode} sent to ${customerName}`
      : `Invoice ${invoice.invoiceCode} created for ${customerName}`;

  await logAuditEvent({
    businessId,
    category: "invoice",
    action,
    actor,
    source: "admin_panel",
    summary,
    targetId: invoice.id,
    targetLabel: invoice.invoiceCode || null,
    metadata: {
      invoiceCode: invoice.invoiceCode,
      quotationCode: invoice.quotationCode,
      quotationId: invoice.quotationId,
      finalPriceAud: invoice.finalPriceAud,
      status: invoice.status,
      bookingId: invoice.bookingId,
      bookingCode: invoice.bookingCode,
    },
  });
}

function parseDepositRequest(raw: unknown): QuotationDepositRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const mode = data.mode === "fixed" ? "fixed" : "percent";
  const amountAud =
    typeof data.amountAud === "number" && Number.isFinite(data.amountAud)
      ? data.amountAud
      : null;
  const dueDate = typeof data.dueDate === "string" ? data.dueDate.trim() : "";
  if (amountAud == null || amountAud <= 0 || !dueDate) return null;
  const percent =
    typeof data.percent === "number" && Number.isFinite(data.percent)
      ? data.percent
      : 0;
  return {
    mode,
    percent: mode === "percent" ? percent : 0,
    amountAud: Math.round(amountAud * 100) / 100,
    dueDate,
    paid: data.paid === true,
  };
}

export function mapInvoiceDoc(id: string, data: Record<string, unknown>): InvoiceDetail {
  const lineItemsRaw = Array.isArray(data.lineItems) ? data.lineItems : [];
  const lineItems = lineItemsRaw
    .map((entry) => {
      if (!entry || typeof entry !== "object") return null;
      const item = entry as Record<string, unknown>;
      const name = typeof item.name === "string" ? item.name.trim() : "";
      const priceAud =
        typeof item.priceAud === "number" && Number.isFinite(item.priceAud)
          ? item.priceAud
          : null;
      if (!name || priceAud == null || priceAud < 0) return null;
      return {
        name,
        priceAud,
        code: typeof item.code === "string" ? item.code : undefined,
        description:
          typeof item.description === "string" ? item.description : undefined,
        quantity:
          typeof item.quantity === "number" && Number.isFinite(item.quantity)
            ? item.quantity
            : undefined,
        rateAud:
          typeof item.rateAud === "number" && Number.isFinite(item.rateAud)
            ? item.rateAud
            : undefined,
        discountPercent:
          typeof item.discountPercent === "number" &&
          Number.isFinite(item.discountPercent)
            ? item.discountPercent
            : undefined,
        gstPercent:
          typeof item.gstPercent === "number" && Number.isFinite(item.gstPercent)
            ? item.gstPercent
            : undefined,
      } satisfies QuotationLineItem;
    })
    .filter((item) => item !== null) as QuotationLineItem[];

  const customerRaw = data.customer;
  const customer =
    customerRaw && typeof customerRaw === "object"
      ? {
          fullName:
            typeof (customerRaw as Record<string, unknown>).fullName === "string"
              ? ((customerRaw as Record<string, unknown>).fullName as string)
              : "",
          email:
            typeof (customerRaw as Record<string, unknown>).email === "string"
              ? ((customerRaw as Record<string, unknown>).email as string)
              : "",
          phone:
            typeof (customerRaw as Record<string, unknown>).phone === "string"
              ? ((customerRaw as Record<string, unknown>).phone as string)
              : "",
        }
      : { fullName: "", email: "", phone: "" };

  const addressRaw = data.address;
  const address =
    addressRaw && typeof addressRaw === "object"
      ? {
          street:
            typeof (addressRaw as Record<string, unknown>).street === "string"
              ? ((addressRaw as Record<string, unknown>).street as string)
              : "",
          suburb:
            typeof (addressRaw as Record<string, unknown>).suburb === "string"
              ? ((addressRaw as Record<string, unknown>).suburb as string)
              : "",
          state:
            typeof (addressRaw as Record<string, unknown>).state === "string"
              ? ((addressRaw as Record<string, unknown>).state as string)
              : "",
          postcode:
            typeof (addressRaw as Record<string, unknown>).postcode === "string"
              ? ((addressRaw as Record<string, unknown>).postcode as string)
              : "",
        }
      : { street: "", suburb: "", state: "", postcode: "" };

  const toMillis = (value: unknown): number | null => {
    if (value == null) return null;
    if (typeof value === "number") return value;
    if (value instanceof Date) return value.getTime();
    if (typeof value === "object" && value !== null && "toMillis" in value) {
      try {
        return (value as { toMillis: () => number }).toMillis();
      } catch {
        return null;
      }
    }
    return null;
  };

  return {
    id,
    invoiceCode:
      typeof data.invoiceCode === "string" ? data.invoiceCode : "",
    businessId: typeof data.businessId === "string" ? data.businessId : "",
    quotationId: typeof data.quotationId === "string" ? data.quotationId : "",
    quotationCode:
      typeof data.quotationCode === "string" ? data.quotationCode : null,
    inspectionRequestId:
      typeof data.inspectionRequestId === "string"
        ? data.inspectionRequestId
        : "",
    serviceTitle:
      typeof data.serviceTitle === "string" ? data.serviceTitle : "",
    customer,
    address,
    lineItems,
    subtotalAud:
      typeof data.subtotalAud === "number" && Number.isFinite(data.subtotalAud)
        ? data.subtotalAud
        : 0,
    discountAud:
      typeof data.discountAud === "number" && Number.isFinite(data.discountAud)
        ? data.discountAud
        : 0,
    gstAud:
      typeof data.gstAud === "number" && Number.isFinite(data.gstAud)
        ? data.gstAud
        : 0,
    gstPricing: data.gstPricing === "inclusive" ? "inclusive" : "exclusive",
    finalPriceAud:
      typeof data.finalPriceAud === "number" &&
      Number.isFinite(data.finalPriceAud)
        ? data.finalPriceAud
        : 0,
    balanceDueAud:
      typeof data.balanceDueAud === "number" &&
      Number.isFinite(data.balanceDueAud)
        ? data.balanceDueAud
        : typeof data.finalPriceAud === "number" &&
            Number.isFinite(data.finalPriceAud)
          ? data.finalPriceAud
          : 0,
    amountPaidAud:
      typeof data.amountPaidAud === "number" &&
      Number.isFinite(data.amountPaidAud)
        ? Math.max(0, data.amountPaidAud)
        : 0,
    payments: parseInvoicePaymentEntries(data.payments),
    depositRequest: parseDepositRequest(data.depositRequest),
    bookingId: typeof data.bookingId === "string" ? data.bookingId : null,
    bookingCode:
      typeof data.bookingCode === "string" ? data.bookingCode : null,
    bookingStatus: parseBookingStatus(data.bookingStatus),
    bookingStatusAt: toMillis(data.bookingStatusAt),
    notes: typeof data.notes === "string" ? data.notes : null,
    termsAndConditions:
      typeof data.termsAndConditions === "string"
        ? data.termsAndConditions
        : null,
    invoiceDate:
      typeof data.invoiceDate === "string" ? data.invoiceDate : "",
    dueDate: typeof data.dueDate === "string" ? data.dueDate : "",
    status:
      data.status === "paid"
        ? "paid"
        : data.status === "sent"
          ? "sent"
          : data.status === "cancelled"
            ? "cancelled"
            : "draft",
    pdfUrl:
      typeof data.pdfUrl === "string" && data.pdfUrl.trim()
        ? data.pdfUrl.trim()
        : null,
    cancelledAt: toMillis(data.cancelledAt),
    createdAt: toMillis(data.createdAt),
    updatedAt: toMillis(data.updatedAt),
    overdueReminderCustomerSentAt: toMillis(data.overdueReminderCustomerSentAt),
  };
}

/** Lists all invoices for a business (newest first). */
export async function listBusinessInvoices(
  businessId: string,
): Promise<InvoiceDetail[]> {
  const invoices = adminDb
    .collection(INVOICE_COLLECTION)
    .where("businessId", "==", businessId);
  // Read only the newest page. Without the index this reads every invoice, as before.
  const snapshot = await getIndexedQuery(
    "business-invoices",
    invoices.orderBy("createdAt", "desc").limit(INVOICE_LIST_LIMIT),
    invoices,
  );

  return snapshot.docs
    .map((doc) => mapInvoiceDoc(doc.id, doc.data() ?? {}))
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    .slice(0, INVOICE_LIST_LIMIT);
}

const INVOICE_PAGE_DEFAULT = 25;
const INVOICE_PAGE_MAX = 100;

/** Fetch one business-scoped invoice page; cursor is base64url JSON [createdAtMs, id]. */
export async function listBusinessInvoicePage(
  businessId: string,
  options: { cursor?: string | null; pageSize?: number } = {},
): Promise<{ invoices: InvoiceDetail[]; nextCursor: string | null }> {
  const pageSize = Math.max(1, Math.min(INVOICE_PAGE_MAX, Math.floor(options.pageSize ?? INVOICE_PAGE_DEFAULT)));
  let cursor: [number, string] | null = null;
  if (options.cursor) {
    try {
      const decoded = JSON.parse(Buffer.from(options.cursor, "base64url").toString("utf8")) as unknown;
      if (Array.isArray(decoded) && typeof decoded[0] === "number" && Number.isFinite(decoded[0]) &&
          typeof decoded[1] === "string" && decoded[1].length > 0 && decoded[1].length <= 128) {
        cursor = [decoded[0], decoded[1]];
      } else {
        throw new Error("Invalid invoice cursor");
      }
    } catch {
      throw new Error("Invalid invoice cursor");
    }
  }

  let query = adminDb.collection(INVOICE_COLLECTION)
    .where("businessId", "==", businessId)
    .orderBy("createdAt", "desc")
    .orderBy(FieldPath.documentId(), "desc");
  if (cursor) query = query.startAfter(Timestamp.fromMillis(cursor[0]), cursor[1]);
  const snapshot = await query.limit(pageSize + 1).get();
  const docs = snapshot.docs.slice(0, pageSize);
  const invoices = docs.map((doc) => mapInvoiceDoc(doc.id, doc.data() ?? {}));
  const last = docs.at(-1);
  const nextCursor = snapshot.size > pageSize && last
    ? Buffer.from(JSON.stringify([last.get("createdAt")?.toMillis?.() ?? 0, last.id])).toString("base64url")
    : null;
  return { invoices, nextCursor };
}

export async function getBusinessInvoiceByQuotationId(
  businessId: string,
  quotationId: string,
): Promise<InvoiceDetail | null> {
  const snap = await adminDb
    .collection(INVOICE_COLLECTION)
    .doc(quotationId.trim())
    .get();
  if (!snap.exists) return null;
  const data = snap.data() ?? {};
  if (data.businessId !== businessId) return null;
  return mapInvoiceDoc(snap.id, data);
}

export async function listOverdueInvoicePage(businessId: string, timeZone?: string | null, cursor?: string) {
  const pageSize = 100;
  const query = adminDb.collection(INVOICE_COLLECTION)
    .where("businessId", "==", businessId)
    .orderBy(FieldPath.documentId());
  const page = await (cursor ? query.startAfter(cursor) : query).limit(pageSize + 1).get();
  const docs = page.docs.slice(0, pageSize);
  const now = new Date();
  return {
    invoices: docs.flatMap((doc) => {
      const invoice = mapInvoiceDoc(doc.id, doc.data());
      const due = resolveInvoicePaymentDue(invoice, timeZone, now);
      return due.isOverdue ? [{
        invoiceId: invoice.id,
        invoiceCode: invoice.invoiceCode,
        dueDate: invoice.dueDate,
        outstandingAud: due.outstandingAud,
        collectionHold:doc.get("sophieCollectionHold")?.active?doc.get("sophieCollectionHold"):null,
      }] : [];
    }),
    nextCursor: page.size > pageSize ? docs.at(-1)?.id ?? null : null,
  };
}

export async function claimOverdueInvoiceReminder(input: {
  businessId: string;
  invoiceId: string;
  date: string;
  now: Date;
  timeZone?: string | null;
  ownerEmail?: string;
}) {
  const ref = adminDb.collection(INVOICE_COLLECTION).doc(input.invoiceId);
  return adminDb.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const data = snapshot.data();
    if (!data || data.businessId !== input.businessId) return null;
    const invoice = mapInvoiceDoc(snapshot.id, data);
    const due = resolveInvoicePaymentDue(invoice, input.timeZone, input.now);
    if (!due.isOverdue) return null;
    const contactBlock=await invoiceContactBlock(input.businessId,input.invoiceId,data,transaction);
    const customerEmail = invoice.customer.email?.trim();
    // Paused when the customer says they've paid or disputes it (Sophie's email action). The owner
    // still gets their own overdue notice; only the customer stops being chased.
    const paused = Boolean(data.remindersPause);
    const recipients = {
      customer: !contactBlock && customerEmail && !paused && data.overdueReminderCustomerDate !== input.date ? customerEmail : null,
      owner: input.ownerEmail && data.overdueReminderOwnerDate !== input.date ? input.ownerEmail : null,
    };
    const claims = {
      ...(recipients.customer ? { overdueReminderCustomerDate: input.date } : {}),
      ...(recipients.owner ? { overdueReminderOwnerDate: input.date } : {}),
    };
    if (Object.keys(claims).length) transaction.update(ref, claims);
    return {
      invoice,
      outstandingAud: due.outstandingAud,
      recipients,
      customerStatus: contactBlock ? "PAUSED_FOR_REVIEW" : customerEmail ? "ALREADY_ATTEMPTED_TODAY" : "NO_EMAIL",
      ownerStatus: input.ownerEmail ? "ALREADY_ATTEMPTED_TODAY" : "NO_EMAIL",
    };
  });
}

export async function recordOverdueCustomerReminderSent(businessId: string, invoiceId: string, reminderDate: string): Promise<void> {
  const ref = adminDb.collection(INVOICE_COLLECTION).doc(invoiceId);
  const id = createHash("sha256").update(JSON.stringify(["overdue-email", businessId, invoiceId, reminderDate])).digest("hex");
  const callRef = adminDb.collection(INVOICE_CALL_ATTEMPTS_COLLECTION).doc(id);
  const profile = await getBusinessProfile(businessId);
  const queueEnabled = process.env.AI_SOPHIE_INVOICE_CALLS_ENABLED === "true" && profile?.sophieInvoiceCallsEnabled === true;
  await adminDb.runTransaction(async transaction => {
    const invoice = await transaction.get(ref);
    if (invoice.get("businessId") !== businessId) return;
    const blocked=await invoiceContactBlock(businessId,invoiceId,invoice.data()!,transaction);
    const attempt = queueEnabled && !blocked ? await transaction.get(callRef) : null;
    transaction.update(ref, { overdueReminderCustomerSentAt: FieldValue.serverTimestamp(),
      ...(queueEnabled && !blocked && { overdueReminderCallId: id }) });
    if (attempt && !attempt.exists) {
      transaction.create(callRef, { businessId, invoiceId, source: "overdue_email", status: "QUEUED",
        queuedAt: Date.now(), attemptedAt: Date.now() });
    }
  });
}

async function generateInvoicePdfBytes(
  invoice: InvoiceDetail,
  businessId: string,
): Promise<Buffer | null> {
  const profile = await getBusinessProfile(businessId);
  return (await prepareInvoiceEmailDocument(invoice, profile)).pdfBytes;
}

/** Use the same payment options in the email and the attached invoice. */
export async function prepareInvoiceEmailDocument(
  invoice: InvoiceDetail,
  profile: Awaited<ReturnType<typeof getBusinessProfile>>,
) {
  const connected = Boolean(
    profile?.stripeConnectAccountId && profile?.stripeConnectOnboarded,
  );
  const payUrl = await resolveInvoicePayUrl(invoice.businessId, invoice, connected);
  const fileName = `${invoice.invoiceCode.trim() || "invoice"}.pdf`.replace(/[^a-z0-9.\-]+/gi, "-");
  try {
    const { generateInvoicePdf } = await import("@/lib/invoices/pdf");
    const pdfBytes = await generateInvoicePdf(invoice, {
      businessName: profile?.businessName ?? null,
      logoUrl: profile?.logoUrl ?? null,
      businessAddress: profile?.businessAddress ?? null,
      businessEmail: profile?.businessEmail ?? null,
      businessPhone: profile?.businessPhone ?? null,
      abn: profile?.abn ?? null,
      registeredForGst: profile?.registeredForGst ?? false,
      gstPercentage: profile?.gstPercentage ?? null,
      payUrl,
      bankTransferDetails: profile?.bankTransferDetails ?? null,
    });
    return { pdfBytes, fileName, payUrl };
  } catch (error) {
    console.error("[invoice] PDF generation failed:", error);
    return { pdfBytes: null, fileName, payUrl };
  }
}

async function mirrorInvoiceToInspectionRequest(
  invoice: InvoiceDetail,
): Promise<void> {
  try {
    await adminDb.runTransaction(async (tx) => {
      const source = await tx.get(adminDb.collection(INVOICE_COLLECTION).doc(invoice.id));
      if (!source.exists || source.data()?.businessId !== invoice.businessId) return;
      const current = mapInvoiceDoc(source.id, source.data() ?? {});
      if (!current.inspectionRequestId.trim()) return;
      const requestRef = adminDb
        .collection(REQUESTS_COLLECTION)
        .doc(current.inspectionRequestId);
      const request = await tx.get(requestRef);
      if (!request.exists || request.data()?.businessId !== current.businessId) return;
      const closesRequest = current.status === "sent" || current.status === "paid";
      const now = FieldValue.serverTimestamp();
      tx.set(requestRef, {
        invoice: {
          id: current.id,
          invoiceCode: current.invoiceCode.trim() || null,
          pdfUrl: current.pdfUrl,
          finalPriceAud: current.finalPriceAud,
          balanceDueAud: current.balanceDueAud,
          status: current.status,
          invoiceDate: current.invoiceDate,
          dueDate: current.dueDate,
        },
        ...(closesRequest ? {
          status: "completed",
          bookingStatus: "completed",
          bookingStatusAt: now,
        } : {}),
        updatedAt: now,
      }, { merge: true });
    });
  } catch (error) {
    console.error("[invoice] request mirror failed:", error);
  }
}

/** Publishes a PDF only if the invoice revision used to render it is still current. */
async function persistInvoicePdf(
  invoice: InvoiceDetail,
  businessId: string,
): Promise<{ invoice: InvoiceDetail; pdfBytes: Buffer | null }> {
  const ref = adminDb.collection(INVOICE_COLLECTION).doc(invoice.id);
  const snapshot = await ref.get();
  if (!snapshot.exists || snapshot.data()?.businessId !== businessId) {
    return { invoice, pdfBytes: null };
  }
  const current = mapInvoiceDoc(snapshot.id, snapshot.data() ?? {});
  const bytes = await generateInvoicePdfBytes(current, businessId);
  if (!bytes?.length) return { invoice: current, pdfBytes: null };

  try {
    let pdfUrl = current.pdfUrl;
    if (!pdfUrl) {
      const { uploadInvoicePdf } = await import("@/lib/onboarding/services/upload");
      const uploaded = await uploadInvoicePdf(bytes, {
        businessId,
        inspectionRequestId: current.inspectionRequestId,
        invoiceId: current.id,
      });
      if (!uploaded.ok) return { invoice: current, pdfBytes: null };
      pdfUrl = uploaded.url;
    }
    return await adminDb.runTransaction(async (tx) => {
      const latest = await tx.get(ref);
      if (!latest.exists || latest.data()?.businessId !== businessId) {
        return { invoice: current, pdfBytes: null };
      }
      const latestInvoice = mapInvoiceDoc(latest.id, latest.data() ?? {});
      if (!snapshot.updateTime!.isEqual(latest.updateTime!)) {
        return { invoice: latestInvoice, pdfBytes: null };
      }
      if (!current.pdfUrl) tx.update(ref, { pdfUrl });
      return { invoice: { ...latestInvoice, pdfUrl }, pdfBytes: bytes };
    });
  } catch (error) {
    console.error("[invoice] PDF persistence failed:", error);
    return { invoice: current, pdfBytes: null };
  }
}

/** Returns invoice PDF bytes for viewing or download. */
export async function getBusinessInvoicePdf(
  businessId: string,
  quotationId: string,
): Promise<
  | { ok: true; pdfBytes: Buffer; fileName: string }
  | { ok: false; status: number; error: string }
> {
  const invoice = await getBusinessInvoiceByQuotationId(businessId, quotationId);
  if (!invoice) {
    return { ok: false, status: 404, error: "Invoice not found." };
  }

  const { pdfBytes } = await persistInvoicePdf(invoice, businessId);
  if (!pdfBytes?.length) {
    return { ok: false, status: 500, error: "Could not generate invoice PDF." };
  }

  const invoiceCode = invoice.invoiceCode.trim() || "invoice";
  return {
    ok: true,
    pdfBytes,
    fileName: `${invoiceCode}.pdf`.replace(/[^a-z0-9.\-]+/gi, "-"),
  };
}

export async function markBusinessInvoicePaid(
  businessId: string,
  quotationId: string,
): Promise<
  | { ok: true; invoice: InvoiceDetail }
  | { ok: false; status: number; error: string }
> {
  const id = quotationId.trim();
  if (!id) {
    return { ok: false, status: 400, error: "Invoice is required." };
  }

  const docRef = adminDb.collection(INVOICE_COLLECTION).doc(id);
  const transition = await adminDb.runTransaction(async (tx) => {
    const current = await tx.get(docRef);
    if (!current.exists || current.data()?.businessId !== businessId) {
      return { ok: false as const, status: 404, error: "Invoice not found." };
    }

    const invoice = mapInvoiceDoc(current.id, current.data() ?? {});
    if (invoice.status === "draft") {
      return {
        ok: false as const,
        status: 400,
        error: "Draft invoices must be sent before they can be marked paid.",
      };
    }
    if (invoice.status === "cancelled") {
      return {
        ok: false as const,
        status: 400,
        error: "Cancelled invoices cannot be marked paid. Restore the invoice first.",
      };
    }
    if (invoice.status === "paid") return { ok: true as const, changed: false };

    tx.update(docRef, {
      status: "paid",
      balanceDueAud: 0,
      // When the money was recorded, for daily activity reports.
      markedPaidAt: FieldValue.serverTimestamp(),
      pdfUrl: null,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { ok: true as const, changed: true };
  });

  if (!transition.ok) return transition;
  if (transition.changed) await syncSettledInvoice(businessId, id);
  const latest = await docRef.get();
  return { ok: true, invoice: mapInvoiceDoc(latest.id, latest.data() ?? {}) };
}

/**
 * Sends the business Google review link to the invoice customer via email and/or SMS.
 * Only allowed for paid invoices. Best-effort delivery (email/SMS never throw).
 */
export async function sendInvoiceReviewRequest(
  businessId: string,
  invoiceId: string,
): Promise<
  | { ok: true }
  | { ok: false; status: number; error: string }
> {
  const id = invoiceId.trim();
  if (!id) {
    return { ok: false, status: 400, error: "Invoice is required." };
  }

  const docRef = adminDb.collection(INVOICE_COLLECTION).doc(id);
  const snap = await docRef.get();
  if (!snap.exists || snap.data()?.businessId !== businessId) {
    return { ok: false, status: 404, error: "Invoice not found." };
  }

  const invoice = mapInvoiceDoc(snap.id, snap.data() ?? {});
  if (invoice.status !== "paid") {
    return {
      ok: false,
      status: 400,
      error: "Review requests can only be sent for paid invoices.",
    };
  }

  const profile = await getBusinessProfile(businessId);
  const reviewUrl = profile?.googleReviewUrl?.trim() || "";
  if (!reviewUrl) {
    return {
      ok: false,
      status: 400,
      error:
        "Add your Google review link in Business settings before sending a review request.",
    };
  }

  const email = invoice.customer.email?.trim() || "";
  const phone = invoice.customer.phone?.trim() || "";
  if (!email && !phone) {
    return {
      ok: false,
      status: 400,
      error: "This customer has no email or phone number on the invoice.",
    };
  }

  const { sendReviewRequestEmail } = await import(
    "@/lib/email/templates/review-request"
  );

  await sendReviewRequestEmail({
    customerEmail: email || null,
    customerPhone: phone || null,
    customerFullName: invoice.customer.fullName,
    invoiceNo: invoice.invoiceCode,
    serviceTitle: invoice.serviceTitle,
    googleReviewUrl: reviewUrl,
    businessName: profile?.businessName ?? null,
    logoUrl: profile?.logoUrl ?? null,
    businessId,
  });

  return { ok: true };
}

/**
 * Cancels an invoice without deleting it. Draft or sent invoices can be
 * cancelled; paid invoices cannot. The record is kept for reference and the
 * cancelled status is mirrored onto the linked request.
 */
export async function cancelBusinessInvoice(
  businessId: string,
  invoiceId: string,
): Promise<
  | { ok: true; invoice: InvoiceDetail }
  | { ok: false; status: number; error: string }
> {
  const id = invoiceId.trim();
  if (!id) {
    return { ok: false, status: 400, error: "Invoice is required." };
  }

  const docRef = adminDb.collection(INVOICE_COLLECTION).doc(id);
  const transition = await adminDb.runTransaction(async (tx) => {
    const current = await tx.get(docRef);
    if (!current.exists || current.data()?.businessId !== businessId) {
      return { ok: false as const, status: 404, error: "Invoice not found." };
    }

    const invoice = mapInvoiceDoc(current.id, current.data() ?? {});
    if (invoice.status === "paid") {
      return { ok: false as const, status: 400, error: "Paid invoices cannot be cancelled." };
    }
    if (invoice.status === "cancelled") return { ok: true as const, changed: false };

    tx.update(docRef, {
      status: "cancelled",
      cancelledFromStatus: invoice.status,
      cancelledAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { ok: true as const, changed: true };
  });

  if (!transition.ok) return transition;
  const updated = await docRef.get();
  const cancelledInvoice = mapInvoiceDoc(updated.id, updated.data() ?? {});
  if (transition.changed) await mirrorInvoiceToInspectionRequest(cancelledInvoice);
  return { ok: true, invoice: cancelledInvoice };
}

/**
 * Restores a cancelled invoice to its pre-cancellation status (draft or sent)
 * and re-mirrors it onto the linked request.
 */
export async function undoCancelBusinessInvoice(
  businessId: string,
  invoiceId: string,
): Promise<
  | { ok: true; invoice: InvoiceDetail }
  | { ok: false; status: number; error: string }
> {
  const id = invoiceId.trim();
  if (!id) {
    return { ok: false, status: 400, error: "Invoice is required." };
  }

  const docRef = adminDb.collection(INVOICE_COLLECTION).doc(id);
  const transition = await adminDb.runTransaction(async (tx) => {
    const current = await tx.get(docRef);
    if (!current.exists || current.data()?.businessId !== businessId) {
      return { ok: false as const, status: 404, error: "Invoice not found." };
    }

    const data = current.data() ?? {};
    const invoice = mapInvoiceDoc(current.id, data);
    if (invoice.status !== "cancelled") {
      return {
        ok: false as const,
        status: 400,
        error: "Only cancelled invoices can be restored.",
      };
    }

    const restoredStatus = data.cancelledFromStatus === "sent" ? "sent" : "draft";
    tx.update(docRef, {
      status: restoredStatus,
      cancelledFromStatus: FieldValue.delete(),
      cancelledAt: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { ok: true as const };
  });

  if (!transition.ok) return transition;
  const updated = await docRef.get();
  const restoredInvoice = mapInvoiceDoc(updated.id, updated.data() ?? {});
  await mirrorInvoiceToInspectionRequest(restoredInvoice);
  return { ok: true, invoice: restoredInvoice };
}

function buildInvoiceValues(
  input: CreateInvoiceInput,
  stored: StoredDocumentTotal[] = [],
):
  | {
      ok: true;
      lineItems: QuotationLineItem[];
      subtotalAud: number;
      discountAud: number;
      gstAud: number;
      gstPricing: "exclusive" | "inclusive";
      finalPriceAud: number;
      balanceDueAud: number;
      depositRequest: QuotationDepositRequest | null;
      depositRequestData: Record<string, unknown> | null;
      termsAndConditions: string | null;
    }
  | { ok: false; status: number; error: string } {
  const lineItems = parseLineItems(input.lineItems);
  if (!lineItems || lineItems.length === 0) {
    return {
      ok: false,
      status: 400,
      error: "Add at least one line item.",
    };
  }

  const subtotalAud = lineItems.reduce((sum, item) => sum + item.priceAud, 0);
  const discountAud = Math.max(0, input.discountAud ?? 0);
  const gstPricing =
    input.gstPricing === "inclusive" ? "inclusive" : "exclusive";
  // The device's total and GST are a preview: the server adds up the lines
  // itself, and accepts a total already saved on the quote or invoice.
  const totalsCheck = checkDocumentTotals({
    lineItems,
    discountAud,
    gstPricing,
    totalAud: input.finalPriceAud,
    gstAud: input.gstAud,
    stored,
  });
  if (!totalsCheck.ok) return totalsCheck;
  const gstAud = totalsCheck.gstAud;
  const finalPriceAud = totalsCheck.totalAud;

  const depositRequest = parseDepositRequest(input.depositRequest);
  // Only a deposit that has actually been received reduces the balance due;
  // otherwise the invoice is issued for the full amount.
  const depositAmount =
    depositRequest?.paid === true
      ? Math.min(depositRequest.amountAud, finalPriceAud)
      : 0;
  const balanceDueAud =
    Math.round(Math.max(0, finalPriceAud - depositAmount) * 100) / 100;
  const termsAndConditions = (() => {
    const baseTerms = input.termsAndConditions?.trim() || null;
    if (!depositRequest) return baseTerms;
    const depositNote = formatDepositPaymentNote(depositRequest);
    return baseTerms ? `${baseTerms}\n\n${depositNote}` : depositNote;
  })();

  return {
    ok: true,
    lineItems,
    subtotalAud,
    discountAud,
    gstAud,
    gstPricing,
    finalPriceAud,
    balanceDueAud,
    depositRequest,
    depositRequestData: depositRequest
      ? {
          mode: depositRequest.mode,
          percent: depositRequest.percent,
          amountAud: depositRequest.amountAud,
          dueDate: depositRequest.dueDate,
          paid: depositRequest.paid === true,
        }
      : null,
    termsAndConditions,
  };
}

export async function createInvoiceFromQuotation(
  businessId: string,
  author: InvoiceAuthor,
  input: CreateInvoiceInput,
  options?: { acceptedQuotationUpdatedAt: number | null },
): Promise<
  | { ok: true; invoice: InvoiceDetail }
  | { ok: false; status: number; error: string; invoice?: InvoiceDetail }
> {
  const quotation = await getBusinessQuotationById(
    businessId,
    input.quotationId.trim(),
  );
  if (!quotation) {
    return { ok: false, status: 404, error: "Quotation not found." };
  }
  if (options && (quotation.status !== "sent" || quotation.customerDecision !== "accepted" ||
      quotation.updatedAt !== options.acceptedQuotationUpdatedAt)) {
    return { ok: false, status: 409, error: "A current, accepted quotation is required." };
  }

  const docRef = adminDb.collection(INVOICE_COLLECTION).doc(quotation.id);
  const existing = await docRef.get();
  // Totals already on file that the web keeps for older documents.
  const storedTotals: StoredDocumentTotal[] = [
    { totalAud: quotation.finalPriceAud },
    ...(existing.exists && existing.data()?.businessId === businessId
      ? [{ totalAud: existing.data()?.finalPriceAud, gstAud: existing.data()?.gstAud }]
      : []),
  ];
  const values = buildInvoiceValues(input, storedTotals);
  if (!values.ok) return values;
  const { customer, address } = resolveInvoiceCustomer(input, quotation);
  if (options && existing.exists) {
    return { ok: false, status: 409, error: "An invoice already exists. Check it in Trade before issuing or resending." };
  }
  if (existing.exists && existing.data()?.businessId !== businessId) {
    return { ok: false, status: 404, error: "Invoice not found." };
  }
  if (!existing.exists && quotation.status === "cancelled") {
    return { ok: false, status: 400, error: "Cancelled quotations cannot be invoiced." };
  }
  if (
    !existing.exists && quotation.status === "sent" &&
    quotation.customerDecision !== "accepted"
  ) {
    return {
      ok: false,
      status: 400,
      error: "Wait for the customer to accept the quotation before issuing an invoice.",
    };
  }
  const invoiceCode = existing.exists
    ? existing.data()?.invoiceCode
    : await allocateInvoiceCode(businessId);
  const result = await adminDb.runTransaction(async (tx): Promise<
    | { ok: true; created: boolean }
    | { ok: false; status: number; error: string; invoice?: InvoiceDetail }
  > => {
    const current = await tx.get(docRef);
    if (current.exists && current.data()?.businessId !== businessId) {
      return { ok: false, status: 404, error: "Invoice not found." };
    }
    if (options) {
      // A voice-prepared draft is bound to the exact accepted quotation the owner heard.
      const freshQuotation = await tx.get(adminDb.collection(QUOTATION_COLLECTION).doc(quotation.id));
      const data = freshQuotation.data();
      if (current.exists || data?.businessId !== businessId || data.status !== "sent" ||
          data.customerDecision !== "accepted" || (data.updatedAt?.toMillis() ?? null) !== quotation.updatedAt) {
        return { ok: false, status: 409, error: "The quotation changed or an invoice already exists. Check it in Trade." };
      }
    }
    const invoice = current.exists
      ? mapInvoiceDoc(current.id, current.data() ?? {})
      : null;
    // Compare with the snapshot read before any asynchronous preparation. A retry
    // must reject a concurrent payment/edit rather than replaying the stale form.
    const changed = existing.exists !== current.exists || (
      existing.exists && !existing.updateTime!.isEqual(current.updateTime!)
    );
    if (
      changed ||
      (input.createOnly === true && invoice !== null) ||
      (input.expectedUpdatedAt !== undefined && invoice?.updatedAt !== input.expectedUpdatedAt) ||
      invoice?.status === "paid" || invoice?.status === "cancelled"
    ) {
      return {
        ok: false,
        status: 409,
        error: "This invoice changed. Reload and review the current invoice before saving.",
        ...(invoice ? { invoice } : {}),
      };
    }
    // Old documents may have a ledger without the aggregate amountPaidAud.
    const paidAud = invoice ? Math.max(
      invoice.amountPaidAud,
      invoice.payments.reduce((sum, payment) => sum + payment.amountAud, 0),
    ) : 0;
    const deposit = invoice?.depositRequest?.paid
      ? invoice.depositRequest
      : values.depositRequest;
    const effectiveValues = buildInvoiceValues({ ...input, depositRequest: deposit }, storedTotals);
    if (!effectiveValues.ok) return effectiveValues;
    const depositAud = deposit?.paid ? deposit.amountAud : 0;
    const balanceCents = Math.round(values.finalPriceAud * 100)
      - Math.round(depositAud * 100) - Math.round(paidAud * 100);
    if (balanceCents < 0) {
      return {
        ok: false,
        status: 409,
        error: "The invoice total cannot be less than payments already received.",
        ...(invoice ? { invoice } : {}),
      };
    }
    const canUpdateServiceTitle = quotation.createdSource === "invoice_direct" || invoice?.status === "sent";
    const serviceTitle = canUpdateServiceTitle && input.serviceTitle?.trim()
      ? input.serviceTitle.trim()
      : quotation.serviceTitle;
    const patch = {
      serviceTitle,
      customer,
      address,
      lineItems: serializeLineItemsForFirestore(values.lineItems),
      subtotalAud: values.subtotalAud,
      discountAud: values.discountAud,
      gstAud: values.gstAud,
      gstPricing: values.gstPricing,
      finalPriceAud: values.finalPriceAud,
      balanceDueAud: balanceCents / 100,
      amountPaidAud: paidAud,
      depositRequest: deposit ? { ...deposit } : null,
      notes: input.notes?.trim() || null,
      termsAndConditions: effectiveValues.termsAndConditions,
      invoiceDate: input.invoiceDate.trim(),
      dueDate: input.dueDate.trim(),
      status: balanceCents === 0 && paidAud + depositAud > 0
        ? "paid"
        : (input.send && !options) || invoice?.status === "sent" ? "sent" : "draft",
      pdfUrl: null,
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (invoice) {
      tx.update(docRef, patch);
    } else {
      tx.create(docRef, {
        ...patch,
        invoiceCode,
        businessId,
        quotationId: quotation.id,
        quotationCode: quotation.quotationCode,
        inspectionRequestId: quotation.inspectionRequestId,
        bookingId: null,
        bookingCode: null,
        bookingStatus: null,
        bookingStatusAt: null,
        createdBy: author.uid,
        createdAt: FieldValue.serverTimestamp(),
      });
    }
    return { ok: true, created: !invoice };
  });
  if (!result.ok) return result;

  // Linked booking work and external effects happen only after the financial commit.
  const committed = await docRef.get();
  let invoice = mapInvoiceDoc(committed.id, committed.data() ?? {});
  // A voice-prepared draft never completes the job or sends anything.
  const booking = options ? null : await completeBookingForInvoicedQuotation({
    businessId,
    inspectionRequestId: invoice.inspectionRequestId,
    quotation: {
      id: quotation.id,
      quotationCode: quotation.quotationCode,
      serviceTitle: invoice.serviceTitle,
      customer: invoice.customer,
      address: invoice.address,
      finalPriceAud: invoice.finalPriceAud,
      subtotalAud: invoice.subtotalAud,
      balanceDueAud: invoice.balanceDueAud,
      status: quotation.status,
    },
    ...(result.created ? {
      audit: await resolveInvoiceBookingAudit(author, invoice.invoiceCode, quotation.quotationCode),
    } : {}),
  });
  if (booking) {
    await docRef.update({ ...booking, bookingStatusAt: FieldValue.serverTimestamp() });
  }
  const persisted = await persistInvoicePdf(invoice, businessId);
  invoice = persisted.invoice;
  if (result.created) await logInvoiceAuditEvent(businessId, author, invoice, "invoice.created");
  if (input.send && invoice.status === "sent" && persisted.pdfBytes) {
    await sendInvoiceEmailForDetail(invoice, businessId, persisted.pdfBytes);
    if (result.created) await logInvoiceAuditEvent(businessId, author, invoice, "invoice.sent");
  }
  await mirrorInvoiceToInspectionRequest(invoice);
  const latest = await docRef.get();
  return { ok: true, invoice: mapInvoiceDoc(latest.id, latest.data() ?? {}) };
}

/**
 * Creates an invoice directly (no existing quotation). The full record
 * chain is created so the work reads like any other completed job:
 * a completed request (`invoice_direct` source), an accepted quotation,
 * a completed job, and finally the invoice itself.
 */
export async function createDirectInvoice(
  businessId: string,
  uid: string,
  input: CreateDirectInvoiceInput,
): Promise<
  | { ok: true; invoice: InvoiceDetail }
  | { ok: false; status: number; error: string }
> {
  const serviceTitle = (input.serviceTitle ?? "").trim();
  const description =
    input.description?.trim() ||
    `Direct invoice for ${serviceTitle || "job"}.`;

  const { createStandaloneQuotation } = await import(
    "@/lib/quotations/server"
  );
  const created = await createStandaloneQuotation(businessId, uid, {
    customer: input.customer,
    address: {
      street: input.address.street ?? "",
      suburb: input.address.suburb ?? "",
      state: input.address.state ?? "",
      postcode: input.address.postcode ?? "",
    },
    title: serviceTitle,
    description,
    requestType: input.requestType,
    serviceId: input.serviceId,
    customRequest: input.customRequest,
    lineItems: input.lineItems,
    finalPriceAud: input.finalPriceAud,
    discountAud: input.discountAud,
    gstPricing: input.gstPricing,
    depositRequest: input.depositRequest,
    notes: input.notes,
    termsAndConditions: input.termsAndConditions,
    send: false,
    createdSource: "invoice_direct",
  });
  if (!created.ok) return created;

  const quotation = created.quotation;

  // The work is already agreed and done, so record the quotation as sent
  // and accepted — the same end state as a normal quote-to-invoice flow.
  const now = FieldValue.serverTimestamp();
  await adminDb
    .collection("quotations")
    .doc(quotation.id)
    .set(
      {
        status: "sent",
        customerDecision: "accepted",
        customerDecisionAt: now,
        updatedAt: now,
      },
      { merge: true },
    );
  await adminDb
    .collection("requests")
    .doc(quotation.inspectionRequestId)
    .set(
      {
        quotation: {
          status: "sent",
          customerDecision: "accepted",
          customerDecisionAt: now,
        },
        updatedAt: now,
      },
      { merge: true },
    );

  return createInvoiceFromQuotation(businessId, { uid }, {
    quotationId: quotation.id,
    createOnly: true,
    lineItems: input.lineItems,
    finalPriceAud: input.finalPriceAud,
    discountAud: input.discountAud,
    gstAud: input.gstAud,
    gstPricing: input.gstPricing,
    depositRequest: input.depositRequest,
    notes: input.notes,
    termsAndConditions: input.termsAndConditions,
    invoiceDate: input.invoiceDate,
    dueDate: input.dueDate,
    send: input.send,
  });
}

async function sendInvoiceEmailForDetail(
  invoice: InvoiceDetail,
  businessId: string,
  pdfBytes?: Buffer | null,
): Promise<void> {
  const email = invoice.customer.email?.trim();
  if (!email) return;

  const profile = await getBusinessProfile(businessId);
  const bytes = pdfBytes?.length
    ? pdfBytes
    : await generateInvoicePdfBytes(invoice, businessId);
  if (!bytes?.length) return;

  const { sendInvoiceSentEmail } = await import(
    "@/lib/email/templates/invoice-sent"
  );
  const invoiceCode = invoice.invoiceCode.trim() || "invoice";
  const connected = Boolean(
    profile?.stripeConnectAccountId && profile?.stripeConnectOnboarded,
  );
  const payUrl = await resolveInvoicePayUrl(businessId, invoice, connected);

  await sendInvoiceSentEmail({
    customerEmail: email,
    customerPhone: invoice.customer.phone ?? null,
    customerFullName: invoice.customer.fullName,
    invoiceNo: invoice.invoiceCode,
    serviceTitle: invoice.serviceTitle,
    dueDate: invoice.dueDate,
    totalAud: invoice.finalPriceAud,
    balanceDueAud: invoice.balanceDueAud,
    depositRequest: invoice.depositRequest,
    businessName: profile?.businessName ?? null,
    bookingSlug: profile?.bookingSlug ?? null,
    logoUrl: profile?.logoUrl ?? null,
    businessId,
    payUrl,
    pdfBytes: bytes,
    pdfFileName: `${invoiceCode}.pdf`.replace(/[^a-z0-9.\-]+/gi, "-"),
  });

  const { notifyCustomerOfInvoiceSent } = await import(
    "@/lib/notifications/server"
  );
  await notifyCustomerOfInvoiceSent(businessId, {
    id: invoice.id,
    invoiceCode: invoice.invoiceCode,
    inspectionRequestId: invoice.inspectionRequestId,
    serviceTitle: invoice.serviceTitle,
    customer: invoice.customer,
    finalPriceAud: invoice.finalPriceAud,
    balanceDueAud: invoice.balanceDueAud,
    dueDate: invoice.dueDate,
  }, {
    businessName: profile?.businessName ?? null,
    bookingSlug: profile?.bookingSlug ?? null,
    logoUrl: profile?.logoUrl ?? null,
    timezone: profile?.timezone ?? null,
  });
}

/** Permanently removes an invoice and clears its mirror on the linked request. */
export async function deleteBusinessInvoice(
  businessId: string,
  invoiceId: string,
): Promise<
  | { ok: true; invoice: InvoiceDetail }
  | { ok: false; status: number; error: string }
> {
  const id = invoiceId.trim();
  if (!id) {
    return { ok: false, status: 400, error: "Invoice is required." };
  }

  const docRef = adminDb.collection(INVOICE_COLLECTION).doc(id);
  const snap = await docRef.get();
  if (!snap.exists || snap.data()?.businessId !== businessId) {
    return { ok: false, status: 404, error: "Invoice not found." };
  }

  const invoice = mapInvoiceDoc(snap.id, snap.data() ?? {});
  const requestId = invoice.inspectionRequestId?.trim();

  await docRef.delete();

  if (requestId) {
    try {
      const requestRef = adminDb.collection(REQUESTS_COLLECTION).doc(requestId);
      const requestSnap = await requestRef.get();
      if (requestSnap.exists) {
        const requestData = requestSnap.data() ?? {};
        const summary = requestData.invoice as { id?: string } | null | undefined;
        if (requestData.businessId === businessId && summary?.id === id) {
          await requestRef.update({
            invoice: FieldValue.delete(),
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
      }
    } catch (error) {
      console.error("[invoice] request cleanup failed:", error);
    }
  }

  return { ok: true, invoice };
}

/** Retryable projection after the payment transaction has committed. */
export async function syncSettledInvoice(businessId: string, invoiceId: string) {
  const snap = await adminDb.collection(INVOICE_COLLECTION).doc(invoiceId).get();
  if (snap.exists && snap.data()?.businessId === businessId) {
    const persisted = await persistInvoicePdf(mapInvoiceDoc(snap.id, snap.data() ?? {}), businessId);
    await mirrorInvoiceToInspectionRequest(persisted.invoice);
  }
}
