import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { extractionResults } from "@/db/schema/extraction";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { logger } from "@/lib/logger";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import { documentOwnershipQuerySchema } from "@/modules/documents/schemas";
import { handleExtractionApiError } from "@/modules/extraction/http-errors";
import { reviewExtractionSchema } from "@/modules/extraction/schemas";
import { reviewExtractionResult } from "@/modules/extraction/service";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ resultId: string }> }
) {
  const { resultId } = await context.params;
  const url = new URL(request.url);
  const parsedQuery = documentOwnershipQuerySchema.safeParse({
    projectId: url.searchParams.get("projectId") ?? undefined,
  });

  if (!parsedQuery.success) {
    return jsonError(
      "Invalid query parameters.",
      400,
      formatZodErrors(parsedQuery.error)
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }

  const parsedBody = reviewExtractionSchema.safeParse(body);
  if (!parsedBody.success) {
    return jsonError(
      "Invalid review payload.",
      400,
      formatZodErrors(parsedBody.error)
    );
  }

  try {
    const db = getDb();
    const [existingResult] = await db
      .select({ projectId: extractionResults.projectId })
      .from(extractionResults)
      .where(eq(extractionResults.id, resultId))
      .limit(1);

    const scopeGuard = await enforcePublicProjectScope({
      request,
      projectId: existingResult?.projectId ?? parsedQuery.data.projectId,
      mode: "write",
    });
    if (scopeGuard) {
      return scopeGuard;
    }

    const updated = await reviewExtractionResult(resultId, {
      action: parsedBody.data.action,
      editedValue: parsedBody.data.editedValue,
      comment: parsedBody.data.comment,
      reviewerIdentity: parsedBody.data.reviewerIdentity,
      projectId: parsedQuery.data.projectId,
    });

    logger.info("Extraction result reviewed", {
      resultId,
      action: parsedBody.data.action,
    });

    return jsonOk(updated, 200);
  } catch (error) {
    return handleExtractionApiError(
      error,
      "Failed to submit human review for extracted item."
    );
  }
}
