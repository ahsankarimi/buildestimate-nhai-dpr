import type { NextRequest } from "next/server";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { logger } from "@/lib/logger";
import { handleDocumentApiError } from "@/modules/documents/http-errors";
import { completeDirectUploadBodySchema } from "@/modules/documents/schemas";
import { completeDirectDocumentUpload } from "@/modules/documents/service";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> }
) {
  const { projectId } = await context.params;

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }

  const parsed = completeDirectUploadBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonError(
      "Invalid direct upload completion payload.",
      400,
      formatZodErrors(parsed.error)
    );
  }

  try {
    const result = await completeDirectDocumentUpload({
      projectId,
      uploadToken: parsed.data.uploadToken,
    });

    logger.info("Direct DPR document upload completed", {
      projectId,
      documentId: result.document.id,
      deduplicated: result.deduplicated,
    });

    return jsonOk(
      {
        document: result.document,
        deduplicated: result.deduplicated,
      },
      result.deduplicated ? 200 : 201
    );
  } catch (error) {
    return handleDocumentApiError(
      error,
      "Failed to complete direct document upload."
    );
  }
}
