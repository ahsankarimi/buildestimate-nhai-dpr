import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { jsonError, jsonOk } from "@/lib/api-response";
import { validateSameOriginRequest } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { isRequestAuthenticatedSession } from "@/lib/public-demo";
import { resetSandboxWorkspace } from "@/modules/demo-sandbox/service";

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  if (!validateSameOriginRequest(request)) {
    return jsonError("Cross-origin sandbox reset request rejected.", 403);
  }

  // Defense-in-depth: strictly require an authenticated reviewer/admin session
  const authenticated = await isRequestAuthenticatedSession(request);
  if (!authenticated) {
    return jsonError(
      "Admin authentication required to reset the demo sandbox.",
      401
    );
  }

  try {
    const result = await resetSandboxWorkspace(getDb(), "authenticated-admin");
    logger.info("Public demo sandbox reset", result);
    return jsonOk(result, 200);
  } catch (error) {
    logger.error("Failed to reset demo sandbox", {
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError("Failed to reset demo sandbox.", 500);
  }
}
