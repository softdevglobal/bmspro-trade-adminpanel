/**
 * Retired. This flow matched CarePlus and Trade by owner email and business
 * name, which R04 forbids. Linking now runs through NDIS setup: a short-lived,
 * single-use pairing code confirmed by a CarePlus administrator
 * (POST /api/ndis/careplus).
 */
export async function POST() {
  return Response.json(
    {
      ok: false,
      error: "This connection method has been retired. Open NDIS setup to connect CarePlus.",
      next: "/dashboard/ndis",
    },
    { status: 410, headers: { "Cache-Control": "no-store" } },
  );
}
