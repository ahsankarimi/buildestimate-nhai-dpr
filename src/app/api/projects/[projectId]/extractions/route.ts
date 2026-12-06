import type { NextRequest } from "next/server";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import { handleExtractionApiError } from "@/modules/extraction/http-errors";
import { listExtractionsQuerySchema } from "@/modules/extraction/schemas";
import { listProjectExtractions } from "@/modules/extraction/service";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> }
) {
  const { projectId } = await context.params;
  const url = new URL(request.url);

  const parsed = listExtractionsQuerySchema.safeParse({
    documentId: url.searchParams.get("documentId") ?? undefined,
    category: url.searchParams.get("category") ?? undefined,
    extractionStatus: url.searchParams.get("extractionStatus") ?? undefined,
    reviewStatus: url.searchParams.get("reviewStatus") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined,
    offset: url.searchParams.get("offset") ?? undefined,
  });

  if (!parsed.success) {
    return jsonError(
      "Invalid extraction query parameters.",
      400,
      formatZodErrors(parsed.error)
    );
  }

  try {
    const scopeGuard = await enforcePublicProjectScope({
      request,
      projectId,
      mode: "read",
    });
    if (scopeGuard) {
      return scopeGuard;
    }

    const data = await listProjectExtractions(projectId, parsed.data);
    return jsonOk(data, 200);
  } catch (error) {
    return handleExtractionApiError(
      error,
      "Failed to list project extractions."
    );
  }
}
