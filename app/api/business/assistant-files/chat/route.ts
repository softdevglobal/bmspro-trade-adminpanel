import { requestFileChat, type FileChatTurn } from "@/lib/assistant-files/chat";
import { fileContent } from "@/lib/assistant-files/content";
import { fileReadConfig, FileReadError } from "@/lib/assistant-files/read";
import { ASSISTANT_FILE_MAX_BYTES } from "@/lib/assistant-files/shared";
import { requireOwnerBriefing } from "@/lib/ai/owner-call/auth";
import { consumeRateLimits } from "@/lib/security/rate-limit";
import { boundedUploadForm } from "@/lib/security/upload-request";

export const runtime = "nodejs";
export const maxDuration = 60;

const fail = (error: string, status: number) => Response.json({ ok: false, error }, { status });

function turns(value: FormDataEntryValue | null): FileChatTurn[] {
  try {
    const parsed: unknown = JSON.parse(String(value ?? "[]"));
    return (Array.isArray(parsed) ? parsed : []).slice(-8).filter((turn): turn is FileChatTurn =>
      (turn?.role === "owner" || turn?.role === "sophie") && typeof turn.text === "string");
  } catch {
    return [];
  }
}

/** POST { file, message?, history? } — talks about an attached file. Saves nothing. */
export async function POST(request: Request) {
  const auth = await requireOwnerBriefing(request);
  if (!auth.ok) return fail(auth.error, auth.status);
  const config = fileReadConfig();
  if (!config) return fail("Reading files is not set up on this server.", 503);
  if (!(await consumeRateLimits([{ key: `owner-file-chat:${auth.uid}`, limit: 60, windowMs: 3_600_000 }]))) {
    return fail("Too many file questions in the last hour. Try again later.", 429);
  }

  let form: FormData;
  try {
    form = await boundedUploadForm(request, ASSISTANT_FILE_MAX_BYTES);
  } catch {
    return fail("The file must be 4 MB or smaller.", 413);
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return fail("Choose a file.", 400);
  const read = await fileContent(file.name, Buffer.from(await file.arrayBuffer()));
  if (!read.ok) return fail(read.error, 400);

  try {
    const reply = await requestFileChat(config, {
      fileName: file.name.slice(0, 200), content: read.content,
      message: String(form.get("message") ?? "").trim(), history: turns(form.get("history")),
    });
    return Response.json({ ok: true, ...reply });
  } catch (error) {
    if (error instanceof FileReadError) return fail(error.message, 502);
    console.error("[assistant files] chat failed", error);
    return fail("Could not answer about that file.", 500);
  }
}
