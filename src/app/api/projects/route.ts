import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  getRequestVisitorWorkspacePayload,
  isAllowedPublicProjectId,
  isPublicInteractiveDemoActive,
  isRequestAuthenticatedSession,
} from "@/lib/public-demo";
import { getActiveVisitorWorkspace } from "@/modules/workspaces/service";
import {
  createProjectSchema,
  listProjectsQuerySchema,
} from "@/modules/projects/schemas";
import {
  createProject,
  DuplicateProjectCodeError,
  listProjects,
} from "@/modules/projects/service";

export async function GET(request: NextRequest) {
  try {
    const url = new URL(request.url);
    const rawParams = {
      search: url.searchParams.get("search") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      dprStage: url.searchParams.get("dprStage") ?? undefined,
      projectType: url.searchParams.get("projectType") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
      offset: url.searchParams.get("offset") ?? undefined,
    };

    const parsedQuery = listProjectsQuerySchema.safeParse(rawParams);
    if (!parsedQuery.success) {
      return jsonError(
        "Invalid project query parameters.",
        400,
        formatZodErrors(parsedQuery.error)
      );
    }

    const env = getEnv();
    const isPublicDemo =
      isPublicInteractiveDemoActive(env) &&
      !(await isRequestAuthenticatedSession(request));

    let activeVisitorProjectId: string | null = null;
    if (isPublicDemo) {
      const wsPayload = await getRequestVisitorWorkspacePayload(request);
      if (wsPayload) {
        const activeWs = await getActiveVisitorWorkspace(getDb(), {
          workspaceId: wsPayload.wid,
          projectId: wsPayload.pid,
          jti: wsPayload.jti,
        });
        activeVisitorProjectId = activeWs?.projectId ?? null;
      }
    }

    const result = await listProjects(parsedQuery.data);

    if (isPublicDemo) {
      const visibleProjects = result.projects.filter((project) =>
        isAllowedPublicProjectId(project.id, env, activeVisitorProjectId)
      );
      return jsonOk(
        {
          ...result,
          projects: visibleProjects,
          total: visibleProjects.length,
          summary: {
            totalProjects: visibleProjects.length,
            activeProjects: visibleProjects.filter((p) => p.status === "ACTIVE")
              .length,
            totalCorridorKm: visibleProjects.reduce(
              (sum, p) => sum + p.corridorLengthKm,
              0
            ),
            totalEstimatedCostCr: visibleProjects.reduce(
              (sum, p) => sum + (p.estimatedCostCr ?? 0),
              0
            ),
          },
        },
        200
      );
    }

    return jsonOk(result, 200);
  } catch (error) {
    logger.error("Failed to list DPR projects", {
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError("Failed to fetch DPR projects.", 500);
  }
}

export async function POST(request: NextRequest) {
  if (!(await isRequestAuthenticatedSession(request))) {
    return jsonError(
      "Admin authentication required to create standalone projects.",
      401
    );
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }

  const parsed = createProjectSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(
      "Validation failed for DPR project payload.",
      400,
      formatZodErrors(parsed.error)
    );
  }

  try {
    const project = await createProject(parsed.data);
    logger.info("DPR project created", {
      projectId: project.id,
      projectCode: project.projectCode,
    });
    return jsonOk({ project }, 201);
  } catch (error) {
    if (error instanceof DuplicateProjectCodeError) {
      return jsonError(error.message, 409, [
        { field: "projectCode", message: error.message },
      ]);
    }

    logger.error("Failed to create DPR project", {
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError("Failed to create DPR project.", 500);
  }
}
