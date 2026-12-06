import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  handleReviewDashboardRouteError,
  invalidUuidResponse,
  parseUuidParam,
  updateObservationStatusBodySchema,
} from "@/modules/review-dashboard/route-helpers";
import { updateObservationStatus } from "@/modules/review-dashboard/service";

interface RouteContext {
  params: Promise<{ projectId: string; observationId: string }>;
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  try {
    const { projectId, observationId } = await context.params;
    const validProjectId = parseUuidParam(projectId);
    if (!validProjectId) {
      return invalidUuidResponse("projectId");
    }
    const validObservationId = parseUuidParam(observationId);
    if (!validObservationId) {
      return invalidUuidResponse("observationId");
    }

    const scopeGuard = await enforcePublicProjectScope({
      request,
      projectId: validProjectId,
      mode: "write",
    });
    if (scopeGuard) {
      return scopeGuard;
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonError("Request body must be valid JSON.", 400);
    }

    const parsed = updateObservationStatusBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(
        "Invalid observation status update payload.",
        400,
        formatZodErrors(parsed.error)
      );
    }

    const updated = await updateObservationStatus(
      getDb(),
      validProjectId,
      validObservationId,
      parsed.data
    );
    return jsonOk(updated, 200);
  } catch (error) {
    return handleReviewDashboardRouteError(error, "update observation status");
  }
}
