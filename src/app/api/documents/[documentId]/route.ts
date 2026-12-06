import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { documents } from "@/db/schema/documents";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { logger } from "@/lib/logger";
import {
  enforcePublicProjectScope,
  isRequestAuthenticatedSession,
} from "@/lib/public-demo";
import { handleDocumentApiError } from "@/modules/documents/http-errors";
import { documentOwnershipQuerySchema } from "@/modules/documents/schemas";
import {
  deleteDocumentById,
  getDocumentDetails,
} from "@/modules/documents/service";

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
    const db = getDb();
    const [existingDoc] = await db
      .select({ projectId: documents.projectId })
      .from(documents)
      .where(eq(documents.id, documentId))
      .limit(1);

    const scopeGuard = await enforcePublicProjectScope({
      request,
      projectId: existingDoc?.projectId ?? parsedQuery.data.projectId,
      mode: "read",
    });
    if (scopeGuard) {
      return scopeGuard;
    }

    const document = await getDocumentDetails(documentId, parsedQuery.data);
    return jsonOk({ document }, 200);
  } catch (error) {
    return handleDocumentApiError(error, "Failed to load document details.");
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ documentId: string }> }
) {
  const { documentId } = await context.params;
  if (!(await isRequestAuthenticatedSession(request))) {
    return jsonError(
      "Admin authentication required to delete documents.",
      401
    );
  }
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
    const deleted = await deleteDocumentById(documentId, parsedQuery.data);
    logger.info("DPR document deleted", {
      documentId: deleted.deletedId,
      fileName: deleted.fileName,
    });
    return jsonOk({ deleted }, 200);
  } catch (error) {
    return handleDocumentApiError(error, "Failed to delete document.");
  }
}
