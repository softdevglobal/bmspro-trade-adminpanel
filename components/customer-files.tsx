"use client";

import { ASSISTANT_FILE_ACCEPT, ASSISTANT_FILE_MAX_BYTES } from "@/lib/assistant-files/shared";
import { useAuth } from "@/lib/auth/auth-context";
import type { CustomerFile } from "@/lib/customer/files";
import { useCallback, useEffect, useState } from "react";

/** The files kept on one customer: open, add, remove. */
export function CustomerFiles({ customerId }: { customerId: string }) {
  const { user } = useAuth();
  const [files, setFiles] = useState<CustomerFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const base = `/api/customers/${encodeURIComponent(customerId)}/files`;

  const call = useCallback(async (path: string, init: RequestInit = {}) => {
    if (!user) throw new Error("Sign in again.");
    const response = await fetch(path, { ...init, headers: { Authorization: `Bearer ${await user.getIdToken()}` }, cache: "no-store" });
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? "Could not complete that.");
    return response;
  }, [user]);

  const load = useCallback(async () => {
    try {
      setFiles((await (await call(base)).json()).files);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load files.");
    }
  }, [base, call]);

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not complete that.");
    } finally {
      setBusy(false);
    }
  }

  const add = (file: File) => run(async () => {
    if (file.size > ASSISTANT_FILE_MAX_BYTES) throw new Error("The file must be 4 MB or smaller.");
    const form = new FormData();
    form.set("file", file);
    await call(base, { method: "POST", body: form });
    await load();
  });

  const open = (file: CustomerFile) => run(async () => {
    const url = URL.createObjectURL(await (await call(`${base}/${file.id}`)).blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });

  const remove = (file: CustomerFile) => run(async () => {
    if (!window.confirm(`Remove ${file.name}? This cannot be undone.`)) return;
    await call(`${base}/${file.id}`, { method: "DELETE" });
    await load();
  });

  return (
    <section aria-label="Customer files" className="flex flex-col gap-2">
      <span className="font-body text-[13px] font-semibold text-on-surface">Files</span>
      {files.length === 0 && <p className="text-[13px] text-on-surface-variant">No files yet.</p>}
      <ul className="flex flex-col gap-1">
        {files.map((file) => (
          <li key={file.id} className="flex items-center gap-2 text-[13px]">
            <button type="button" disabled={busy} onClick={() => void open(file)} className="min-w-0 flex-1 truncate text-left text-primary underline">
              {file.name}
            </button>
            <button type="button" disabled={busy} onClick={() => void remove(file)} className="font-semibold text-error">Remove</button>
          </li>
        ))}
      </ul>
      <input type="file" aria-label="Add a file to this customer" accept={ASSISTANT_FILE_ACCEPT} disabled={busy} className="text-[13px]"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void add(file);
        }} />
      {error && <p role="alert" className="text-[13px] text-error">{error}</p>}
    </section>
  );
}
