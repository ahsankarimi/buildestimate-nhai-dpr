import type { NextResponse } from "next/server";
import { jsonError } from "@/lib/api-response";
import { logger } from "@/lib/logger";
import {
  GeminiApiError,
  GeminiConfigurationError,
  GeminiMalformedResponseError,
  GeminiRateLimitError,
  GeminiTimeoutError,
} from "./gemini-client";
import {
  ExtractionDocumentNotFoundError,
  ExtractionInProgressError,
  ExtractionJobNotFoundError,
  ExtractionPreconditionError,
  ExtractionProjectNotFoundError,
  ExtractionResultNotFoundError,
} from "./service";

export function handleExtractionApiError(
  error: unknown,
  fallbackMessage: string
): NextResponse {
  if (
    error instanceof ExtractionDocumentNotFoundError ||
    error instanceof ExtractionProjectNotFoundError ||
    error instanceof ExtractionJobNotFoundError ||
    error instanceof ExtractionResultNotFoundError
  ) {
    return jsonError(error.message, 404);
  }
  if (error instanceof ExtractionInProgressError) {
    return jsonError(error.message, 409);
  }
  if (error instanceof ExtractionPreconditionError) {
    return jsonError(error.message, 422);
  }
  if (error instanceof GeminiConfigurationError) {
    return jsonError(error.message, 503);
  }
  if (error instanceof GeminiRateLimitError) {
    return jsonError(error.message, 429);
  }
  if (error instanceof GeminiTimeoutError) {
    return jsonError(error.message, 504);
  }
  if (error instanceof GeminiMalformedResponseError) {
    return jsonError(error.message, 502);
  }
  if (error instanceof GeminiApiError) {
    return jsonError(error.message, error.statusCode >= 400 ? error.statusCode : 502);
  }

  logger.error(fallbackMessage, {
    error: error instanceof Error ? error.message : String(error),
  });
  return jsonError(fallbackMessage, 500);
}
