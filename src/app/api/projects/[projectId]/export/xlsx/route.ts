import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { jsonError } from "@/lib/api-response";
import { logger } from "@/lib/logger";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  ReportNotFoundError,
  buildDprReviewReport,
} from "@/modules/reports/dpr-report-builder";
import { exportDprReportToXlsx } from "@/modules/reports/xlsx-exporter";
import { invalidUuidResponse, parseUuidParam } from "@/modules/review-dashboard/route-helpers";

export const maxDuration = 60;

interface RouteContext {
  params: Promise<{ projectId: string }>;
}

function sanitizeFilenamePart(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "dpr-project";
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { projectId } = await context.params;
    const validId = parseUuidParam(projectId);
    if (!validId) {
      return invalidUuidResponse("projectId");
    }

    const scopeGuard = await enforcePublicProjectScope({
      request,
      projectId: validId,
      mode: "read",
    });
    if (scopeGuard) {
      return scopeGuard;
    }

    const report = await buildDprReviewReport(getDb(), validId);
    const buffer = await exportDprReportToXlsx(report);
    const filename = `nhai-dpr-report-${sanitizeFilenamePart(report.project.projectCode)}.xlsx`;

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof ReportNotFoundError) {
      return jsonError(error.message, 404);
    }
    logger.error("Failed to export DPR XLSX report.", {
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError("Failed to generate Excel DPR review report.", 500);
  }
}
