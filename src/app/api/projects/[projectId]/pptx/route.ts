import type { NextRequest } from "next/server";
import { jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import { listProjectPptxPresentations } from "@/modules/pptx/queries";
import {
  handlePptxRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/pptx/route-helpers";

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

    const overview = await listProjectPptxPresentations(validProjectId);
    return jsonOk(overview, 200);
  } catch (error) {
    return handlePptxRouteError(error, "list project PPTX presentations");
  }
}
