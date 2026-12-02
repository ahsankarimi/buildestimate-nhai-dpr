import type { NextRequest } from "next/server";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { logger } from "@/lib/logger";
import { documentOwnershipQuerySchema } from "@/modules/documents/schemas";
import { handleExtractionApiError } from "@/modules/extraction/http-errors";
import { startExtractionRequestSchema } from "@/modules/extraction/schemas";
import {
  listDocumentExtractions,
  startDocumentExtraction,
} from "@/modules/extraction/service";

export const maxDuration = 60;

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ documentId: string }> }
) {
  const { documentId } = await context.params;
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

  try {
    const data = await listDocumentExtractions(documentId, parsedQuery.data);
    return jsonOk(data, 200);
  } catch (error) {
    return handleExtractionApiError(
      error,
      "Failed to fetch document extraction results."
    );
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ documentId: string }> }
) {
  const { documentId } = await context.params;

  let rawBody: unknown = undefined;
  const textBody = await request.text();
  if (textBody.trim().length > 0) {
    try {
      rawBody = JSON.parse(textBody);
    } catch {
      return jsonError("Request body must be valid JSON.", 400);
    }
  }

  const parsed = startExtractionRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonError(
      "Invalid extraction request payload.",
      400,
      formatZodErrors(parsed.error)
    );
  }

  try {
    const outcome = await startDocumentExtraction(
      documentId,
      {
        projectId: parsed.data.projectId,
        categories: parsed.data.categories,
        forceReextract: parsed.data.forceReextract,
      },
      {
        chunkMaxPages: parsed.data.chunkMaxPages,
        chunkMaxChars: parsed.data.chunkMaxChars,
      }
    );

    logger.info("Gemini extraction completed", {
      documentId,
      jobId: outcome.job.id,
      status: outcome.job.status,
      duplicatePrevented: outcome.duplicatePrevented,
      resultsCount: outcome.resultsCount,
    });

    return jsonOk(outcome, outcome.duplicatePrevented ? 200 : 201);
  } catch (error) {
    return handleExtractionApiError(
      error,
      "Failed to execute Gemini DPR extraction."
    );
  }
}
