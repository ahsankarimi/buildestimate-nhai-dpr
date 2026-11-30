import type { NextRequest } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api-response";
import { logger } from "@/lib/logger";
import { isValidationHttpError } from "@/modules/validation/http-errors";

const uuidParamSchema = z.string().uuid();

export function parseUuidParam(value: string): string | null {
  const parsed = uuidParamSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function invalidUuidResponse(paramName: string) {
  return jsonError(`Invalid ${paramName} parameter.`, 400, [
    { field: paramName, message: `${paramName} must be a valid UUID.` },
  ]);
}

/**
 * Requires and validates a `projectId` query parameter across validation endpoints
 * so cross-project job or finding access cannot omit or spoof project scope.
 */
export function parseRequiredProjectIdQuery(
  request: NextRequest
): { ok: true; projectId: string } | { ok: false; response: ReturnType<typeof jsonError> } {
  const rawProjectId = new URL(request.url).searchParams.get("projectId");
  if (rawProjectId === null || rawProjectId.trim().length === 0) {
    return {
      ok: false,
      response: jsonError("Missing required projectId query parameter.", 400, [
        { field: "projectId", message: "projectId query parameter is required." },
      ]),
    };
  }
  const validProjId = parseUuidParam(rawProjectId.trim());
  if (!validProjId) {
    return { ok: false, response: invalidUuidResponse("projectId") };
  }
  return { ok: true, projectId: validProjId };
}

export function handleValidationRouteError(error: unknown, operation: string) {
  if (isValidationHttpError(error)) {
    return jsonError(error.message, error.statusCode);
  }
  logger.error(`Validation API failure (${operation})`, {
    error: error instanceof Error ? error.message : String(error),
  });
  return jsonError(`Failed during ${operation}.`, 500);
}
