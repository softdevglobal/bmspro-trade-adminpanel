import { requireBusinessOwner } from "@/lib/onboarding/services/server";
import type { ExportDatasetKey } from "@/lib/export/business-data";
import { detectDatasetFromHeaders, IMPORT_MAX_ROWS } from "@/lib/export/import-shared";
import { importBusinessDataset } from "@/lib/export/import-server";
import { processContactImportChunk, readContactImportJob, startContactImportJob } from "@/lib/customer/contact-import";
import type { ExportRow } from "@/lib/export/tabular";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const DATASETS = new Set<ExportDatasetKey>([
  "customers",
  "requests",
  "quotations",
  "jobs",
  "invoices",
]);

function isExportRow(value: unknown): value is ExportRow {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export async function GET(request: Request) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const jobId = new URL(request.url).searchParams.get("jobId") ?? "";
  try {
    return NextResponse.json({ ok: true, ...(await readContactImportJob(auth.businessId, jobId)) });
  } catch {
    return NextResponse.json({ ok: false, error: "Import job not found." }, { status: 404 });
  }
}

export async function POST(request: Request) {
  const auth = await requireBusinessOwner(request);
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
  let dataset =
    typeof payload.dataset === "string" ? payload.dataset.trim() : "";
  if (!DATASETS.has(dataset as ExportDatasetKey)) {
    return NextResponse.json(
      { ok: false, error: "Choose a valid dataset to import." },
      { status: 400 },
    );
  }

  const rowsRaw = Array.isArray(payload.rows) ? payload.rows : [];
  const rows = rowsRaw.filter(isExportRow);
  if (dataset === "customers" && payload.action === "import-chunk") {
    const jobId = typeof payload.jobId === "string" ? payload.jobId : "";
    const offset = payload.offset;
    if (!Number.isSafeInteger(offset) || typeof offset !== "number" || offset < 0 || offset % 100 !== 0) {
      return NextResponse.json({ ok: false, error: "Invalid import chunk." }, { status: 400 });
    }
    try {
      return NextResponse.json({ ok: true, results: await processContactImportChunk(auth.businessId, jobId, offset, auth.uid) });
    } catch (error) {
      console.error("[customer import] chunk failed:", error);
      return NextResponse.json({ ok: false, error: "Could not process customer chunk. You can retry it safely." }, { status: 500 });
    }
  }
  if (rows.length === 0) {
    return NextResponse.json(
      { ok: false, error: "No data rows found in the CSV." },
      { status: 400 },
    );
  }
  if (payload.action !== "import-chunk" && dataset !== "customers" && detectDatasetFromHeaders(rows) === "customers") {
    dataset = "customers";
  }
  // Older clients post the customer file without an action field. Treat that
  // request as a preview so customer imports never fall through to the legacy
  // 100-row import path.
  if (dataset === "customers" && (payload.action === "preview" || payload.action == null)) {
    if (rows.length > 5000 || rows.length !== rowsRaw.length || rows.some((row) => JSON.stringify(row).length > 2000)) {
      return NextResponse.json({ ok: false, error: "Customer preview accepts at most 5,000 valid rows with 2,000 characters per row." }, { status: 400 });
    }
    try {
      return NextResponse.json({ ok: true, ...(await startContactImportJob(auth.businessId, rows)) });
    } catch (error) {
      console.error("[customer import] failed:", error);
      return NextResponse.json({ ok: false, error: "Could not process customer contacts. Retry this file; source IDs prevent duplicates." }, { status: 500 });
    }
  }
  if (dataset === "customers") {
    return NextResponse.json({ ok: false, error: "Preview customer contacts before importing." }, { status: 400 });
  }
  if (rows.length > IMPORT_MAX_ROWS) {
    return NextResponse.json(
      {
        ok: false,
        error: `Import is limited to ${IMPORT_MAX_ROWS} rows at a time.`,
      },
      { status: 400 },
    );
  }

  const result = await importBusinessDataset({
    auth: {
      uid: auth.uid,
      email: auth.email ?? null,
      name: null,
      role: "owner",
      businessId: auth.businessId,
    },
    dataset: dataset as ExportDatasetKey,
    rows,
  });

  return NextResponse.json({ ok: true, ...result });
}
