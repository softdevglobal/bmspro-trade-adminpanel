"use client";

import { IMPORT_ACCEPT, MAX_IMPORT_BYTES, uploadKnowledgeFile } from "@/components/knowledge-shared";
import { GENERAL_PURPOSES, PURPOSE_LABEL, PURPOSE_NOTE_MAX, purposeError, type KnowledgePurpose } from "@/lib/ai/data/knowledge-purpose";
import {
  ASSISTANT_FILE_MAX_BYTES, ITEMS_CHANGED_EVENT, KNOWLEDGE_CHANGED_EVENT, itemProblem,
  type FileReview, type SaveOutcome,
} from "@/lib/assistant-files/shared";
import { useAuth } from "@/lib/auth/auth-context";
import { CUSTOMERS_CHANGED_EVENT } from "@/lib/customer/form";
import type { FileChatReply, FileChatTurn } from "@/lib/assistant-files/chat";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

type Item = { id: string; name: string; imageUrl: string | null; documentUrl: string | null };
type Customer = { uid: string; fullName: string; email: string; phone: string };
type Step = "choose" | "review" | "item" | "customer" | "knowledge" | "done";

const BUTTON = "rounded-lg border border-outline-variant px-3 py-1.5 font-semibold text-primary disabled:opacity-50";
const PRIMARY = "rounded-lg bg-primary px-3 py-2 font-semibold text-on-primary disabled:opacity-50";

/** A file dropped into the assistant chat. Nothing is stored or saved until a button is pressed. */
export function AssistantFileCard({ file, assistantName, message, history, onReply, onBusy, onClose }: {
  file: File;
  assistantName: string;
  /** What the owner typed about this file, and the conversation about it so far. */
  message: { id: number; text: string } | null;
  history: FileChatTurn[];
  onReply: (text: string) => void;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
}) {
  const { user } = useAuth();
  const [step, setStep] = useState<Step>("choose");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [review, setReview] = useState<FileReview | null>(null);
  const [customerTicks, setCustomerTicks] = useState<boolean[]>([]);
  const [itemTicks, setItemTicks] = useState<boolean[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [search, setSearch] = useState("");
  const [purpose, setPurpose] = useState<KnowledgePurpose | null>(null);
  const [note, setNote] = useState("");
  const [inKnowledge, setInKnowledge] = useState(false);

  const isImage = file.type.startsWith("image/");
  const isPdf = file.name.toLowerCase().endsWith(".pdf");
  const tooBig = file.size > ASSISTANT_FILE_MAX_BYTES;
  // AI knowledge uploads go straight to storage, so they allow bigger files, but no photos.
  const forKnowledge = IMPORT_ACCEPT.split(",").includes(`.${file.name.toLowerCase().split(".").pop()}`) && file.size <= MAX_IMPORT_BYTES;

  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    if (!user) throw new Error("Sign in again.");
    const headers: Record<string, string> = { Authorization: `Bearer ${await user.getIdToken()}` };
    if (typeof init.body === "string") headers["Content-Type"] = "application/json";
    const response = await fetch(path, { ...init, headers, cache: "no-store" });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.ok) throw new Error(data?.error ?? "Could not complete that.");
    return data as T;
  }

  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not complete that.");
    } finally {
      setBusy("");
    }
  }

  const upload = () => {
    const form = new FormData();
    form.set("file", file);
    return form;
  };

  const read = () => run(`${assistantName} is reading the file…`, async () => {
    const data = await call<FileReview>("/api/business/assistant-files", { method: "POST", body: upload() });
    setReview(data);
    setCustomerTicks(data.customers.map((row) => !row.problem));
    // Changing an item that already exists is never ticked for the owner.
    setItemTicks(data.items.map((row) => !row.problem && row.existingPriceAud === null));
    setStep("review");
  });

  const save = () => run("Saving…", async () => {
    if (!review) return;
    const data = await call<{ customers: SaveOutcome[]; items: SaveOutcome[] }>("/api/business/assistant-files/save", {
      method: "POST",
      body: JSON.stringify({
        customers: review.customers.filter((_, index) => customerTicks[index]),
        items: review.items.filter((_, index) => itemTicks[index]).map((row) => ({ ...row, update: row.existingPriceAud !== null })),
      }),
    });
    const outcomes = [...data.customers, ...data.items];
    const count = (status: SaveOutcome["status"]) => outcomes.filter((outcome) => outcome.status === status).length;
    const problems = outcomes.filter((outcome) => outcome.reason).slice(0, 10).map((outcome) => `${outcome.label}: ${outcome.reason}`);
    setDone([`Added ${count("added")}, updated ${count("updated")}, not saved ${count("skipped") + count("failed")}.`, ...problems].join("\n"));
    setStep("done");
    if (data.customers.length) window.dispatchEvent(new Event(CUSTOMERS_CHANGED_EVENT));
    if (data.items.length) window.dispatchEvent(new Event(ITEMS_CHANGED_EVENT));
  });

  const pickItem = (name = "") => run("Loading items…", async () => {
    const list = (await call<{ items: Item[] }>("/api/items")).items;
    setItems(list);
    // Keep the whole list when nothing matches the name.
    setSearch(list.some((item) => item.name.toLowerCase().includes(name.toLowerCase())) ? name : "");
    setStep("item");
  });

  const pickCustomer = (name = "") => run("Loading customers…", async () => {
    const list = (await call<{ customers: Customer[] }>("/api/customers")).customers;
    setCustomers(list);
    setSearch(list.some((row) => row.fullName.toLowerCase().includes(name.toLowerCase())) ? name : "");
    setStep("customer");
  });

  const attachItem = (item: Item) => run("Attaching…", async () => {
    const replacing = isImage ? item.imageUrl : item.documentUrl;
    const question = `${replacing ? `Replace the ${isImage ? "photo" : "document"} on` : "Add this to"} "${item.name}"?` +
      (isImage ? "" : " Staff on jobs that include this item can open its document.");
    if (!window.confirm(question)) return;
    const uploaded = await call<{ imageUrl?: string; documentUrl?: string; documentName?: string }>(
      `/api/uploads/${isImage ? "item-image" : "item-document"}`, { method: "POST", body: upload() });
    // The update route needs name and price; everything left out stays as it is.
    const current = (await call<{ items: (Item & { priceAud: number })[] }>("/api/items")).items.find((row) => row.id === item.id);
    if (!current) throw new Error("That item no longer exists.");
    await call(`/api/items/${item.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        name: current.name, priceAud: current.priceAud,
        ...(isImage ? { imageUrl: uploaded.imageUrl } : { documentUrl: uploaded.documentUrl, documentName: uploaded.documentName }),
      }),
    });
    setDone(`Added ${file.name} to the item "${current.name}".`);
    setStep("done");
    window.dispatchEvent(new Event(ITEMS_CHANGED_EVENT));
  });

  const attachCustomer = (customer: Customer) => run("Attaching…", async () => {
    if (!window.confirm(`Add ${file.name} to ${customer.fullName}?`)) return;
    await call(`/api/customers/${encodeURIComponent(customer.uid)}/files`, { method: "POST", body: upload() });
    setDone(`Added ${file.name} to ${customer.fullName}. Open the customer and press Edit to see it.`);
    setStep("done");
  });

  const addToKnowledge = () => run("Adding to AI knowledge…", async () => {
    const invalid = purposeError(purpose, note);
    if (invalid) throw new Error(invalid);
    const saved = await uploadKnowledgeFile(file, "", purpose, note);
    const flagged = Array.isArray(saved.flags) && saved.flags.length > 0;
    setDone(`Saved ${file.name} to AI knowledge as a draft. ${assistantName} does not use it until you check and publish it.` +
      (flagged ? "\nIt was marked for review, so read it carefully first." : "") +
      (saved.truncated ? "\nThe file was long, so only part of it was kept." : ""));
    setInKnowledge(true);
    setStep("done");
    window.dispatchEvent(new Event(KNOWLEDGE_CHANGED_EVENT));
  });

  /** Sends the file and the owner's words to the assistant, then opens the step it names. */
  const talk = (text: string) => run(`${assistantName} is looking at the file…`, async () => {
    const form = upload();
    form.set("message", text);
    form.set("history", JSON.stringify(history));
    const answer = await call<FileChatReply>("/api/business/assistant-files/chat", { method: "POST", body: form });
    onReply(answer.reply);
    if (answer.action === "add_records") await read();
    else if (answer.action === "attach_item" && (isImage || isPdf)) await pickItem(answer.target);
    else if (answer.action === "attach_customer") await pickCustomer(answer.target);
    else if (answer.action === "add_knowledge" && forKnowledge) {
      if (answer.purpose) setPurpose(answer.purpose);
      setStep("knowledge");
    }
  });

  // The assistant looks at a newly attached file, then answers each message about it.
  const handled = useRef<number | null>(null);
  const latestTalk = useRef(talk);
  useEffect(() => { latestTalk.current = talk; });
  const messageId = message?.id ?? 0;
  const messageText = message?.text ?? "";
  useEffect(() => {
    if (!user || tooBig || handled.current === messageId) return;
    handled.current = messageId;
    void latestTalk.current(messageText);
  }, [user, tooBig, messageId, messageText]);

  const working = Boolean(busy);
  useEffect(() => { onBusy(working); }, [working, onBusy]);
  useEffect(() => () => onBusy(false), [onBusy]);

  const matches = (value: string) => value.toLowerCase().includes(search.trim().toLowerCase());
  const ticked = customerTicks.filter(Boolean).length + itemTicks.filter(Boolean).length;

  function setPrice(index: number, value: string) {
    if (!review) return;
    const priceAud = value.trim() === "" ? null : Number(value);
    const rows = review.items.map((row, at) => at === index ? { ...row, priceAud, problem: itemProblem({ ...row, priceAud }) } : row);
    setReview({ ...review, items: rows });
    // A new item gets ticked once it has a price; an "update" tick stays as the owner left it.
    setItemTicks(itemTicks.map((tick, at) => at !== index ? tick
      : !rows[index].problem && (rows[index].existingPriceAud === null || tick)));
  }

  return (
    <div className="space-y-2 rounded-xl border border-outline-variant bg-surface-container-low p-3">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate font-semibold">{file.name}</p>
        <button type="button" disabled={Boolean(busy)} onClick={onClose} className="font-semibold text-on-surface-variant">Close</button>
      </div>

      {step === "choose" && (
        <div className="flex flex-wrap gap-2">
          <p className="w-full">Type what you want, or choose:</p>
          {!tooBig && <button type="button" disabled={Boolean(busy)} onClick={() => void read()} className={BUTTON}>Add customers or items from it</button>}
          {!tooBig && (isImage || isPdf) && <button type="button" disabled={Boolean(busy)} onClick={() => void pickItem()} className={BUTTON}>Attach to an item</button>}
          {!tooBig && <button type="button" disabled={Boolean(busy)} onClick={() => void pickCustomer()} className={BUTTON}>Attach to a customer</button>}
          {forKnowledge && <button type="button" disabled={Boolean(busy)} onClick={() => { setError(""); setStep("knowledge"); }} className={BUTTON}>Add to AI knowledge</button>}
          {tooBig && <p role="alert" className="w-full">{forKnowledge ? "Over 4 MB, so it can only go to AI knowledge." : "This file is too big. Choose a smaller one."}</p>}
        </div>
      )}

      {step === "knowledge" && (
        <div className="space-y-2">
          <fieldset className="max-h-40 space-y-1 overflow-y-auto">
            <legend className="font-semibold">What is this file?</legend>
            {GENERAL_PURPOSES.map((value) => (
              <label key={value} className="flex gap-2">
                <input type="radio" name="assistant-file-purpose" checked={purpose === value} onChange={() => setPurpose(value)} />
                <span>{PURPOSE_LABEL[value].title}<span className="block text-xs text-on-surface-variant">{PURPOSE_LABEL[value].hint}</span></span>
              </label>
            ))}
          </fieldset>
          <input aria-label="Note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={PURPOSE_NOTE_MAX}
            placeholder={purpose === "other" ? "Describe what this file is" : "Note (optional), e.g. prices include GST"}
            className="w-full rounded-lg border border-outline-variant px-2 py-1.5" />
          <button type="button" disabled={Boolean(busy) || !purpose} onClick={() => void addToKnowledge()} className={PRIMARY}>Save as draft</button>
        </div>
      )}

      {step === "review" && review && (
        <>
          {review.notes.map((note) => <p key={note}>{note}</p>)}
          {!review.customers.length && !review.items.length && <p>No customers or items were found in this file.</p>}
          <div className="max-h-52 space-y-2 overflow-y-auto">
            {review.customers.length > 0 && <p className="font-semibold">Customers</p>}
            {review.customers.map((row, index) => (
              <label key={`c${index}`} className="flex gap-2">
                <input type="checkbox" checked={customerTicks[index] ?? false} disabled={Boolean(row.problem)}
                  onChange={(event) => setCustomerTicks(customerTicks.map((tick, at) => at === index ? event.target.checked : tick))} />
                <span className="min-w-0 break-words">
                  {row.fullName || "(no name)"} · {[row.mobile, row.phone, row.email].filter(Boolean).join(" · ")}
                  {row.problem && <span className="block text-xs text-error">{row.problem}</span>}
                </span>
              </label>
            ))}
            {review.items.length > 0 && <p className="font-semibold">Items</p>}
            {review.items.map((row, index) => (
              <div key={`i${index}`} className="flex gap-2">
                <input type="checkbox" aria-label={`Save ${row.name}`} checked={itemTicks[index] ?? false} disabled={Boolean(row.problem)}
                  onChange={(event) => setItemTicks(itemTicks.map((tick, at) => at === index ? event.target.checked : tick))} />
                <span className="min-w-0 flex-1 break-words">
                  {row.name}
                  {row.existingPriceAud !== null && <span className="block text-xs">Already exists at ${row.existingPriceAud.toFixed(2)}. Tick to update it.</span>}
                  {row.problem && <span className="block text-xs text-error">{row.problem}</span>}
                </span>
                <input type="number" min="0" step="0.01" aria-label={`Price of ${row.name}`} value={row.priceAud ?? ""}
                  onChange={(event) => setPrice(index, event.target.value)} className="h-8 w-20 rounded border border-outline-variant px-1" />
              </div>
            ))}
          </div>
          {(review.customers.length > 0 || review.items.length > 0) && (
            <>
              <p className="text-xs">Check names, numbers and prices against your file. Nothing is saved yet.</p>
              <button type="button" disabled={Boolean(busy) || ticked === 0} onClick={() => void save()} className={PRIMARY}>Save {ticked} selected</button>
            </>
          )}
        </>
      )}

      {(step === "item" || step === "customer") && (
        <>
          <input autoFocus aria-label={`Find the ${step}`} placeholder={`Find the ${step}`} value={search} onChange={(event) => setSearch(event.target.value)}
            className="w-full rounded-lg border border-outline-variant px-2 py-1.5" />
          <div className="max-h-40 overflow-y-auto">
            {step === "item"
              ? items.filter((item) => matches(item.name)).slice(0, 20).map((item) => (
                <button key={item.id} type="button" disabled={Boolean(busy)} onClick={() => void attachItem(item)} className="block w-full truncate py-1 text-left">{item.name}</button>
              ))
              : customers.filter((row) => matches(`${row.fullName} ${row.email} ${row.phone}`)).slice(0, 20).map((row) => (
                <button key={row.uid} type="button" disabled={Boolean(busy)} onClick={() => void attachCustomer(row)} className="block w-full truncate py-1 text-left">
                  {row.fullName} <span className="text-xs text-on-surface-variant">{row.phone || row.email}</span>
                </button>
              ))}
          </div>
        </>
      )}

      {step === "done" && <p role="status" className="max-h-40 overflow-y-auto whitespace-pre-wrap">{done}</p>}
      {step === "done" && inKnowledge && <Link href="/dashboard/ai/knowledge" className="font-semibold text-primary underline">Open AI knowledge</Link>}
      {busy && <p role="status">{busy}</p>}
      {error && <p role="alert" className="text-error">{error}</p>}
    </div>
  );
}
