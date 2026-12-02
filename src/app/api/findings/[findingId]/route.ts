import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  handleValidationRouteError,
  invalidUuidResponse,
  parseRequiredProjectIdQuery,
  parseUuidParam,
} from "@/modules/validation/route-helpers";
import { getFindingDetails } from "@/modules/validation/service";

interface RouteContext {
  params: Promise<{ findingId: string }>;
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { findingId } = await context.params;
    const validId = parseUuidParam(findingId);
    if (!validId) {
      return invalidUuidResponse("findingId");
    }

    const scopedProject = parseRequiredProjectIdQuery(request);
    if (!scopedProject.ok) {
      return scopedProject.response;
    }

    const scopeGuard = await enforcePublicProjectScope({
      request,
      projectId: scopedProject.projectId,
      mode: "read",
    });
    if (scopeGuard) {
      return scopeGuard;
    }

    const result = await getFindingDetails(
      getDb(),
      validId,
      scopedProject.projectId
    );
    return jsonOk(result, 200);
  } catch (error) {
    return handleValidationRouteError(error, "get finding details");
  }
}
