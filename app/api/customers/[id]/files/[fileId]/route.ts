import { CustomerFileError, readCustomerFile, removeCustomerFile } from "@/lib/customer/files";
import { requireBusinessOwner } from "@/lib/onboarding/services/server";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string; fileId: string }> };
const fail = (error: string, status: number) => Response.json({ ok: false, error }, { status });

function failure(error: unknown) {
  if (error instanceof CustomerFileError) return fail(error.message, error.status);
  console.error("[customer files] failed", error);
  return fail("Could not complete that. Try again.", 500);
}

export async function GET(request: Request, { params }: Context) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) return fail(auth.error, auth.status);
  try {
    const { id, fileId } = await params;
    const { bytes, file } = await readCustomerFile(auth.businessId, id, fileId);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": file.contentType,
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(request: Request, { params }: Context) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) return fail(auth.error, auth.status);
  try {
    const { id, fileId } = await params;
    await removeCustomerFile(auth.businessId, id, fileId);
    return Response.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
