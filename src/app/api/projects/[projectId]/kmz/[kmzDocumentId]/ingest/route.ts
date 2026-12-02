import type { NextRequest } from "next/server";
import { z } from "zod";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { ingestManifestKmzFile } from "@/modules/kmz/kmz-ingestion-service";
import {
  handleKmzRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/kmz/route-helpers";

const ingestBodySchema = z
  .object({
    force: z.boolean().optional(),
    documentId: z.string().uuid().nullable().optional(),
  })
  .strict();

interface RouteContext {
  params: Promise<{ projectId: string; kmzDocumentId: string }>;
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const { projectId, kmzDocumentId: manifestFileId } = await context.params;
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
        "Invalid KMZ ingestion request body.",
        400,
        formatZodErrors(parsedBody.error)
      );
    }

    const result = await ingestManifestKmzFile(
      validProjectId,
      validManifestFileId,
      {
        force: parsedBody.data.force === true,
        documentId: parsedBody.data.documentId ?? null,
      }
    );

    const doc = result.detail.document;
    return jsonOk(
      {
        kmzDocumentId: doc.id,
        projectId: doc.projectId,
        manifestFileId: doc.manifestFileId,
        extractionStatus: doc.extractionStatus,
        cached: result.cached,
        reprocessed: result.reprocessed,
        summary: {
          fileName: doc.fileName,
          fileSizeBytes: doc.fileSizeBytes,
          sha256: doc.sha256,
          sourceFormat: doc.sourceFormat,
          kmlFileCount: doc.kmlFileCount,
          placemarkCount: doc.placemarkCount,
          geometryCount: doc.geometryCount,
          pointCount: doc.pointCount,
          multiGeometryCount: doc.multiGeometryCount,
          lineStringCount: doc.lineStringCount,
          polygonCount: doc.polygonCount,
          coordinateBlockCount: doc.coordinateBlockCount,
          coordinateTupleCount: doc.coordinateTupleCount,
          zeroOriginTupleCount: doc.zeroOriginTupleCount,
          invalidTupleCount: doc.invalidTupleCount,
          warningCount: doc.warningCount,
          errorCount: doc.errorCount,
          ingestedAt: doc.ingestedAt,
        },
      },
      200
    );
  } catch (error) {
    return handleKmzRouteError(error, "ingest KMZ manifest file");
  }
}
