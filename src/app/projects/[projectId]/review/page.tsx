import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { getDb } from "@/db";
import {
  ReviewDashboardNotFoundError,
  getProjectReviewDashboardOverview,
  listProjectAuditLogs,
  listProjectObservations,
} from "@/modules/review-dashboard";
import { listProjectFindings } from "@/modules/validation/service";
import { ReviewDashboardClient } from "./ReviewDashboardClient";

async function ProjectReviewLoader({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  await connection();
  const { projectId } = await params;
  const db = getDb();

  let overview;
  try {
    overview = await getProjectReviewDashboardOverview(db, projectId, {
      offset: 0,
      limit: 25,
    });
  } catch (error) {
    if (error instanceof ReviewDashboardNotFoundError) {
      notFound();
    }
    throw error;
  }

  const [initialObservations, initialAuditLogs, validationResult] =
    await Promise.all([
      listProjectObservations(db, projectId, { offset: 0, limit: 25 }),
      listProjectAuditLogs(db, projectId, { offset: 0, limit: 25 }),
      listProjectFindings(db, projectId, {}),
    ]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <div>
            <nav className="flex items-center gap-2 text-xs text-slate-500">
              <Link href="/" className="hover:text-slate-900 hover:underline">
                Dashboard
              </Link>
              <span>/</span>
              <Link
                href={`/projects/${overview.project.id}`}
                className="hover:text-slate-900 hover:underline"
              >
                {overview.project.projectCode}
              </Link>
              <span>/</span>
              <span className="font-semibold text-slate-900">
                Review &amp; Observations
              </span>
            </nav>
            <h1 className="mt-1.5 text-xl font-bold text-slate-950 sm:text-2xl">
              Review &amp; Observations Dashboard
            </h1>
            <p className="mt-1 text-xs text-slate-600">
              {overview.project.name} · {overview.project.highwayNumber} ·{" "}
              {overview.project.state}
            </p>
          </div>
          <Link
            href={`/projects/${overview.project.id}`}
            className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            Back to Project
          </Link>
        </div>
      </header>

      <ReviewDashboardClient
        initialOverview={overview}
        initialObservations={initialObservations}
        initialAuditLogs={initialAuditLogs}
        initialValidationFindings={validationResult.findings}
      />
    </div>
  );
}

export default function ProjectReviewPage(props: {
  params: Promise<{ projectId: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-xs text-slate-600">
          Loading review &amp; observations dashboard...
        </div>
      }
    >
      <ProjectReviewLoader params={props.params} />
    </Suspense>
  );
}
