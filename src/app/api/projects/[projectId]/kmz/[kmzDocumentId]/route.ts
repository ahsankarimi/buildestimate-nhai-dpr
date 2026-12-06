import type { NextRequest } from "next/server";
import { z } from "zod";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  getKmzDocumentPaginatedOverview,
  KMZ_DEFAULT_PLACEMARK_PAGE_LIMIT,
  KMZ_MAX_PLACEMARK_PAGE_LIMIT,
} from "@/modules/kmz/queries";
import {
  handleKmzRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/kmz/route-helpers";

const paginationQuerySchema = z.object({
  placemarkOffset: z.coerce.number().int().min(0).default(0),
  placemarkLimit: z.coerce
    .number()
    .int()
    .min(1)
    .max(KMZ_MAX_PLACEMARK_PAGE_LIMIT)
    .default(KMZ_DEFAULT_PLACEMARK_PAGE_LIMIT),
});

interface RouteContext {
  params: Promise<{ projectId: string; kmzDocumentId: string }>;
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { projectId, kmzDocumentId } = await context.params;
    const validProjectId = parseUuidParam(projectId);
    if (!validProjectId) {
      return invalidUuidResponse("projectId");
    }

    const scopeGuard = await enforcePublicProjectScope({
      request,
      projectId: validProjectId,
      mode: "read",
    });
    if (scopeGuard) {
      return scopeGuard;
    }

    const validKmzDocumentId = parseUuidParam(kmzDocumentId);
    if (!validKmzDocumentId) {
      return invalidUuidResponse("kmzDocumentId");
    }

    const searchParams = request.nextUrl.searchParams;
    const parsedQuery = paginationQuerySchema.safeParse({
      placemarkOffset: searchParams.get("placemarkOffset") ?? undefined,
      placemarkLimit: searchParams.get("placemarkLimit") ?? undefined,
    });

    if (!parsedQuery.success) {
      return jsonError(
        "Invalid placemark pagination query parameters.",
        400,
        formatZodErrors(parsedQuery.error)
      );
    }

    const detail = await getKmzDocumentPaginatedOverview(
      validProjectId,
      validKmzDocumentId,
      {
        placemarkOffset: parsedQuery.data.placemarkOffset,
        placemarkLimit: parsedQuery.data.placemarkLimit,
      }
    );

    return jsonOk(detail, 200);
  } catch (error) {
    return handleKmzRouteError(error, "get KMZ document detail");
  }
}
