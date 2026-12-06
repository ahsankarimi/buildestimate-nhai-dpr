import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { PROJECT_TYPES } from "@/db/schema/projects";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import {
  buildClearedSessionCookieOptions,
  buildVisitorWorkspaceCookieOptions,
  createVisitorWorkspaceToken,
  validateSameOriginRequest,
  VISITOR_WORKSPACE_COOKIE_NAME,
  VISITOR_WORKSPACE_MAX_AGE_SECONDS,
} from "@/lib/auth";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  extractClientIp,
  getRequestVisitorWorkspacePayload,
  isPublicInteractiveDemoActive,
  isRequestAuthenticatedSession,
} from "@/lib/public-demo";
import {
  createIsolatedVisitorWorkspace,
  deleteVisitorWorkspace,
  getActiveVisitorWorkspace,
  WorkspaceBusyError,
  WorkspaceQuotaExceededError,
} from "@/modules/workspaces/service";

const createWorkspaceBodySchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    highwayNumber: z.string().trim().min(2).max(40).optional(),
    state: z.string().trim().min(2).max(60).optional(),
    corridorLengthKm: z.coerce.number().positive().max(5000).optional(),
    projectType: z.enum(PROJECT_TYPES).optional(),
    seedSampleData: z.boolean().optional(),
  })
  .optional()
  .default({});

export async function GET(request: NextRequest) {
  void request.url;
  const env = getEnv();
  const publicDemo = isPublicInteractiveDemoActive(env);
  const authenticated = await isRequestAuthenticatedSession(request);
  if (!publicDemo && !authenticated) {
    return jsonError("Authentication required.", 401);
  }

  const payload = await getRequestVisitorWorkspacePayload(request);
  if (!payload) {
    return jsonOk({ workspace: null }, 200);
  }

  const active = await getActiveVisitorWorkspace(getDb(), {
    workspaceId: payload.wid,
    projectId: payload.pid,
    jti: payload.jti,
  });

  if (!active) {
    return jsonOk({ workspace: null }, 200);
  }

  return jsonOk(
    {
      workspace: {
        id: active.id,
        projectId: active.projectId,
        status: active.status,
        expiresAt: active.expiresAt,
        createdAt: active.createdAt,
      },
    },
    200
  );
}

export async function POST(request: NextRequest) {
  if (!validateSameOriginRequest(request)) {
    return jsonError("Cross-origin workspace request rejected.", 403);
  }

  const env = getEnv();
  const publicDemo = isPublicInteractiveDemoActive(env);
  const authenticated = await isRequestAuthenticatedSession(request);
  if (!publicDemo && !authenticated) {
    return jsonError("Authentication required.", 401);
  }

  const secret = env.DEMO_SESSION_SECRET;
  if (!secret || secret.trim().length < 32) {
    return jsonError("Workspace signing secret is not configured.", 503);
  }

  let rawBody: unknown = undefined;
  const textBody = await request.text();
  if (textBody.trim().length > 0) {
    try {
      rawBody = JSON.parse(textBody);
    } catch {
      return jsonError("Request body must be valid JSON.", 400);
    }
  }

  const parsed = createWorkspaceBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonError(
      "Invalid workspace creation payload.",
      400,
      formatZodErrors(parsed.error)
    );
  }

  try {
    const jti = randomUUID();
    const { workspace, project } = await createIsolatedVisitorWorkspace(
      getDb(),
      {
        jti,
        clientIp: extractClientIp(request),
        name: parsed.data.name,
        highwayNumber: parsed.data.highwayNumber,
        state: parsed.data.state,
        corridorLengthKm: parsed.data.corridorLengthKm,
        projectType: parsed.data.projectType,
        seedSampleData: parsed.data.seedSampleData,
      }
    );

    const { token } = await createVisitorWorkspaceToken(secret, {
      workspaceId: workspace.id,
      projectId: workspace.projectId,
      jti,
      ttlSeconds: VISITOR_WORKSPACE_MAX_AGE_SECONDS,
    });

    logger.info("Isolated visitor workspace created", {
      workspaceId: workspace.id,
      projectId: workspace.projectId,
      expiresAt: workspace.expiresAt,
    });

    const response = NextResponse.json(
      {
        workspace: {
          id: workspace.id,
          projectId: workspace.projectId,
          status: workspace.status,
          expiresAt: workspace.expiresAt,
          createdAt: workspace.createdAt,
        },
        project,
      },
      { status: 201 }
    );
    response.cookies.set(
      VISITOR_WORKSPACE_COOKIE_NAME,
      token,
      buildVisitorWorkspaceCookieOptions(env.NODE_ENV === "production")
    );
    return response;
  } catch (error) {
    if (error instanceof WorkspaceQuotaExceededError) {
      return jsonError(error.message, 429);
    }
    if (error instanceof WorkspaceBusyError) {
      return jsonError(error.message, 503);
    }
    logger.error("Failed to create visitor workspace", {
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError("Failed to create isolated workspace.", 500);
  }
}

export async function DELETE(request: NextRequest) {
  if (!validateSameOriginRequest(request)) {
    return jsonError("Cross-origin workspace delete request rejected.", 403);
  }

  const env = getEnv();
  const publicDemo = isPublicInteractiveDemoActive(env);
  const authenticated = await isRequestAuthenticatedSession(request);
  if (!publicDemo && !authenticated) {
    return jsonError("Authentication required.", 401);
  }

  const payload = await getRequestVisitorWorkspacePayload(request);
  let deleted = false;
  if (payload) {
    deleted = await deleteVisitorWorkspace(getDb(), {
      workspaceId: payload.wid,
      projectId: payload.pid,
      jti: payload.jti,
    });
  }

  const response = NextResponse.json({ deleted }, { status: 200 });
  response.cookies.set(
    VISITOR_WORKSPACE_COOKIE_NAME,
    "",
    buildClearedSessionCookieOptions(env.NODE_ENV === "production")
  );
  return response;
}
