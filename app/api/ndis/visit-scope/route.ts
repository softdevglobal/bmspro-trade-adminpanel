import { ndisErrorResponse, resolveNdisActor } from "@/lib/ndis/server";
import { canScheduleNdisScope } from "@/lib/ndis/visit-scope";
import { ndisSchedulingContext } from "@/lib/ndis/visit-scope-server";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store" };

/**
 * What a scheduler can pick for a visit: the workspace's Active NDIS groups,
 * plus why any other chosen group can't be picked yet. Business is derived
 * from the signed-in identity, never from the browser.
 */
export async function GET(request: Request) {
  try {
    const actor = await resolveNdisActor(request);
    const context = await ndisSchedulingContext(actor.businessId);
    const waiting = context.rows
      .filter(
        (row) =>
          row.key.startsWith("group:") &&
          row.state !== "active" &&
          row.state !== "withdrawn",
      )
      .map((row) => ({
        code: row.code ?? "",
        label: row.label,
        stateLabel: row.stateLabel,
        reason: row.reason,
      }));
    return NextResponse.json(
      {
        ok: true,
        available: context.available,
        canSchedule: canScheduleNdisScope(actor.role),
        options: context.options,
        waiting,
      },
      { headers: noStore },
    );
  } catch (error) {
    const { status, body } = ndisErrorResponse(error);
    return NextResponse.json(body, { status, headers: noStore });
  }
}
