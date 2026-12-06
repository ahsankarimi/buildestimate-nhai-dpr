import type { NextRequest } from "next/server";
import { z } from "zod";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  getKmzPlacemarkCoordinateBlocks,
  KMZ_DEFAULT_BLOCK_PAGE_LIMIT,
  KMZ_MAX_BLOCK_PAGE_LIMIT,
} from "@/modules/kmz/queries";
import {
  handleKmzRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/kmz/route-helpers";

const blockPaginationQuerySchema = z.object({
  blockOffset: z.coerce.number().int().min(0).default(0),
  blockLimit: z.coerce
    .number()
    .int()
    .min(1)
    .max(KMZ_MAX_BLOCK_PAGE_LIMIT)
    .default(KMZ_DEFAULT_BLOCK_PAGE_LIMIT),
});

interface RouteContext {
  params: Promise<{
    projectId: string;
    kmzDocumentId: string;
    placemarkId: string;
  }>;
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { projectId, kmzDocumentId, placemarkId } = await context.params;
    const scopeGuard = await enforcePublicProjectScope({
      request,
      projectId,
      mode: "read",
    });
    if (scopeGuard) {
      return scopeGuard;
    }
    const validProjectId = parseUuidParam(projectId);
    if (!validProjectId) return invalidUuidResponse("projectId");

    const validKmzDocumentId = parseUuidParam(kmzDocumentId);
    if (!validKmzDocumentId) return invalidUuidResponse("kmzDocumentId");

    const validPlacemarkId = parseUuidParam(placemarkId);
    if (!validPlacemarkId) return invalidUuidResponse("placemarkId");

    const searchParams = request.nextUrl.searchParams;
    const parsedQuery = blockPaginationQuerySchema.safeParse({
      blockOffset: searchParams.get("blockOffset") ?? undefined,
      blockLimit: searchParams.get("blockLimit") ?? undefined,
    });

    if (!parsedQuery.success) {
      return jsonError(
        "Invalid coordinate block pagination query parameters.",
        400,
        formatZodErrors(parsedQuery.error)
      );
    }

    const page = await getKmzPlacemarkCoordinateBlocks(
      validProjectId,
      validKmzDocumentId,
      validPlacemarkId,
      {
        blockOffset: parsedQuery.data.blockOffset,
        blockLimit: parsedQuery.data.blockLimit,
      }
    );

    return jsonOk(page, 200);
  } catch (error) {
    return handleKmzRouteError(error, "get KMZ placemark coordinate blocks");
  }
}
