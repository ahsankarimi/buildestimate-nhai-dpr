import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  createObservationBodySchema,
  handleReviewDashboardRouteError,
  invalidUuidResponse,
  listObservationsQuerySchema,
  parseUuidParam,
} from "@/modules/review-dashboard/route-helpers";
import {
  createProjectObservation,
  listProjectObservations,
} from "@/modules/review-dashboard/service";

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
    const parsedQuery = listObservationsQuerySchema.safeParse({
      status: searchParams.get("status") ?? undefined,
      observationType: searchParams.get("observationType") ?? undefined,
      findingId: searchParams.get("findingId") ?? undefined,
      crossDocFindingId: searchParams.get("crossDocFindingId") ?? undefined,
      offset: searchParams.get("offset") ?? undefined,
      limit: searchParams.get("limit") ?? undefined,
    });

    if (!parsedQuery.success) {
      return jsonError(
        "Invalid observations query parameters.",
        400,
        formatZodErrors(parsedQuery.error)
      );
    }

    const result = await listProjectObservations(
      getDb(),
      validProjectId,
      parsedQuery.data
    );
    return jsonOk(result, 200);
  } catch (error) {
    return handleReviewDashboardRouteError(error, "list project observations");
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const { projectId } = await context.params;
    const validProjectId = parseUuidParam(projectId);
    if (!validProjectId) {
      return invalidUuidResponse("projectId");
    }

    const scopeGuard = await enforcePublicProjectScope({
      request,
      projectId: validProjectId,
      mode: "write",
    });
    if (scopeGuard) {
      return scopeGuard;
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonError("Request body must be valid JSON.", 400);
    }

    const parsed = createObservationBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(
        "Invalid observation creation payload.",
        400,
        formatZodErrors(parsed.error)
      );
    }

    const created = await createProjectObservation(
      getDb(),
      validProjectId,
      parsed.data
    );
    return jsonOk(created, 201);
  } catch (error) {
    return handleReviewDashboardRouteError(error, "create project observation");
  }
}
