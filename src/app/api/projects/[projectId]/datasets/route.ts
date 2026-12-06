import type { NextRequest } from "next/server";
import { jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  handleDatasetRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/datasets/route-helpers";
import { listProjectDatasets } from "@/modules/datasets/service";

interface RouteContext {
  params: Promise<{ projectId: string }>;
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { projectId } = await context.params;
    const validProjectId = parseUuidParam(projectId);
    if (!validProjectId) {
      return invalidUuidResponse("projectId");
    }

    const scopeGuard = await enforcePublicProjectScope({
      request,
      projectId: validProjectId,
      mode: "read",
    });
    if (scopeGuard) {
      return scopeGuard;
    }

    const result = await listProjectDatasets(validProjectId);
    return jsonOk(result, 200);
  } catch (error) {
    return handleDatasetRouteError(error, "list project datasets");
  }
}
