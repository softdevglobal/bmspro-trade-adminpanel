import { serverTimer } from "@/lib/server-timing";
import { privateJson } from "@/lib/http/etag";
import { verifyAccountIdToken } from "@/lib/auth/account-access";
import { logAuditEvent } from "@/lib/audit/server";
import { actorRoleFromClaim } from "@/lib/audit/types";
import { adminDb } from "@/lib/firebase/admin";
import {
  cancelBusinessInvoice,
  createDirectInvoice,
  createInvoiceFromQuotation,
  getBusinessInvoiceByQuotationId,
  INVOICE_LIST_LIMIT,
  listBusinessInvoicePage,
  markBusinessInvoicePaid,
  sendInvoiceReviewRequest,
  undoCancelBusinessInvoice,
} from "@/lib/invoices/server";
import { after, NextResponse } from "next/server";
import { resolveInvoicePaymentDue } from "@/lib/invoices/payment-due";
import { getBusinessProfile } from "@/lib/onboarding/server";

export const runtime = "nodejs";

async function requireInvoiceAuthor(request: Request) {
  const authHeader = request.headers.get("authorization") ?? "";
  const match = authHeader.match(/^Bearer (.+)$/);
  if (!match) {
    return {
      ok: false as const,
      status: 401,
      error: "Missing authorization header.",
    };
  }

  try {
    const decoded = await verifyAccountIdToken(match[1]);
    let businessId =
      typeof decoded.businessId === "string" ? decoded.businessId : null;
    let role = typeof decoded.role === "string" ? decoded.role : null;
    let name = typeof decoded.name === "string" ? decoded.name : null;

    if (!businessId || !role) {
      const userSnap = await adminDb.collection("users").doc(decoded.uid).get();
      if (userSnap.exists) {
        const data = userSnap.data() ?? {};
        if (!businessId && typeof data.businessId === "string") {
          businessId = data.businessId;
        }
        if (!role && typeof data.role === "string") {
          role = data.role;
        }
        if (!name && typeof data.fullName === "string") {
          name = data.fullName;
        }
      }
    }

    if (role === "business_owner") role = "owner";

    if (
      !businessId ||
      (role !== "staff" && role !== "owner" && role !== "admin")
    ) {
      return {
        ok: false as const,
        status: 403,
        error: "You do not have permission to create invoices.",
      };
    }

    return {
      ok: true as const,
      uid: decoded.uid,
      email: decoded.email ?? null,
      name,
      role,
      businessId,
    };
  } catch {
    return {
      ok: false as const,
      status: 401,
      error: "Invalid or expired session.",
    };
  }
}

export async function GET(request: Request) {
  const timer = serverTimer();
  const auth = await timer.time("auth", () => requireInvoiceAuthor(request));
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error },
      { status: auth.status },
    );
  }

  try {
    const url = new URL(request.url);
    const invoiceId =
      url.searchParams.get("invoiceId")?.trim() ||
      url.searchParams.get("quotationId")?.trim() ||
      "";
    if (invoiceId) {
      const invoice = await getBusinessInvoiceByQuotationId(
        auth.businessId,
        invoiceId,
      );
      if (!invoice) {
        return NextResponse.json(
          { ok: false, error: "Invoice not found." },
          { status: 404 },
        );
      }
      return NextResponse.json({ ok: true, invoice });
    }

    const rawPageSize = url.searchParams.get("limit");
    const cursor = url.searchParams.get("cursor");
    // The web screens load the list without a limit and do not page, so they keep the newest 80.
    const pageSize = rawPageSize === null ? INVOICE_LIST_LIMIT : Number(rawPageSize);
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
      return NextResponse.json({ ok: false, error: "limit must be an integer from 1 to 100." }, { status: 400 });
    }
    const page = await timer.time("data", () => listBusinessInvoicePage(auth.businessId, { cursor, pageSize }));
    return privateJson(request, { ok: true, ...page }, timer.headers());
  } catch (error) {
    console.error("[invoices] list failed:", error);
    return NextResponse.json(
      { ok: false, error: "Could not load invoices." },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const auth = await requireInvoiceAuthor(request);
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error },
      { status: auth.status },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid request body." },
      { status: 400 },
    );
  }

  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { ok: false, error: "Invalid request body." },
      { status: 400 },
    );
  }

  const payload = body as Record<string, unknown>;
  const quotationId =
    typeof payload.quotationId === "string" ? payload.quotationId.trim() : "";
  const direct = payload.direct === true;
  const invoiceDate =
    typeof payload.invoiceDate === "string" ? payload.invoiceDate.trim() : "";
  const dueDate =
    typeof payload.dueDate === "string" ? payload.dueDate.trim() : "";
  const customerPayload =
    payload.customer && typeof payload.customer === "object"
      ? (payload.customer as Record<string, unknown>)
      : null;
  const addressPayload =
    payload.address && typeof payload.address === "object"
      ? (payload.address as Record<string, unknown>)
      : null;

  if (!quotationId && !direct) {
    return NextResponse.json(
      { ok: false, error: "Quotation is required." },
      { status: 400 },
    );
  }
  if (!invoiceDate || !dueDate) {
    return NextResponse.json(
      { ok: false, error: "Invoice date and due date are required." },
      { status: 400 },
    );
  }

  const gstPricing =
    payload.gstPricing === "inclusive"
      ? ("inclusive" as const)
      : ("exclusive" as const);

  const sharedInput = {
    createOnly: payload.createOnly === true,
    expectedUpdatedAt: payload.expectedUpdatedAt === null ? null
      : typeof payload.expectedUpdatedAt === "number" && Number.isFinite(payload.expectedUpdatedAt)
        ? payload.expectedUpdatedAt : undefined,
    lineItems: Array.isArray(payload.lineItems) ? payload.lineItems : [],
    finalPriceAud:
      typeof payload.finalPriceAud === "number" &&
      Number.isFinite(payload.finalPriceAud)
        ? payload.finalPriceAud
        : 0,
    discountAud:
      typeof payload.discountAud === "number" &&
      Number.isFinite(payload.discountAud)
        ? payload.discountAud
        : null,
    gstAud:
      typeof payload.gstAud === "number" && Number.isFinite(payload.gstAud)
        ? payload.gstAud
        : null,
    gstPricing,
    customer: customerPayload
      ? {
          fullName:
            typeof customerPayload.fullName === "string"
              ? customerPayload.fullName
              : "",
          email:
            typeof customerPayload.email === "string" ? customerPayload.email : "",
          phone:
            typeof customerPayload.phone === "string" ? customerPayload.phone : "",
        }
      : undefined,
    address: addressPayload
      ? {
          street:
            typeof addressPayload.street === "string" ? addressPayload.street : "",
          suburb:
            typeof addressPayload.suburb === "string" ? addressPayload.suburb : "",
          state:
            typeof addressPayload.state === "string" ? addressPayload.state : "",
          postcode:
            typeof addressPayload.postcode === "string"
              ? addressPayload.postcode
              : "",
        }
      : undefined,
    serviceTitle:
      typeof payload.serviceTitle === "string" ? payload.serviceTitle : undefined,
    depositRequest: payload.depositRequest ?? null,
    notes: typeof payload.notes === "string" ? payload.notes : null,
    termsAndConditions:
      typeof payload.termsAndConditions === "string"
        ? payload.termsAndConditions
        : null,
    invoiceDate,
    dueDate,
    send: payload.send === true,
  };

  const result = direct
    ? await (async () => {
        const customer = (payload.customer ?? {}) as Record<string, unknown>;
        const address = (payload.address ?? {}) as Record<string, unknown>;
        return createDirectInvoice(auth.businessId, auth.uid, {
          ...sharedInput,
          customer: {
            fullName:
              typeof customer.fullName === "string" ? customer.fullName : "",
            email: typeof customer.email === "string" ? customer.email : "",
            phone: typeof customer.phone === "string" ? customer.phone : "",
          },
          address: {
            street: typeof address.street === "string" ? address.street : "",
            suburb: typeof address.suburb === "string" ? address.suburb : "",
            state: typeof address.state === "string" ? address.state : "",
            postcode:
              typeof address.postcode === "string" ? address.postcode : "",
          },
          serviceTitle:
            typeof payload.serviceTitle === "string"
              ? payload.serviceTitle
              : "",
          description:
            typeof payload.description === "string"
              ? payload.description
              : null,
          requestType:
            payload.requestType === "existing_service"
              ? "existing_service"
              : payload.requestType === "custom_quote"
                ? "custom_quote"
                : undefined,
          serviceId:
            typeof payload.serviceId === "string" ? payload.serviceId : null,
          customRequest: (() => {
            const raw = payload.customRequest;
            if (!raw || typeof raw !== "object") return null;
            const cr = raw as Record<string, unknown>;
            const title =
              typeof cr.title === "string" ? cr.title.trim() : "";
            const desc =
              typeof cr.description === "string" ? cr.description.trim() : "";
            if (!title) return null;
            return { title, description: desc };
          })(),
        });
      })()
    : await createInvoiceFromQuotation(
        auth.businessId,
        {
          uid: auth.uid,
          email: auth.email,
          role: auth.role,
        },
        {
          quotationId,
          ...sharedInput,
        },
      );

  if (!result.ok) {
    return NextResponse.json(
      { ok: false, error: result.error, ...("invoice" in result ? { invoice: result.invoice } : {}) },
      { status: result.status },
    );
  }

  if (sharedInput.send && result.invoice.status === "sent") {
    after(async () => {
      try {
        const profile = await getBusinessProfile(auth.businessId);
        if (!resolveInvoicePaymentDue(result.invoice, profile?.timezone).isOverdue) return;
        const { notifyOverdueInvoice } = await import("@/lib/ai/mcp/tools/overdue-invoice.tools");
        await notifyOverdueInvoice(auth, result.invoice.id);
      } catch {
        console.error("[invoices] Automatic overdue reminder failed", { invoiceId: result.invoice.id });
      }
    });
  }
  return NextResponse.json({ ok: true, invoice: result.invoice }, { status: 201 });
}

export async function PATCH(request: Request) {
  const auth = await requireInvoiceAuthor(request);
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error },
      { status: auth.status },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid request body." },
      { status: 400 },
    );
  }

  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { ok: false, error: "Invalid request body." },
      { status: 400 },
    );
  }

  const payload = body as Record<string, unknown>;
  const action = typeof payload.action === "string" ? payload.action : "";
  const invoiceId =
    typeof payload.invoiceId === "string"
      ? payload.invoiceId.trim()
      : typeof payload.quotationId === "string"
        ? payload.quotationId.trim()
        : "";

  if (action === "mark_paid") {
    const result = await markBusinessInvoicePaid(auth.businessId, invoiceId);
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: result.status },
      );
    }

    return NextResponse.json({ ok: true, invoice: result.invoice });
  }

  if (action === "send_review_request") {
    const result = await sendInvoiceReviewRequest(auth.businessId, invoiceId);
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: result.status },
      );
    }

    return NextResponse.json({ ok: true });
  }

  if (action === "cancel") {
    const result = await cancelBusinessInvoice(auth.businessId, invoiceId);
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: result.status },
      );
    }

    await logAuditEvent({
      businessId: auth.businessId,
      category: "invoice",
      action: "invoice.cancelled",
      actor: {
        uid: auth.uid,
        role: actorRoleFromClaim(auth.role),
        name: auth.name ?? auth.email ?? null,
        email: auth.email ?? null,
      },
      source: "admin_panel",
      summary: `Invoice ${result.invoice.invoiceCode} cancelled`,
      targetId: result.invoice.id,
      targetLabel: result.invoice.invoiceCode || null,
      metadata: {
        invoiceCode: result.invoice.invoiceCode,
        quotationCode: result.invoice.quotationCode,
        status: result.invoice.status,
      },
    });

    return NextResponse.json({ ok: true, invoice: result.invoice });
  }

  if (action === "undo_cancel") {
    const result = await undoCancelBusinessInvoice(auth.businessId, invoiceId);
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: result.status },
      );
    }

    await logAuditEvent({
      businessId: auth.businessId,
      category: "invoice",
      action: "invoice.cancel_undone",
      actor: {
        uid: auth.uid,
        role: actorRoleFromClaim(auth.role),
        name: auth.name ?? auth.email ?? null,
        email: auth.email ?? null,
      },
      source: "admin_panel",
      summary: `Invoice ${result.invoice.invoiceCode} cancellation undone`,
      targetId: result.invoice.id,
      targetLabel: result.invoice.invoiceCode || null,
      metadata: {
        invoiceCode: result.invoice.invoiceCode,
        quotationCode: result.invoice.quotationCode,
        status: result.invoice.status,
      },
    });

    return NextResponse.json({ ok: true, invoice: result.invoice });
  }

  return NextResponse.json(
    { ok: false, error: "Unsupported invoice action." },
    { status: 400 },
  );
}
