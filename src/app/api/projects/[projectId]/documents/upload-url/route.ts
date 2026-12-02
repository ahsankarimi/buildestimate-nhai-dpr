import type { NextRequest } from "next/server";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { handleDocumentApiError } from "@/modules/documents/http-errors";
import { initDirectUploadBodySchema } from "@/modules/documents/schemas";
import { initDirectDocumentUpload } from "@/modules/documents/service";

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

  const parsed = initDirectUploadBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonError(
      "Invalid direct upload initialization payload.",
      400,
      formatZodErrors(parsed.error)
    );
  }

  try {
    const result = await initDirectDocumentUpload({
      projectId,
      documentType: parsed.data.documentType,
      title: parsed.data.title,
      fileName: parsed.data.fileName,
      contentType: parsed.data.contentType,
      fileSizeBytes: parsed.data.fileSizeBytes,
    });

    return jsonOk(result, 200);
  } catch (error) {
    return handleDocumentApiError(
      error,
      "Failed to initialize direct document upload."
    );
  }
}
