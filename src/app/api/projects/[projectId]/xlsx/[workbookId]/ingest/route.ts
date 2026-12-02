import type { NextRequest } from "next/server";
import { z } from "zod";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { ingestManifestXlsxFile } from "@/modules/xlsx/ingestion-service";
import {
  handleXlsxRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/xlsx/route-helpers";

const ingestBodySchema = z
  .object({
    force: z.boolean().optional(),
  })
  .strict();

interface RouteContext {
  params: Promise<{ projectId: string; workbookId: string }>;
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const { projectId, workbookId: manifestFileId } = await context.params;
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
        "Invalid ingestion request body.",
        400,
        formatZodErrors(parsedBody.error)
      );
    }

    const result = await ingestManifestXlsxFile(
      validProjectId,
      validManifestFileId,
      { force: parsedBody.data.force === true }
    );

    const wb = result.detail.workbook;
    return jsonOk(
      {
        workbookId: wb.id,
        projectId: wb.projectId,
        manifestFileId: wb.manifestFileId,
        ingestionStatus: wb.ingestionStatus,
        cached: result.cached,
        reprocessed: result.reprocessed,
        summary: {
          fileName: wb.fileName,
          fileSizeBytes: wb.fileSizeBytes,
          sha256: wb.sha256,
          worksheetCount: wb.worksheetCount,
          hiddenSheetCount: wb.hiddenSheetCount,
          veryHiddenSheetCount: wb.veryHiddenSheetCount,
          totalFormulas: wb.totalFormulas,
          totalErrorCells: wb.totalErrorCells,
          totalMergedRanges: wb.totalMergedRanges,
          ingestedAt: wb.ingestedAt,
        },
        detail: result.detail,
      },
      200
    );
  } catch (error) {
    return handleXlsxRouteError(error, "ingest XLSX manifest file");
  }
}
