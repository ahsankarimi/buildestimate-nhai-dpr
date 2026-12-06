import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  handleReviewDashboardRouteError,
  invalidUuidResponse,
  parseUuidParam,
  reviewDashboardQuerySchema,
} from "@/modules/review-dashboard/route-helpers";
import { getProjectReviewDashboardOverview } from "@/modules/review-dashboard/service";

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

    const searchParams = new URL(request.url).searchParams;
    const parsedQuery = reviewDashboardQuerySchema.safeParse({
      offset: searchParams.get("offset") ?? undefined,
      limit: searchParams.get("limit") ?? undefined,
    });

    if (!parsedQuery.success) {
      return jsonError(
        "Invalid review dashboard query parameters.",
        400,
        formatZodErrors(parsedQuery.error)
      );
    }

    const overview = await getProjectReviewDashboardOverview(
      getDb(),
      validProjectId,
      parsedQuery.data
    );
    return jsonOk(overview, 200);
  } catch (error) {
    return handleReviewDashboardRouteError(
      error,
      "get project review dashboard overview"
    );
  }
}
