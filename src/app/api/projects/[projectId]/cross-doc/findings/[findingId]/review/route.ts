import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  handleCrossDocRouteError,
  invalidUuidResponse,
  parseUuidParam,
  reviewFindingBodySchema,
} from "@/modules/cross-doc/route-helpers";
import { reviewCrossDocFinding } from "@/modules/cross-doc/service";

interface RouteContext {
  params: Promise<{ projectId: string; findingId: string }>;
}

export async function POST(request: NextRequest, context: RouteContext) {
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

    const parsed = reviewFindingBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(
        "Invalid cross-document finding review payload.",
        400,
        formatZodErrors(parsed.error)
      );
    }

    const result = await reviewCrossDocFinding(
      getDb(),
      validProjectId,
      validFindingId,
      parsed.data
    );
    return jsonOk(result, 200);
  } catch (error) {
    return handleCrossDocRouteError(error, "review cross-document finding");
  }
}
