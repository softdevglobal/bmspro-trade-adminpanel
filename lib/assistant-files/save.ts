import "server-only";

import { createHash } from "node:crypto";
import { logAuditEvent } from "@/lib/audit/server";
import {
  contactKeys, customerForm, itemKey, itemProblem, reviewCustomers,
  type CustomerRow, type ItemRow, type SaveOutcome,
} from "@/lib/assistant-files/shared";
import { listBusinessCustomers } from "@/lib/customer/server";
import { CUSTOMER_COLLECTION, normalizePhone } from "@/lib/customer/types";
import { adminDb } from "@/lib/firebase/admin";
import { listCatalogItems, updateCatalogItem, upsertCatalogItem } from "@/lib/items/server";
import { FieldValue } from "firebase-admin/firestore";

type Auth = { uid: string; email: string | null; businessId: string };

function audit(auth: Auth, category: "customer" | "item", summary: string) {
  return logAuditEvent({
    businessId: auth.businessId,
    category,
    action: category === "customer" ? "customer.created" : "item.created",
    actor: { uid: auth.uid, role: "owner", name: null, email: auth.email },
    source: "system",
    summary,
    targetId: auth.businessId,
    targetLabel: null,
    metadata: { via: "assistant_file" },
  }).catch((error) => console.error("[assistant files] audit failed", error));
}

/**
 * Adds contacts only: no login, no invitation and no SMS consent. An existing email or phone
 * is never overwritten, so sending the same rows again after a failure adds no duplicates.
 */
export async function saveCustomers(auth: Auth, rows: CustomerRow[]): Promise<SaveOutcome[]> {
  const reviewed = reviewCustomers(rows, await listBusinessCustomers(auth.businessId));
  const outcomes: SaveOutcome[] = [];
  for (const row of reviewed) {
    const checked = customerForm(row);
    const label = row.fullName || row.email || row.phone || row.mobile;
    if (row.problem || !checked.ok) {
      outcomes.push({ label, status: "skipped", reason: row.problem });
      continue;
    }
    const input = checked.value;
    try {
      // The id comes from the contact details, so two saves at once cannot add the person twice.
      // Hashed, so the id is short enough for the customer routes and carries no contact details.
      const id = `file_${createHash("sha256").update(`${auth.businessId}|${contactKeys(input)[0]}`).digest("hex")}`;
      await adminDb.collection(CUSTOMER_COLLECTION).doc(id).create({
        fullName: input.fullName, email: input.email, phone: normalizePhone(input.phone || input.mobile),
        mobile: normalizePhone(input.mobile), company: input.company, notes: input.notes, address: input.address,
        registeredBusinessId: auth.businessId, contactOnly: true, source: "assistant_file",
        smsConsent: "unknown", smsSuppressed: false,
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      });
      outcomes.push({ label, status: "added", reason: null });
    } catch (error) {
      if ((error as { code?: unknown }).code === 6) { // Firestore ALREADY_EXISTS
        outcomes.push({ label, status: "skipped", reason: "Already added from a file." });
        continue;
      }
      console.error("[assistant files] customer save failed", error);
      outcomes.push({ label, status: "failed", reason: "Could not be saved." });
    }
  }
  const added = outcomes.filter((outcome) => outcome.status === "added").length;
  if (added) await audit(auth, "customer", `${added} customer(s) added from an uploaded file`);
  return outcomes;
}

/** Adds new items. An item with the same name changes only when the owner ticked "update". */
export async function saveItems(auth: Auth, rows: (ItemRow & { update?: boolean })[]): Promise<SaveOutcome[]> {
  const existing = new Map((await listCatalogItems(auth.businessId)).map((item) => [itemKey(item.name), item]));
  const outcomes: SaveOutcome[] = [];
  for (const row of rows) {
    const label = row.name;
    const problem = itemProblem(row);
    if (problem) {
      outcomes.push({ label, status: "skipped", reason: problem });
      continue;
    }
    const found = existing.get(itemKey(row.name));
    if (found && row.update !== true) {
      outcomes.push({ label, status: "skipped", reason: "An item with this name already exists." });
      continue;
    }
    const details = {
      priceAud: Math.round((row.priceAud as number) * 100) / 100,
      ...(row.code.trim() ? { code: row.code.trim().slice(0, 50) } : {}),
      ...(row.description.trim() ? { description: row.description.trim().slice(0, 500) } : {}),
    };
    try {
      if (found) {
        const result = await updateCatalogItem(auth.businessId, found.id, { name: found.name, ...details });
        if (!result.ok) {
          outcomes.push({ label, status: "failed", reason: result.error });
          continue;
        }
        outcomes.push({ label, status: "updated", reason: null });
      } else {
        const item = await upsertCatalogItem(auth.businessId, auth.uid, { name: row.name.trim(), ...details });
        existing.set(itemKey(item.name), item);
        outcomes.push({ label, status: "added", reason: null });
      }
    } catch (error) {
      console.error("[assistant files] item save failed", error);
      outcomes.push({ label, status: "failed", reason: "Could not be saved." });
    }
  }
  const changed = outcomes.filter((outcome) => outcome.status === "added" || outcome.status === "updated").length;
  if (changed) await audit(auth, "item", `${changed} item(s) saved from an uploaded file`);
  return outcomes;
}
