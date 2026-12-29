/**
 * One-off catalogue migration (R03 LF-09), run by the owner of the deployment, never on a request:
 *  - gives each item saved before document versions existed its first version, so quote lines
 *    pin the document they were issued with (the catalogue listing used to do this on GET);
 *  - writes `archived: false` on items that have no `archived` field, so archived items can be
 *    left out by the query (then set CATALOG_ARCHIVED_QUERY=true).
 *
 * Dry run (counts only, writes nothing):  npm run migrate:catalog-items
 * Apply:                                   npm run migrate:catalog-items -- --apply
 * Safe to run again. Prints counts only, never item data.
 */
import { FieldPath, type QueryDocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "../lib/firebase/admin";
import { ITEM_COLLECTION, ensureCurrentDocumentVersion } from "../lib/items/server";

const PAGE = 300;

export async function migrateCatalogItems(apply: boolean) {
  const counts = { checked: 0, needVersion: 0, versioned: 0, needArchivedField: 0, archivedFieldWritten: 0 };
  let last: QueryDocumentSnapshot | undefined;
  for (;;) {
    let query = adminDb.collection(ITEM_COLLECTION).orderBy(FieldPath.documentId()).limit(PAGE);
    if (last) query = query.startAfter(last);
    const page = await query.get();
    if (page.empty) break;
    for (const doc of page.docs) {
      counts.checked += 1;
      const data = doc.data() ?? {};
      const businessId = typeof data.businessId === "string" ? data.businessId : "";
      const hasDocument = typeof data.documentUrl === "string" && data.documentUrl.length > 0;
      const hasVersion = typeof data.documentVersionId === "string" && data.documentVersionId.length > 0;
      if (businessId && hasDocument && !hasVersion) {
        counts.needVersion += 1;
        if (apply && (await ensureCurrentDocumentVersion(businessId, doc.id))) counts.versioned += 1;
      }
      if (data.archived === undefined) {
        counts.needArchivedField += 1;
        if (apply) {
          // In a transaction, so an item archived meanwhile is never set back to not archived.
          const wrote = await adminDb.runTransaction(async (transaction) => {
            const current = await transaction.get(doc.ref);
            if (!current.exists || current.get("archived") !== undefined) return false;
            transaction.update(doc.ref, { archived: false });
            return true;
          });
          if (wrote) counts.archivedFieldWritten += 1;
        }
      }
    }
    last = page.docs.at(-1);
    if (page.size < PAGE) break;
  }
  return counts;
}

if (process.argv[1]?.endsWith("backfill-catalog-items.ts")) {
  const apply = process.argv.includes("--apply");
  migrateCatalogItems(apply)
    .then((counts) => {
      console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", ...counts }));
      process.exit(0);
    })
    .catch((error: unknown) => {
      console.error("Catalogue migration failed:", error instanceof Error ? error.message : "unknown");
      process.exit(1);
    });
}
