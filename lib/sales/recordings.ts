import "server-only";
import { z } from "zod";
import { phoneComparisonKey } from "@/lib/users/phone-uniqueness";
import { issueGrant, pbxQuery, recordingConfig, withToken } from "@/lib/ai/calls/recordings";

export const salesRecordingContext = z.object({
  leadId: z.string().regex(/^[a-f0-9]{64}$/), planId: z.string().regex(/^[a-f0-9]{64}$/),
  callId: z.string().uuid(), phone: z.string().regex(/^\+[1-9]\d{6,14}$/),
  callerId: z.string().regex(/^\+?\d{6,15}$/), dialPrefix: z.string().regex(/^\d{0,6}$/),
  answeredAt: z.number().int().nonnegative(), endedAt: z.number().int().nonnegative(),
}).refine(value => value.endedAt >= value.answeredAt && value.endedAt - value.answeredAt <= 24 * 3600_000);

/** Same conservative CDR checks as owner callbacks; ambiguous recordings are never released. */
export async function findSalesRecording(config: NonNullable<ReturnType<typeof recordingConfig>>, context: z.infer<typeof salesRecordingContext>, scope: string, onUnavailable: (reason: string) => void = () => {}) {
  const unavailable = (reason: string) => { onUnavailable(reason); return null; };
  const start = context.answeredAt / 1000, duration = (context.endedAt - context.answeredAt) / 1000;
  const result = await withToken(config, token => pbxQuery(config, "cdr/search", token, {
    start_time: String(Math.floor(start) - 35), end_time: String(Math.ceil(start) + 3),
    status: "ANSWERED", page: "1", page_size: "50",
  }));
  if (!Array.isArray(result.data)) return unavailable("Yeastar returned an unexpected CDR response.");
  if (Number(result.total_number) > 50) return unavailable("Too many CDRs in this call's time window to identify its recording safely.");
  const rows = result.data as Record<string, unknown>[];
  if (!rows.length) return unavailable("Yeastar has no answered CDR in this call's time window yet. Check the CDR time and allow time for processing.");
  const destinationRows = rows.filter(row => {
    const number = typeof row.call_to_number === "string" ? row.call_to_number.replace(/\D/g, "") : "";
    const destination = phoneComparisonKey(context.phone);
    const sameNumber = phoneComparisonKey(number) === destination ||
      (!!context.dialPrefix && number.startsWith(context.dialPrefix) && phoneComparisonKey(number.slice(context.dialPrefix.length)) === destination);
    return row.call_type === "Outbound" && row.disposition === "ANSWERED" && sameNumber;
  });
  if (!destinationRows.length) return unavailable("No answered outbound Yeastar CDR matches the Sales destination in this time window.");
  const trunkRows = destinationRows.filter(row => typeof row.dst_trunk === "string" && config.trunks.includes(row.dst_trunk));
  if (!trunkRows.length) return unavailable("The Sales call used a trunk outside YEASTAR_RECORDING_TRUNKS. Check the outbound trunk in Yeastar CDR.");
  const callerRows = trunkRows.filter(row => typeof row.dod_number === "string" && phoneComparisonKey(row.dod_number) === phoneComparisonKey(context.callerId));
  if (!callerRows.length) return unavailable("Yeastar's actual outbound caller ID differs from the Sales caller ID. Check Yeastar caller ID overrides and BMSPRO_SALES_TRADE_CALLER_ID.");
  const timingRows = callerRows.filter(row => typeof row.timestamp === "number" && typeof row.ring_duration === "number" && Math.abs(row.timestamp + row.ring_duration - start) <= 2);
  if (!timingRows.length) return unavailable("The Yeastar answer time does not match the bridge timing. Check server clocks and the CDR timestamps.");
  const matches = timingRows.filter(row => typeof row.talk_duration === "number" && Math.abs(row.talk_duration - duration) <= 3);
  if (!matches.length) return unavailable("The Yeastar call duration does not match the bridge duration. The call may still be finalising or its media ended early.");
  if (matches.length !== 1) return unavailable("Multiple Yeastar CDRs match this Sales call; recording access is withheld.");
  const file = z.string().regex(/^[a-zA-Z0-9_.-]{1,240}\.(wav|mp3)$/i).safeParse(matches[0].record_file);
  if (!file.success) return unavailable("The matching Yeastar call has no supported recording file yet. Confirm outbound recording is enabled and wait for processing.");
  if (rows.some(row => row.call_type === "Inbound" && row.record_file === file.data)) return unavailable("This recording is also attached to an inbound CDR and cannot be safely assigned to Sales.");
  return { grant: issueGrant(config, scope, file.data), duration: Math.round(duration), startedAt: context.answeredAt };
}
