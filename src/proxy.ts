import { NextResponse, type NextRequest } from "next/server";
import {
  DEMO_SESSION_COOKIE_NAME,
  isDemoAuthActive,
  sanitizeRedirectPath,
  validateSameOriginRequest,
  verifyDemoSessionToken,
  verifyVisitorWorkspaceToken,
  VISITOR_WORKSPACE_COOKIE_NAME,
} from "@/lib/auth";
import { getEnv } from "@/lib/env";
import {
  evaluatePublicDemoRequestAsync,
  extractClientIp,
} from "@/lib/public-demo";

const PUBLIC_API_PATHS = new Set([
  "/api/auth/login",
  "/api/auth/logout",
  "/api/health",
]);

function isPublicPagePath(pathname: string): boolean {
  return pathname === "/login";
}

function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (isApiPath(pathname) && !validateSameOriginRequest(request)) {
    return NextResponse.json(
      { error: "Cross-origin mutation request rejected." },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  let env;
  try {
    env = getEnv();
  } catch {
    // Fail closed if environment configuration is invalid or missing secrets.
    if (pathname === "/api/health") {
      return NextResponse.next();
    }
    if (isApiPath(pathname)) {
      return NextResponse.json(
        { error: "Authentication configuration error." },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    return new NextResponse("Service temporarily unavailable.", {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }

  if (PUBLIC_API_PATHS.has(pathname)) {
    return NextResponse.next();
  }

  if (!isDemoAuthActive(env)) {
    return NextResponse.next();
  }

  const secret = env.DEMO_SESSION_SECRET;
  if (!secret) {
    if (isApiPath(pathname)) {
      return NextResponse.json(
        { error: "Authentication service is not configured." },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    return new NextResponse("Authentication service is not configured.", {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const sessionToken = request.cookies.get(DEMO_SESSION_COOKIE_NAME)?.value;
  const session = await verifyDemoSessionToken(sessionToken, secret);

  if (isPublicPagePath(pathname)) {
    if (session) {
      const target = sanitizeRedirectPath(
        request.nextUrl.searchParams.get("next")
      );
      return NextResponse.redirect(new URL(target, request.url));
    }
    return NextResponse.next();
  }

  if (!session) {
    const wsToken = request.cookies.get(VISITOR_WORKSPACE_COOKIE_NAME)?.value;
    const wsPayload = await verifyVisitorWorkspaceToken(wsToken, secret);
    const publicEval = await evaluatePublicDemoRequestAsync(
      pathname,
      request.method,
      env,
      extractClientIp(request),
      wsPayload?.pid ?? null
    );
    if (publicEval.allowed) {
      return NextResponse.next();
    }

    if (isApiPath(pathname)) {
      const headers: Record<string, string> = { "Cache-Control": "no-store" };
      if (publicEval.retryAfterSeconds) {
        headers["Retry-After"] = String(publicEval.retryAfterSeconds);
      }
      return NextResponse.json(
        { error: publicEval.reason ?? "Authentication required." },
        { status: publicEval.status, headers }
      );
    }

    if (publicEval.status === 403 || publicEval.status === 503 || publicEval.status === 429) {
      return new NextResponse(publicEval.reason ?? "Forbidden.", {
        status: publicEval.status,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const nextTarget = sanitizeRedirectPath(`${pathname}${search}`);
    const loginUrl = new URL("/login", request.url);
    if (nextTarget !== "/") {
      loginUrl.searchParams.set("next", nextTarget);
    }
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
