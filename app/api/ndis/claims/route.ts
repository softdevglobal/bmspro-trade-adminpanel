import { NextResponse } from "next/server";

import {
  approveClaimDraft,
  downloadPreparedNdisBulkExport,
  getPreparedNdisExport,
  getNdisClaimSettings,
  importNdisPaymentSummary,
  importNdisPortalResults,
  downloadNdisPayerInvoice,
  issueNdisPayerInvoice,
  listClaimDrafts,
  markNdisSubmissionConfirmed,
  markNdisSubmissionUnknown,
  prepareNdisBulkExport,
  resolveClaimActor,
  saveClaimDraft,
  saveNdisClaimSettings,
  recordNdisPayerReceipt,
  validateClaimDraft,
} from "@/lib/ndis/claims-server";
import { ndisClaimsPiiKeyReady } from "@/lib/ndis/claims-pii";
import { ndisErrorResponse, NdisError } from "@/lib/ndis/server";

export const runtime = "nodejs";
const headers = { "Cache-Control": "no-store" };

function fail(error: unknown) {
  const result = ndisErrorResponse(error);
  return NextResponse.json(result.body, { status: result.status, headers });
}

export async function GET(request: Request) {
  try {
    const actor = await resolveClaimActor(request);
    const cursor = new URL(request.url).searchParams.get("cursor") ?? undefined;
    return NextResponse.json({ ok: true, ...(await listClaimDrafts(actor, cursor)), settings: await getNdisClaimSettings(actor),
      preparedExport: await getPreparedNdisExport(actor), piiKeyReady: ndisClaimsPiiKeyReady() }, { headers });
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await resolveClaimActor(request);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new NdisError(400, "Invalid claim request.");
    const data = body as Record<string, unknown>;
    if (data.action === "settings") return NextResponse.json({ ok: true, settings: await saveNdisClaimSettings(actor, data.settings) }, { headers });
    if (data.action === "export") {
      const { batch, csv } = await prepareNdisBulkExport(actor, data.ids);
      return new NextResponse(csv, { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${batch.fileName}"`, "X-NDIS-Export-Batch": batch.id, "X-NDIS-Export-Reference": batch.fileReference } });
    }
    if (data.action === "download-export") {
      const batchId = typeof data.batchId === "string" ? data.batchId : "";
      const { batch, csv } = await downloadPreparedNdisBulkExport(actor, batchId);
      return new NextResponse(csv, { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${batch.fileName}"`, "X-NDIS-Export-Batch": batch.id, "X-NDIS-Export-Reference": batch.fileReference } });
    }
    if (data.action === "submission-unknown") {
      return NextResponse.json(await markNdisSubmissionUnknown(actor, typeof data.batchId === "string" ? data.batchId : ""), { headers });
    }
    if (data.action === "submission-confirmed") {
      return NextResponse.json(await markNdisSubmissionConfirmed(actor, typeof data.batchId === "string" ? data.batchId : ""), { headers });
    }
    if (data.action === "import-portal-results" || data.action === "import-payment-summary") {
      if (typeof data.csv !== "string") throw new NdisError(400, "Choose a CSV file to import.");
      const result = data.action === "import-portal-results"
        ? await importNdisPortalResults(actor, data.csv)
        : await importNdisPaymentSummary(actor, data.csv);
      return NextResponse.json({ ok: true, ...result }, { headers });
    }
    if (data.action === "issue-invoice") {
      if (typeof data.id !== "string" || !/^[a-f0-9]{64}$/.test(data.id)) throw new NdisError(400, "Select a claim.");
      return NextResponse.json({ ok: true, ...(await issueNdisPayerInvoice(actor, data.id)) }, { headers });
    }
    if (data.action === "download-invoice") {
      if (typeof data.id !== "string" || !/^[a-f0-9]{64}$/.test(data.id)) throw new NdisError(400, "Select a claim.");
      const invoice = await downloadNdisPayerInvoice(actor, data.id);
      const pdf = new Uint8Array(invoice.pdfBytes.byteLength);
      pdf.set(invoice.pdfBytes);
      return new NextResponse(pdf, { headers: { ...headers, "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${invoice.invoiceNo}.pdf"` } });
    }
    if (data.action === "record-receipt") {
      if (typeof data.id !== "string" || !/^[a-f0-9]{64}$/.test(data.id)) throw new NdisError(400, "Select a claim.");
      return NextResponse.json(await recordNdisPayerReceipt(actor, data.id, data.receipt), { headers });
    }
    if (data.action === "save") {
      return NextResponse.json({ ok: true, claim: await saveClaimDraft(actor, data.claim) }, { headers });
    }
    const id = typeof data.id === "string" && /^[a-f0-9]{64}$/.test(data.id) ? data.id : null;
    if (!id) throw new NdisError(400, "Select a claim.");
    if (data.action === "validate") {
      return NextResponse.json({ ok: true, claim: await validateClaimDraft(actor, id) }, { headers });
    }
    if (data.action === "approve") {
      if (typeof data.revision !== "number" || !Number.isSafeInteger(data.revision)) throw new NdisError(400, "Reload the claim before approval.");
      return NextResponse.json({ ok: true, claim: await approveClaimDraft(actor, id, data.revision) }, { headers });
    }
    throw new NdisError(400, "Unknown claim action.");
  } catch (error) {
    return fail(error);
  }
}
