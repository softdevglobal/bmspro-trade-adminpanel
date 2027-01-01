# C04 NDIS claims and payer invoices

Trade now has one claim record per completed NDIS visit. It validates the actual local service date, delivery interval, approved visit evidence, active scope, CarePlus registration snapshot, signed catalogue and finance attestations before approval.

## Payer routes

- **NDIA-managed:** export a myplace bulk payment CSV, then upload it in the portal. The portal upload is not a payment confirmation.
- **Plan-managed:** create and email an invoice to the plan manager. The official NDIA guidance directs providers to invoice the plan manager, who then submits the claim.
- **Self-managed:** create and email an invoice to the participant. Record a receipt only after checking the payer or bank statement.
- **Private pay:** remains outside the NDIS public-funding export.

## NDIA bulk export and portal results

The export uses the field names and rules documented in the December 2026 NDIA bulk payment request guide. It includes registration number, participant NDIS number, service dates, support item, claim reference, hours, unit price, GST code, and the documented optional fields. Files use a 20-character-safe filename and the portal requires a matching file reference. Export is limited to 50 claim lines per transaction so the claim and export-batch state can be committed together.

After upload, the owner can import the portal’s Uploaded Bulk Payment File results CSV. `SUCCESSFUL` means the portal accepted the request for further processing, not that it was paid. Rejected lines move to review with instructions to inspect the portal rejection detail. A Payment Summary CSV joins by Payment Request Number and records the paid date and amount. Repeated imports are idempotent. If upload outcome is unclear, mark it unknown and check myplace before attempting another upload.

## Payer invoices and receipts

Approved plan-managed and self-managed lines produce a Trade invoice PDF and make one email attempt to the recorded recipient. An existing invoice is not emailed again by the issue action; it can be downloaded again from the claim. Payment entry requires a date, amount and bank or payer reference. Partial payments remain part paid; an overpayment becomes a finance review.

## Deadline alerts

The daily `/api/cron/ndis-claim-deadlines` job creates deduplicated in-app finance reminders at 30, 60, 75 and 85 days and an overdue reminder after day 90. It does not email participants.

## Release configuration

- Set `NDIS_CLAIMS_ENABLED=true` for the server API and `NEXT_PUBLIC_NDIS_CLAIMS_ENABLED=true` to show the navigation entry.
- Set `NDIS_CLAIMS_PII_KEY` to a base64-encoded 32-byte key. Participant NDIS numbers are encrypted with AES-256-GCM; the key is never stored in Firestore. Back it up with deployment secrets because existing participant values cannot be decrypted without it.
- Set `ndisClaimsFinanceApproved: true` on the business record only after finance approves the workflow.
- In Claim Preparation, save the provider’s NDIA registration number and 11-digit ABN.
- Configure `CRON_SECRET` and the Vercel schedule for deadline reminders.

The public NDIA guide documents the fields, but its actual downloadable template is only available inside the provider portal. Before production bulk uploads, compare the generated header row with the current portal template and add a fixture from that template. NDIA submission itself remains a manual portal action because Trade has no authorised provider-portal connection.

## Official sources

- [NDIA: Bulk payment request self-help guide for providers](https://ndis.gov.au/sites/default/files/documents/2026-12/Bulk-payment-request-self-help-guide-for-providers.pdf)
- [NDIA: Guide to getting paid](https://www.ndis.gov.au/providers/pricing-and-payments/payments/guide-getting-paid)
- [NDIA: How to make a payment request](https://www.ndis.gov.au/providers/pricing-and-payments/payments/how-make-payment-request)
