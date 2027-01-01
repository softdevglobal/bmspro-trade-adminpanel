import { fileReadConfig, FileReadError, requestFileReading, ASSISTANT_MAX_TEXT } from "@/lib/assistant-files/read";
import { ASSISTANT_FILE_MAX_BYTES, ASSISTANT_MAX_ROWS, reviewCustomers, reviewItems, type FileReview } from "@/lib/assistant-files/shared";
import { requireOwnerBriefing } from "@/lib/ai/owner-call/auth";
import { fileContent } from "@/lib/assistant-files/content";
import { listBusinessCustomers } from "@/lib/customer/server";
import { listCatalogItems } from "@/lib/items/server";
import { consumeRateLimits } from "@/lib/security/rate-limit";
import { boundedUploadForm } from "@/lib/security/upload-request";

export const runtime = "nodejs";
export const maxDuration = 60;

const fail = (error: string, status: number) => Response.json({ ok: false, error }, { status });

/** POST a file: returns the customers and items found in it for the owner to review. Saves nothing. */
export async function POST(request: Request) {
  const auth = await requireOwnerBriefing(request);
  if (!auth.ok) return fail(auth.error, auth.status);
  const config = fileReadConfig();
  if (!config) return fail("Reading files is not set up on this server.", 503);
  if (!(await consumeRateLimits([{ key: `owner-file-read:${auth.uid}`, limit: 20, windowMs: 3_600_000 }]))) {
    return fail("Too many files in the last hour. Try again later.", 429);
  }

  let file: FormDataEntryValue | null;
  try {
    file = (await boundedUploadForm(request, ASSISTANT_FILE_MAX_BYTES)).get("file");
  } catch {
    return fail("The file must be 4 MB or smaller.", 413);
  }
  if (!(file instanceof File) || file.size === 0) return fail("Choose a file.", 400);

  const notes: string[] = [];
  const read = await fileContent(file.name, Buffer.from(await file.arrayBuffer()));
  if (!read.ok) return fail(read.error, 400);
  const { content } = read;
  if (content.kind === "text" && content.text.length > ASSISTANT_MAX_TEXT) notes.push("The file is long, so only the first part was read.");

  try {
    const reading = await requestFileReading(config, content);
    if (reading.more) notes.push(`Only the first ${ASSISTANT_MAX_ROWS} records are listed. Upload the rest separately.`);
    const review: FileReview = {
      customers: reading.customers.length ? reviewCustomers(reading.customers, await listBusinessCustomers(auth.businessId)) : [],
      items: reading.items.length ? reviewItems(reading.items, await listCatalogItems(auth.businessId)) : [],
      notes,
    };
    return Response.json({ ok: true, ...review });
  } catch (error) {
    if (error instanceof FileReadError) return fail(error.message, 502);
    console.error("[assistant files] review failed", error);
    return fail("Could not read that file.", 500);
  }
}
