import { getNdisItemCoverage } from "@/lib/care-funding/server";
import { ndisCataloguePayload } from "@/lib/ndis/catalogue-payload";
import { isNdisSetupEnabled } from "@/lib/ndis/server";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

/**
 * Public: lets signup decide whether to show the NDIS path, and gives the
 * mobile app the same group catalogue and wording as the web picker,
 * including each group's item coverage in the published NDIS catalogue.
 */
export async function GET() {
  const enabled = isNdisSetupEnabled();
  // Item coverage per group from the published catalogue. Only read when NDIS
  // is on; a read failure gives null, never an error.
  const coverage = enabled ? await getNdisItemCoverage() : null;
  return NextResponse.json(ndisCataloguePayload(enabled, coverage), {
    headers: { "Cache-Control": "no-store" },
  });
}
