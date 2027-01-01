import {
  listDirectoryCustomers,
  listDirectorySahServiceCatalogue,
  listDirectoryStaff,
  listDirectoryTenants,
  linkDirectoryProvider,
} from "@/lib/integrations/careplus/directory";
import {
  disconnectCareplusFromDirectory,
  syncCareplusDirectoryLink,
} from "@/lib/ndis/server";
import { isCatalogueDate } from "@/lib/care-funding/catalogue-versions";
import {
  DirectoryAuthError,
  verifyCareplusDirectoryRequest,
} from "@/lib/integrations/careplus/directory-auth";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const BUSINESS_ID = /^[a-zA-Z0-9._:-]{1,128}$/;
const PROVIDER_ID = /^[a-zA-Z0-9_-]{1,128}$/;

function fail(error: unknown) {
  if (error instanceof DirectoryAuthError) {
    return NextResponse.json(
      { ok: false, error: error.message },
      { status: error.status, headers: { "Cache-Control": "no-store" } },
    );
  }
  const message = error instanceof Error ? error.message : "Directory request failed.";
  const status =
    message.includes("required") ||
    message.includes("not found") ||
    message.includes("already mapped")
      ? 400
      : 500;
  return NextResponse.json(
    { ok: false, error: message },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(request: Request) {
  try {
    await verifyCareplusDirectoryRequest(request);
    const url = new URL(request.url);
    const view = url.searchParams.get("view") || "";
    const businessId = url.searchParams.get("businessId") || "";
    const serviceDate = url.searchParams.get("serviceDate") || "";
    const allowed = new Set(["view", "businessId", "serviceDate"]);
    for (const key of url.searchParams.keys()) {
      if (!allowed.has(key)) {
        return NextResponse.json(
          { ok: false, error: "Unknown directory query parameter." },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }
    }
    if (view === "tenants") {
      if (businessId || serviceDate) {
        return NextResponse.json(
          { ok: false, error: "Tenant list does not accept a businessId or serviceDate." },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }
      return NextResponse.json(
        { ok: true, view, tenants: await listDirectoryTenants() },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (view === "sah-services") {
      if (!BUSINESS_ID.test(businessId)) {
        return NextResponse.json(
          { ok: false, error: "A valid businessId is required." },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }
      if (!isCatalogueDate(serviceDate)) {
        return NextResponse.json(
          { ok: false, error: "serviceDate must be a real YYYY-MM-DD date." },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }
      return NextResponse.json(
        { ok: true, view, businessId, ...(await listDirectorySahServiceCatalogue(serviceDate)) },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (view !== "customers" && view !== "staff") {
      return NextResponse.json(
        { ok: false, error: "view must be tenants, customers or staff." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (!BUSINESS_ID.test(businessId)) {
      return NextResponse.json(
        { ok: false, error: "A valid businessId is required." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (serviceDate) {
      return NextResponse.json(
        { ok: false, error: "serviceDate is only accepted for the Support at Home service catalogue." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    const records =
      view === "customers"
        ? await listDirectoryCustomers(businessId)
        : await listDirectoryStaff(businessId);
    return NextResponse.json(
      { ok: true, view, businessId, records },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request) {
  try {
    const raw = await request.text();
    if (raw.length > 4096) {
      return NextResponse.json(
        { ok: false, error: "Request too large." },
        { status: 413, headers: { "Cache-Control": "no-store" } },
      );
    }
    await verifyCareplusDirectoryRequest(request, raw);
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return NextResponse.json(
        { ok: false, error: "Invalid JSON." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    const body = json && typeof json === "object" ? (json as Record<string, unknown>) : {};
    const action = body.action;
    const businessId =
      typeof body.businessId === "string" ? body.businessId.trim() : "";
    const careplusProviderId =
      typeof body.careplusProviderId === "string"
        ? body.careplusProviderId.trim()
        : "";
    if (!BUSINESS_ID.test(businessId) || !PROVIDER_ID.test(careplusProviderId)) {
      return NextResponse.json(
        { ok: false, error: "businessId and careplusProviderId are required." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (action !== undefined && action !== "disconnect") {
      return NextResponse.json(
        { ok: false, error: "Unsupported CarePlus directory action." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (action === "disconnect") {
      const result = await disconnectCareplusFromDirectory(
        businessId,
        careplusProviderId,
      );
      return NextResponse.json(
        { ok: true, ...result },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    const providerName =
      typeof body.providerName === "string" ? body.providerName.trim().slice(0, 160) : "";
    const registrationGroups = Array.isArray(body.registrationGroups)
      ? body.registrationGroups
          .filter((code): code is string => typeof code === "string")
          .slice(0, 38)
      : undefined;
    const integration = await linkDirectoryProvider({
      businessId,
      careplusProviderId,
      ...(providerName ? { careplusProviderName: providerName } : {}),
    });
    await syncCareplusDirectoryLink({
      businessId,
      careplusProviderId,
      ...(providerName ? { providerName } : {}),
      ...(registrationGroups ? { registrationGroups } : {}),
    });
    return NextResponse.json(
      { ok: true, integration },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return fail(error);
  }
}
