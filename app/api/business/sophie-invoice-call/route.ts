import { aiCancellationEffective } from "@/lib/ai/package-access";
import {invoiceContactBlock,holdUnverifiedInvoiceCall} from "@/lib/ai/calls/invoice-contact-guard";
import {scheduleInvoiceNoAnswerRetry} from "@/lib/ai/calls/invoice-no-answer-retry";
import {mapInvoiceDoc} from "@/lib/invoices/server";
import {callbackTransportCode} from "@/lib/ai/calls/request-callback";
import {invoiceCallLogMatches} from "@/lib/ai/calls/invoice-follow-up-policy";
import {requireSophieOwner} from "@/lib/ai/owner-call/auth";
import {logAuditEvent} from "@/lib/audit/server";
import { createHash } from "node:crypto";
import { z } from "zod";
import { adminDb } from "@/lib/firebase/admin";
import { CALL_LOGS_COLLECTION, toCallLogDetail } from "@/lib/ai/data/call-logs";
import { INVOICE_CALL_ATTEMPTS_COLLECTION as attempts } from "@/lib/ai/calls/invoice-call-history";
import { callbackResultStatus, callbackState } from "@/lib/ai/calls/callback-state";
import { normalizeInvoiceCallbackNumber } from "@/lib/ai/calls/callback-number";
import { requestSophieCallback } from "@/lib/ai/calls/request-callback";
import { DID_MAPPINGS_COLLECTION, lookupVoiceDidRoute } from "@/lib/ai/data/did-mappings";
import { resolveInvoicePaymentDue } from "@/lib/invoices/payment-due";
import { getBusinessInvoiceByQuotationId } from "@/lib/invoices/server";
import { getBusinessProfile } from "@/lib/onboarding/server";
import { requireBusinessOwner } from "@/lib/onboarding/services/server";
import { consumeRateLimits } from "@/lib/security/rate-limit";
import { phoneComparisonKey } from "@/lib/users/phone-uniqueness";
import { isCustomerCallOptedOut } from "@/lib/ai/calls/call-preferences";

export const maxDuration = 60;
const json = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const invoiceKey = z.string().regex(/^[\w-]{1,128}$/);

export async function GET(request: Request) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const parsed = invoiceKey.safeParse(new URL(request.url).searchParams.get("invoiceId"));
  if (!parsed.success) return json({ error: "Invalid invoice." }, 400);
  try {
    const [invoice, profile, routes, history] = await Promise.all([
      getBusinessInvoiceByQuotationId(auth.businessId, parsed.data),
      getBusinessProfile(auth.businessId),
      adminDb.collection(DID_MAPPINGS_COLLECTION).where("businessId", "==", auth.businessId).where("isActive", "==", true).get(),
      adminDb.collection(attempts).where("businessId", "==", auth.businessId).where("invoiceId", "==", parsed.data).get(),
    ]);
    if (!invoice || !profile?.enabledModules.invoices) return json({ error: "Invoice unavailable." }, 404);
    const rawInvoice=(await adminDb.collection("invoices").doc(parsed.data).get()).data();
    if(rawInvoice?.businessId!==auth.businessId)return json({error:"Invoice unavailable."},404);
    const collectionHold=rawInvoice.sophieCollectionHold?.active?rawInvoice.sophieCollectionHold:null;
    const contactBlock=await invoiceContactBlock(auth.businessId,parsed.data,rawInvoice);
    const recent = history.docs.sort((a, b) => b.get("attemptedAt") - a.get("attemptedAt")).slice(0, 10);
    const logs = recent.length ? await adminDb.collection(CALL_LOGS_COLLECTION).where("businessId", "==", auth.businessId)
      .where("callbackAttemptId", "in", recent.map(doc => doc.id)).get() : null;
    const recentById=new Map(recent.map(doc=>[doc.id,doc.data()]));
    const transcripts = new Map(logs?.docs.filter(doc=>{const attempt=recentById.get(doc.get("callbackAttemptId"));return attempt&&invoiceCallLogMatches(doc.get("callbackAttemptId"),attempt,doc.data());}).map(doc => [doc.get("callbackAttemptId"), toCallLogDetail(doc.id, doc.data())]));
    const callingRoutes = routes.docs.filter(doc => doc.get("callback.callerId")).map(doc => doc.id);
    const destination = normalizeInvoiceCallbackNumber(invoice.customer.phone);
    let unavailableReason: string | null = contactBlock;
    if (contactBlock) {
      unavailableReason=contactBlock;
    } else if (!resolveInvoicePaymentDue(invoice, profile.timezone).isOverdue) {
      unavailableReason = "This invoice must be issued, overdue, and have an outstanding balance.";
    } else if (process.env.AI_SOPHIE_CALLBACK_ENABLED !== "true") {
      unavailableReason = "Enable AI_SOPHIE_CALLBACK_ENABLED in Trade and restart the app.";
    } else if (!profile.sophieInvoiceCallsEnabled) {
      unavailableReason = "The business owner has not enabled Sophie invoice calls in Settings.";
    } else if (!invoice.customer.fullName.trim() || !destination) {
      unavailableReason = "Add a customer name and a supported phone number to this invoice. Use +94 for a Sri Lankan mobile.";
    } else if (!callingRoutes.length) {
      unavailableReason = "Enable Sophie callbacks on this business’s DID in Super Admin → DID mappings.";
    }
    return json({
      collectionHold,
      canResumeHold:collectionHold?.reason!=="wrong_person"||Boolean(destination&&phoneComparisonKey(destination)!==collectionHold.destinationKey),
      routes: callingRoutes,
      canCall: unavailableReason === null,
      unavailableReason,
      destination,
      history: recent.map(doc => {
        const call = transcripts.get(doc.id);
        return { id: doc.id, attemptedAt: doc.get("attemptedAt"), scheduledAt: doc.get("scheduledAt") ?? null,
          source:doc.get("source")??null,
          customerResponse:doc.get("customerResponse")??null,
          status: doc.get("status"), reason: doc.get("reason") ?? null, callId: call?.id ?? null,
          responses: call?.transcript.filter(turn => turn.speaker === "caller").map(turn => turn.text.slice(0, 500)).slice(-6) ?? [] };
      }),
    });
  } catch {
    return json({ error: "Could not load invoice calls." }, 503);
  }
}

export async function POST(request: Request) {
  const auth = await requireBusinessOwner(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (process.env.AI_SOPHIE_CALLBACK_ENABLED !== "true") return json({ error: "AI calls are disabled." }, 503);
  const input = z.object({ invoiceId: invoiceKey, did: z.string().regex(/^\d{6,15}$/), requestId: z.string().uuid() })
    .safeParse(await request.json().catch(() => null));
  if (!input.success) return json({ error: "Choose an invoice and a business number." }, 400);
  const { invoiceId, did, requestId } = input.data;
  if (await aiCancellationEffective(adminDb, auth.businessId)) return json({ error: "AI package expired." }, 403);
  const businessId = auth.businessId;
  try {
    if (!await consumeRateLimits([{ key: `sophie-invoice-call:${businessId}`, limit: 5, windowMs: 60_000 }])) {
      return json({ error: "Too many invoice call requests." }, 429);
    }
    const [invoice, profile, route] = await Promise.all([
      getBusinessInvoiceByQuotationId(businessId, invoiceId),
      getBusinessProfile(businessId),
      lookupVoiceDidRoute(did),
    ]);
    if (!invoice || !profile?.enabledModules.invoices) return json({ error: "Invoice unavailable." }, 404);
    if (!profile.sophieInvoiceCallsEnabled) return json({ error: "Enable AI invoice calls in Business settings first." }, 403);
    if (!resolveInvoicePaymentDue(invoice, profile.timezone).isOverdue) return json({ error: "This invoice is no longer overdue." }, 409);
    if (route.state !== "active" || route.binding.businessId !== businessId || !route.callback) {
      return json({ error: "Choose a business number that has AI callbacks enabled." }, 403);
    }
    const number = normalizeInvoiceCallbackNumber(invoice.customer.phone);
    const customerName = invoice.customer.fullName.trim().slice(0, 120);
    const key = phoneComparisonKey(number);
    if (!number || !key || !customerName || number === did) {
      return json({ error: "The invoice needs a customer name and a supported phone number." }, 422);
    }
    if (await isCustomerCallOptedOut(businessId, number)) return json({ error: "This customer has opted out of AI calls." }, 409);
    const id = createHash("sha256").update(JSON.stringify([businessId, invoiceId, requestId])).digest("hex");
    const ref = adminDb.collection(attempts).doc(id);
    const lease = callbackState(businessId, key);
    const claimed = await adminDb.runTransaction(async tx => {
      const [previous, state, freshInvoice] = await tx.getAll(ref, lease, adminDb.collection("invoices").doc(invoiceId));
      const row=freshInvoice.data();
      if(!row||row.businessId!==businessId||normalizeInvoiceCallbackNumber(String(row.customer?.phone||""))!==number||!resolveInvoicePaymentDue(mapInvoiceDoc(invoiceId,row),profile.timezone).isOverdue||await invoiceContactBlock(businessId,invoiceId,row,tx))return false;
      if (previous.exists || Math.max(state.get("manualLeaseUntil") ?? 0, state.get("leaseUntil") ?? 0) > Date.now()) return false;
      tx.create(ref, { businessId, invoiceId, did, numberKey:key, status: "REQUESTED", attemptedAt: Date.now() });
      tx.set(lease, { manualLeaseId: id, manualLeaseUntil: Date.now() + 60_000 }, { merge: true });
      return true;
    });
    if (!claimed) return json({ error: "A call was already requested for this customer." }, 409);
    let status: string = "UNKNOWN";
    let reason:string|null=null;
    try {
      const response = await requestSophieCallback({ id, did, businessId, number, customerName });
      const result=response.ok?await response.json():null;
      status = response.ok ? callbackResultStatus(result?.status) : response.status < 500 ? "FAILED" : "UNKNOWN";
      if(status==="FAILED"||status==="UNKNOWN")reason=typeof result?.code==="string"&&/^[A-Z0-9_]{1,64}$/.test(result.code)?result.code:response.ok?"Bridge did not confirm the call outcome.":`Bridge returned HTTP ${response.status}.`;
      if (response.status === 404) return json({ error: "Update the voice bridge to enable invoice calls." }, 503);
      return json({ status, attemptId: id });
    } catch(error) {
      reason=`Could not verify the voice bridge response (${callbackTransportCode(error)}).`;
      throw error;
    } finally {
      await adminDb.runTransaction(async tx => {
        const state = await tx.get(lease);
        if(status==="UNKNOWN")await holdUnverifiedInvoiceCall(tx,businessId,invoiceId,id);
        if(status==="NO_ANSWER")await scheduleInvoiceNoAnswerRetry(tx,businessId,invoiceId,id);
        tx.update(ref, { status,reason });
        if (state.get("manualLeaseId") === id && status !== "UNKNOWN") tx.update(lease, { manualLeaseUntil: 0 });
      });
    }
  } catch {
    return json({ error: "Could not verify the invoice call outcome. Check the invoice call history." }, 503);
  }
}

/** Explicit review never changes payment state or places a new call. */
export async function PATCH(request:Request){
  const auth=await requireSophieOwner(request);if(!auth.ok)return json({error:auth.error},auth.status);
  const parsed=z.object({invoiceId:invoiceKey,holdId:z.string().regex(/^[a-f0-9]{64}$/),holdToken:z.string().uuid(),reviewed:z.literal(true)}).strict().safeParse(await request.json().catch(()=>null));
  if(!parsed.success)return json({error:"Review the invoice and customer response before resuming."},400);
  try{
    const ref=adminDb.collection("invoices").doc(parsed.data.invoiceId);
    const changed=await adminDb.runTransaction(async tx=>{
      const [invoice,business]=await tx.getAll(ref,adminDb.collection("businesses").doc(auth.businessId));
      const hold=invoice.get("sophieCollectionHold");
      if(invoice.get("businessId")!==auth.businessId||business.get("ownerUid")!==auth.uid||business.get("isActive")!==true||business.get("status")==="suspended"||!hold?.active||hold.id!==parsed.data.holdId||hold.reviewToken!==parsed.data.holdToken)return false;
      if(hold.reason==="wrong_person"&&(!normalizeInvoiceCallbackNumber(String(invoice.get("customer")?.phone||""))||phoneComparisonKey(normalizeInvoiceCallbackNumber(String(invoice.get("customer")?.phone||"")))===hold.destinationKey))return false;
      tx.update(ref,{sophieCollectionHold:{...hold,active:false,reviewedAt:Date.now(),reviewedBy:auth.uid}});return true;
    });
    if(!changed)return json({error:"The review record changed. Refresh before resuming."},409);
    await logAuditEvent({businessId:auth.businessId,category:"integration",action:"voice.invoice_follow_up.resumed",actor:{uid:auth.uid,role:"owner",email:auth.email??null,name:null},source:"admin_panel",summary:"Owner reviewed and resumed invoice follow-ups.",targetId:parsed.data.invoiceId,metadata:{holdId:parsed.data.holdId}});
    return json({ok:true});
  }catch{return json({error:"Could not confirm the review. Refresh invoice call history."},503);}
}
