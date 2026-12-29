import {
  computeDocumentTotals,
  formatQuoteMoney,
  type GstPricingMode,
} from "@/lib/quotations/document";
import type { QuotationLineItem } from "@/lib/quotations/types";

/**
 * Largest gap allowed between the total a device sends and the server's own
 * sum of the lines. It covers cent rounding between the web and the app; a
 * wrong discount, GST rate or line price is far bigger.
 */
export const DOCUMENT_TOTAL_TOLERANCE_AUD = 0.05;

/** A total already saved on the quotation or invoice the device is editing. */
export type StoredDocumentTotal = {
  totalAud: unknown;
  gstAud?: unknown;
};

export type DocumentTotalsCheck =
  | {
      ok: true;
      subtotalAud: number;
      gstAud: number;
      /** The total to save: the one sent when it checks out, else the server's. */
      totalAud: number;
      /** The server's own total, for logs and tests. */
      computedTotalAud: number;
    }
  | { ok: false; status: 400; error: string };

const cents = (value: number) => Math.round(value * 100) / 100;
const near = (a: number, b: number, tolerance: number) =>
  Math.abs(a - b) <= tolerance + 1e-9;
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function reject(error: string): DocumentTotalsCheck {
  return { ok: false, status: 400, error };
}

/**
 * Checks the total (and GST, for invoices) a device sends against the line
 * items, discount and GST mode in the same request, using the same maths the
 * web and app use for the preview (`computeDocumentTotals`). The device's
 * figures are a preview only: a total that doesn't add up is refused rather
 * than saved or quietly replaced.
 *
 * `stored` lists totals already on file (the source quotation, or the
 * invoice being edited). The web keeps those on purpose for older documents
 * whose saved total differs from a fresh sum by a few cents, so a sent total
 * that equals one of them is accepted too.
 */
export function checkDocumentTotals(input: {
  lineItems: QuotationLineItem[];
  discountAud?: number | null;
  gstPricing?: GstPricingMode | null;
  totalAud?: number | null;
  gstAud?: number | null;
  stored?: StoredDocumentTotal[];
}): DocumentTotalsCheck {
  for (const item of input.lineItems) {
    if (finite(item.gstPercent) && (item.gstPercent < 0 || item.gstPercent > 100)) {
      return reject(`"${item.name}" has a GST rate outside 0–100%.`);
    }
    if (
      finite(item.discountPercent) &&
      (item.discountPercent < 0 || item.discountPercent > 100)
    ) {
      return reject(`"${item.name}" has a discount outside 0–100%.`);
    }
    if (finite(item.quantity) && item.quantity < 0) {
      return reject(`"${item.name}" has a quantity below zero.`);
    }
  }

  const computed = computeDocumentTotals({
    lineItems: input.lineItems.map((item) => ({
      name: item.name,
      quantity: 1,
      rateAud: item.priceAud,
      discountPercent: 0,
      gstPercent: finite(item.gstPercent) ? item.gstPercent : 0,
      amountAud: item.priceAud,
    })),
    discountAud: finite(input.discountAud) ? Math.max(0, input.discountAud) : 0,
    gstPricing: input.gstPricing === "inclusive" ? "inclusive" : "exclusive",
  });

  const stored = (input.stored ?? []).filter((entry) => finite(entry.totalAud));
  const sentTotal = input.totalAud;
  let totalAud = computed.totalAud;

  if (finite(sentTotal)) {
    if (sentTotal < 0) return reject("The total can't be below zero.");
    if (near(sentTotal, computed.totalAud, DOCUMENT_TOTAL_TOLERANCE_AUD)) {
      totalAud = cents(sentTotal);
    } else if (
      stored.some((entry) => near(sentTotal, entry.totalAud as number, 0.01))
    ) {
      totalAud = cents(sentTotal);
    } else {
      return reject(
        `The total ${formatQuoteMoney(sentTotal)} doesn't match the line items ` +
          `(${formatQuoteMoney(computed.totalAud)}). Refresh and try again.`,
      );
    }
  }

  let gstAud = computed.gstAud;
  const sentGst = input.gstAud;
  if (finite(sentGst)) {
    const matchesComputed = near(sentGst, computed.gstAud, DOCUMENT_TOTAL_TOLERANCE_AUD);
    const matchesStored = stored.some(
      (entry) => finite(entry.gstAud) && near(sentGst, entry.gstAud, 0.01),
    );
    if (sentGst < 0 || sentGst > totalAud + 0.01 || (!matchesComputed && !matchesStored)) {
      return reject(
        `The GST ${formatQuoteMoney(sentGst)} doesn't match the line items ` +
          `(${formatQuoteMoney(computed.gstAud)}). Refresh and try again.`,
      );
    }
    gstAud = cents(sentGst);
  }

  return {
    ok: true,
    subtotalAud: computed.subtotalAud,
    gstAud,
    totalAud,
    computedTotalAud: computed.totalAud,
  };
}
