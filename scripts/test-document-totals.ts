import assert from "node:assert/strict";
import test from "node:test";

import {
  computeDocumentTotals,
  computeQuotationLineAmounts,
} from "../lib/quotations/document";
import { checkDocumentTotals } from "../lib/quotations/document-check";
import type { QuotationLineItem } from "../lib/quotations/types";

const lines: QuotationLineItem[] = [
  { name: "Labour", priceAud: 200, quantity: 2, rateAud: 100, gstPercent: 10 },
  { name: "Parts", priceAud: 55.5, quantity: 1, rateAud: 55.5, gstPercent: 10 },
  { name: "Permit", priceAud: 40, quantity: 1, rateAud: 40, gstPercent: 0 },
];

// What the web and the app send: computeDocumentTotals over the same lines.
function previewTotals(
  items: QuotationLineItem[],
  discountAud: number,
  gstPricing: "exclusive" | "inclusive",
) {
  return computeDocumentTotals({
    lineItems: items.map((item) => ({
      name: item.name,
      quantity: item.quantity ?? 1,
      rateAud: item.rateAud ?? item.priceAud,
      discountPercent: item.discountPercent ?? 0,
      gstPercent: item.gstPercent ?? 0,
      amountAud: item.priceAud,
    })),
    discountAud,
    gstPricing,
  });
}

test("the total the web and app work out is accepted, in both GST modes", () => {
  for (const gstPricing of ["exclusive", "inclusive"] as const) {
    for (const discountAud of [0, 12.34, 500]) {
      const preview = previewTotals(lines, discountAud, gstPricing);
      const check = checkDocumentTotals({
        lineItems: lines,
        discountAud,
        gstPricing,
        totalAud: preview.totalAud,
        gstAud: preview.gstAud,
      });
      assert.equal(check.ok, true, `${gstPricing} discount ${discountAud}`);
      if (!check.ok) continue;
      assert.equal(check.totalAud, preview.totalAud);
      assert.equal(check.gstAud, preview.gstAud);
    }
  }
});

test("exclusive GST is added on top; inclusive is not", () => {
  const exclusive = checkDocumentTotals({ lineItems: lines, gstPricing: "exclusive" });
  const inclusive = checkDocumentTotals({ lineItems: lines, gstPricing: "inclusive" });
  assert.ok(exclusive.ok && inclusive.ok);
  // 295.50 of lines, 255.50 of them taxed at 10%.
  assert.equal(exclusive.totalAud, 321.05);
  assert.equal(exclusive.gstAud, 25.55);
  assert.equal(inclusive.totalAud, 295.5);
  assert.equal(inclusive.gstAud, 23.23);
});

test("a few cents of rounding is allowed and the sent total is kept", () => {
  const check = checkDocumentTotals({
    lineItems: lines,
    gstPricing: "exclusive",
    totalAud: 321.07,
  });
  assert.ok(check.ok);
  assert.equal(check.totalAud, 321.07);
  assert.equal(check.computedTotalAud, 321.05);
});

test("a total that doesn't match the lines is refused", () => {
  // GST left off an exclusive quote.
  const noGst = checkDocumentTotals({
    lineItems: lines,
    gstPricing: "exclusive",
    totalAud: 295.5,
  });
  assert.equal(noGst.ok, false);
  if (!noGst.ok) {
    assert.equal(noGst.status, 400);
    assert.match(noGst.error, /\$295\.50.*\$321\.05.*Refresh/);
  }
  // A total changed by hand.
  const tampered = checkDocumentTotals({
    lineItems: lines,
    gstPricing: "exclusive",
    totalAud: 1,
  });
  assert.equal(tampered.ok, false);
  const negative = checkDocumentTotals({
    lineItems: lines,
    gstPricing: "exclusive",
    totalAud: -5,
  });
  assert.equal(negative.ok, false);
});

test("no total sent: the server's own total is used, GST included", () => {
  const check = checkDocumentTotals({
    lineItems: lines,
    discountAud: 20,
    gstPricing: "exclusive",
    totalAud: null,
  });
  assert.ok(check.ok);
  assert.equal(check.totalAud, previewTotals(lines, 20, "exclusive").totalAud);
});

test("GST that doesn't match the lines is refused", () => {
  const check = checkDocumentTotals({
    lineItems: lines,
    gstPricing: "exclusive",
    totalAud: 321.05,
    gstAud: 2,
  });
  assert.equal(check.ok, false);
  const tooBig = checkDocumentTotals({
    lineItems: [{ name: "A", priceAud: 10, gstPercent: 10 }],
    gstPricing: "exclusive",
    totalAud: 11,
    gstAud: 50,
    stored: [{ totalAud: 11, gstAud: 50 }],
  });
  assert.equal(tooBig.ok, false);
});

test("a total already saved on the quote or invoice is accepted", () => {
  // An older quote saved $500.00 where a fresh sum gives $500.20.
  const legacy: QuotationLineItem[] = [
    { name: "Job", priceAud: 454.73, gstPercent: 10 },
  ];
  const fresh = checkDocumentTotals({ lineItems: legacy, gstPricing: "exclusive" });
  assert.ok(fresh.ok);
  assert.equal(fresh.totalAud, 500.2);

  const refused = checkDocumentTotals({
    lineItems: legacy,
    gstPricing: "exclusive",
    totalAud: 500,
  });
  assert.equal(refused.ok, false);

  const kept = checkDocumentTotals({
    lineItems: legacy,
    gstPricing: "exclusive",
    totalAud: 500,
    gstAud: 45.27,
    stored: [{ totalAud: 500 }, { totalAud: 500, gstAud: 45.27 }],
  });
  assert.ok(kept.ok);
  assert.equal(kept.totalAud, 500);
  assert.equal(kept.gstAud, 45.27);

  // Bad stored values are ignored, not trusted.
  const junk = checkDocumentTotals({
    lineItems: legacy,
    gstPricing: "exclusive",
    totalAud: 1,
    stored: [{ totalAud: "1" }, { totalAud: Number.NaN }],
  });
  assert.equal(junk.ok, false);
});

test("line GST and discount rates must be 0–100%", () => {
  for (const bad of [
    { name: "A", priceAud: 10, gstPercent: 150 },
    { name: "A", priceAud: 10, gstPercent: -10 },
    { name: "A", priceAud: 10, discountPercent: 120 },
    { name: "A", priceAud: 10, quantity: -1 },
  ] satisfies QuotationLineItem[]) {
    const check = checkDocumentTotals({ lineItems: [bad] });
    assert.equal(check.ok, false, JSON.stringify(bad));
  }
});

test("a 100% off line keeps the rate entered instead of NaN", () => {
  const amounts = computeQuotationLineAmounts({
    quantity: 2,
    rate: 80,
    discountPercent: 100,
    gstPercent: 10,
    gstPricing: "exclusive",
  });
  assert.equal(amounts.amountAud, 0);
  assert.equal(amounts.listRateAudExGst, 80);
  assert.ok(Number.isFinite(amounts.rateAudExGst));
  // Other discounts are unchanged.
  assert.equal(
    computeQuotationLineAmounts({
      quantity: 1,
      rate: 0.1,
      discountPercent: 15,
      gstPercent: 15,
      gstPricing: "inclusive",
    }).listRateAudExGst,
    0.11,
  );
});
