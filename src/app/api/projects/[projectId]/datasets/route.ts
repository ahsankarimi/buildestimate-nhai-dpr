import type { NextRequest } from "next/server";
import { jsonOk } from "@/lib/api-response";
import {
  handleDatasetRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/datasets/route-helpers";
import { listProjectDatasets } from "@/modules/datasets/service";

interface RouteContext {
  params: Promise<{ projectId: string }>;
}

export async function GET(_request: NextRequest, context: RouteContext) {
  try {
    const { projectId } = await context.params;
    const validProjectId = parseUuidParam(projectId);
    if (!validProjectId) {
      return invalidUuidResponse("projectId");
    }

    const result = await listProjectDatasets(validProjectId);
    return jsonOk(result, 200);
  } catch (error) {
    return handleDatasetRouteError(error, "list project datasets");
  }
}
