import { ndisCataloguePayload } from "@/lib/ndis/catalogue-payload";
import { isNdisSetupEnabled } from "@/lib/ndis/server";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

/**
 * Public: lets signup decide whether to show the NDIS path, and gives the
 * mobile app the same group catalogue and wording as the web picker.
 */
export async function GET() {
  return NextResponse.json(ndisCataloguePayload(isNdisSetupEnabled()), {
    headers: { "Cache-Control": "no-store" },
  });
}
