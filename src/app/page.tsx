import { connection } from "next/server";
import { Suspense } from "react";
import { DprDashboard } from "@/components/dashboard/DprDashboard";
import { checkDatabaseHealth, getDb } from "@/db";
import { getEnv } from "@/lib/env";
import {
  isAllowedPublicProjectId,
  isPublicInteractiveDemoActive,
  isRequestAuthenticatedSession,
} from "@/lib/public-demo";
import { ensureSandboxInitialized } from "@/modules/demo-sandbox/service";
import { listProjects } from "@/modules/projects/service";

async function DashboardDataShell() {
  await connection();

  const env = getEnv();
  const isPublicDemo =
    isPublicInteractiveDemoActive(env) && !(await isRequestAuthenticatedSession());

  if (isPublicDemo) {
    await ensureSandboxInitialized(getDb());
  }

  const [health, rawListing] = await Promise.all([
    checkDatabaseHealth(),
    listProjects({ limit: 50, offset: 0 }),
  ]);

  const listing = isPublicDemo
    ? (() => {
        const projects = rawListing.projects.filter((p) =>
          isAllowedPublicProjectId(p.id, env)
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

  const initialHealth = {
    status: (health.connected && health.schemaReady ? "ok" : "degraded") as
      | "ok"
      | "degraded",
    service: env.APP_NAME,
    timestamp: new Date().toISOString(),
    database: health,
  };

  return (
    <DprDashboard
      initialProjects={listing.projects}
      initialTotal={listing.total}
      initialSummary={listing.summary}
      initialHealth={initialHealth}
      maxUploadSizeBytes={env.MAX_UPLOAD_SIZE_BYTES}
    />
  );
}

function DashboardFallback() {
  return (
    <div className="min-h-screen bg-slate-50 p-6 sm:p-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <div className="h-20 animate-pulse rounded-2xl bg-slate-200/70" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="h-24 animate-pulse rounded-2xl bg-slate-200/70" />
          <div className="h-24 animate-pulse rounded-2xl bg-slate-200/70" />
          <div className="h-24 animate-pulse rounded-2xl bg-slate-200/70" />
          <div className="h-24 animate-pulse rounded-2xl bg-slate-200/70" />
        </div>
        <div className="h-96 animate-pulse rounded-2xl bg-slate-200/70" />
      </div>
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense fallback={<DashboardFallback />}>
      <DashboardDataShell />
    </Suspense>
  );
}
