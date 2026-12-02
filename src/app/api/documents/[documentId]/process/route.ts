import type { NextRequest } from "next/server";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { logger } from "@/lib/logger";
import { handleDocumentApiError } from "@/modules/documents/http-errors";
import { processDocumentBodySchema } from "@/modules/documents/schemas";
import { processDocumentById } from "@/modules/documents/service";

export const maxDuration = 60;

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

  const parsedBody = processDocumentBodySchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return jsonError(
      "Invalid processing payload.",
      400,
      formatZodErrors(parsedBody.error)
    );
  }

  try {
    const document = await processDocumentById(documentId, {
      projectId: parsedBody.data.projectId,
    });

    logger.info("DPR document processed", {
      documentId: document.id,
      pageCount: document.pageCount,
      tableCount: document.tableCount,
    });

    return jsonOk({ document }, 200);
  } catch (error) {
    return handleDocumentApiError(error, "Failed to process PDF document.");
  }
}
