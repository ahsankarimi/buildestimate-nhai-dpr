import { eq } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { KmzExplorerClient } from "@/components/kmz/KmzExplorerClient";
import { getDb } from "@/db";
import { projects } from "@/db/schema";
import {
  getKmzDocumentPaginatedOverview,
  getKmzPlacemarkCoordinateBlocks,
  listProjectKmzDocuments,
} from "@/modules/kmz/queries";

async function ProjectKmzLoader({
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

  const initialOverview = await listProjectKmzDocuments(project.id, { db });
  const initialDocumentDetail =
    initialOverview.documents.length > 0
      ? await getKmzDocumentPaginatedOverview(
          project.id,
          initialOverview.documents[0].id,
          { placemarkOffset: 0, placemarkLimit: 25 },
          { db }
        )
      : null;
  const initialBlocksPage =
    initialDocumentDetail && initialDocumentDetail.placemarks.length > 0
      ? await getKmzPlacemarkCoordinateBlocks(
          project.id,
          initialDocumentDetail.document.id,
          initialDocumentDetail.placemarks[0].id,
          { blockOffset: 0, blockLimit: 50 },
          { db }
        )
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
              <span>KMZ / KML Alignments</span>
            </nav>
            <h1 className="mt-1.5 text-xl font-bold text-slate-950 sm:text-2xl">
              KMZ / KML Geospatial Ingestion &amp; Inspector
            </h1>
            <p className="mt-1 text-xs text-slate-600">
              {project.name} · Security-preflighted KML extraction with raw
              coordinate &amp; hierarchy preservation
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/projects/${project.id}/datasets`}
              className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              Dataset Manifests
            </Link>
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
              href={`/projects/${project.id}`}
              className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              Back to Project
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <KmzExplorerClient
          projectId={project.id}
          initialOverview={initialOverview}
          initialDocumentDetail={initialDocumentDetail}
          initialBlocksPage={initialBlocksPage}
        />
      </main>
    </div>
  );
}

export default function ProjectKmzPage({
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
      <ProjectKmzLoader params={params} />
    </Suspense>
  );
}
