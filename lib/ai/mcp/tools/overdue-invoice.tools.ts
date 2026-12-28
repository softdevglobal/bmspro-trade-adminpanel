import "server-only";

import { renderEmail } from "@/lib/email/layout";
import { sendEmail } from "@/lib/email/zeptomail";
import {
  claimOverdueInvoiceReminder,
  listOverdueInvoicePage,
  prepareInvoiceEmailDocument,
  recordOverdueCustomerReminderSent,
} from "@/lib/invoices/server";
import { getBusinessProfile, type BusinessMemberAuth } from "@/lib/onboarding/server";
import { platformTodayIso } from "@/lib/platform/timezone";

export async function listOverdueInvoices(auth: BusinessMemberAuth, cursor?: string) {
  const profile = await getBusinessProfile(auth.businessId);
  return listOverdueInvoicePage(auth.businessId, profile?.timezone, cursor);
}

export async function notifyOverdueInvoice({ businessId }: Pick<BusinessMemberAuth, "businessId">, invoiceId: string) {
  const profile = await getBusinessProfile(businessId);
  const now = new Date();
  const reminderDate = platformTodayIso(now, profile?.timezone);
  const claim = await claimOverdueInvoiceReminder({
    businessId, invoiceId, now,
    timeZone: profile?.timezone, date: reminderDate,
  });
  if (!claim) return { status: "NOT_OVERDUE_OR_NOT_FOUND" };

  const { invoice, outstandingAud, customer: customerEmail } = claim;
  const invoiceCode = invoice.invoiceCode || invoice.id;
  const amount = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(outstandingAud);
  const sendReminder = async (to: string | null, skipped: string) => {
    if (!to) return skipped;
    try {
      const document = await prepareInvoiceEmailDocument(invoice, profile);
      if (!document?.pdfBytes?.length) return "UNCONFIRMED";
      const bank = profile?.bankTransferDetails;
      const details = [{ label: "Invoice", value: invoiceCode }, { label: "Due date", value: invoice.dueDate }];
      if (bank) {
        details.push(
          { label: "Bank", value: bank.bankName },
          { label: "Account name", value: bank.businessName },
          { label: "BSB", value: bank.bsb },
          { label: "Account number", value: bank.accountNumber },
          { label: "Transfer reference", value: invoiceCode },
        );
      }
      const sent = await sendEmail({
        sender: "request", to, subject: `Overdue invoice ${invoiceCode}`,
        attachments: document?.pdfBytes ? [{
          content: document.pdfBytes.toString("base64"),
          mimeType: "application/pdf",
          name: document.fileName,
        }] : undefined,
        htmlBody: renderEmail({
          title: "Your invoice is overdue",
          tone: "warning",
          body: (bank || document?.payUrl
              ? "This is a reminder that payment is overdue. You can pay using the options below. A copy of your invoice is attached."
              : "This is a reminder that payment is overdue. A copy of your invoice is attached. Please contact the business for payment instructions."),
          details,
          highlight: amount,
          highlightLabel: "Outstanding balance",
          ctaUrl: document?.payUrl,
          ctaLabel: "Pay invoice",
          businessName: profile?.businessName,
        }),
      });
      if (sent) {
        await recordOverdueCustomerReminderSent(businessId, invoiceId, reminderDate).catch(() => {
          console.error("[overdue-invoice] Could not record sent reminder", { invoiceId });
        });
      }
      return sent ? "SENT" : "UNCONFIRMED";
    } catch {
      return "UNCONFIRMED";
    }
  };
  const customer = await sendReminder(customerEmail, claim.customerStatus);
  return { invoiceId, customer };
}
