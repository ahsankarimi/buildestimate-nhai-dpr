import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { ValidationDashboardClient } from "@/components/validation/ValidationDashboardClient";
import { getDb } from "@/db";
import { projects } from "@/db/schema";
import {
  listProjectFindings,
  listProjectValidationJobs,
  listValidationRules,
} from "@/modules/validation/service";

async function ProjectValidationsLoader({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  await connection();
  const { projectId } = await params;

  const db = getDb();
  const projRows = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (projRows.length === 0) {
    notFound();
  }

  const project = projRows[0];
  const [jobs, findingsResult, rules] = await Promise.all([
    listProjectValidationJobs(db, project.id),
    listProjectFindings(db, project.id, {}),
    listValidationRules(db),
  ]);

  const initialJob = jobs[0] ?? null;

  return (
    <ValidationDashboardClient
      projectId={project.id}
      projectCode={project.projectCode}
      projectName={project.name}
      initialJob={initialJob}
      initialJobs={jobs}
      initialSummary={findingsResult.summary}
      initialFindings={findingsResult.findings}
      initialRules={rules}
    />
  );
}

export default function ProjectValidationsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 p-6 sm:p-8">
          <div className="mx-auto h-96 max-w-7xl animate-pulse rounded-2xl bg-slate-200/70" />
        </div>
      }
    >
      <ProjectValidationsLoader params={params} />
    </Suspense>
  );
}
