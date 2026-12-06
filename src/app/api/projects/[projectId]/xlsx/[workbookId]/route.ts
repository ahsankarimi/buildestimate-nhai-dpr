import type { NextRequest } from "next/server";
import { jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import { getWorkbookDetail } from "@/modules/xlsx/ingestion-service";
import {
  handleXlsxRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/xlsx/route-helpers";

interface RouteContext {
  params: Promise<{ projectId: string; workbookId: string }>;
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { projectId, workbookId } = await context.params;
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

    const validWorkbookId = parseUuidParam(workbookId);
    if (!validWorkbookId) {
      return invalidUuidResponse("workbookId");
    }

    const detail = await getWorkbookDetail(validProjectId, validWorkbookId);
    return jsonOk(detail, 200);
  } catch (error) {
    return handleXlsxRouteError(error, "get XLSX workbook detail");
  }
}
