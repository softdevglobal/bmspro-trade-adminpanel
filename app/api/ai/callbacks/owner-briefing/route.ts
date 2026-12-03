/** Phone routing metadata is not authenticated owner identity. */
export const runtime = "nodejs";
export function POST() {
  return Response.json({ status: "UNAVAILABLE", code: "OWNER_SIGN_IN_REQUIRED" }, {
    status: 403, headers: { "Cache-Control": "no-store" },
  });
}
