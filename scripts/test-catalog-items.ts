import assert from "node:assert/strict";
import test from "node:test";
import { fakeFirestore } from "./fake-firestore";

// The helper loaded with --import serves this as "@/lib/firebase/admin". No credentials or live data are used.
const fake = fakeFirestore();
(globalThis as { testDb?: unknown }).testDb = fake.db;

const snapshotOf = () => JSON.stringify([...fake.table("items")].concat(
  [...fake.table("items/legacy/documentVersions")],
));

test("listing the catalogue never writes (R03 LF-09)", async () => {
  await fake.db.collection("items").doc("legacy").set({ businessId: "biz", name: "Pump", priceAud: 10, documentUrl: "https://example.test/pump.pdf" });
  await fake.db.collection("items").doc("old-archived").set({ businessId: "biz", name: "Old", priceAud: 1, archived: true });
  await fake.db.collection("items").doc("other").set({ businessId: "other", name: "Not ours", priceAud: 1 });
  const { listCatalogItems } = await import("../lib/items/server");

  const before = snapshotOf();
  const items = await listCatalogItems("biz");
  assert.equal(snapshotOf(), before, "no item or document version was written");
  assert.deepEqual(items.map((item) => [item.id, item.documentVersionId]), [["legacy", null]]);
  assert.deepEqual((await listCatalogItems("biz", { includeArchived: true })).map((item) => item.id).sort(), ["legacy", "old-archived"]);
});

test("the migration gives legacy items a version and the archived field, once", async () => {
  const { migrateCatalogItems } = await import("./backfill-catalog-items");
  const dry = await migrateCatalogItems(false);
  assert.deepEqual(dry, { checked: 3, needVersion: 1, versioned: 0, needArchivedField: 2, archivedFieldWritten: 0 });
  assert.equal(fake.table("items/legacy/documentVersions").size, 0, "a dry run writes nothing");

  const applied = await migrateCatalogItems(true);
  assert.deepEqual(applied, { checked: 3, needVersion: 1, versioned: 1, needArchivedField: 2, archivedFieldWritten: 2 });
  const legacy = fake.table("items").get("legacy")!;
  const [[versionId, version]] = [...fake.table("items/legacy/documentVersions")];
  assert.equal(legacy.documentVersionId, versionId);
  assert.equal(version.documentUrl, "https://example.test/pump.pdf");
  assert.equal(legacy.archived, false);
  assert.equal(fake.table("items").get("old-archived")!.archived, true, "an archived item stays archived");

  const again = await migrateCatalogItems(true);
  assert.deepEqual(again, { checked: 3, needVersion: 0, versioned: 0, needArchivedField: 0, archivedFieldWritten: 0 });
});

test("with every item migrated, the query leaves archived items out", async () => {
  const { listCatalogItems } = await import("../lib/items/server");
  process.env.CATALOG_ARCHIVED_QUERY = "true";
  try {
    assert.deepEqual((await listCatalogItems("biz")).map((item) => item.id), ["legacy"]);
    assert.deepEqual((await listCatalogItems("biz", { includeArchived: true })).map((item) => item.id).sort(), ["legacy", "old-archived"]);
  } finally {
    delete process.env.CATALOG_ARCHIVED_QUERY;
  }
});

test("a new item is saved with archived: false", async () => {
  const { upsertCatalogItem } = await import("../lib/items/server");
  const saved = await upsertCatalogItem("biz", "owner", { name: "Valve", priceAud: 5 });
  assert.equal(fake.table("items").get(saved.id)!.archived, false);
});
