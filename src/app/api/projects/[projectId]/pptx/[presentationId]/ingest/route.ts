import type { NextRequest } from "next/server";
import { z } from "zod";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { ingestManifestPptxFile } from "@/modules/pptx/ingestion-service";
import {
  handlePptxRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/pptx/route-helpers";

const ingestBodySchema = z
  .object({
    force: z.boolean().optional(),
    documentId: z.string().uuid().nullable().optional(),
  })
  .strict();

interface RouteContext {
  params: Promise<{ projectId: string; presentationId: string }>;
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const { projectId, presentationId: manifestFileId } = await context.params;
    const validProjectId = parseUuidParam(projectId);
    if (!validProjectId) {
      return invalidUuidResponse("projectId");
    }

    const validManifestFileId = parseUuidParam(manifestFileId);
    if (!validManifestFileId) {
      return invalidUuidResponse("manifestFileId");
    }

    let rawBody: unknown = {};
    const contentLength = request.headers.get("content-length");
    if (contentLength !== "0") {
      const text = await request.text();
      if (text.trim().length > 0) {
        try {
          rawBody = JSON.parse(text);
        } catch {
          return jsonError("Invalid JSON request body.", 400);
        }
      }
    }

    const parsedBody = ingestBodySchema.safeParse(rawBody);
    if (!parsedBody.success) {
      return jsonError(
        "Invalid PPTX ingestion request body.",
        400,
        formatZodErrors(parsedBody.error)
      );
    }

    const result = await ingestManifestPptxFile(
      validProjectId,
      validManifestFileId,
      {
        force: parsedBody.data.force === true,
        documentId: parsedBody.data.documentId ?? null,
      }
    );

    const p = result.detail.presentation;
    return jsonOk(
      {
        presentationId: p.id,
        projectId: p.projectId,
        manifestFileId: p.manifestFileId,
        extractionStatus: p.extractionStatus,
        cached: result.cached,
        reprocessed: result.reprocessed,
        summary: {
          fileName: p.fileName,
          fileSizeBytes: p.fileSizeBytes,
          sha256: p.sha256,
          slideCount: p.slideCount,
          hiddenSlideCount: p.hiddenSlideCount,
          extractedItemCount: p.extractedItemCount,
          tableCount: p.tableCount,
          mediaReferenceCount: p.mediaReferenceCount,
          notesCount: p.notesCount,
          chartCount: p.chartCount,
          warningCount: p.warningCount,
          errorCount: p.errorCount,
          ingestedAt: p.ingestedAt,
        },
        detail: result.detail,
      },
      200
    );
  } catch (error) {
    return handlePptxRouteError(error, "ingest PPTX manifest file");
  }
}
