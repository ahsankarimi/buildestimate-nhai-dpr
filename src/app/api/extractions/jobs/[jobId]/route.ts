import type { NextRequest } from "next/server";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { documentOwnershipQuerySchema } from "@/modules/documents/schemas";
import { handleExtractionApiError } from "@/modules/extraction/http-errors";
import { getExtractionJobById } from "@/modules/extraction/service";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ jobId: string }> }
) {
  const { jobId } = await context.params;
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
    const job = await getExtractionJobById(jobId, parsed.data);
    return jsonOk({ job }, 200);
  } catch (error) {
    return handleExtractionApiError(error, "Failed to load extraction job.");
  }
}
