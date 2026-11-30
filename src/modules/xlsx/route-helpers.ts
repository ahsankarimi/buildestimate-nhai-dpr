import { z } from "zod";
import { jsonError } from "@/lib/api-response";
import { logger } from "@/lib/logger";
import { isDatasetHttpError } from "@/modules/datasets/http-errors";
import { XlsxServiceError } from "./ingestion-service";
import { XlsxParseError } from "./types";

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

function sanitizeSafeErrorMessage(message: string): string {
  // Strip any accidental Windows/POSIX filesystem paths before returning to callers.
  return message
    .replace(/[A-Za-z]:\\[^\s"']+/g, "[redacted-path]")
    .replace(/\/(?:Users|home|var|tmp|etc)\/[^\s"']+/g, "[redacted-path]");
}

export function handleXlsxRouteError(error: unknown, operation: string) {
  if (error instanceof XlsxServiceError) {
    return jsonError(sanitizeSafeErrorMessage(error.message), error.statusCode);
  }

  if (error instanceof XlsxParseError) {
    const status = error.code === "FILE_NOT_FOUND" ? 404 : 422;
    return jsonError(sanitizeSafeErrorMessage(error.message), status);
  }

  if (isDatasetHttpError(error)) {
    return jsonError(sanitizeSafeErrorMessage(error.message), error.statusCode);
  }

  logger.error(`XLSX API failure (${operation})`, {
    error: error instanceof Error ? error.message : String(error),
  });
  return jsonError(`Failed during ${operation}.`, 500);
}
