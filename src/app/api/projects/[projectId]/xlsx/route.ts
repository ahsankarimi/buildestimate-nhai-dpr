import type { NextRequest } from "next/server";
import { jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import { listProjectXlsxWorkbooks } from "@/modules/xlsx/ingestion-service";
import {
  handleXlsxRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/xlsx/route-helpers";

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

    const overview = await listProjectXlsxWorkbooks(validProjectId);
    return jsonOk(overview, 200);
  } catch (error) {
    return handleXlsxRouteError(error, "list project XLSX workbooks");
  }
}
