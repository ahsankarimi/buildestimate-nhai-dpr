import type { NextRequest } from "next/server";
import { jsonOk } from "@/lib/api-response";
import { getEnv } from "@/lib/env";
import {
  isPublicInteractiveDemoActive,
  isRequestAuthenticatedSession,
} from "@/lib/public-demo";

export async function GET(request: NextRequest) {
  // Reading request.url marks this handler dynamic under Cache Components.
  void request.url;
  const env = getEnv();
  const publicInteractiveDemo = isPublicInteractiveDemoActive(env);
  const authenticated = await isRequestAuthenticatedSession(request);

  return jsonOk(
    {
      publicInteractiveDemo,
      authenticated,
      canonicalProjectId: env.PUBLIC_CANONICAL_PROJECT_ID,
      sandboxProjectId: env.PUBLIC_SANDBOX_PROJECT_ID,
      storageDisabled: env.STORAGE_PROVIDER === "disabled",
      ocrDisabled: env.OCR_PROVIDER === "disabled",
    },
    200
  );
}
