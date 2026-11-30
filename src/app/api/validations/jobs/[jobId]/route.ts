import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { jsonOk } from "@/lib/api-response";
import {
  handleValidationRouteError,
  invalidUuidResponse,
  parseRequiredProjectIdQuery,
  parseUuidParam,
} from "@/modules/validation/route-helpers";
import { getValidationJobById } from "@/modules/validation/service";

interface RouteContext {
  params: Promise<{ jobId: string }>;
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { jobId } = await context.params;
    const validId = parseUuidParam(jobId);
    if (!validId) {
      return invalidUuidResponse("jobId");
    }

    const scopedProject = parseRequiredProjectIdQuery(request);
    if (!scopedProject.ok) {
      return scopedProject.response;
    }

    const result = await getValidationJobById(
      getDb(),
      validId,
      scopedProject.projectId
    );
    return jsonOk(result, 200);
  } catch (error) {
    return handleValidationRouteError(error, "get validation job");
  }
}
