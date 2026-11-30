import type { NextRequest } from "next/server";
import { jsonError, jsonOk } from "@/lib/api-response";
import {
  handleDatasetRouteError,
  invalidUuidResponse,
  parseUuidParam,
} from "@/modules/datasets/route-helpers";
import { registerProjectDataset } from "@/modules/datasets/service";

interface RouteContext {
  params: Promise<{ projectId: string }>;
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const { projectId } = await context.params;
    const validProjectId = parseUuidParam(projectId);
    if (!validProjectId) {
      return invalidUuidResponse("projectId");
    }

    let body: unknown = {};
    const rawBody = await request.text();
    if (rawBody.trim().length > 0) {
      try {
        body = JSON.parse(rawBody);
      } catch {
        return jsonError("Request body must be valid JSON.", 400);
      }
    }

    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return jsonError("Request body must be a JSON object.", 400);
    }

    const result = await registerProjectDataset(
      validProjectId,
      body as Record<string, unknown>
    );

    return jsonOk(
      {
        created: result.created,
        ...result.detail,
      },
      result.created ? 201 : 200
    );
  } catch (error) {
    return handleDatasetRouteError(error, "register dataset");
  }
}
