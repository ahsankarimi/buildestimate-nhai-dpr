import { eq } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { DocumentUploadWorkspace } from "@/components/documents/DocumentUploadWorkspace";
import { getDb } from "@/db";
import { projects } from "@/db/schema";
import { getEnv } from "@/lib/env";
import { listProjectDocuments } from "@/modules/documents/service";

async function ProjectWorkspaceLoader({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  await connection();
  const { projectId } = await params;

  const db = getDb();
  const rows = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (rows.length === 0) {
    notFound();
  }

  const project = rows[0];
  const env = getEnv();
  const docsResult = await listProjectDocuments(project.id);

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
              <span className="font-mono font-semibold text-amber-800">
                {project.projectCode}
              </span>
            </nav>
            <h1 className="mt-1.5 text-xl font-bold text-slate-950 sm:text-2xl">
              {project.name}
            </h1>
            <p className="mt-1 text-xs text-slate-600">
              {project.highwayNumber} · {project.state} ·{" "}
              {project.corridorLengthKm.toFixed(2)} km · {project.projectType} ·
              Stage: {project.dprStage}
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
              href={`/projects/${project.id}/kmz`}
              className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              KMZ / KML Alignments
            </Link>
            <Link
              href={`/projects/${project.id}/extractions`}
              className="inline-flex items-center justify-center rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              Gemini AI Extraction
            </Link>
            <Link
              href={`/projects/${project.id}/validations`}
              className="inline-flex items-center justify-center rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-700"
            >
              Engineering Validation
            </Link>
            <Link
              href={`/projects/${project.id}/cross-doc`}
              className="inline-flex items-center justify-center rounded-xl bg-indigo-700 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-800"
            >
              Cross-Doc Audit
            </Link>
            <Link
              href={`/projects/${project.id}/review`}
              className="inline-flex items-center justify-center rounded-xl bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
            >
              Review &amp; Observations
            </Link>
            <Link
              href="/"
              className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              Back to All Projects
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <DocumentUploadWorkspace
          projectId={project.id}
          projectCode={project.projectCode}
          projectName={project.name}
          maxUploadSizeBytes={env.MAX_UPLOAD_SIZE_BYTES}
          storageDisabled={env.STORAGE_PROVIDER === "disabled"}
          initialDocuments={docsResult.documents}
        />
      </main>
    </div>
  );
}

export default function ProjectWorkspacePage({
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
      <ProjectWorkspaceLoader params={params} />
    </Suspense>
  );
}
