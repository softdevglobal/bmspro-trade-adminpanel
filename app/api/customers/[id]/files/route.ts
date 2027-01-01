import { ASSISTANT_FILE_MAX_BYTES } from "@/lib/assistant-files/shared";
import { addCustomerFile, CustomerFileError, listCustomerFiles } from "@/lib/customer/files";
import { requireBusinessOwner } from "@/lib/onboarding/services/server";
import { boundedUploadForm } from "@/lib/security/upload-request";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };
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
    return Response.json({ ok: true, files: await listCustomerFiles(auth.businessId, (await params).id) });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request, { params }: Context) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) return fail(auth.error, auth.status);
  let file: FormDataEntryValue | null;
  try {
    file = (await boundedUploadForm(request, ASSISTANT_FILE_MAX_BYTES)).get("file");
  } catch {
    return fail("The file must be 4 MB or smaller.", 413);
  }
  if (!(file instanceof File) || file.size === 0) return fail("Choose a file.", 400);
  try {
    const saved = await addCustomerFile(auth.businessId, (await params).id, auth.uid, {
      name: file.name, bytes: Buffer.from(await file.arrayBuffer()),
    });
    return Response.json({ ok: true, file: saved }, { status: 201 });
  } catch (error) {
    return failure(error);
  }
}
