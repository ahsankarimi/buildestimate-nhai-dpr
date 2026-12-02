import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api-response";
import {
  buildSessionCookieOptions,
  createDemoSessionToken,
  DEMO_SESSION_COOKIE_NAME,
  isDemoAuthActive,
  sanitizeRedirectPath,
  validateSameOriginRequest,
  verifyDemoPassword,
} from "@/lib/auth";
import { getEnv } from "@/lib/env";

const loginBodySchema = z.object({
  password: z.string().min(1, "Password is required.").max(512),
  next: z.string().optional(),
});

export async function POST(request: NextRequest) {
  if (!validateSameOriginRequest(request)) {
    return jsonError("Cross-origin login request rejected.", 403);
  }

  let env;
  try {
    env = getEnv();
  } catch {
    return jsonError("Authentication service is not configured.", 503);
  }

  if (!isDemoAuthActive(env) || !env.DEMO_ACCESS_PASSWORD || !env.DEMO_SESSION_SECRET) {
    return jsonError(
      "Private demo authentication is not configured for this environment.",
      503
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }

  const parsed = loginBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Access password is required.", 400);
  }

  const valid = verifyDemoPassword(
    parsed.data.password,
    env.DEMO_ACCESS_PASSWORD
  );
  if (!valid) {
    return jsonError("Invalid demo access password.", 401);
  }

  // Always issue a fresh token with a new random jti to prevent session fixation.
  const token = await createDemoSessionToken(env.DEMO_SESSION_SECRET);
  const redirectTo = sanitizeRedirectPath(parsed.data.next);

  const response = NextResponse.json(
    {
      authenticated: true,
      redirectTo,
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );

  response.cookies.set(
    DEMO_SESSION_COOKIE_NAME,
    token,
    buildSessionCookieOptions(env.NODE_ENV === "production")
  );

  return response;
}
