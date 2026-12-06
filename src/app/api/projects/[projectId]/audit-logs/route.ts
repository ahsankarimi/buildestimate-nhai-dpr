import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  handleReviewDashboardRouteError,
  invalidUuidResponse,
  listAuditLogsQuerySchema,
  parseUuidParam,
} from "@/modules/review-dashboard/route-helpers";
import { listProjectAuditLogs } from "@/modules/review-dashboard/service";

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
    const parsedQuery = listAuditLogsQuerySchema.safeParse({
      entityType: searchParams.get("entityType") ?? undefined,
      action: searchParams.get("action") ?? undefined,
      offset: searchParams.get("offset") ?? undefined,
      limit: searchParams.get("limit") ?? undefined,
    });

    if (!parsedQuery.success) {
      return jsonError(
        "Invalid audit logs query parameters.",
        400,
        formatZodErrors(parsedQuery.error)
      );
    }

    const result = await listProjectAuditLogs(
      getDb(),
      validProjectId,
      parsedQuery.data
    );
    return jsonOk(result, 200);
  } catch (error) {
    return handleReviewDashboardRouteError(error, "list project audit logs");
  }
}
