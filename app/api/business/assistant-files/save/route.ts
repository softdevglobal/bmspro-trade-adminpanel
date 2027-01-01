import { saveCustomers, saveItems } from "@/lib/assistant-files/save";
import { ASSISTANT_MAX_ROWS, type CustomerRow, type ItemRow } from "@/lib/assistant-files/shared";
import { parseReading } from "@/lib/assistant-files/read";
import { requireOwnerBriefing } from "@/lib/ai/owner-call/auth";

export const runtime = "nodejs";
export const maxDuration = 60;

const fail = (error: string, status: number) => Response.json({ ok: false, error }, { status });

/** POST { customers?, items? } — saves the rows the owner ticked and confirmed. */
export async function POST(request: Request) {
  const auth = await requireOwnerBriefing(request);
  if (!auth.ok) return fail(auth.error, auth.status);
  const body = (await request.json().catch(() => null)) as { customers?: unknown; items?: unknown } | null;
  const customers = Array.isArray(body?.customers) ? body.customers : [];
  const items = Array.isArray(body?.items) ? body.items : [];
  if (!customers.length && !items.length) return fail("Tick at least one row.", 400);
  if (customers.length > ASSISTANT_MAX_ROWS || items.length > ASSISTANT_MAX_ROWS) return fail("Too many rows at once.", 400);

  // Same cleaning as a file reading, keeping the owner's "update" ticks beside their rows.
  const clean = (key: "customers" | "items", row: unknown) => parseReading({ [key]: [row] })[key][0];
  const customerRows = customers.map((row) => clean("customers", row)).filter(Boolean) as CustomerRow[];
  const itemRows = items.flatMap((row) => {
    const item = clean("items", row) as ItemRow | undefined;
    return item ? [{ ...item, update: (row as { update?: unknown }).update === true }] : [];
  });

  try {
    const owner = { uid: auth.uid, email: auth.email ?? null, businessId: auth.businessId };
    return Response.json({
      ok: true,
      customers: customerRows.length ? await saveCustomers(owner, customerRows) : [],
      items: itemRows.length ? await saveItems(owner, itemRows) : [],
    });
  } catch (error) {
    console.error("[assistant files] save failed", error);
    return fail("Could not save. Try again; rows already saved will not be added twice.", 500);
  }
}
