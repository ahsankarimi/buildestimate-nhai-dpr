import { NextResponse, type NextRequest } from "next/server";
import { jsonError } from "@/lib/api-response";
import {
  buildClearedSessionCookieOptions,
  DEMO_SESSION_COOKIE_NAME,
  validateSameOriginRequest,
} from "@/lib/auth";
import { getEnv } from "@/lib/env";

export async function POST(request: NextRequest) {
  if (!validateSameOriginRequest(request)) {
    return jsonError("Cross-origin logout request rejected.", 403);
  }

  let isProduction = process.env.NODE_ENV === "production";
  try {
    isProduction = getEnv().NODE_ENV === "production";
  } catch {
    // Allow logout even if optional env checks fail.
  }

  const response = NextResponse.json(
    {
      authenticated: false,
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
    "",
    buildClearedSessionCookieOptions(isProduction)
  );

  return response;
}
