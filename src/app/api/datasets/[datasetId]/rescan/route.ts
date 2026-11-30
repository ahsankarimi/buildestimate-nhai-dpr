import type { NextRequest } from "next/server";
import { jsonOk } from "@/lib/api-response";
import {
  handleDatasetRouteError,
  invalidUuidResponse,
  parseRequiredProjectIdQuery,
  parseUuidParam,
} from "@/modules/datasets/route-helpers";
import { rescanProjectDataset } from "@/modules/datasets/service";

interface RouteContext {
  params: Promise<{ datasetId: string }>;
}

export async function POST(request: NextRequest, context: RouteContext) {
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

    const detail = await rescanProjectDataset(
      scopedProject.projectId,
      validDatasetId
    );
    return jsonOk(detail, 200);
  } catch (error) {
    return handleDatasetRouteError(error, "rescan dataset manifest");
  }
}
