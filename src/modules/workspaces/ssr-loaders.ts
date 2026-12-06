import { checkDatabaseHealth } from "@/db";
import { getEnv } from "@/lib/env";
import {
  getActiveVisitorWorkspaceProjectId,
  isAllowedPublicProjectId,
  isPublicInteractiveDemoActive,
  isRequestAuthenticatedSession,
} from "@/lib/public-demo";
import { getDocumentPages } from "@/modules/documents/service";
import { listProjects } from "@/modules/projects/service";

export async function loadDashboardData() {
  const env = getEnv();
  const isPublicDemo =
    isPublicInteractiveDemoActive(env) && !(await isRequestAuthenticatedSession());

  const visitorProjectId = isPublicDemo
    ? await getActiveVisitorWorkspaceProjectId()
    : null;

  const [health, rawListing] = await Promise.all([
    checkDatabaseHealth(),
    listProjects({ limit: 50, offset: 0 }),
  ]);

  const listing = isPublicDemo
    ? (() => {
        const projects = rawListing.projects.filter((p) =>
          isAllowedPublicProjectId(p.id, env, visitorProjectId)
        );
        return {
          ...rawListing,
          projects,
          total: projects.length,
          summary: {
            totalProjects: projects.length,
            activeProjects: projects.filter((p) => p.status === "ACTIVE").length,
            totalCorridorKm: projects.reduce(
              (sum, p) => sum + p.corridorLengthKm,
              0
            ),
            totalEstimatedCostCr: projects.reduce(
              (sum, p) => sum + (p.estimatedCostCr ?? 0),
              0
            ),
          },
        };
      })()
    : rawListing;

  return {
    listing,
    initialHealth: {
      status: (health.connected && health.schemaReady ? "ok" : "degraded") as
        | "ok"
        | "degraded",
      service: env.APP_NAME,
      timestamp: new Date().toISOString(),
      database: health,
    },
    maxUploadSizeBytes: env.MAX_UPLOAD_SIZE_BYTES,
  };
}

export async function loadDocumentViewerData(documentId: string) {
  const result = await getDocumentPages(documentId, {
    limit: 200,
    offset: 0,
  });

  const env = getEnv();
  if (
    isPublicInteractiveDemoActive(env) &&
    !(await isRequestAuthenticatedSession())
  ) {
    const visitorProjectId = await getActiveVisitorWorkspaceProjectId();
    if (
      !isAllowedPublicProjectId(result.document.projectId, env, visitorProjectId)
    ) {
      return null;
    }
  }

  return result;
}
