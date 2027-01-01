import "server-only";

import { extractFileText, fileTypeFromName, hasExpectedSignature } from "@/lib/ai/rag/loaders/file-loaders";
import type { FileContent } from "@/lib/assistant-files/read";
import { imageType } from "@/lib/security/file-types";

/** Turns an uploaded file into what the model reads. The type comes from the bytes. */
export async function fileContent(name: string, bytes: Buffer): Promise<{ ok: true; content: FileContent } | { ok: false; error: string }> {
  const image = imageType(bytes);
  if (image) return { ok: true, content: { kind: "image", contentType: image, bytes } };
  const type = fileTypeFromName(name);
  if (!type || !hasExpectedSignature(type, bytes)) return { ok: false, error: "Use a photo, PDF, Word, Excel, PowerPoint, CSV or text file." };
  let text: string;
  try {
    ({ text } = await extractFileText(type, bytes));
  } catch {
    return { ok: false, error: "That file could not be opened." };
  }
  if (!text.trim()) return { ok: false, error: "No text found. If this is a scanned PDF, upload a photo of the page instead." };
  return { ok: true, content: { kind: "text", text } };
}
