import { z } from "zod";
import { jsonError } from "@/lib/api-response";
import { logger } from "@/lib/logger";
import { isDatasetHttpError } from "@/modules/datasets/http-errors";
import { PptxServiceError } from "./ingestion-service";
import { PptxParseError } from "./types";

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

function isUniqueConstraintConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const errObj = error as { code?: unknown; message?: unknown; cause?: unknown };
  const code = typeof errObj.code === "string" ? errObj.code : "";
  const msg = typeof errObj.message === "string" ? errObj.message : "";
  if (
    code.includes("SQLITE_CONSTRAINT") ||
    msg.includes("UNIQUE constraint failed") ||
    msg.includes("SQLITE_CONSTRAINT")
  ) {
    return true;
  }
  return errObj.cause ? isUniqueConstraintConflict(errObj.cause) : false;
}

export function handlePptxRouteError(error: unknown, operation: string) {
  if (error instanceof PptxServiceError) {
    return jsonError(sanitizeSafeErrorMessage(error.message), error.statusCode);
  }

  if (error instanceof PptxParseError) {
    const status = error.code === "FILE_NOT_FOUND" ? 404 : 422;
    return jsonError(sanitizeSafeErrorMessage(error.message), status);
  }

  if (isDatasetHttpError(error)) {
    return jsonError(sanitizeSafeErrorMessage(error.message), error.statusCode);
  }

  if (isUniqueConstraintConflict(error)) {
    return jsonError(
      "PPTX ingestion conflict: a presentation record for this manifest file already exists or is being processed.",
      409
    );
  }

  logger.error(`PPTX API failure (${operation})`, {
    error: error instanceof Error ? error.message : String(error),
  });
  return jsonError(`Failed during ${operation}.`, 500);
}
