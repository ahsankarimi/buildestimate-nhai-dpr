import type { NextRequest } from "next/server";
import { jsonOk } from "@/lib/api-response";
import { listProjectXlsxWorkbooks } from "@/modules/xlsx/ingestion-service";
import {
  handleXlsxRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/xlsx/route-helpers";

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

    const overview = await listProjectXlsxWorkbooks(validProjectId);
    return jsonOk(overview, 200);
  } catch (error) {
    return handleXlsxRouteError(error, "list project XLSX workbooks");
  }
}
