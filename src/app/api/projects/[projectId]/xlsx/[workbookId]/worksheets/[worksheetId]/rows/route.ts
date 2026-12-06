import type { NextRequest } from "next/server";
import { z } from "zod";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  getWorksheetRows,
  XLSX_MAX_ROW_PAGE_LIMIT,
} from "@/modules/xlsx/ingestion-service";
import {
  handleXlsxRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/xlsx/route-helpers";

const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(XLSX_MAX_ROW_PAGE_LIMIT)
    .default(100),
  onlyErrors: z.enum(["true", "false"]).optional(),
});

interface RouteContext {
  params: Promise<{
    projectId: string;
    workbookId: string;
    worksheetId: string;
  }>;
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { projectId, workbookId, worksheetId } = await context.params;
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

    const validWorkbookId = parseUuidParam(workbookId);
    if (!validWorkbookId) {
      return invalidUuidResponse("workbookId");
    }

    const validWorksheetId = parseUuidParam(worksheetId);
    if (!validWorksheetId) {
      return invalidUuidResponse("worksheetId");
    }

    const searchParams = new URL(request.url).searchParams;
    const parsedQuery = paginationQuerySchema.safeParse({
      page: searchParams.get("page") ?? undefined,
      limit: searchParams.get("limit") ?? undefined,
      onlyErrors: searchParams.get("onlyErrors") ?? undefined,
    });

    if (!parsedQuery.success) {
      return jsonError(
        "Invalid worksheet row pagination parameters.",
        400,
        formatZodErrors(parsedQuery.error)
      );
    }

    const { page, limit, onlyErrors } = parsedQuery.data;
    const offset = (page - 1) * limit;

    const rowsPage = await getWorksheetRows(
      validProjectId,
      validWorksheetId,
      {
        workbookId: validWorkbookId,
        offset,
        limit,
        onlyErrors: onlyErrors === "true",
      }
    );

    return jsonOk(
      {
        ...rowsPage,
        page,
      },
      200
    );
  } catch (error) {
    return handleXlsxRouteError(error, "list worksheet rows");
  }
}
