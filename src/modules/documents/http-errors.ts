import type { NextResponse } from "next/server";
import { jsonError } from "@/lib/api-response";
import { logger } from "@/lib/logger";
import {
  DocumentNotFoundError,
  DocumentProcessingConflictError,
  DocumentProcessingError,
  DuplicateDocumentError,
  ProjectNotFoundError,
} from "./service";
import {
  StorageConfigurationError,
  StorageDisabledError,
  StorageObjectNotFoundError,
  StorageProviderError,
} from "./storage";
import { DocumentValidationError } from "./validation";

export function handleDocumentApiError(
  error: unknown,
  fallbackMessage: string
): NextResponse {
  if (error instanceof DocumentValidationError) {
    return jsonError(error.message, error.statusCode, [
      { field: "file", message: error.message },
    ]);
  }
  if (error instanceof ProjectNotFoundError) {
    return jsonError(error.message, 404);
  }
  if (error instanceof DocumentNotFoundError) {
    return jsonError(error.message, 404);
  }
  if (error instanceof DuplicateDocumentError) {
    return jsonError(error.message, 409);
  }
  if (error instanceof DocumentProcessingConflictError) {
    return jsonError(error.message, 409);
  }
  if (error instanceof DocumentProcessingError) {
    return jsonError(error.message, 422);
  }
  if (error instanceof StorageObjectNotFoundError) {
    return jsonError("Stored PDF file could not be found.", 404);
  }
  if (error instanceof StorageDisabledError) {
    return jsonError(error.message, 503);
  }
  if (error instanceof StorageConfigurationError) {
    return jsonError("Object storage service is not configured.", 503);
  }
  if (error instanceof StorageProviderError) {
    return jsonError("Object storage provider request failed.", 502);
  }

  logger.error(fallbackMessage, {
    error: error instanceof Error ? error.message : String(error),
  });
  return jsonError(fallbackMessage, 500);
}
