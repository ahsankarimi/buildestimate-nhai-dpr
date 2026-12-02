import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { validationFindings } from "@/db/schema/validation";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import {
  handleValidationRouteError,
  invalidUuidResponse,
  parseRequiredProjectIdQuery,
  parseUuidParam,
} from "@/modules/validation/route-helpers";
import { reviewFindingSchema } from "@/modules/validation/schemas";
import { reviewValidationFinding } from "@/modules/validation/service";

interface RouteContext {
  params: Promise<{ findingId: string }>;
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  try {
    const { findingId } = await context.params;
    const validId = parseUuidParam(findingId);
    if (!validId) {
      return invalidUuidResponse("findingId");
    }

    const scopedProject = parseRequiredProjectIdQuery(request);
    if (!scopedProject.ok) {
      return scopedProject.response;
    }

    const queryScopeGuard = await enforcePublicProjectScope({
      request,
      projectId: scopedProject.projectId,
      mode: "write",
    });
    if (queryScopeGuard) {
      return queryScopeGuard;
    }

    const db = getDb();
    const [existingFinding] = await db
      .select({ projectId: validationFindings.projectId })
      .from(validationFindings)
      .where(eq(validationFindings.id, validId))
      .limit(1);

    if (existingFinding) {
      const entityScopeGuard = await enforcePublicProjectScope({
        request,
        projectId: existingFinding.projectId,
        mode: "write",
      });
      if (entityScopeGuard) {
        return entityScopeGuard;
      }
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonError("Request body must be valid JSON.", 400);
    }

    const parsed = reviewFindingSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(
        "Invalid finding review payload.",
        400,
        formatZodErrors(parsed.error)
      );
    }

    const updated = await reviewValidationFinding(
      getDb(),
      validId,
      parsed.data,
      scopedProject.projectId
    );
    return jsonOk(updated, 200);
  } catch (error) {
    return handleValidationRouteError(error, "review validation finding");
  }
}
