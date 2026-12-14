import {
  NDIS_CATALOGUE_REVIEW_DATE,
  NDIS_CATALOGUE_VERSION,
  NDIS_GROUPS,
  NDIS_REGISTRATION_GROUPS_SOURCE_URL,
} from "@/lib/ndis/catalogue";
import { isNdisSetupEnabled } from "@/lib/ndis/server";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

/** Public: lets signup decide whether to show the NDIS path, and lists all groups. */
export async function GET() {
  const enabled = isNdisSetupEnabled();
  return NextResponse.json(
    {
      ok: true,
      enabled,
      catalogueVersion: NDIS_CATALOGUE_VERSION,
      reviewDate: NDIS_CATALOGUE_REVIEW_DATE,
      sourceUrl: NDIS_REGISTRATION_GROUPS_SOURCE_URL,
      groupCount: NDIS_GROUPS.length,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
