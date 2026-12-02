import type { NextRequest } from "next/server";
import { jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  handleDatasetRouteError,
  invalidUuidResponse,
  parseRequiredProjectIdQuery,
  parseUuidParam,
} from "@/modules/datasets/route-helpers";
import { getProjectDatasetById } from "@/modules/datasets/service";

interface RouteContext {
  params: Promise<{ datasetId: string }>;
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { datasetId } = await context.params;
    const validDatasetId = parseUuidParam(datasetId);
    if (!validDatasetId) {
      return invalidUuidResponse("datasetId");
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

    const detail = await getProjectDatasetById(
      scopedProject.projectId,
      validDatasetId
    );
    return jsonOk(detail, 200);
  } catch (error) {
    return handleDatasetRouteError(error, "get dataset manifest");
  }
}
