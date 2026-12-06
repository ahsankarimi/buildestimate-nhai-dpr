import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { jsonOk } from "@/lib/api-response";
import { getEnv } from "@/lib/env";
import {
  getRequestVisitorWorkspacePayload,
  isPublicInteractiveDemoActive,
  isRequestAuthenticatedSession,
} from "@/lib/public-demo";
import { getActiveVisitorWorkspace } from "@/modules/workspaces/service";

export async function GET(request: NextRequest) {
  // Reading request.url marks this handler dynamic under Cache Components.
  void request.url;
  const env = getEnv();
  const publicInteractiveDemo = isPublicInteractiveDemoActive(env);
  const authenticated = await isRequestAuthenticatedSession(request);

  let visitorWorkspaceProjectId: string | null = null;
  let visitorWorkspaceExpiresAt: string | null = null;
  if (publicInteractiveDemo) {
    try {
      const wsPayload = await getRequestVisitorWorkspacePayload(request);
      if (wsPayload) {
        const activeWs = await getActiveVisitorWorkspace(getDb(), {
          workspaceId: wsPayload.wid,
          projectId: wsPayload.pid,
          jti: wsPayload.jti,
        });
        if (activeWs) {
          visitorWorkspaceProjectId = activeWs.projectId;
          visitorWorkspaceExpiresAt = activeWs.expiresAt;
        }
      }
    } catch {
      // Non-fatal: status still reports public demo mode
    }
  }

  return jsonOk(
    {
      publicInteractiveDemo,
      authenticated,
      canonicalProjectId: env.PUBLIC_CANONICAL_PROJECT_ID,
      sandboxProjectId: env.PUBLIC_SANDBOX_PROJECT_ID,
      visitorWorkspaceProjectId,
      visitorWorkspaceExpiresAt,
      storageDisabled: env.STORAGE_PROVIDER === "disabled",
      ocrDisabled: env.OCR_PROVIDER === "disabled",
    },
    200
  );
}
