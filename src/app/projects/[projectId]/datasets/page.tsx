import { eq } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { DatasetManifestClient } from "@/components/datasets/DatasetManifestClient";
import { getDb } from "@/db";
import { projects } from "@/db/schema";
import {
  getProjectDatasetById,
  listProjectDatasets,
} from "@/modules/datasets/service";

async function ProjectDatasetsLoader({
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

  const listResult = await listProjectDatasets(project.id, { db });
  const initialSelectedDetail =
    listResult.manifests.length > 0
      ? await getProjectDatasetById(project.id, listResult.manifests[0].id, {
          db,
        })
      : null;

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
                className="font-mono font-semibold text-amber-800 hover:underline"
              >
                {project.projectCode}
              </Link>
              <span>/</span>
              <span>Dataset Manifests</span>
            </nav>
            <h1 className="mt-1.5 text-xl font-bold text-slate-950 sm:text-2xl">
              Dataset Manifest &amp; Registration
            </h1>
            <p className="mt-1 text-xs text-slate-600">
              {project.name} · Read-only local dataset verification
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/projects/${project.id}/xlsx`}
              className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              XLSX Workbooks
            </Link>
            <Link
              href={`/projects/${project.id}/pptx`}
              className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              PPTX Presentations
            </Link>
            <Link
              href={`/projects/${project.id}/kmz`}
              className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              KMZ / KML Alignments
            </Link>
            <Link
              href={`/projects/${project.id}`}
              className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              Back to Project
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <DatasetManifestClient
          projectId={project.id}
          initialManifests={listResult.manifests}
          initialSelectedDetail={initialSelectedDetail}
        />
      </main>
    </div>
  );
}

export default function ProjectDatasetsPage({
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
      <ProjectDatasetsLoader params={params} />
    </Suspense>
  );
}
