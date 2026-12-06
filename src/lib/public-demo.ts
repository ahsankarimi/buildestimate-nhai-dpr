import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import {
  DEMO_SESSION_COOKIE_NAME,
  isDemoAuthActive,
  verifyDemoSessionToken,
  verifyVisitorWorkspaceToken,
  VISITOR_WORKSPACE_COOKIE_NAME,
  type VisitorWorkspacePayload,
} from "./auth";
import { getDb } from "@/db";
import { getActiveVisitorWorkspace } from "@/modules/workspaces/service";
import { getEnv, type AppEnv } from "./env";
import { checkSlidingWindowRateLimit, type RateLimitRule } from "./rate-limit";

export const PUBLIC_DEMO_RATE_LIMITS: Record<
  "read" | "export" | "run" | "write" | "workspace",
  RateLimitRule
> = {
  read: { windowMs: 60_000, maxRequests: 180 },
  export: { windowMs: 5 * 60_000, maxRequests: 15 },
  run: { windowMs: 5 * 60_000, maxRequests: 10 },
  write: { windowMs: 5 * 60_000, maxRequests: 30 },
  workspace: { windowMs: 15 * 60_000, maxRequests: 8 },
};

/**
 * Fail-closed Production guard:
 * Public interactive demo is NEVER active in Vercel Production or any unverified
 * NODE_ENV=production environment where VERCEL_ENV !== "preview".
 */
export function isPublicInteractiveDemoActive(
  env: Pick<
    AppEnv,
    | "NODE_ENV"
    | "VERCEL_ENV"
    | "PUBLIC_INTERACTIVE_DEMO"
    | "PUBLIC_CANONICAL_PROJECT_ID"
    | "PUBLIC_SANDBOX_PROJECT_ID"
  >
): boolean {
  if (!env.PUBLIC_INTERACTIVE_DEMO) {
    return false;
  }
  if (env.VERCEL_ENV === "production") {
    return false;
  }
  if (env.NODE_ENV === "production" && env.VERCEL_ENV !== "preview") {
    return false;
  }
  if (env.PUBLIC_CANONICAL_PROJECT_ID === env.PUBLIC_SANDBOX_PROJECT_ID) {
    return false;
  }
  return true;
}

export function isAllowedPublicProjectId(
  projectId: string,
  env: Pick<AppEnv, "PUBLIC_CANONICAL_PROJECT_ID">,
  visitorWorkspaceProjectId?: string | null
): boolean {
  const pid = projectId.toLowerCase();
  if (pid === env.PUBLIC_CANONICAL_PROJECT_ID.toLowerCase()) {
    return true;
  }
  if (
    visitorWorkspaceProjectId &&
    pid === visitorWorkspaceProjectId.toLowerCase()
  ) {
    return true;
  }
  return false;
}

export interface PublicDemoEvaluation {
  allowed: boolean;
  status: 401 | 403 | 429 | 200;
  reason?: string;
  rateBucket?: keyof typeof PUBLIC_DEMO_RATE_LIMITS;
  retryAfterSeconds?: number;
}

const PUBLIC_PROJECT_GET_SUFFIXES = new Set([
  "",
  "/review",
  "/validations",
  "/cross-doc",
  "/datasets",
  "/extractions",
  "/xlsx",
  "/pptx",
  "/kmz",
]);

const PROJECT_PATH_REGEX = /^\/projects\/([0-9a-f-]{36})(\/.*)?$/i;
const DOCUMENT_PAGE_REGEX = /^\/documents\/([0-9a-f-]{36})$/i;

const API_PROJECT_GET_REGEX =
  /^\/api\/projects\/([0-9a-f-]{36})(?:\/(review-dashboard|documents|findings|cross-doc|cross-doc\/findings\/[0-9a-f-]{36}|observations|audit-logs|datasets|extractions|xlsx|xlsx\/[0-9a-f-]{36}|xlsx\/[0-9a-f-]{36}\/worksheets\/[0-9a-f-]{36}\/rows|pptx|pptx\/[0-9a-f-]{36}|kmz|kmz\/[0-9a-f-]{36}|kmz\/[0-9a-f-]{36}\/placemarks\/[0-9a-f-]{36}\/blocks|validate|export\/pdf|export\/xlsx))?$/i;

const API_PROJECT_SANDBOX_RUN_REGEX =
  /^\/api\/projects\/([0-9a-f-]{36})\/(validate|cross-doc\/run)$/i;

const API_PROJECT_SANDBOX_WRITE_REGEX =
  /^\/api\/projects\/([0-9a-f-]{36})\/(cross-doc\/findings\/[0-9a-f-]{36}\/review|observations|observations\/[0-9a-f-]{36})$/i;

const API_NON_PROJECT_GET_PATTERNS = [
  /^\/api\/projects$/i,
  /^\/api\/demo\/status$/i,
  /^\/api\/demo\/workspace$/i,
  /^\/api\/validation\/rules$/i,
  /^\/api\/findings\/[0-9a-f-]{36}$/i,
  /^\/api\/validations\/jobs\/[0-9a-f-]{36}$/i,
  /^\/api\/datasets\/[0-9a-f-]{36}$/i,
  /^\/api\/extractions\/jobs\/[0-9a-f-]{36}$/i,
  /^\/api\/extractions\/results\/[0-9a-f-]{36}$/i,
  /^\/api\/documents\/[0-9a-f-]{36}$/i,
  /^\/api\/documents\/[0-9a-f-]{36}\/pages$/i,
  /^\/api\/documents\/[0-9a-f-]{36}\/extract$/i,
];

const API_NON_PROJECT_SANDBOX_WRITE_PATTERNS = [
  /^\/api\/findings\/[0-9a-f-]{36}\/review$/i,
  /^\/api\/extractions\/results\/[0-9a-f-]{36}\/review$/i,
];

export function evaluatePublicDemoRequest(
  pathname: string,
  method: string,
  env: Pick<
    AppEnv,
    | "NODE_ENV"
    | "VERCEL_ENV"
    | "PUBLIC_INTERACTIVE_DEMO"
    | "PUBLIC_CANONICAL_PROJECT_ID"
    | "PUBLIC_SANDBOX_PROJECT_ID"
  >,
  clientIp: string = "anonymous",
  visitorWorkspaceProjectId?: string | null
): PublicDemoEvaluation {
  if (!isPublicInteractiveDemoActive(env)) {
    return { allowed: false, status: 401, reason: "Authentication required." };
  }

  const upperMethod = method.toUpperCase();
  const isRead = upperMethod === "GET" || upperMethod === "HEAD";

  // 1. Page routes (GET/HEAD only)
  if (!pathname.startsWith("/api/") && pathname !== "/api") {
    if (!isRead) {
      return { allowed: false, status: 403, reason: "Method not allowed." };
    }
    if (pathname === "/" || pathname === "/login" || DOCUMENT_PAGE_REGEX.test(pathname)) {
      return { allowed: true, status: 200 };
    }
    const projMatch = PROJECT_PATH_REGEX.exec(pathname);
    if (projMatch) {
      const projectId = projMatch[1]!.toLowerCase();
      const suffix = projMatch[2] ?? "";
      if (!isAllowedPublicProjectId(projectId, env, visitorWorkspaceProjectId)) {
        return {
          allowed: false,
          status: 403,
          reason: "Project is not available in your workspace.",
        };
      }
      if (PUBLIC_PROJECT_GET_SUFFIXES.has(suffix)) {
        return { allowed: true, status: 200 };
      }
    }
    return { allowed: false, status: 401, reason: "Authentication required." };
  }

  // 2. API routes
  let rateBucket: keyof typeof PUBLIC_DEMO_RATE_LIMITS | undefined;

  if (pathname === "/api/demo/workspace" && (isRead || upperMethod === "POST" || upperMethod === "DELETE")) {
    rateBucket = isRead ? "read" : "workspace";
  } else if (isRead) {
    const apiProjMatch = API_PROJECT_GET_REGEX.exec(pathname);
    if (apiProjMatch) {
      const projectId = apiProjMatch[1]!.toLowerCase();
      const subPath = apiProjMatch[2] ?? "";
      if (!isAllowedPublicProjectId(projectId, env, visitorWorkspaceProjectId)) {
        return {
          allowed: false,
          status: 403,
          reason: "Project is not available in your workspace.",
        };
      }
      rateBucket =
        subPath === "export/pdf" || subPath === "export/xlsx"
          ? "export"
          : "read";
    } else if (API_NON_PROJECT_GET_PATTERNS.some((re) => re.test(pathname))) {
      rateBucket = "read";
    } else {
      return { allowed: false, status: 401, reason: "Authentication required." };
    }
  } else if (upperMethod === "POST" || upperMethod === "PATCH") {
    if (pathname === "/api/demo/sandbox/reset") {
      return {
        allowed: false,
        status: 401,
        reason: "Admin authentication required to reset the demo sandbox.",
      };
    }

    const runMatch = API_PROJECT_SANDBOX_RUN_REGEX.exec(pathname);
    const writeMatch = API_PROJECT_SANDBOX_WRITE_REGEX.exec(pathname);
    const scopedMatch = runMatch ?? writeMatch;

    if (scopedMatch) {
      const projectId = scopedMatch[1]!.toLowerCase();
      if (projectId === env.PUBLIC_CANONICAL_PROJECT_ID.toLowerCase()) {
        return {
          allowed: false,
          status: 403,
          reason:
            "Canonical NH-753B showcase project is strictly read-only. Create your own isolated workspace to run interactive checks.",
        };
      }
      if (
        !visitorWorkspaceProjectId ||
        projectId !== visitorWorkspaceProjectId.toLowerCase()
      ) {
        return {
          allowed: false,
          status: 403,
          reason:
            "Mutations are restricted to your own isolated visitor workspace.",
        };
      }
      rateBucket = runMatch ? "run" : "write";
    } else if (
      upperMethod === "PATCH" &&
      API_NON_PROJECT_SANDBOX_WRITE_PATTERNS.some((re) => re.test(pathname))
    ) {
      if (!visitorWorkspaceProjectId) {
        return {
          allowed: false,
          status: 403,
          reason: "An active isolated visitor workspace is required for this operation.",
        };
      }
      // Route handler will verify the target entity belongs strictly to the visitor's workspace.
      rateBucket = "write";
    } else {
      return {
        allowed: false,
        status: 401,
        reason: "Authentication required for this operation.",
      };
    }
  } else {
    return {
      allowed: false,
      status: 401,
      reason: "Authentication required for this operation.",
    };
  }

  const rl = checkSlidingWindowRateLimit(
    `${clientIp}:${rateBucket}`,
    PUBLIC_DEMO_RATE_LIMITS[rateBucket]
  );
  if (!rl.allowed) {
    return {
      allowed: false,
      status: 429,
      reason: "Public demo rate limit exceeded. Please wait before retrying.",
      rateBucket,
      retryAfterSeconds: rl.retryAfterSeconds,
    };
  }

  return { allowed: true, status: 200, rateBucket };
}

export function extractClientIp(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  return realIp || "anonymous";
}

export async function isRequestAuthenticatedSession(
  request?: NextRequest
): Promise<boolean> {
  const env = getEnv();
  if (!isDemoAuthActive(env)) {
    return true;
  }
  const secret = env.DEMO_SESSION_SECRET;
  if (!secret) {
    return false;
  }
  let token: string | undefined;
  if (request) {
    token = request.cookies.get(DEMO_SESSION_COOKIE_NAME)?.value;
  } else {
    const cookieStore = await cookies();
    token = cookieStore.get(DEMO_SESSION_COOKIE_NAME)?.value;
  }
  const session = await verifyDemoSessionToken(token, secret);
  return session !== null;
}

export async function getRequestVisitorWorkspacePayload(
  request?: NextRequest
): Promise<VisitorWorkspacePayload | null> {
  const env = getEnv();
  const secret = env.DEMO_SESSION_SECRET;
  if (!secret) {
    return null;
  }
  let token: string | undefined;
  if (request) {
    token = request.cookies.get(VISITOR_WORKSPACE_COOKIE_NAME)?.value;
  } else {
    const cookieStore = await cookies();
    token = cookieStore.get(VISITOR_WORKSPACE_COOKIE_NAME)?.value;
  }
  return verifyVisitorWorkspaceToken(token, secret);
}

export async function getActiveVisitorWorkspaceProjectId(
  request?: NextRequest
): Promise<string | null> {
  try {
    const payload = await getRequestVisitorWorkspacePayload(request);
    if (!payload) {
      return null;
    }
    const activeWs = await getActiveVisitorWorkspace(getDb(), {
      workspaceId: payload.wid,
      projectId: payload.pid,
      jti: payload.jti,
    });
    return activeWs?.projectId ?? null;
  } catch {
    return null;
  }
}

/**
 * Enforces server-side project scope for all project/entity routes (GET and PATCH/POST/DELETE)
 * when an unauthenticated visitor accesses the public interactive demo.
 */
export async function enforcePublicProjectScope(options: {
  request: NextRequest;
  projectId: string | null | undefined;
  mode: "read" | "write";
}): Promise<NextResponse | null> {
  const env = getEnv();
  if (!isPublicInteractiveDemoActive(env)) {
    return null;
  }
  const authenticated = await isRequestAuthenticatedSession(options.request);
  if (authenticated) {
    return null;
  }

  const pid = options.projectId?.toLowerCase();
  if (!pid) {
    return NextResponse.json(
      { error: "Resource project scope could not be verified." },
      { status: 403 }
    );
  }

  const wsPayload = await getRequestVisitorWorkspacePayload(options.request);
  let activeVisitorProjectId: string | null = null;
  if (wsPayload) {
    const activeWs = await getActiveVisitorWorkspace(getDb(), {
      workspaceId: wsPayload.wid,
      projectId: wsPayload.pid,
      jti: wsPayload.jti,
    });
    if (activeWs) {
      activeVisitorProjectId = activeWs.projectId.toLowerCase();
    }
  }

  if (options.mode === "read") {
    if (!isAllowedPublicProjectId(pid, env, activeVisitorProjectId)) {
      return NextResponse.json(
        { error: "Project is not available in your workspace." },
        { status: 403 }
      );
    }
    return null;
  }

  // Write mode: strictly the visitor's own active workspace only
  if (pid === env.PUBLIC_CANONICAL_PROJECT_ID.toLowerCase()) {
    return NextResponse.json(
      {
        error:
          "Canonical NH-753B showcase project is strictly read-only. Create your own isolated workspace for interactive reviews.",
      },
      { status: 403 }
    );
  }
  if (!activeVisitorProjectId || pid !== activeVisitorProjectId) {
    return NextResponse.json(
      { error: "Public mutations are restricted to your own isolated workspace." },
      { status: 403 }
    );
  }
  return null;
}
