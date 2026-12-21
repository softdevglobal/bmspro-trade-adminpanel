import { requireCallCenterAgent } from "@/lib/callcenter/auth";
import { commandCentreBackendUrl } from "@/lib/commandCentreBackendUrl";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const access = await requireCallCenterAgent(request);
  if (!access.ok) return Response.json({error:access.error},{status:access.status});
  if (!access.isSuperAdmin) return Response.json({error:"Super-admin access required."},{status:403});
  const params = new URL(request.url).searchParams;
  const leadId = params.get("leadId"), planId = params.get("planId");
  if (!/^[a-f0-9]{64}$/.test(leadId ?? "") || !/^[a-f0-9]{64}$/.test(planId ?? "")) return Response.json({error:"Invalid Sales call."},{status:400});
  try {
    const base = commandCentreBackendUrl(process.env.COMMAND_CENTRE_BACKEND_URL ?? process.env.NEXT_PUBLIC_COMMAND_CENTRE_BACKEND_URL,process.env.NODE_ENV !== "production");
    const response = await fetch(`${base}/sales/trade/leads/${leadId}/call-plans/${planId}/transcript`,{headers:{Authorization:request.headers.get("authorization")!},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(15000)});
    const body = await response.json().catch(()=>null);
    if (!response.ok || !body) return Response.json({error:response.status===503 ? "Sales transcript storage is unavailable. Apply add-sales-call-transcripts.sql and restart Command Center." : "Could not load this Sales transcript."},{status:response.status===401||response.status===403?response.status:503});
    return Response.json(body,{headers:{"Cache-Control":"private, no-store"}});
  } catch { return Response.json({error:"Cannot reach Command Center for the Sales transcript."},{status:503}); }
}
