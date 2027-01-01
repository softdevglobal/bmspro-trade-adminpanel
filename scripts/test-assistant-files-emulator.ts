/** Saving and customer files against the emulators. Run: npm run test:assistant-files */
import assert from "node:assert/strict";
import test from "node:test";
import { saveCustomers, saveItems } from "@/lib/assistant-files/save";
import { addCustomerFile, listCustomerFiles, readCustomerFile, removeAllCustomerFiles, CustomerFileError } from "@/lib/customer/files";
import { adminDb } from "@/lib/firebase/admin";
import { listCatalogItems } from "@/lib/items/server";

if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_STORAGE_EMULATOR_HOST) throw new Error("Emulators only.");
test.after(() => adminDb.terminate());

const run = Date.now().toString(36);
const auth = { uid: "owner", email: "o@example.com", businessId: `biz-${run}` };
const person = { fullName: "Sam Lee", email: "", phone: "", mobile: "0400 000 001", company: "", notes: "", street: "", suburb: "", state: "", postcode: "" };

test("saving the same rows again adds nothing, and no consent or login is created", async () => {
  const rows = [person, { ...person, fullName: "No Contact", mobile: "" }];
  assert.deepEqual((await saveCustomers(auth, rows)).map((o) => o.status), ["added", "skipped"]);
  assert.deepEqual((await saveCustomers(auth, [{ ...person, mobile: "+61400000001" }])).map((o) => o.status), ["skipped"]);
  const saved = (await adminDb.collection("customers").where("registeredBusinessId", "==", auth.businessId).get()).docs;
  assert.equal(saved.length, 1);
  assert.equal(saved[0]!.data().smsConsent, "unknown");
  assert.equal(saved[0]!.data().contactOnly, true);
});

test("an imported customer's id fits the customer routes, even with a long email", async () => {
  const other = { ...auth, businessId: `long-${run}` };
  const email = `${"a".repeat(60)}@${"b".repeat(60)}.example.com`;
  assert.equal((await saveCustomers(other, [{ ...person, email }]))[0]!.status, "added");
  const [doc] = (await adminDb.collection("customers").where("registeredBusinessId", "==", other.businessId).get()).docs;
  assert.match(doc!.id, /^[A-Za-z0-9_-]{6,128}$/);
});

test("an existing item's price changes only when update is ticked", async () => {
  const tap = { name: "Tap", code: "T1", description: "Brass", priceAud: 10 };
  assert.equal((await saveItems(auth, [tap]))[0]!.status, "added");
  assert.equal((await saveItems(auth, [{ ...tap, name: "tap", priceAud: 99 }]))[0]!.status, "skipped");
  assert.equal((await listCatalogItems(auth.businessId))[0]!.priceAud, 10);
  assert.equal((await saveItems(auth, [{ name: "tap", code: "", description: "", priceAud: 12, update: true }]))[0]!.status, "updated");
  const [item] = await listCatalogItems(auth.businessId);
  assert.equal(item!.priceAud, 12);
  assert.equal(item!.code, "T1", "blank values do not clear saved ones");
});

test("customer files stay inside their business and are removed with the customer", async () => {
  const customerId = (await adminDb.collection("customers").where("registeredBusinessId", "==", auth.businessId).get()).docs[0]!.id;
  const bytes = Buffer.from("%PDF-1.4 test");
  const file = await addCustomerFile(auth.businessId, customerId, "owner", { name: "quote.pdf", bytes });
  assert.deepEqual((await readCustomerFile(auth.businessId, customerId, file.id)).bytes, bytes);
  await assert.rejects(listCustomerFiles("someone-else", customerId), CustomerFileError);
  await assert.rejects(readCustomerFile("someone-else", customerId, file.id), CustomerFileError);
  await assert.rejects(addCustomerFile(auth.businessId, customerId, "owner", { name: "x.pdf", bytes: Buffer.from("MZ\0\0") }), CustomerFileError);
  await removeAllCustomerFiles(customerId);
  assert.equal((await listCustomerFiles(auth.businessId, customerId)).length, 0);
});
