import {
  getNdisSetupView,
  isNdisSetupEnabled,
  ndisErrorResponse,
  NdisError,
  resolveNdisActor,
  saveNdisServices,
  saveNdisStep,
  setNdisPath,
} from "@/lib/ndis/server";
import { NDIS_SETUP_STEPS, parseNdisServicesInput, type NdisSetupStep } from "@/lib/ndis/types";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store" };

function respond(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}

function fail(error: unknown) {
  const { status, body } = ndisErrorResponse(error);
  return respond(body, status);
}

function step(value: unknown): NdisSetupStep | undefined {
  return typeof value === "string" && (NDIS_SETUP_STEPS as readonly string[]).includes(value)
    ? (value as NdisSetupStep)
    : undefined;
}

export async function GET(request: Request) {
  try {
    const actor = await resolveNdisActor(request);
    const view = await getNdisSetupView(actor);
    return respond({ ok: true, ...view });
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request) {
  try {
    if (!isNdisSetupEnabled()) throw new NdisError(404, "NDIS setup is not available yet.");
    const actor = await resolveNdisActor(request);
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      throw new NdisError(400, "Invalid request body.");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new NdisError(400, "Invalid request body.");
    }
    switch (body.action) {
      case "set_path": {
        if (body.path !== "ndis" && body.path !== "standard") {
          throw new NdisError(400, "Choose Standard Trade or Set up NDIS with CarePlus.");
        }
        await setNdisPath(actor, body.path);
        break;
      }
      case "save_services": {
        const parsed = parseNdisServicesInput(body.services);
        if (!parsed.ok) throw new NdisError(400, parsed.error);
        await saveNdisServices(actor, parsed.value, {
          step: step(body.step),
          expectedRevision: typeof body.revision === "number" ? body.revision : undefined,
        });
        break;
      }
      case "save_step": {
        const next = step(body.step);
        if (!next) throw new NdisError(400, "Unknown setup step.");
        await saveNdisStep(actor, next);
        break;
      }
      default:
        throw new NdisError(400, "Unknown NDIS setup action.");
    }
    return respond({ ok: true, ...(await getNdisSetupView(actor)) });
  } catch (error) {
    return fail(error);
  }
}
