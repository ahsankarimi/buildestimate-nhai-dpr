import { z } from "zod";
import { jsonError } from "@/lib/api-response";
import { logger } from "@/lib/logger";
import { OBSERVATION_STATUSES, OBSERVATION_TYPES } from "./types";

export class ReviewDashboardNotFoundError extends Error {
  readonly statusCode = 404;
  constructor(message: string) {
    super(message);
    this.name = "ReviewDashboardNotFoundError";
  }
}

export class ReviewDashboardConflictError extends Error {
  readonly statusCode = 409;
  readonly code: string;
  constructor(message: string, code = "REVIEW_DASHBOARD_CONFLICT") {
    super(message);
    this.name = "ReviewDashboardConflictError";
    this.code = code;
  }
}

export class ReviewDashboardValidationError extends Error {
  readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = "ReviewDashboardValidationError";
  }
}

export class ReviewDashboardServiceUnavailableError extends Error {
  readonly statusCode = 503;
  readonly code: string;
  constructor(message: string, code = "CROSS_DOC_SCHEMA_UNAVAILABLE") {
    super(message);
    this.name = "ReviewDashboardServiceUnavailableError";
    this.code = code;
  }
}

const uuidSchema = z.string().uuid();

export const reviewDashboardQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});

export const listObservationsQuerySchema = z.object({
  status: z.enum(OBSERVATION_STATUSES).optional(),
  observationType: z.enum(OBSERVATION_TYPES).optional(),
  findingId: z.string().uuid().optional(),
  crossDocFindingId: z.string().uuid().optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});

export const createObservationBodySchema = z
  .object({
    observationType: z.enum(OBSERVATION_TYPES),
    comment: z.string().trim().min(1).max(4000),
    findingId: z.string().uuid().nullable().optional(),
    crossDocFindingId: z.string().uuid().nullable().optional(),
    documentId: z.string().uuid().nullable().optional(),
    pageId: z.string().uuid().nullable().optional(),
    authorRole: z.string().trim().min(1).max(100).optional(),
    authorName: z.string().trim().max(200).nullable().optional(),
  })
  .strict()
  .refine((data) => !(data.findingId && data.crossDocFindingId), {
    message:
      "An observation can link to at most one of findingId or crossDocFindingId.",
    path: ["crossDocFindingId"],
  });

export const updateObservationStatusBodySchema = z
  .object({
    status: z.enum(OBSERVATION_STATUSES),
    note: z.string().trim().max(2000).nullable().optional(),
  })
  .strict();

export const listAuditLogsQuerySchema = z.object({
  entityType: z.string().trim().min(1).max(100).optional(),
  action: z.string().trim().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});

export function parseUuidParam(value: string): string | null {
  const parsed = uuidSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function invalidUuidResponse(paramName: string) {
  return jsonError(`Invalid ${paramName} parameter.`, 400, [
    { field: paramName, message: `${paramName} must be a valid UUID.` },
  ]);
}

export function handleReviewDashboardRouteError(
  error: unknown,
  operation: string
) {
  if (
    error instanceof ReviewDashboardNotFoundError ||
    error instanceof ReviewDashboardConflictError ||
    error instanceof ReviewDashboardValidationError ||
    error instanceof ReviewDashboardServiceUnavailableError
  ) {
    return jsonError(error.message, error.statusCode);
  }
  logger.error(`Review dashboard API failure (${operation})`, {
    error: error instanceof Error ? error.message : String(error),
  });
  return jsonError(`Failed during ${operation}.`, 500);
}
