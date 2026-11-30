import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { ExtractionDashboardClient } from "@/components/extraction/ExtractionDashboardClient";
import { getDb } from "@/db";
import { projects } from "@/db/schema";
import { getEnv } from "@/lib/env";
import { listProjectDocuments } from "@/modules/documents/service";
import { listProjectExtractions } from "@/modules/extraction/service";

async function ProjectExtractionsLoader({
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
  const env = getEnv();

  const [docsResult, extractionsResult] = await Promise.all([
    listProjectDocuments(project.id),
    listProjectExtractions(project.id, { limit: 100, offset: 0 }),
  ]);

  return (
    <ExtractionDashboardClient
      projectId={project.id}
      projectCode={project.projectCode}
      projectName={project.name}
      documents={docsResult.documents}
      initialJobs={extractionsResult.jobs}
      initialResults={extractionsResult.results}
      initialSummary={extractionsResult.summary}
      geminiConfigured={Boolean(env.GEMINI_API_KEY)}
      geminiModel={env.GEMINI_MODEL}
    />
  );
}

export default function ProjectExtractionsPage({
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
      <ProjectExtractionsLoader params={params} />
    </Suspense>
  );
}
