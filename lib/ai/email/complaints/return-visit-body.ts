import { z } from "zod";

/** What POST /api/ai/email/complaints/[caseId]/return-visit accepts. Here so it can be tested. */
export const returnVisitBodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview"), ownerConfirmsOurWork: z.boolean().optional() }).strict(),
  z.object({
    action: z.literal("offer"),
    ownerConfirmsOurWork: z.boolean(),
    chosen: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), startTime: z.string().regex(/^\d{2}:\d{2}$/) }).strict()).min(1).max(2),
  }).strict(),
  z.object({ action: z.literal("link"), jobId: z.string().min(1).max(100) }).strict(),
  /** Books the time the customer picked from the offer (no-charge visits only). */
  z.object({ action: z.literal("book"), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), startTime: z.string().regex(/^\d{2}:\d{2}$/) }).strict(),
]);
