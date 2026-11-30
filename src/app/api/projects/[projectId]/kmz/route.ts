import type { NextRequest } from "next/server";
import { jsonOk } from "@/lib/api-response";
import { listProjectKmzDocuments } from "@/modules/kmz/queries";
import {
  handleKmzRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/kmz/route-helpers";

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

    const overview = await listProjectKmzDocuments(validProjectId);
    return jsonOk(overview, 200);
  } catch (error) {
    return handleKmzRouteError(error, "list project KMZ documents");
  }
}
