/**
 * Makes the catalogue import CSV from the official NDIS support catalogue
 * workbook (R01 page 8), then checks it with the real importer before you
 * upload it. Reads only the original .xlsx; never writes over a file.
 *
 *   npm run -s catalogue:xlsx-to-csv -- <workbook.xlsx> <output.csv>
 *
 * Prints the workbook SHA-256 (and whether it is the 9 December 2026 source),
 * the rows per sheet, the CSV SHA-256 and what the import would say. Enter the
 * two SHA-256 values and the row count on the admin catalogue page.
 */

import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

import { importNdisCatalogueCsv } from "@/lib/care-funding/catalogue-import";
import { catalogueWorkbookToCsv } from "@/lib/care-funding/catalogue-workbook";
import { knownCatalogueSource } from "@/lib/care-funding/known-sources";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function main() {
  const [input, output] = process.argv.slice(2);
  if (!input || !output || !/\.xlsx$/i.test(input) || !/\.csv$/i.test(output)) {
    console.error("Usage: npm run -s catalogue:xlsx-to-csv -- <workbook.xlsx> <output.csv>");
    process.exit(2);
  }
  const workbook = new Uint8Array(await readFile(input));
  const workbookSha = sha256(workbook);
  const known = knownCatalogueSource(workbookSha);
  console.log(`Workbook SHA-256: ${workbookSha}`);
  console.log(known ? `  This is the ${known.label}.` : "  Not a source BMS knows. The import will not run the 9 December checks.");

  const converted = await catalogueWorkbookToCsv(workbook);
  if (!converted.ok) {
    console.error("Could not make the CSV:");
    for (const issue of converted.issues) console.error(`  - ${issue}`);
    process.exit(1);
  }
  const total = Object.values(converted.sheetCounts).reduce((sum, count) => sum + count, 0);
  console.log(`Rows: ${Object.entries(converted.sheetCounts).map(([sheet, count]) => `${sheet} ${count}`).join(", ")} (total ${total})`);
  const blanks = Object.entries(converted.blankRows).filter(([, count]) => count > 0);
  if (blanks.length) console.log(`Empty rows skipped: ${blanks.map(([sheet, count]) => `${sheet} ${count}`).join(", ")}`);
  if (converted.skippedSheets.length) console.log(`Other sheets not read: ${converted.skippedSheets.join(", ")}`);
  console.log(`Columns (${converted.headers.length}): ${converted.headers.join(" | ")}`);

  const csv = new TextEncoder().encode(converted.csv);
  const csvSha = sha256(csv);
  await writeFile(output, csv, { flag: "wx" }); // refuses to overwrite
  console.log(`CSV written: ${output}`);
  console.log(`CSV SHA-256: ${csvSha}`);

  // Dry run with the real importer: nothing is stored.
  const check = importNdisCatalogueCsv(csv, {
    expectedSha256: csvSha,
    expectedRowCount: total,
    expectedSheetCounts: converted.sheetCounts,
    sourceWorkbookSha256: workbookSha,
  });
  if (!check.ok) {
    console.log("Import check: REFUSED");
    for (const issue of check.issues.slice(0, 30)) console.log(`  - ${issue}`);
    process.exit(1);
  }
  console.log(`Import check: would import ${check.rows.length} rows; ${check.errorRowCount} with problems, ${check.quarantinedCount} quarantined, ${check.warningCount} warnings.`);
  for (const row of check.rows.filter((item) => item.issues.length).slice(0, 20)) {
    console.log(`  - ${row.sheet} row ${row.sourceRow} (${row.code || "no code"}): ${row.issues.join(" ")}`);
  }
  if (check.unusedHeaders.length) console.log(`Columns kept but not read: ${check.unusedHeaders.join(", ")}`);
  if (check.sourceCheck) for (const line of check.sourceCheck.checks) console.log(`  ✓ ${line}`);
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exit(1);
});
