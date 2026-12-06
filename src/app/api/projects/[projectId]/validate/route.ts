import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  handleValidationRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/validation/route-helpers";
import { runValidationRequestSchema } from "@/modules/validation/schemas";
import {
  listProjectValidationJobs,
  runProjectValidation,
} from "@/modules/validation/service";

export const maxDuration = 60;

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
    const jobs = await listProjectValidationJobs(getDb(), validId);
    return jsonOk({ projectId: validId, jobs }, 200);
  } catch (error) {
    return handleValidationRouteError(error, "list project validation jobs");
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const { projectId } = await context.params;
    const validId = parseUuidParam(projectId);
    if (!validId) {
      return invalidUuidResponse("projectId");
    }

    const scopeGuard = await enforcePublicProjectScope({
      request,
      projectId: validId,
      mode: "write",
    });
    if (scopeGuard) {
      return scopeGuard;
    }

    let rawBody: unknown = {};
    const text = await request.text();
    if (text.trim().length > 0) {
      try {
        rawBody = JSON.parse(text);
      } catch {
        return jsonError("Request body must be valid JSON.", 400);
      }
    }

    const parsed = runValidationRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(
        "Invalid validation run payload.",
        400,
        formatZodErrors(parsed.error)
      );
    }

    const result = await runProjectValidation(getDb(), validId, parsed.data);
    return jsonOk(result, result.deduplicated ? 200 : 201);
  } catch (error) {
    return handleValidationRouteError(error, "project validation execution");
  }
}
