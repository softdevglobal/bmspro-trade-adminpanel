/**
 * Files kept on a customer. Private: no public link is created, Storage rules refuse all
 * clients, and reading goes through an owner-checked route.
 */
import "server-only";

import { randomUUID } from "node:crypto";
import { fileTypeFromName, hasExpectedSignature } from "@/lib/ai/rag/loaders/file-loaders";
import { CUSTOMER_COLLECTION } from "@/lib/customer/types";
import { adminDb, getStorageBucketName } from "@/lib/firebase/admin";
import { imageType } from "@/lib/security/file-types";
import { getStorage } from "firebase-admin/storage";

export const CUSTOMER_FILES_MAX = 20;
const DOCUMENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv",
  txt: "text/plain",
  md: "text/markdown",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export type CustomerFile = { id: string; name: string; contentType: string; size: number; uploadedAt: number };
export class CustomerFileError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function customerRef(businessId: string, customerId: string) {
  if (!/^[A-Za-z0-9_-]{6,1500}$/.test(customerId)) throw new CustomerFileError("Customer not found.", 404);
  const ref = adminDb.collection(CUSTOMER_COLLECTION).doc(customerId);
  if ((await ref.get()).data()?.registeredBusinessId !== businessId) throw new CustomerFileError("Customer not found.", 404);
  return ref;
}

const bucket = () => getStorage().bucket(getStorageBucketName());
const summary = (id: string, data: FirebaseFirestore.DocumentData): CustomerFile =>
  ({ id, name: String(data.name), contentType: String(data.contentType), size: Number(data.size), uploadedAt: Number(data.uploadedAt) });

export async function listCustomerFiles(businessId: string, customerId: string): Promise<CustomerFile[]> {
  const snap = await (await customerRef(businessId, customerId)).collection("files").get();
  return snap.docs.map((doc) => summary(doc.id, doc.data())).sort((a, b) => b.uploadedAt - a.uploadedAt);
}

export async function addCustomerFile(
  businessId: string,
  customerId: string,
  uploadedBy: string,
  file: { name: string; bytes: Buffer },
): Promise<CustomerFile> {
  const ref = await customerRef(businessId, customerId);
  // The type comes from the bytes, never from what the browser claims.
  const type = fileTypeFromName(file.name);
  const contentType = imageType(file.bytes)
    ?? (type && DOCUMENT_TYPES[type] && hasExpectedSignature(type, file.bytes) ? DOCUMENT_TYPES[type] : null);
  if (!contentType) throw new CustomerFileError("Use a photo, PDF, Word, Excel, CSV or text file.", 400);
  if ((await ref.collection("files").get()).size >= CUSTOMER_FILES_MAX) {
    throw new CustomerFileError(`A customer can have ${CUSTOMER_FILES_MAX} files. Remove one first.`, 400);
  }

  const name = file.name.replace(/[^\p{L}\p{N}._ ()-]/gu, "_").slice(-120) || "file";
  const doc = ref.collection("files").doc();
  const path = `customer-files/${businessId}/${customerId}/${randomUUID()}`;
  await bucket().file(path).save(file.bytes, { metadata: { contentType } });
  const data = { name, contentType, size: file.bytes.length, path, uploadedAt: Date.now(), uploadedBy };
  try {
    await doc.create(data);
  } catch (error) {
    await bucket().file(path).delete({ ignoreNotFound: true }).catch(() => {});
    throw error;
  }
  return summary(doc.id, data);
}

async function fileRecord(businessId: string, customerId: string, fileId: string) {
  if (!/^[A-Za-z0-9]{6,128}$/.test(fileId)) throw new CustomerFileError("File not found.", 404);
  const doc = await (await customerRef(businessId, customerId)).collection("files").doc(fileId).get();
  const data = doc.data();
  const path = String(data?.path ?? "");
  if (!data || !path.startsWith(`customer-files/${businessId}/`)) throw new CustomerFileError("File not found.", 404);
  return { ref: doc.ref, data, path };
}

export async function readCustomerFile(businessId: string, customerId: string, fileId: string) {
  const record = await fileRecord(businessId, customerId, fileId);
  const [bytes] = await bucket().file(record.path).download();
  return { bytes, file: summary(fileId, record.data) };
}

export async function removeCustomerFile(businessId: string, customerId: string, fileId: string): Promise<void> {
  const record = await fileRecord(businessId, customerId, fileId);
  await bucket().file(record.path).delete({ ignoreNotFound: true });
  await record.ref.delete();
}

/** Used when a customer is deleted. The caller has already checked the business. */
export async function removeAllCustomerFiles(customerId: string): Promise<void> {
  const snap = await adminDb.collection(CUSTOMER_COLLECTION).doc(customerId).collection("files").get();
  for (const doc of snap.docs) {
    await bucket().file(String(doc.data().path)).delete({ ignoreNotFound: true });
    await doc.ref.delete();
  }
}
