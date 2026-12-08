import { z } from "zod";
import { requireCallCenterAgent } from "@/lib/callcenter/auth";
import { commandCentreBackendUrl } from "@/lib/commandCentreBackendUrl";
import { fetchRecordingAudio, recordingConfig, recordingFileForGrant } from "@/lib/ai/calls/recordings";
import { findSalesRecording, salesRecordingContext } from "@/lib/sales/recordings";
import { consumeRateLimits } from "@/lib/security/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const input = z.object({ leadId:z.string().regex(/^[a-f0-9]{64}$/), planId:z.string().regex(/^[a-f0-9]{64}$/), grant:z.string().max(3000).optional() }).strict();
const json = (body: unknown, status = 200) => Response.json(body, { status, headers:{"Cache-Control":"no-store"} });

export async function POST(request: Request) {
  const access = await requireCallCenterAgent(request);
  if (!access.ok) return json({error:access.error}, access.status);
  if (!access.isSuperAdmin) return json({error:"Super-admin access required."}, 403);
  if (!await consumeRateLimits([{ key:"sales-recordings", limit:30, windowMs:60000 }])) return json({error:"Too many recording requests. Try again in a minute."},429);
  const body = input.safeParse(await request.json().catch(() => null));
  if (!body.success) return json({error:"Invalid Sales call."}, 400);
  const config = recordingConfig();
  if (!config) return json({error:"Yeastar recording credentials and recording trunks must be configured on Trade."}, 503);
  const {leadId, planId, grant} = body.data;
  const scope = `sales:${leadId}:${planId}`;
  try {
    if (grant) {
      const file = recordingFileForGrant(config, scope, grant);
      if (!file) return json({error:"Recording access expired. Check the recording again."}, 404);
      return await fetchRecordingAudio(config, file);
    }
    const base = commandCentreBackendUrl(process.env.COMMAND_CENTRE_BACKEND_URL ?? process.env.NEXT_PUBLIC_COMMAND_CENTRE_BACKEND_URL, process.env.NODE_ENV !== "production");
    const response = await fetch(`${base}/sales/trade/leads/${leadId}/call-plans/${planId}/recording-context`, {
      headers:{Authorization:request.headers.get("authorization")!}, cache:"no-store", redirect:"error", signal:AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => null);
      const knownErrors: Record<string, string> = {
        BRIDGE_NOT_CONFIGURED: "Configure AI_SALES_TRADE_BRIDGE_URL and AI_SALES_TRADE_CONTROL_SECRET in Command Center, then restart it. For a local HTTP tunnel also set AI_SALES_ALLOW_HTTP_FOR_LOCAL_TEST=true.",
        BRIDGE_UNAVAILABLE: "Command Center cannot check Sales call timing. Check the bridge connection and matching Sales control secrets.",
        CALL_BINDING_INVALID: "The bridge receipt does not match this Sales call. Verify the updated bridge is deployed and the lead phone has not changed.",
        NOT_CONFIGURED: "Command Center Sales configuration is incomplete. Check its server logs and configuration.",
      };
      const code = typeof failure?.code === "string" ? failure.code : "";
      return json({error:knownErrors[code] ?? (response.status === 404 ? "Sales call or recording API is unavailable. Verify the call and deploy the updated Command Center backend." : "Could not verify this Sales call. Check Command Center's configuration and logs."), ...(code in knownErrors ? {code} : {})}, response.status === 401 || response.status === 403 ? response.status : 503);
    }
    const result = await response.json();
    if (!result.context) return json({recording:null, reason:result.reason || "Recording is not available yet."});
    const context = salesRecordingContext.parse(result.context);
    if (context.leadId !== leadId || context.planId !== planId) return json({error:"Sales call identity mismatch."}, 502);
    let reason = "No unique matching Yeastar recording is available yet.";
    const recording = await findSalesRecording(config, context, scope, value => { reason = value; });
    return json({recording, reason:recording ? null : reason});
  } catch { return json({error:"Could not retrieve this Sales recording. Check Yeastar connectivity and permissions."}, 502); }
}
