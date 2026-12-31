import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { adminDb } from "@/lib/firebase/admin";
import { CUSTOMER_COLLECTION, normalizeEmail } from "@/lib/customer/types";
import { listBusinessCustomers } from "@/lib/customer/server";
import { toAuLocalPhoneDigits } from "@/lib/phone/au-phone";
import { cellString, type ExportRow } from "@/lib/export/tabular";
import { FieldValue } from "firebase-admin/firestore";
import { logAuditEvent } from "@/lib/audit/server";

export type ContactImportOutcome = "new" | "existing" | "review";
export type ContactImportDecision = {
  row: number;
  outcome: ContactImportOutcome;
  reason: string;
  id?: string;
  fullName: string;
  email: string;
  mobile: string;
  phone: string;
  sourceId: string;
};
type MatchCandidate = { uid: string; fullName: string; email: string; phone: string };

function contactId(businessId: string, source: string, sourceId: string) {
  return `contact_${createHash("sha256").update(JSON.stringify([businessId, source, sourceId])).digest("hex")}`;
}

function validAuPhone(local: string) {
  return /^[23478]\d{8}$/.test(local);
}

export function parseContactRow(row: ExportRow, number: number): ContactImportDecision {
  const fullName = cellString(row, "Customer", "Name", "Full Name").slice(0, 120);
  const sourceId = cellString(row, "Source ID", "SourceID", "Invoice2go ID").slice(0, 160);
  const email = normalizeEmail(cellString(row, "Email"));
  const rawMobile = cellString(row, "Mobile", "Mobile Number");
  const rawPhone = cellString(row, "Phone", "Landline", "Telephone");
  const mobile = toAuLocalPhoneDigits(rawMobile);
  const phone = toAuLocalPhoneDigits(rawPhone);
  const base = { row: number, fullName, sourceId, email, mobile, phone };
  const review = (reason: string): ContactImportDecision => ({ ...base, outcome: "review", reason });
  if (fullName.length < 2) return review("Customer name is missing.");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return review("Invalid email.");
  if (rawMobile && (!validAuPhone(mobile) || !mobile.startsWith("4"))) return review("Invalid Australian mobile.");
  if (rawPhone && !validAuPhone(phone)) return review("Invalid Australian phone.");
  if (!sourceId) return review("Source ID is missing; review before creating a contact.");
  if (!email && !mobile && !phone) return review("No email or valid phone number is present.");
  return { ...base, outcome: "new", reason: "New contact." };
}

export async function classifyContactRows(businessId: string, rows: ExportRow[], offset = 0, candidates?: MatchCandidate[]) {
  const customers = candidates ?? await listBusinessCustomers(businessId);
  const byId = new Map(customers.map((customer) => [customer.uid, customer]));
  const seen = new Set<string>();
  const phoneCounts = new Map<string, number>();
  for (const row of rows) {
    const parsed = parseContactRow(row, offset + 2);
    if (parsed.outcome === "review") continue;
    for (const number of new Set([parsed.mobile, parsed.phone].filter(Boolean))) {
      phoneCounts.set(number, (phoneCounts.get(number) ?? 0) + 1);
    }
  }
  return rows.map((row, index) => {
    const decision = parseContactRow(row, offset + index + 2);
    if (decision.outcome === "review") return decision;
    const suppliedPhones = [...new Set([decision.mobile, decision.phone].filter(Boolean))];
    if (suppliedPhones.some((number) => (phoneCounts.get(number) ?? 0) > 1)) {
      return { ...decision, outcome: "review" as const, reason: "Phone number is shared by multiple rows in this file; verify which contact owns it." };
    }
    const source = cellString(row, "Source System") || "csv";
    const id = contactId(businessId, source, decision.sourceId);
    if (seen.has(id)) return { ...decision, outcome: "review" as const, reason: "Duplicate Source ID in this file." };
    seen.add(id);
    const existing = byId.get(id);
    if (existing) {
      if (existing.fullName.trim().toLowerCase() !== decision.fullName.toLowerCase() || normalizeEmail(existing.email) !== decision.email || toAuLocalPhoneDigits(existing.phone) !== (decision.mobile || decision.phone)) {
        return { ...decision, outcome: "review" as const, reason: "Source ID conflicts with an existing contact." };
      }
      return { ...decision, outcome: "existing" as const, reason: "Source ID already imported.", id };
    }
    const sameEmail = decision.email ? customers.filter((customer) => normalizeEmail(customer.email) === decision.email) : [];
    if (sameEmail.length > 0) {
      if (sameEmail.length === 1 && sameEmail[0].fullName.trim().toLowerCase() === decision.fullName.toLowerCase() && (!decision.mobile && !decision.phone || toAuLocalPhoneDigits(sameEmail[0].phone) === (decision.mobile || decision.phone))) {
        return { ...decision, outcome: "existing" as const, reason: "Existing customer account has the same email and name.", id: sameEmail[0].uid };
      }
      return { ...decision, outcome: "review" as const, reason: "Email is shared or conflicts with an existing customer." };
    }
    const number = decision.mobile || decision.phone;
    if (number && customers.some((customer) => toAuLocalPhoneDigits(customer.phone) === number)) {
      return { ...decision, outcome: "review" as const, reason: "Phone number matches an existing customer; verify before importing so unrelated contacts are not merged." };
    }
    return { ...decision, id };
  });
}

export async function importContactRows(businessId: string, rows: ExportRow[], offset = 0) {
  const collection = adminDb.collection(CUSTOMER_COLLECTION);
  const parsed = rows.map((row, index) => parseContactRow(row, offset + index + 2)).filter((item) => item.outcome !== "review");
  const ids = [...new Set(parsed.map((item) => contactId(businessId, cellString(rows[item.row - offset - 2], "Source System") || "csv", item.sourceId)))];
  const emails = [...new Set(parsed.map((item) => item.email).filter(Boolean))];
  const candidates = new Map<string, MatchCandidate>();
  if (ids.length) {
    const docs = await adminDb.getAll(...ids.map((id) => collection.doc(id)));
    for (const doc of docs) if (doc.exists && doc.get("registeredBusinessId") === businessId) {
      candidates.set(doc.id, { uid: doc.id, fullName: String(doc.get("fullName") ?? ""), email: String(doc.get("email") ?? ""), phone: String(doc.get("phone") ?? "") });
    }
  }
  for (let index = 0; index < emails.length; index += 30) {
    const batch = emails.slice(index, index + 30);
    const snap = await collection.where("email", "in", batch).get();
    for (const doc of snap.docs) if (doc.get("registeredBusinessId") === businessId) {
      candidates.set(doc.id, { uid: doc.id, fullName: String(doc.get("fullName") ?? ""), email: String(doc.get("email") ?? ""), phone: String(doc.get("phone") ?? "") });
    }
  }
  const decisions = await classifyContactRows(businessId, rows, offset, [...candidates.values()]);
  const results: ContactImportDecision[] = [];
  for (let index = 0; index < decisions.length; index += 1) {
    const decision = decisions[index];
    if (decision.outcome !== "new" || !decision.id) {
      results.push(decision);
      continue;
    }
    const source = cellString(rows[index], "Source System") || "csv";
    try {
      await collection.doc(decision.id).create({
        fullName: decision.fullName,
        email: decision.email,
        phone: decision.mobile || decision.phone,
        mobile: decision.mobile,
        landline: decision.phone,
        registeredBusinessId: businessId,
        contactOnly: true,
        source: "csv_import",
        sourceSystem: source,
        sourceId: decision.sourceId,
        smsConsent: "unknown",
        smsSuppressed: false,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      results.push(decision);
    } catch (error) {
      const snap = await collection.doc(decision.id).get();
      if (snap.exists && snap.get("registeredBusinessId") === businessId && snap.get("sourceId") === decision.sourceId) {
        results.push({ ...decision, outcome: "existing", reason: "Source ID already imported." });
      } else {
        throw error;
      }
    }
  }
  return results;
}

function jobRef(businessId: string, jobId: string) {
  if (!/^[a-f0-9-]{36}$/.test(jobId)) throw new Error("Invalid import job.");
  return adminDb.collection("businesses").doc(businessId).collection("customerImportJobs").doc(jobId);
}

export async function startContactImportJob(businessId: string, rows: ExportRow[]) {
  const decisions = await classifyContactRows(businessId, rows);
  const jobId = randomUUID();
  const ref = jobRef(businessId, jobId);
  const batch = adminDb.batch();
  batch.create(ref, { businessId, total: rows.length, createdAt: FieldValue.serverTimestamp(), status: "previewed" });
  for (let offset = 0; offset < rows.length; offset += 100) {
    batch.create(ref.collection("chunks").doc(String(offset).padStart(6, "0")), {
      offset, rows: rows.slice(offset, offset + 100),
      preview: decisions.slice(offset, offset + 100), status: "pending",
    });
  }
  await batch.commit();
  return { jobId, total: rows.length, results: decisions };
}

export async function readContactImportJob(businessId: string, jobId: string) {
  const ref = jobRef(businessId, jobId);
  const snap = await ref.get();
  if (!snap.exists || snap.get("businessId") !== businessId) throw new Error("Import job not found.");
  const chunks = await ref.collection("chunks").orderBy("offset").get();
  const total = Number(snap.get("total") ?? 0);
  const results = chunks.docs.flatMap((doc) => doc.get("results") ?? doc.get("preview") ?? []) as ContactImportDecision[];
  const progress = chunks.docs.filter((doc) => doc.get("status") === "complete")
    .reduce((count, doc) => count + (doc.get("rows") as ExportRow[]).length, 0);
  return { jobId, total, progress, results };
}

export async function processContactImportChunk(businessId: string, jobId: string, offset: number, actorUid: string) {
  const ref = jobRef(businessId, jobId);
  const job = await ref.get();
  if (!job.exists || job.get("businessId") !== businessId) throw new Error("Import job not found.");
  const chunkRef = ref.collection("chunks").doc(String(offset).padStart(6, "0"));
  const chunk = await chunkRef.get();
  if (!chunk.exists || chunk.get("offset") !== offset) throw new Error("Import chunk not found.");
  const rows = chunk.get("rows") as ExportRow[];
  if (chunk.get("status") === "complete") return chunk.get("results") as ContactImportDecision[];
  const results = await importContactRows(businessId, rows, offset);
  await chunkRef.update({ results, status: "complete", completedAt: FieldValue.serverTimestamp() });
  await logAuditEvent({
    businessId, category: "customer", action: "customer.csv_imported",
    actor: { uid: actorUid, role: "owner", name: null, email: null },
    source: "admin_panel", summary: `Customer import chunk ${offset} processed`,
    metadata: { jobId, offset, created: results.filter((item) => item.outcome === "new").length, matched: results.filter((item) => item.outcome === "existing").length, review: results.filter((item) => item.outcome === "review").length },
  });
  return results;
}
