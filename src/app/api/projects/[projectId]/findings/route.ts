import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  handleValidationRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/validation/route-helpers";
import { listFindingsQuerySchema } from "@/modules/validation/schemas";
import { listProjectFindings } from "@/modules/validation/service";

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

    const url = new URL(request.url);
    const rawQuery = {
      jobId: url.searchParams.get("jobId") ?? undefined,
      category: url.searchParams.get("category") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      severity: url.searchParams.get("severity") ?? undefined,
      reviewAction: url.searchParams.get("reviewAction") ?? undefined,
      documentId: url.searchParams.get("documentId") ?? undefined,
      ruleCode: url.searchParams.get("ruleCode") ?? undefined,
    };

    const parsed = listFindingsQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      return jsonError(
        "Invalid findings query parameters.",
        400,
        formatZodErrors(parsed.error)
      );
    }

    const result = await listProjectFindings(getDb(), validId, parsed.data);
    return jsonOk({ projectId: validId, ...result }, 200);
  } catch (error) {
    return handleValidationRouteError(error, "list project validation findings");
  }
}
