"use client";

import Link from "next/link";
import {
  DPR_STAGES,
  PROJECT_TYPES,
  type DprStage,
  type ProjectRecord,
  type ProjectStatus,
  type ProjectType,
} from "@/db/schema/projects";

interface ProjectListProps {
  projects: ProjectRecord[];
  total: number;
  loading: boolean;
  search: string;
  projectTypeFilter: string;
  dprStageFilter: string;
  selectedProjectId: string | null;
  onSelectProject: (project: ProjectRecord) => void;
  onSearchChange: (value: string) => void;
  onProjectTypeFilterChange: (value: string) => void;
  onDprStageFilterChange: (value: string) => void;
}

const STAGE_BADGE_CLASSES: Record<DprStage, string> = {
  DRAFT: "bg-slate-100 text-slate-700 border-slate-200",
  IN_REVIEW: "bg-amber-50 text-amber-800 border-amber-200",
  VALIDATED: "bg-sky-50 text-sky-800 border-sky-200",
  APPROVED: "bg-emerald-50 text-emerald-800 border-emerald-200",
  ARCHIVED: "bg-zinc-100 text-zinc-600 border-zinc-200",
};

const STATUS_BADGE_CLASSES: Record<ProjectStatus, string> = {
  ACTIVE: "bg-emerald-50 text-emerald-700",
  ON_HOLD: "bg-amber-50 text-amber-700",
  COMPLETED: "bg-blue-50 text-blue-700",
  ARCHIVED: "bg-slate-100 text-slate-600",
};

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export function ProjectList({
  projects,
  total,
  loading,
  search,
  projectTypeFilter,
  dprStageFilter,
  selectedProjectId,
  onSelectProject,
  onSearchChange,
  onProjectTypeFilterChange,
  onDprStageFilterChange,
}: ProjectListProps) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
      <div className="flex flex-col gap-4 border-b border-slate-100 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            DPR Project Registry
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Showing {projects.length} of {total} matching NHAI DPR project
            {total === 1 ? "" : "s"}
          </p>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <input
            type="search"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search code, NH, state..."
            aria-label="Search DPR projects"
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20 focus:outline-none sm:w-52"
          />

          <select
            value={projectTypeFilter}
            onChange={(e) => onProjectTypeFilterChange(e.target.value)}
            aria-label="Filter by contract mode"
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus:border-amber-600 focus:outline-none"
          >
            <option value="">All Modes</option>
            {PROJECT_TYPES.map((type: ProjectType) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>

          <select
            value={dprStageFilter}
            onChange={(e) => onDprStageFilterChange(e.target.value)}
            aria-label="Filter by DPR stage"
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus:border-amber-600 focus:outline-none"
          >
            <option value="">All Stages</option>
            {DPR_STAGES.map((stage: DprStage) => (
              <option key={stage} value={stage}>
                {stage}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <div className="py-12 text-center text-sm text-slate-500">
          Refreshing DPR project list...
        </div>
      ) : projects.length === 0 ? (
        <div className="py-12 text-center">
          <p className="text-sm font-medium text-slate-800">
            No DPR projects found
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Use the registration form to add an NHAI corridor project, then
            upload and process DPR PDF documents below.
          </p>
        </div>
      ) : (
        <>
          {/* Mobile / Tablet Card View */}
          <div className="mt-4 space-y-3 md:hidden">
            {projects.map((project) => (
              <article
                key={project.id}
                className="rounded-xl border border-slate-200 bg-slate-50/60 p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="font-mono text-xs font-semibold text-amber-800">
                      {project.projectCode}
                    </span>
                    <h3 className="mt-0.5 text-sm font-semibold text-slate-900">
                      {project.name}
                    </h3>
                  </div>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${STAGE_BADGE_CLASSES[project.dprStage]}`}
                  >
                    {project.dprStage}
                  </span>
                </div>

                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                  <div>
                    <dt className="text-slate-500">Highway / State</dt>
                    <dd className="font-medium text-slate-800">
                      {project.highwayNumber} · {project.state}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Length / Mode</dt>
                    <dd className="font-medium text-slate-800">
                      {project.corridorLengthKm.toFixed(2)} km ·{" "}
                      {project.projectType}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Est. Cost</dt>
                    <dd className="font-medium text-slate-800">
                      {project.estimatedCostCr !== null
                        ? `₹${project.estimatedCostCr.toLocaleString("en-IN")} Cr`
                        : "—"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Created</dt>
                    <dd className="font-medium text-slate-800">
                      {formatDate(project.createdAt)}
                    </dd>
                  </div>
                </dl>

                <div className="mt-3 flex items-center gap-2 border-t border-slate-200 pt-3">
                  <button
                    type="button"
                    onClick={() => onSelectProject(project)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                      selectedProjectId === project.id
                        ? "bg-amber-600 text-white"
                        : "border border-slate-300 bg-white text-slate-800"
                    }`}
                  >
                    {selectedProjectId === project.id
                      ? "Selected for Upload"
                      : "Manage Docs"}
                  </button>
                  <Link
                    href={`/projects/${project.id}`}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700"
                  >
                    Workspace
                  </Link>
                  <Link
                    href={`/projects/${project.id}/validations`}
                    className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800"
                  >
                    Validate
                  </Link>
                </div>
              </article>
            ))}
          </div>

          {/* Desktop Table View */}
          <div className="mt-4 hidden overflow-x-auto md:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <th className="py-3 pr-4">Project Code</th>
                  <th className="py-3 pr-4">Corridor / Package</th>
                  <th className="py-3 pr-4">Highway & State</th>
                  <th className="py-3 pr-4 text-right">Length (km)</th>
                  <th className="py-3 pr-4">Mode</th>
                  <th className="py-3 pr-4 text-right">Est. Cost (₹ Cr)</th>
                  <th className="py-3 pr-4">DPR Stage</th>
                  <th className="py-3 pr-4 text-right">Status</th>
                  <th className="py-3 text-right">Documents</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {projects.map((project) => (
                  <tr
                    key={project.id}
                    className={`transition hover:bg-slate-50/80 ${
                      selectedProjectId === project.id ? "bg-amber-50/40" : ""
                    }`}
                  >
                    <td className="py-3.5 pr-4 align-top font-mono text-xs font-semibold text-amber-800">
                      {project.projectCode}
                    </td>
                    <td className="py-3.5 pr-4 align-top">
                      <p className="font-medium text-slate-900">
                        {project.name}
                      </p>
                      {project.consultantName && (
                        <p className="mt-0.5 text-xs text-slate-500">
                          Consultant: {project.consultantName}
                        </p>
                      )}
                    </td>
                    <td className="py-3.5 pr-4 align-top text-xs text-slate-700">
                      <span className="font-semibold text-slate-900">
                        {project.highwayNumber}
                      </span>
                      <span className="block text-slate-500">
                        {project.state}
                      </span>
                    </td>
                    <td className="py-3.5 pr-4 text-right align-top font-mono text-xs text-slate-800">
                      {project.corridorLengthKm.toFixed(2)}
                    </td>
                    <td className="py-3.5 pr-4 align-top text-xs font-medium text-slate-700">
                      {project.projectType}
                    </td>
                    <td className="py-3.5 pr-4 text-right align-top font-mono text-xs text-slate-800">
                      {project.estimatedCostCr !== null
                        ? project.estimatedCostCr.toLocaleString("en-IN", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })
                        : "—"}
                    </td>
                    <td className="py-3.5 pr-4 align-top">
                      <span
                        className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${STAGE_BADGE_CLASSES[project.dprStage]}`}
                      >
                        {project.dprStage}
                      </span>
                    </td>
                    <td className="py-3.5 pr-4 text-right align-top">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_BADGE_CLASSES[project.status]}`}
                      >
                        {project.status}
                      </span>
                    </td>
                    <td className="py-3.5 text-right align-top">
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => onSelectProject(project)}
                          className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                            selectedProjectId === project.id
                              ? "bg-amber-600 text-white"
                              : "border border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
                          }`}
                        >
                          {selectedProjectId === project.id
                            ? "Selected"
                            : "Docs"}
                        </button>
                        <Link
                          href={`/projects/${project.id}`}
                          className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          Open
                        </Link>
                        <Link
                          href={`/projects/${project.id}/validations`}
                          className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100"
                        >
                          Validate
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
