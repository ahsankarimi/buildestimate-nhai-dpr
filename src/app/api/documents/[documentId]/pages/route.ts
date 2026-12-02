import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { documents } from "@/db/schema/documents";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import { handleDocumentApiError } from "@/modules/documents/http-errors";
import { listDocumentPagesQuerySchema } from "@/modules/documents/schemas";
import { getDocumentPages } from "@/modules/documents/service";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ documentId: string }> }
) {
  const { documentId } = await context.params;
  const url = new URL(request.url);

  const parsedQuery = listDocumentPagesQuerySchema.safeParse({
    projectId: url.searchParams.get("projectId") ?? undefined,
    pageNumber: url.searchParams.get("pageNumber") ?? undefined,
    ocrStatus: url.searchParams.get("ocrStatus") ?? undefined,
    hasTables: url.searchParams.get("hasTables") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined,
    offset: url.searchParams.get("offset") ?? undefined,
  });

  if (!parsedQuery.success) {
    return jsonError(
      "Invalid page query parameters.",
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

    const result = await getDocumentPages(documentId, parsedQuery.data);
    return jsonOk(result, 200);
  } catch (error) {
    return handleDocumentApiError(error, "Failed to load document pages.");
  }
}
