/** Stable Storage object path for the generated PDF attached to a quotation. */
export function quotationPdfObjectPath(
  businessId: string,
  inspectionRequestId: string,
  quotationId: string,
): string {
  const requestPart = inspectionRequestId.trim() || "general";
  return `quotations/${businessId}/${requestPart}/pdf/${quotationId}.pdf`;
}
