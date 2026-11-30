"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { DocumentUploadWorkspace } from "@/components/documents/DocumentUploadWorkspace";
import type { DatabaseHealthResult } from "@/db";
import type { ProjectRecord } from "@/db/schema/projects";
import type { ProjectSummaryStats } from "@/modules/projects/service";
import { HealthIndicator } from "./HealthIndicator";
import { ProjectCreateForm } from "./ProjectCreateForm";
import { ProjectList } from "./ProjectList";

interface InitialHealth {
  status: "ok" | "degraded" | "error";
  service: string;
  timestamp: string;
  database: DatabaseHealthResult;
}

interface DprDashboardProps {
  initialProjects: ProjectRecord[];
  initialTotal: number;
  initialSummary: ProjectSummaryStats;
  initialHealth: InitialHealth;
  maxUploadSizeBytes: number;
}

export function DprDashboard({
  initialProjects,
  initialTotal,
  initialSummary,
  initialHealth,
  maxUploadSizeBytes,
}: DprDashboardProps) {
  const [projects, setProjects] = useState<ProjectRecord[]>(initialProjects);
  const [total, setTotal] = useState<number>(initialTotal);
  const [summary, setSummary] = useState<ProjectSummaryStats>(initialSummary);
  const [selectedProject, setSelectedProject] = useState<ProjectRecord | null>(
    initialProjects[0] ?? null
  );
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [projectTypeFilter, setProjectTypeFilter] = useState("");
  const [dprStageFilter, setDprStageFilter] = useState("");
  const hasMountedRef = useRef(false);

  const fetchProjects = useCallback(
    async (
      nextSearch: string,
      nextProjectType: string,
      nextDprStage: string
    ) => {
      setLoading(true);
      setFetchError(null);

      try {
        const params = new URLSearchParams();
        if (nextSearch.trim()) params.set("search", nextSearch.trim());
        if (nextProjectType) params.set("projectType", nextProjectType);
        if (nextDprStage) params.set("dprStage", nextDprStage);

        const queryString = params.toString();
        const url = queryString
          ? `/api/projects?${queryString}`
          : "/api/projects";

        const response = await fetch(url, { cache: "no-store" });
        const data = (await response.json()) as {
          projects?: ProjectRecord[];
          total?: number;
          summary?: ProjectSummaryStats;
          error?: { message: string };
        };

        if (!response.ok || !data.projects) {
          setFetchError(
            data.error?.message ?? "Failed to refresh DPR project registry."
          );
          return;
        }

        setProjects(data.projects);
        setTotal(data.total ?? data.projects.length);
        if (data.summary) {
          setSummary(data.summary);
        }
      } catch {
        setFetchError("Network error while loading DPR projects.");
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }

    const timer = setTimeout(() => {
      void fetchProjects(search, projectTypeFilter, dprStageFilter);
    }, 200);

    return () => clearTimeout(timer);
  }, [search, projectTypeFilter, dprStageFilter, fetchProjects]);

  function handleProjectCreated(project: ProjectRecord) {
    setSelectedProject(project);
    void fetchProjects(search, projectTypeFilter, dprStageFilter);
  }

  const activeProject =
    projects.find((p) => p.id === selectedProject?.id) ??
    selectedProject ??
    projects[0] ??
    null;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-5 sm:px-6 lg:flex-row lg:items-center lg:justify-between lg:px-8">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-900">
                NHAI DPR System
              </span>
              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                Module 1–4 · Registry, PDF, AI Extraction &amp; Validation
              </span>
            </div>
            <h1 className="mt-2 text-xl font-bold tracking-tight text-slate-950 sm:text-2xl">
              BuildEstimate AI — NHAI DPR Intelligence &amp; Validation
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Manage highway Detailed Project Report corridors, contract modes,
              and validation readiness.
            </p>
          </div>

          <HealthIndicator initialHealth={initialHealth} />
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
        {/* Live SQL Summary Metrics */}
        <section
          aria-label="Project Summary Metrics"
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
        >
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Total DPR Projects
            </p>
            <p className="mt-2 font-mono text-2xl font-bold text-slate-900">
              {summary.totalProjects}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Active Corridors
            </p>
            <p className="mt-2 font-mono text-2xl font-bold text-emerald-700">
              {summary.activeProjects}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Total Corridor Length
            </p>
            <p className="mt-2 font-mono text-2xl font-bold text-slate-900">
              {summary.totalCorridorKm.toLocaleString("en-IN", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}{" "}
              <span className="text-sm font-normal text-slate-500">km</span>
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Aggregate Est. Cost
            </p>
            <p className="mt-2 font-mono text-2xl font-bold text-slate-900">
              ₹
              {summary.totalEstimatedCostCr.toLocaleString("en-IN", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}{" "}
              <span className="text-sm font-normal text-slate-500">Cr</span>
            </p>
          </div>
        </section>

        {fetchError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
          >
            {fetchError}
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[380px_1fr] lg:items-start">
          <ProjectCreateForm onProjectCreated={handleProjectCreated} />
          <ProjectList
            projects={projects}
            total={total}
            loading={loading}
            search={search}
            projectTypeFilter={projectTypeFilter}
            dprStageFilter={dprStageFilter}
            selectedProjectId={activeProject?.id ?? null}
            onSelectProject={setSelectedProject}
            onSearchChange={setSearch}
            onProjectTypeFilterChange={setProjectTypeFilter}
            onDprStageFilterChange={setDprStageFilter}
          />
        </div>

        {activeProject ? (
          <DocumentUploadWorkspace
            key={activeProject.id}
            projectId={activeProject.id}
            projectCode={activeProject.projectCode}
            projectName={activeProject.name}
            maxUploadSizeBytes={maxUploadSizeBytes}
          />
        ) : (
          <section className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500">
            Create or select an NHAI DPR project above to upload and process
            PDF documents.
          </section>
        )}
      </main>
    </div>
  );
}
