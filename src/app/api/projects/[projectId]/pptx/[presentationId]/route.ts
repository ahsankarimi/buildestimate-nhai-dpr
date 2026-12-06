import type { NextRequest } from "next/server";
import { z } from "zod";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  getPptxPresentationOverview,
  PPTX_DEFAULT_SLIDE_PAGE_LIMIT,
  PPTX_MAX_SLIDE_PAGE_LIMIT,
} from "@/modules/pptx/queries";
import {
  handlePptxRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/pptx/route-helpers";

const paginationQuerySchema = z.object({
  slideOffset: z.coerce
    .number()
    .int()
    .min(0)
    .default(0),
  slideLimit: z.coerce
    .number()
    .int()
    .min(1)
    .max(PPTX_MAX_SLIDE_PAGE_LIMIT)
    .default(PPTX_DEFAULT_SLIDE_PAGE_LIMIT),
});

interface RouteContext {
  params: Promise<{ projectId: string; presentationId: string }>;
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { projectId, presentationId } = await context.params;
    const scopeGuard = await enforcePublicProjectScope({
      request,
      projectId,
      mode: "read",
    });
    if (scopeGuard) {
      return scopeGuard;
    }
    const validProjectId = parseUuidParam(projectId);
    if (!validProjectId) {
      return invalidUuidResponse("projectId");
    }

    const validPresentationId = parseUuidParam(presentationId);
    if (!validPresentationId) {
      return invalidUuidResponse("presentationId");
    }

    const searchParams = request.nextUrl.searchParams;
    const parsedQuery = paginationQuerySchema.safeParse({
      slideOffset: searchParams.get("slideOffset") ?? undefined,
      slideLimit: searchParams.get("slideLimit") ?? undefined,
    });

    if (!parsedQuery.success) {
      return jsonError(
        "Invalid slide pagination query parameters.",
        400,
        formatZodErrors(parsedQuery.error)
      );
    }

    const detail = await getPptxPresentationOverview(
      validProjectId,
      validPresentationId,
      {
        slideOffset: parsedQuery.data.slideOffset,
        slideLimit: parsedQuery.data.slideLimit,
      }
    );

    return jsonOk(detail, 200);
  } catch (error) {
    return handlePptxRouteError(error, "get PPTX presentation detail");
  }
}
