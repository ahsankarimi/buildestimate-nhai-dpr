import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { extractionResults } from "@/db/schema/extraction";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import { documentOwnershipQuerySchema } from "@/modules/documents/schemas";
import { handleExtractionApiError } from "@/modules/extraction/http-errors";
import { getExtractionResultDetails } from "@/modules/extraction/service";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ resultId: string }> }
) {
  const { resultId } = await context.params;
  const url = new URL(request.url);
  const parsed = documentOwnershipQuerySchema.safeParse({
    projectId: url.searchParams.get("projectId") ?? undefined,
  });

  if (!parsed.success) {
    return jsonError(
      "Invalid query parameters.",
      400,
      formatZodErrors(parsed.error)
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
      projectId: existingResult?.projectId ?? parsed.data.projectId,
      mode: "read",
    });
    if (scopeGuard) {
      return scopeGuard;
    }

    const details = await getExtractionResultDetails(resultId, parsed.data);
    return jsonOk(details, 200);
  } catch (error) {
    return handleExtractionApiError(
      error,
      "Failed to load extraction result details."
    );
  }
}
