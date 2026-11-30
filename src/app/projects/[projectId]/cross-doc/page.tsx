import { eq } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { CrossDocExplorerClient } from "@/components/cross-doc/CrossDocExplorerClient";
import { getDb } from "@/db";
import { projects } from "@/db/schema";
import { listProjectCrossDocOverview } from "@/modules/cross-doc/service";

async function ProjectCrossDocLoader({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  await connection();
  const { projectId } = await params;

  const db = getDb();
  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) {
    notFound();
  }

  const initialOverview = await listProjectCrossDocOverview(db, project.id, {
    offset: 0,
    limit: 25,
  });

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
                href={`/projects/${project.id}`}
                className="hover:text-slate-900 hover:underline"
              >
                {project.projectCode}
              </Link>
              <span>/</span>
              <span className="font-semibold text-slate-900">
                Cross-Doc Audit
              </span>
            </nav>
            <h1 className="mt-1.5 text-xl font-bold text-slate-950 sm:text-2xl">
              Cross-Document Evidence & Comparison Engine
            </h1>
            <p className="mt-1 text-xs text-slate-600">
              {project.name} · {project.highwayNumber} · {project.state}
            </p>
          </div>
          <Link
            href={`/projects/${project.id}`}
            className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            Back to Project
          </Link>
        </div>
      </header>

      <CrossDocExplorerClient
        project={initialOverview.project}
        initialJob={initialOverview.job}
        initialCoverageSummary={initialOverview.coverageSummary}
        initialFindings={initialOverview.findings}
        initialPagination={initialOverview.pagination}
      />
    </div>
  );
}

export default function ProjectCrossDocPage(props: {
  params: Promise<{ projectId: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-xs text-slate-600">
          Loading cross-document audit workspace...
        </div>
      }
    >
      <ProjectCrossDocLoader params={props.params} />
    </Suspense>
  );
}
