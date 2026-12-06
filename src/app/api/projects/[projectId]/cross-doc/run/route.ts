import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  handleCrossDocRouteError,
  invalidUuidResponse,
  parseUuidParam,
  runCrossDocBodySchema,
} from "@/modules/cross-doc/route-helpers";
import {
  runCrossDocumentAudit,
  withCrossDocProjectLock,
} from "@/modules/cross-doc/service";

export const maxDuration = 60;

interface RouteContext {
  params: Promise<{ projectId: string }>;
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const { projectId } = await context.params;
    const validId = parseUuidParam(projectId);
    if (!validId) {
      return invalidUuidResponse("projectId");
    }

    const scopeGuard = await enforcePublicProjectScope({
      request,
      projectId: validId,
      mode: "write",
    });
    if (scopeGuard) {
      return scopeGuard;
    }

    let rawBody: unknown = {};
    const text = await request.text();
    if (text.trim().length > 0) {
      try {
        rawBody = JSON.parse(text);
      } catch {
        return jsonError("Request body must be valid JSON.", 400);
      }
    }

    const parsed = runCrossDocBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonError(
        "Invalid cross-document run payload.",
        400,
        formatZodErrors(parsed.error)
      );
    }

    const result = await withCrossDocProjectLock(validId, () =>
      runCrossDocumentAudit(getDb(), validId, parsed.data, {
        signal: request.signal,
      })
    );
    return jsonOk(result, 200);
  } catch (error) {
    return handleCrossDocRouteError(error, "cross-document audit execution");
  }
}
