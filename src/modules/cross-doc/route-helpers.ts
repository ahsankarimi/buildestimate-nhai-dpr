import { z } from "zod";
import {
  CROSS_DOC_CLASSIFICATIONS,
  CROSS_DOC_REVIEW_ACTIONS,
} from "@/db/schema/cross-doc";
import { jsonError } from "@/lib/api-response";
import { logger } from "@/lib/logger";
import {
  CrossDocConflictError,
  CrossDocLeaseLostError,
  CrossDocNotFoundError,
  CrossDocValidationError,
} from "./service";

const uuidSchema = z.string().uuid();

export const runCrossDocBodySchema = z
  .object({
    force: z.boolean().optional(),
  })
  .strict();

export const overviewQuerySchema = z.object({
  jobId: z.string().uuid().optional(),
  classification: z.enum(CROSS_DOC_CLASSIFICATIONS).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});

export const reviewFindingBodySchema = z
  .object({
    action: z.enum(CROSS_DOC_REVIEW_ACTIONS),
    comment: z.string().max(2000).nullable().optional(),
    reviewerIdentity: z.string().max(200).nullable().optional(),
  })
  .strict();

export function parseUuidParam(value: string): string | null {
  const parsed = uuidSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function invalidUuidResponse(paramName: string) {
  return jsonError(`Invalid ${paramName} parameter.`, 400, [
    { field: paramName, message: `${paramName} must be a valid UUID.` },
  ]);
}

export function handleCrossDocRouteError(error: unknown, operation: string) {
  if (
    error instanceof CrossDocNotFoundError ||
    error instanceof CrossDocConflictError ||
    error instanceof CrossDocValidationError ||
    error instanceof CrossDocLeaseLostError
  ) {
    return jsonError(error.message, error.statusCode);
  }
  logger.error(`Cross-doc API failure (${operation})`, {
    error: error instanceof Error ? error.message : String(error),
  });
  return jsonError(`Failed during ${operation}.`, 500);
}
