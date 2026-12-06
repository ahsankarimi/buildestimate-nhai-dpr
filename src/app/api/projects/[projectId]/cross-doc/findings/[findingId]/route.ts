import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  handleCrossDocRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/cross-doc/route-helpers";
import { getCrossDocFindingDetail } from "@/modules/cross-doc/service";

interface RouteContext {
  params: Promise<{ projectId: string; findingId: string }>;
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { projectId, findingId } = await context.params;
    const validProjectId = parseUuidParam(projectId);
    if (!validProjectId) {
      return invalidUuidResponse("projectId");
    }
    const validFindingId = parseUuidParam(findingId);
    if (!validFindingId) {
      return invalidUuidResponse("findingId");
    }

    const scopeGuard = await enforcePublicProjectScope({
      request,
      projectId: validProjectId,
      mode: "read",
    });
    if (scopeGuard) {
      return scopeGuard;
    }

    const detail = await getCrossDocFindingDetail(
      getDb(),
      validProjectId,
      validFindingId
    );
    return jsonOk(detail, 200);
  } catch (error) {
    return handleCrossDocRouteError(error, "get cross-document finding detail");
  }
}
