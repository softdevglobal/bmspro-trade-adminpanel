import { NextResponse } from "next/server";

import { CATALOGUE_SCHEMES, type CatalogueScheme } from "@/lib/care-funding/catalogue-versions";
import {
  CareFundingError,
  careFundingErrorResponse,
  catalogueReference,
  closeCatalogueVersion,
  discardCatalogueVersion,
  importCatalogueVersion,
  listCatalogueRows,
  listCatalogueVersions,
  priceCatalogueService,
  publishCatalogueVersion,
  resolveCatalogueServiceDate,
  retireCatalogueVersion,
  validateCatalogueVersion,
} from "@/lib/care-funding/server";
import { requireSuperAdmin } from "@/lib/onboarding/server";

export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store" };
const VERSION_ID = /^[a-z]{2,8}-[0-9a-f]{16}$/;

function respond(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}

async function admin(request: Request) {
  const auth = await requireSuperAdmin(request);
  if (!auth.ok) throw new CareFundingError(auth.status, auth.error);
  return { uid: auth.uid, email: auth.email ?? null };
}

function versionId(value: unknown): string {
  if (typeof value !== "string" || !VERSION_ID.test(value)) throw new CareFundingError(400, "Invalid catalogue version.");
  return value;
}

function textField(body: Record<string, unknown>, key: string, max = 1000): string {
  const value = body[key];
  return typeof value === "string" ? value.slice(0, max) : "";
}

/**
 * Platform super admins only. Without parameters: every catalogue version and
 * the fixed code reference. `?versionId=…` lists rows (paged, or `q` for an
 * item number prefix). `?resolve=1&scheme=&date=&code=` says which published
 * version and row apply to a service on that local date.
 */
export async function GET(request: Request) {
  try {
    await admin(request);
    const url = new URL(request.url);
    if (url.searchParams.get("resolve") === "1") {
      const scheme = url.searchParams.get("scheme") ?? "";
      if (!(CATALOGUE_SCHEMES as readonly string[]).includes(scheme)) throw new CareFundingError(400, "Choose a scheme.");
      const result = await resolveCatalogueServiceDate({
        scheme: scheme as CatalogueScheme,
        serviceDate: url.searchParams.get("date") ?? "",
        code: url.searchParams.get("code"),
      });
      return respond({ ok: true, result });
    }
    const id = url.searchParams.get("versionId");
    if (id) {
      const page = await listCatalogueRows(versionId(id), {
        cursor: url.searchParams.get("cursor"),
        limit: Number(url.searchParams.get("limit") ?? 50),
        query: url.searchParams.get("q"),
      });
      return respond({ ok: true, ...page });
    }
    return respond({ ok: true, versions: await listCatalogueVersions(), reference: catalogueReference() });
  } catch (error) {
    const { status, body } = careFundingErrorResponse(error);
    return respond(body, status);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await admin(request);
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      throw new CareFundingError(400, "Invalid request body.");
    }
    if (!body || typeof body !== "object") throw new CareFundingError(400, "Invalid request body.");
    const { action, ...rest } = body;
    switch (action) {
      case "import":
        return respond({ ok: true, version: await importCatalogueVersion(actor, rest) });
      case "validate":
        return respond({ ok: true, version: await validateCatalogueVersion(actor, versionId(body.versionId)) });
      case "publish":
        return respond({
          ok: true,
          version: await publishCatalogueVersion(actor, versionId(body.versionId), {
            digest: textField(body, "digest", 64),
            note: textField(body, "note"),
            financeReviewer: textField(body, "financeReviewer", 120),
            scheduleReviewed: body.scheduleReviewed === true,
            schemaReviewed: body.schemaReviewed === true,
          }),
        });
      case "close":
        return respond({
          ok: true,
          version: await closeCatalogueVersion(actor, versionId(body.versionId), {
            effectiveTo: textField(body, "effectiveTo", 10),
            reason: textField(body, "reason"),
          }),
        });
      case "retire":
        return respond({ ok: true, version: await retireCatalogueVersion(actor, versionId(body.versionId), textField(body, "reason")) });
      case "price":
        // Read only: runs the pricing engine on the published catalogue. Nothing is saved.
        return respond({ ok: true, result: await priceCatalogueService(rest) });
      case "discard":
        await discardCatalogueVersion(actor, versionId(body.versionId));
        return respond({ ok: true });
      default:
        throw new CareFundingError(400, "Unknown catalogue action.");
    }
  } catch (error) {
    const { status, body } = careFundingErrorResponse(error);
    return respond(body, status);
  }
}
