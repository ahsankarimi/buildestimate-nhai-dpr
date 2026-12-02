"use client";

import { useMemo, useState } from "react";
import type {
  ObservationDto,
  ObservationStatus,
  ObservationType,
  PaginatedAuditLogsResult,
  PaginatedObservationsResult,
  ReviewDashboardOverviewResult,
} from "@/modules/review-dashboard/types";
import { OBSERVATION_STATUS_TRANSITIONS } from "@/modules/review-dashboard/types";
import {
  DEFAULT_VALIDATION_FINDINGS_FILTER,
  VALIDATION_FINDINGS_PAGE_SIZE,
  extractXlsxSourceInfo,
  filterValidationFindings,
  formatXlsxSourceLabel,
  paginateValidationFindings,
  type ValidationFindingsFilterState,
} from "@/modules/review-dashboard/validation-findings-view";

export interface ValidationFindingSummaryItem {
  id: string;
  ruleCode: string;
  title: string;
  explanation: string;
  severity: string;
  checkCategory: string;
  validationStatus: string;
  ruleVerificationStatus: string | null;
  sourceReference: string | null;
  documentFileName: string | null;
  sourcePageNumber: number | null;
  expectedValue?: string | null;
  actualValue?: string | null;
  differenceValue?: string | null;
  calculationFormula?: string | null;
  calculationEvidence?: Record<string, unknown> | null;
}

export interface ReviewDashboardClientProps {
  initialOverview: ReviewDashboardOverviewResult;
  initialObservations: PaginatedObservationsResult;
  initialAuditLogs: PaginatedAuditLogsResult;
  initialValidationFindings: ValidationFindingSummaryItem[];
  initialError?: string | null;
  initialActiveTab?: ActiveTab;
}

type ActiveTab = "overview" | "findings" | "observations" | "audit";

export function ReviewDashboardClient(props: ReviewDashboardClientProps) {
  const [activeTab, setActiveTab] = useState<ActiveTab>(
    props.initialActiveTab ?? "overview"
  );
  const [findingFilters, setFindingFilters] =
    useState<ValidationFindingsFilterState>(DEFAULT_VALIDATION_FINDINGS_FILTER);
  const [findingsPage, setFindingsPage] = useState<number>(1);
  const [expandedEvidenceIds, setExpandedEvidenceIds] = useState<
    Record<string, boolean>
  >({});
  const [overview, setOverview] = useState<ReviewDashboardOverviewResult>(
    props.initialOverview
  );
  const [observationsPage, setObservationsPage] =
    useState<PaginatedObservationsResult>(props.initialObservations);
  const [auditLogsPage, setAuditLogsPage] =
    useState<PaginatedAuditLogsResult>(props.initialAuditLogs);

  const [isLoading, setIsLoading] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<"pdf" | "xlsx" | null>(
    null
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(
    props.initialError ?? null
  );
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Create Observation Form State
  const [observationType, setObservationType] =
    useState<ObservationType>("TECHNICAL_QUERY");
  const [comment, setComment] = useState("");
  const [linkMode, setLinkMode] = useState<
    "NONE" | "VALIDATION" | "CROSS_DOC"
  >("NONE");
  const [selectedValidationFindingId, setSelectedValidationFindingId] =
    useState("");
  const [selectedCrossDocFindingId, setSelectedCrossDocFindingId] =
    useState("");

  // Observation Status Transition Note State
  const [transitionNoteById, setTransitionNoteById] = useState<
    Record<string, string>
  >({});

  const projectId = overview.project.id;

  const availableRuleCodes = useMemo(
    () =>
      Array.from(
        new Set(props.initialValidationFindings.map((vf) => vf.ruleCode))
      ).sort(),
    [props.initialValidationFindings]
  );

  const filteredValidationFindings = useMemo(
    () =>
      filterValidationFindings(props.initialValidationFindings, findingFilters),
    [props.initialValidationFindings, findingFilters]
  );

  const paginatedValidationFindings = useMemo(
    () =>
      paginateValidationFindings(
        filteredValidationFindings,
        findingsPage,
        VALIDATION_FINDINGS_PAGE_SIZE
      ),
    [filteredValidationFindings, findingsPage]
  );

  const hasActiveFindingFilters =
    findingFilters.search.trim().length > 0 ||
    findingFilters.status !== "ALL" ||
    findingFilters.severity !== "ALL" ||
    findingFilters.ruleCode !== "ALL";

  function updateFindingFilters(
    patch: Partial<ValidationFindingsFilterState>
  ) {
    setFindingFilters((prev) => ({ ...prev, ...patch }));
    setFindingsPage(1);
  }

  function resetFindingFilters() {
    setFindingFilters(DEFAULT_VALIDATION_FINDINGS_FILTER);
    setFindingsPage(1);
  }

  function toggleEvidence(id: string) {
    setExpandedEvidenceIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  async function handleDownloadReport(format: "pdf" | "xlsx") {
    setExportingFormat(format);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/export/${format}`);
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        throw new Error(
          errJson?.error?.message ??
            `Failed to export ${format.toUpperCase()} report.`
        );
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `nhai-dpr-report-${overview.project.projectCode}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setSuccessMsg(`${format.toUpperCase()} report downloaded.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setExportingFormat(null);
    }
  }

  async function refreshOverview(offset = 0) {
    const res = await fetch(
      `/api/projects/${projectId}/review-dashboard?offset=${offset}&limit=25`
    );
    const json = await res.json();
    if (!res.ok) {
      throw new Error(json.error?.message ?? "Failed to load review overview.");
    }
    setOverview(json);
  }

  async function loadObservations(offset = 0) {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/projects/${projectId}/observations?offset=${offset}&limit=${observationsPage.pagination.limit}`
      );
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error?.message ?? "Failed to load observations.");
      }
      setObservationsPage(json);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  }

  async function loadAuditLogs(offset = 0) {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/projects/${projectId}/audit-logs?offset=${offset}&limit=${auditLogsPage.pagination.limit}`
      );
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error?.message ?? "Failed to load audit logs.");
      }
      setAuditLogsPage(json);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  }

  async function handleCreateObservation(e: React.FormEvent) {
    e.preventDefault();
    setIsLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const payload: Record<string, unknown> = {
        observationType,
        comment: comment.trim(),
      };
      if (linkMode === "VALIDATION" && selectedValidationFindingId) {
        payload.findingId = selectedValidationFindingId;
      } else if (linkMode === "CROSS_DOC" && selectedCrossDocFindingId) {
        payload.crossDocFindingId = selectedCrossDocFindingId;
      }

      const res = await fetch(`/api/projects/${projectId}/observations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(
          json.error?.message ?? "Failed to create observation."
        );
      }
      setComment("");
      setLinkMode("NONE");
      setSelectedValidationFindingId("");
      setSelectedCrossDocFindingId("");
      setSuccessMsg("Observation created.");
      await Promise.all([
        refreshOverview(),
        loadObservations(0),
        loadAuditLogs(0),
      ]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  }

  async function handleTransitionStatus(
    obs: ObservationDto,
    nextStatus: ObservationStatus
  ) {
    if (
      typeof window !== "undefined" &&
      !window.confirm(
        `Change observation status from ${obs.status} to ${nextStatus}?`
      )
    ) {
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const note = transitionNoteById[obs.id]?.trim() || null;
      const res = await fetch(
        `/api/projects/${projectId}/observations/${obs.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: nextStatus, note }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        throw new Error(
          json.error?.message ?? "Failed to update observation status."
        );
      }
      setTransitionNoteById((prev) => ({ ...prev, [obs.id]: "" }));
      setSuccessMsg(`Observation updated to ${nextStatus}.`);
      await Promise.all([
        refreshOverview(),
        loadObservations(observationsPage.pagination.offset),
        loadAuditLogs(0),
      ]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  }

  const crossDocFindingsList = overview.crossDoc?.findings ?? [];

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      {/* Persistent No-Auth / RBAC & Non-Compliance Disclaimer Banner */}
      <div
        role="note"
        className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950"
      >
        <strong>Local Demo Review Context (No Auth / RBAC):</strong>{" "}
        {overview.localDemoNotice} This dashboard does not claim full
        NHAI/IRC/MoRTH/BIS compliance.
      </div>

      {/* Availability Warnings */}
      {!overview.crossDocAvailability.available && (
        <div
          role="alert"
          className="rounded-xl border border-red-300 bg-red-50 p-4 text-xs text-red-900"
        >
          <strong>
            CROSS-DOC UNAVAILABLE ({overview.crossDocAvailability.reason}):
          </strong>{" "}
          {overview.crossDocAvailability.message}
        </div>
      )}

      {overview.crossDocAvailability.available &&
        !overview.crossDocObservationLinkAvailability.available && (
          <div
            role="status"
            className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-900"
          >
            <strong>
              Cross-Document Observation Linking Unavailable (
              {overview.crossDocObservationLinkAvailability.reason}):
            </strong>{" "}
            {overview.crossDocObservationLinkAvailability.message}
          </div>
        )}

      {/* Feedback Banners */}
      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-red-300 bg-red-50 p-3 text-xs text-red-900"
        >
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <div
          role="status"
          className="rounded-xl border border-slate-300 bg-slate-100 p-3 text-xs text-slate-900"
        >
          {successMsg}
        </div>
      )}

      {/* Navigation Tabs & Report Exports */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div
          role="tablist"
          aria-label="Review Dashboard Sections"
          className="flex flex-wrap gap-2"
        >
          {(
            [
              { id: "overview", label: "Overview" },
              { id: "findings", label: "Findings & Evidence" },
              {
                id: "observations",
                label: `Observations (${overview.observationCounts.total})`,
              },
              {
                id: "audit",
                label: `Audit Logs (${overview.auditLogCount})`,
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`rounded-lg px-4 py-2 text-xs font-semibold ${
                activeTab === tab.id
                  ? "bg-slate-900 text-white"
                  : "border border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={exportingFormat !== null}
            onClick={() => handleDownloadReport("pdf")}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            {exportingFormat === "pdf"
              ? "Generating PDF..."
              : "Download PDF Report"}
          </button>
          <button
            type="button"
            disabled={exportingFormat !== null}
            onClick={() => handleDownloadReport("xlsx")}
            className="rounded-lg border border-slate-300 bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {exportingFormat === "xlsx"
              ? "Generating Excel..."
              : "Download Excel Report"}
          </button>
        </div>
      </div>

      {/* A. Project Review Overview */}
      {activeTab === "overview" && (
        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Project Identity
            </h2>
            <p className="mt-2 font-mono text-sm font-bold text-slate-900">
              {overview.project.projectCode}
            </p>
            <p className="mt-1 text-xs text-slate-700">
              {overview.project.highwayNumber} · {overview.project.state} ·{" "}
              {overview.project.corridorLengthKm.toFixed(2)} km
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Validation Summary
            </h2>
            <p className="mt-2 text-lg font-bold text-slate-900">
              {overview.validationSummary.totalFindings} Findings
            </p>
            <p className="mt-1 text-xs text-slate-600">
              Fail: {overview.validationSummary.failedCount} · Needs Review:{" "}
              {overview.validationSummary.needsReviewCount} · Unverified:{" "}
              {overview.validationSummary.unverifiedCount}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Observations
            </h2>
            <p className="mt-2 text-lg font-bold text-slate-900">
              {overview.observationCounts.total} Total
            </p>
            <p className="mt-1 text-xs text-slate-600">
              Open: {overview.observationCounts.open} · In Discussion:{" "}
              {overview.observationCounts.inDiscussion} · Closed:{" "}
              {overview.observationCounts.closed}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Cross-Doc Schema Status
            </h2>
            <p className="mt-2 text-sm font-bold text-slate-900">
              {overview.crossDocAvailability.available
                ? "Available (0008)"
                : "Unavailable (0008 Missing)"}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              Obs Linking:{" "}
              {overview.crossDocObservationLinkAvailability.available
                ? "Available (0009)"
                : overview.crossDocObservationLinkAvailability.reason}
            </p>
          </div>
        </section>
      )}

      {/* B. Findings */}
      {activeTab === "findings" && (
        <section className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-base font-semibold text-slate-900">
              Cross-Document Findings
            </h2>
            {!overview.crossDocAvailability.available || !overview.crossDoc ? (
              <p className="mt-2 text-xs text-red-800">
                Cross-document findings are unavailable:{" "}
                {overview.crossDocAvailability.message}
              </p>
            ) : crossDocFindingsList.length === 0 ? (
              <p className="mt-2 text-xs text-slate-600">
                No cross-document findings recorded yet for this project.
              </p>
            ) : (
              <div className="mt-3 divide-y divide-slate-200">
                {crossDocFindingsList.map((f) => (
                  <div key={f.id} className="py-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-slate-100 px-2 py-0.5 font-mono font-semibold text-slate-800">
                        {f.ruleCode}
                      </span>
                      <span className="font-semibold text-slate-900">
                        {f.severity}
                      </span>
                      <span className="text-slate-600">
                        {f.classification} · Verification:{" "}
                        {f.verificationStatus}
                      </span>
                    </div>
                    <p className="mt-1 font-medium text-slate-900">{f.title}</p>
                    <p className="mt-0.5 text-slate-600">{f.explanation}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900">
                Validation Findings ({filteredValidationFindings.length} of{" "}
                {props.initialValidationFindings.length})
              </h2>
              {paginatedValidationFindings.totalItems > 0 && (
                <span className="text-xs text-slate-600">
                  Showing {paginatedValidationFindings.startIndex}–
                  {paginatedValidationFindings.endIndex} of{" "}
                  {paginatedValidationFindings.totalItems}
                </span>
              )}
            </div>

            {props.initialValidationFindings.length > 0 && (
              <div className="mt-3 grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2 lg:grid-cols-5">
                <input
                  type="search"
                  aria-label="Search validation findings"
                  placeholder="Search rule, title, workbook, sheet, row..."
                  value={findingFilters.search}
                  onChange={(e) =>
                    updateFindingFilters({ search: e.target.value })
                  }
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs lg:col-span-2"
                />
                <select
                  aria-label="Filter by status"
                  value={findingFilters.status}
                  onChange={(e) =>
                    updateFindingFilters({ status: e.target.value })
                  }
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="ALL">All Statuses</option>
                  <option value="FAIL">FAIL</option>
                  <option value="WARNING">WARNING</option>
                  <option value="NEEDS_REVIEW">NEEDS_REVIEW</option>
                  <option value="PASS">PASS</option>
                  <option value="UNVERIFIED">UNVERIFIED</option>
                </select>
                <select
                  aria-label="Filter by severity"
                  value={findingFilters.severity}
                  onChange={(e) =>
                    updateFindingFilters({ severity: e.target.value })
                  }
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="ALL">All Severities</option>
                  <option value="CRITICAL">CRITICAL</option>
                  <option value="HIGH">HIGH</option>
                  <option value="MEDIUM">MEDIUM</option>
                  <option value="LOW">LOW</option>
                  <option value="INFO">INFO</option>
                </select>
                <div className="flex gap-2">
                  <select
                    aria-label="Filter by rule code"
                    value={findingFilters.ruleCode}
                    onChange={(e) =>
                      updateFindingFilters({ ruleCode: e.target.value })
                    }
                    className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="ALL">All Rules</option>
                    {availableRuleCodes.map((code) => (
                      <option key={code} value={code}>
                        {code}
                      </option>
                    ))}
                  </select>
                  {hasActiveFindingFilters && (
                    <button
                      type="button"
                      onClick={resetFindingFilters}
                      className="shrink-0 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
            )}

            {props.initialValidationFindings.length === 0 ? (
              <p className="mt-3 text-xs text-slate-600">
                No validation findings recorded for this project.
              </p>
            ) : paginatedValidationFindings.totalItems === 0 ? (
              <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700">
                <p>No validation findings match the current filters.</p>
                {hasActiveFindingFilters && (
                  <button
                    type="button"
                    onClick={resetFindingFilters}
                    className="mt-2 rounded-lg border border-slate-300 bg-white px-3 py-1 font-semibold text-slate-800 hover:bg-slate-100"
                  >
                    Reset Filters
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="mt-3 divide-y divide-slate-200">
                  {paginatedValidationFindings.items.map((vf) => {
                    const xlsxSource = extractXlsxSourceInfo(
                      vf.calculationEvidence
                    );
                    const isExpanded = Boolean(expandedEvidenceIds[vf.id]);
                    const hasExpectedOrActual =
                      vf.expectedValue !== undefined ||
                      vf.actualValue !== undefined;

                    return (
                      <div key={vf.id} className="py-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded bg-slate-100 px-2 py-0.5 font-mono font-semibold text-slate-800">
                              {vf.ruleCode}
                            </span>
                            <span className="font-semibold text-slate-900">
                              {vf.severity}
                            </span>
                            <span className="text-slate-600">
                              {vf.checkCategory} · {vf.validationStatus} · Rule:{" "}
                              {vf.ruleVerificationStatus ?? "UNVERIFIED"}
                            </span>
                          </div>
                          {vf.calculationEvidence && (
                            <button
                              type="button"
                              onClick={() => toggleEvidence(vf.id)}
                              className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              {isExpanded
                                ? "Hide Evidence"
                                : "Calculation Evidence"}
                            </button>
                          )}
                        </div>

                        <p className="mt-1 font-medium text-slate-900">
                          {vf.title}
                        </p>
                        <p className="mt-0.5 text-slate-600">
                          {vf.explanation}
                        </p>

                        {xlsxSource ? (
                          <p className="mt-1 text-[11px] font-medium text-slate-700">
                            Source Workbook: {formatXlsxSourceLabel(xlsxSource)}
                          </p>
                        ) : (
                          (vf.sourceReference || vf.documentFileName) && (
                            <p className="mt-1 text-[11px] text-slate-500">
                              Source: {vf.sourceReference ?? "N/A"}
                              {vf.documentFileName
                                ? ` · ${vf.documentFileName}${vf.sourcePageNumber ? ` (p.${vf.sourcePageNumber})` : ""}`
                                : ""}
                            </p>
                          )
                        )}

                        {hasExpectedOrActual && (
                          <div className="mt-2 grid gap-2 rounded border border-slate-200 bg-slate-50 p-2 text-[11px] sm:grid-cols-2">
                            <div>
                              <span className="font-semibold text-slate-600">
                                Expected:{" "}
                              </span>
                              <span className="font-mono text-slate-900">
                                {vf.expectedValue ?? "—"}
                              </span>
                            </div>
                            <div>
                              <span className="font-semibold text-slate-600">
                                Actual:{" "}
                              </span>
                              <span className="font-mono text-slate-900">
                                {vf.actualValue ?? "—"}
                              </span>
                            </div>
                          </div>
                        )}

                        {isExpanded && vf.calculationEvidence && (
                          <div className="mt-2 space-y-1.5 rounded border border-slate-200 bg-slate-900 p-2.5 text-[11px] text-slate-100">
                            {vf.calculationFormula && (
                              <p className="font-mono text-slate-300">
                                Formula: {vf.calculationFormula}
                              </p>
                            )}
                            <pre className="overflow-x-auto font-mono">
                              {JSON.stringify(vf.calculationEvidence, null, 2)}
                            </pre>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {paginatedValidationFindings.totalPages > 1 && (
                  <div className="mt-4 flex items-center justify-between border-t border-slate-200 pt-3 text-xs">
                    <span className="text-slate-600">
                      Page {paginatedValidationFindings.page} of{" "}
                      {paginatedValidationFindings.totalPages}
                    </span>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={paginatedValidationFindings.page <= 1}
                        onClick={() =>
                          setFindingsPage((p) => Math.max(1, p - 1))
                        }
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={
                          paginatedValidationFindings.page >=
                          paginatedValidationFindings.totalPages
                        }
                        onClick={() =>
                          setFindingsPage((p) =>
                            Math.min(
                              paginatedValidationFindings.totalPages,
                              p + 1
                            )
                          )
                        }
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      )}

      {/* C. Observations Management */}
      {activeTab === "observations" && (
        <section className="space-y-6">
          <form
            onSubmit={handleCreateObservation}
            className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
          >
            <h2 className="text-base font-semibold text-slate-900">
              Create Observation (Recorded as unauthenticated-local-demo)
            </h2>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="obs-type"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Observation Type
                </label>
                <select
                  id="obs-type"
                  value={observationType}
                  onChange={(e) =>
                    setObservationType(e.target.value as ObservationType)
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="TECHNICAL_QUERY">TECHNICAL_QUERY</option>
                  <option value="NON_CONFORMANCE">NON_CONFORMANCE</option>
                  <option value="DATA_GAP">DATA_GAP</option>
                  <option value="REVIEW_NOTE">REVIEW_NOTE</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="obs-link-mode"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Link Target (Mutually Exclusive)
                </label>
                <select
                  id="obs-link-mode"
                  value={linkMode}
                  onChange={(e) => {
                    const mode = e.target.value as
                      | "NONE"
                      | "VALIDATION"
                      | "CROSS_DOC";
                    setLinkMode(mode);
                    setSelectedValidationFindingId("");
                    setSelectedCrossDocFindingId("");
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="NONE">None (Project-Level)</option>
                  <option value="VALIDATION">Validation Finding</option>
                  <option
                    value="CROSS_DOC"
                    disabled={
                      !overview.crossDocObservationLinkAvailability.available
                    }
                  >
                    Cross-Doc Finding{" "}
                    {!overview.crossDocObservationLinkAvailability.available
                      ? "(Unavailable — 0009 Missing)"
                      : ""}
                  </option>
                </select>
              </div>
            </div>

            {linkMode === "VALIDATION" && (
              <div className="mt-3">
                <label
                  htmlFor="obs-val-finding"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Validation Finding
                </label>
                <select
                  id="obs-val-finding"
                  value={selectedValidationFindingId}
                  onChange={(e) =>
                    setSelectedValidationFindingId(e.target.value)
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="">Select validation finding...</option>
                  {props.initialValidationFindings.map((vf) => (
                    <option key={vf.id} value={vf.id}>
                      {vf.ruleCode}: {vf.title}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {linkMode === "CROSS_DOC" && (
              <div className="mt-3">
                <label
                  htmlFor="obs-cross-doc-finding"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Cross-Doc Finding
                </label>
                <select
                  id="obs-cross-doc-finding"
                  value={selectedCrossDocFindingId}
                  onChange={(e) =>
                    setSelectedCrossDocFindingId(e.target.value)
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="">Select cross-doc finding...</option>
                  {crossDocFindingsList.map((cf) => (
                    <option key={cf.id} value={cf.id}>
                      {cf.ruleCode}: {cf.title}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="mt-3">
              <label
                htmlFor="obs-comment"
                className="block text-xs font-semibold text-slate-700"
              >
                Observation Comment (Preserved Immutable)
              </label>
              <textarea
                id="obs-comment"
                rows={3}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Enter engineering observation or technical query..."
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                required
              />
            </div>

            <button
              type="submit"
              disabled={isLoading || !comment.trim()}
              className="mt-4 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {isLoading ? "Saving..." : "Create Observation"}
            </button>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="text-base font-semibold text-slate-900">
              Observations ({observationsPage.pagination.total})
            </h3>
            {observationsPage.observations.length === 0 ? (
              <p className="mt-3 text-xs text-slate-500">
                No observations recorded yet for this project.
              </p>
            ) : (
              <div className="mt-4 divide-y divide-slate-200">
                {observationsPage.observations.map((obs) => {
                  const allowedNext = OBSERVATION_STATUS_TRANSITIONS[obs.status];
                  return (
                    <div key={obs.id} className="space-y-2 py-4 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-slate-100 px-2 py-0.5 font-mono font-semibold text-slate-800">
                            {obs.observationType}
                          </span>
                          <span className="font-semibold text-slate-900">
                            Status: {obs.status}
                          </span>
                          <span className="text-slate-500">
                            Author: {obs.authorName} ({obs.authorRole})
                          </span>
                        </div>
                        <span className="text-slate-500">{obs.createdAt}</span>
                      </div>

                      <p className="text-sm text-slate-900">{obs.comment}</p>

                      {(obs.findingId || obs.crossDocFindingId) && (
                        <p className="font-mono text-[11px] text-slate-500">
                          {obs.findingId
                            ? `Validation Finding: ${obs.findingId}`
                            : `Cross-Doc Finding: ${obs.crossDocFindingId}`}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <input
                          type="text"
                          aria-label={`Transition note for observation ${obs.id}`}
                          placeholder="Optional transition note..."
                          value={transitionNoteById[obs.id] ?? ""}
                          onChange={(e) =>
                            setTransitionNoteById((prev) => ({
                              ...prev,
                              [obs.id]: e.target.value,
                            }))
                          }
                          className="min-w-56 rounded border border-slate-300 px-2 py-1 text-xs"
                        />
                        {allowedNext.map((nextStatus) => (
                          <button
                            key={nextStatus}
                            type="button"
                            disabled={isLoading}
                            onClick={() =>
                              handleTransitionStatus(obs, nextStatus)
                            }
                            className="rounded border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                          >
                            {obs.status === "CLOSED" &&
                            nextStatus === "IN_DISCUSSION"
                              ? "Reopen (IN_DISCUSSION)"
                              : `Move to ${nextStatus}`}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {observationsPage.pagination.total >
              observationsPage.pagination.limit && (
              <div className="mt-4 flex items-center justify-between border-t border-slate-200 pt-3 text-xs">
                <button
                  type="button"
                  disabled={
                    isLoading || observationsPage.pagination.offset === 0
                  }
                  onClick={() =>
                    loadObservations(
                      Math.max(
                        0,
                        observationsPage.pagination.offset -
                          observationsPage.pagination.limit
                      )
                    )
                  }
                  className="rounded border border-slate-300 px-3 py-1 disabled:opacity-50"
                >
                  Previous Observations
                </button>
                <span>
                  Showing {observationsPage.pagination.offset + 1}–
                  {Math.min(
                    observationsPage.pagination.offset +
                      observationsPage.pagination.limit,
                    observationsPage.pagination.total
                  )}{" "}
                  of {observationsPage.pagination.total}
                </span>
                <button
                  type="button"
                  disabled={
                    isLoading ||
                    observationsPage.pagination.offset +
                      observationsPage.pagination.limit >=
                      observationsPage.pagination.total
                  }
                  onClick={() =>
                    loadObservations(
                      observationsPage.pagination.offset +
                        observationsPage.pagination.limit
                    )
                  }
                  className="rounded border border-slate-300 px-3 py-1 disabled:opacity-50"
                >
                  Next Observations
                </button>
              </div>
            )}
          </div>
        </section>
      )}

      {/* D. Audit Logs */}
      {activeTab === "audit" && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-base font-semibold text-slate-900">
            Project Audit Logs ({auditLogsPage.pagination.total})
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            All actions are recorded in unauthenticated local-demo context
            (<code>unauthenticated-local-demo</code> / actor{" "}
            <code>engineer</code>).
          </p>

          {auditLogsPage.auditLogs.length === 0 ? (
            <p className="mt-4 text-xs text-slate-500">
              No audit log entries recorded for this project.
            </p>
          ) : (
            <div className="mt-4 divide-y divide-slate-200">
              {auditLogsPage.auditLogs.map((log) => (
                <div key={log.id} className="py-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-mono font-semibold text-slate-900">
                        {log.action}
                      </span>{" "}
                      ·{" "}
                      <span className="text-slate-600">
                        {log.entityType}:{log.entityId}
                      </span>{" "}
                      · Actor: <code>{log.actor}</code>
                    </div>
                    <span className="text-slate-500">{log.createdAt}</span>
                  </div>
                  {log.metadataJson && (
                    <pre className="mt-1 overflow-x-auto rounded bg-slate-50 p-2 font-mono text-[11px] text-slate-700">
                      {log.metadataJson}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )}

          {auditLogsPage.pagination.total > auditLogsPage.pagination.limit && (
            <div className="mt-4 flex items-center justify-between border-t border-slate-200 pt-3 text-xs">
              <button
                type="button"
                disabled={isLoading || auditLogsPage.pagination.offset === 0}
                onClick={() =>
                  loadAuditLogs(
                    Math.max(
                      0,
                      auditLogsPage.pagination.offset -
                        auditLogsPage.pagination.limit
                    )
                  )
                }
                className="rounded border border-slate-300 px-3 py-1 disabled:opacity-50"
              >
                Previous Audit Logs
              </button>
              <span>
                Showing {auditLogsPage.pagination.offset + 1}–
                {Math.min(
                  auditLogsPage.pagination.offset +
                    auditLogsPage.pagination.limit,
                  auditLogsPage.pagination.total
                )}{" "}
                of {auditLogsPage.pagination.total}
              </span>
              <button
                type="button"
                disabled={
                  isLoading ||
                  auditLogsPage.pagination.offset +
                    auditLogsPage.pagination.limit >=
                    auditLogsPage.pagination.total
                }
                onClick={() =>
                  loadAuditLogs(
                    auditLogsPage.pagination.offset +
                      auditLogsPage.pagination.limit
                  )
                }
                className="rounded border border-slate-300 px-3 py-1 disabled:opacity-50"
              >
                Next Audit Logs
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
