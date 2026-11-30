import type { NextRequest } from "next/server";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { logger } from "@/lib/logger";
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

    const result = await listProjects(parsedQuery.data);
    return jsonOk(result, 200);
  } catch (error) {
    logger.error("Failed to list DPR projects", {
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError("Failed to fetch DPR projects.", 500);
  }
}

export async function POST(request: NextRequest) {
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
