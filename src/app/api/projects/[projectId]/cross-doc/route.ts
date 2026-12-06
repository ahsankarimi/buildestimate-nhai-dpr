import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  handleCrossDocRouteError,
  invalidUuidResponse,
  overviewQuerySchema,
  parseUuidParam,
} from "@/modules/cross-doc/route-helpers";
import { listProjectCrossDocOverview } from "@/modules/cross-doc/service";

interface RouteContext {
  params: Promise<{ projectId: string }>;
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { projectId } = await context.params;
    const validId = parseUuidParam(projectId);
    if (!validId) {
      return invalidUuidResponse("projectId");
    }

    const scopeGuard = await enforcePublicProjectScope({
      request,
      projectId: validId,
      mode: "read",
    });
    if (scopeGuard) {
      return scopeGuard;
    }

    const searchParams = new URL(request.url).searchParams;
    const parsedQuery = overviewQuerySchema.safeParse({
      jobId: searchParams.get("jobId") ?? undefined,
      classification: searchParams.get("classification") ?? undefined,
      offset: searchParams.get("offset") ?? undefined,
      limit: searchParams.get("limit") ?? undefined,
    });

    if (!parsedQuery.success) {
      return jsonError(
        "Invalid cross-document overview query parameters.",
        400,
        formatZodErrors(parsedQuery.error)
      );
    }

    const overview = await listProjectCrossDocOverview(
      getDb(),
      validId,
      parsedQuery.data
    );
    return jsonOk(overview, 200);
  } catch (error) {
    return handleCrossDocRouteError(error, "list cross-document overview");
  }
}
