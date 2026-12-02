"use client";

import Link from "next/link";
import { useState } from "react";
import {
  extractXlsxSourceInfo,
  formatXlsxSourceLabel,
} from "@/modules/review-dashboard/validation-findings-view";
import type {
  FindingReviewAction,
  FindingSeverity,
  RuleVerificationStatus,
  ValidationCheckCategory,
  ValidationOutcomeStatus,
  ValidationSummaryCounts,
} from "@/modules/validation/types";

export interface ValidationFindingItem {
  id: string;
  projectId: string;
  jobId: string | null;
  ruleId: string | null;
  ruleCode: string;
  standardBody: string | null;
  standardName: string | null;
  clauseRef: string | null;
  ruleVerificationStatus: string | null;
  sourceReference: string | null;
  documentId: string | null;
  documentTitle: string | null;
  documentFileName: string | null;
  pageId: string | null;
  sourcePageNumber: number | null;
  checkCategory: ValidationCheckCategory;
  validationStatus: ValidationOutcomeStatus;
  severity: FindingSeverity;
  legacyStatus: string;
  title: string;
  explanation: string;
  expectedValue: string | null;
  actualValue: string | null;
  differenceValue: string | null;
  calculationFormula: string | null;
  calculationEvidence: Record<string, unknown> | null;
  relatedResultIds: string[];
  suggestedAction: string | null;
  reviewerAction: FindingReviewAction;
  reviewerComment: string | null;
  reviewerIdentity: string | null;
  reviewedAt: string | null;
  validatedAt: string;
}

export interface ValidationJobItem {
  id: string;
  projectId: string;
  status: string;
  roundingTolerance: number;
  totalChecks: number;
  passedCount: number;
  warningCount: number;
  failedCount: number;
  needsReviewCount: number;
  unverifiedCount: number;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface ValidationRuleItem {
  id: string;
  ruleCode: string;
  standardBody: string;
  standardName: string;
  standardEdition: string | null;
  clauseRef: string;
  title: string;
  description: string;
  checkCategory: ValidationCheckCategory;
  severity: FindingSeverity;
  applicability: string[];
  requiredFields: string[];
  formulaDescription: string;
  sourceReference: string | null;
  verificationStatus: RuleVerificationStatus;
  isBuiltin: boolean;
  isActive: boolean;
}

export interface FindingReviewRecord {
  id: string;
  action: FindingReviewAction;
  previousAction: FindingReviewAction;
  comment: string | null;
  reviewerIdentity: string;
  createdAt: string;
}

interface ValidationDashboardClientProps {
  projectId: string;
  projectCode: string;
  projectName: string;
  initialJob: ValidationJobItem | null;
  initialJobs: ValidationJobItem[];
  initialSummary: ValidationSummaryCounts;
  initialFindings: ValidationFindingItem[];
  initialRules: ValidationRuleItem[];
}

const OUTCOME_BADGE_CLASSES: Record<ValidationOutcomeStatus, string> = {
  PASS: "border-emerald-200 bg-emerald-50 text-emerald-800",
  WARNING: "border-amber-200 bg-amber-50 text-amber-800",
  FAIL: "border-rose-200 bg-rose-50 text-rose-800",
  NEEDS_REVIEW: "border-sky-200 bg-sky-50 text-sky-800",
  UNVERIFIED: "border-slate-300 bg-slate-100 text-slate-700",
};

const SEVERITY_BADGE_CLASSES: Record<FindingSeverity, string> = {
  CRITICAL: "bg-rose-700 text-white",
  HIGH: "bg-orange-600 text-white",
  MEDIUM: "bg-amber-100 text-amber-900",
  LOW: "bg-slate-200 text-slate-800",
  INFO: "bg-slate-100 text-slate-600",
};

const REVIEW_ACTION_BADGE: Record<FindingReviewAction, string> = {
  PENDING_REVIEW: "border-slate-300 bg-white text-slate-700",
  ACKNOWLEDGED: "border-sky-300 bg-sky-50 text-sky-800",
  ACCEPTED_OVERRIDE: "border-purple-300 bg-purple-50 text-purple-800",
  DISMISSED: "border-slate-300 bg-slate-100 text-slate-600",
  RESOLVED: "border-emerald-300 bg-emerald-50 text-emerald-800",
};

const CATEGORY_LABELS: Record<ValidationCheckCategory, string> = {
  BOQ: "BOQ Arithmetic",
  QUANTITY: "Quantity Geometry",
  SCHEDULE: "Technical Schedule",
  RULE_CHECK: "Engineering Rules",
};

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

export function ValidationDashboardClient({
  projectId,
  projectCode,
  projectName,
  initialJob,
  initialJobs,
  initialSummary,
  initialFindings,
  initialRules,
}: ValidationDashboardClientProps) {
  const [jobs, setJobs] = useState<ValidationJobItem[]>(initialJobs);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(initialJob?.id ?? null);
  const [summary, setSummary] = useState<ValidationSummaryCounts>(initialSummary);
  const [findings, setFindings] = useState<ValidationFindingItem[]>(initialFindings);
  const [rules] = useState<ValidationRuleItem[]>(initialRules);

  const [activeTab, setActiveTab] = useState<"FINDINGS" | "RULES">("FINDINGS");
  const [categoryFilter, setCategoryFilter] = useState<string>("ALL");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [severityFilter, setSeverityFilter] = useState<string>("ALL");

  const [itemToleranceInr, setItemToleranceInr] = useState<string>("1");
  const [totalToleranceInr, setTotalToleranceInr] = useState<string>("5");
  const [forceRevalidate, setForceRevalidate] = useState<boolean>(false);

  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [expandedFindingId, setExpandedFindingId] = useState<string | null>(null);
  const [reviewHistoryById, setReviewHistoryById] = useState<Record<string, FindingReviewRecord[]>>({});
  const [reviewActionDraft, setReviewActionDraft] = useState<Record<string, FindingReviewAction>>({});
  const [reviewCommentDraft, setReviewCommentDraft] = useState<Record<string, string>>({});
  const [reviewerName, setReviewerName] = useState<string>("Highway Engineer");
  const [savingReviewId, setSavingReviewId] = useState<string | null>(null);

  async function loadJobFindings(jobId: string) {
    setErrorMessage(null);
    try {
      const response = await fetch(
        `/api/projects/${projectId}/findings?jobId=${encodeURIComponent(jobId)}`,
        { cache: "no-store" }
      );
      const data = (await response.json()) as {
        summary?: ValidationSummaryCounts;
        findings?: ValidationFindingItem[];
        error?: { message: string };
      };
      if (!response.ok || !data.findings || !data.summary) {
        setErrorMessage(data.error?.message ?? "Failed to load findings for selected validation run.");
        return;
      }
      setSelectedJobId(jobId);
      setSummary(data.summary);
      setFindings(data.findings);
    } catch {
      setErrorMessage("Network error while loading validation findings.");
    }
  }

  async function handleRunValidation() {
    setIsRunning(true);
    setErrorMessage(null);
    setBannerMessage(null);

    const parsedItemTol = Number(itemToleranceInr);
    const parsedTotalTol = Number(totalToleranceInr);

    try {
      const response = await fetch(`/api/projects/${projectId}/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          forceRevalidate,
          triggeredBy: reviewerName.trim() || "engineer",
          tolerance: {
            amountAbsoluteToleranceInr: Number.isFinite(parsedItemTol) && parsedItemTol >= 0 ? parsedItemTol : 1,
            totalAbsoluteToleranceInr: Number.isFinite(parsedTotalTol) && parsedTotalTol >= 0 ? parsedTotalTol : 5,
          },
        }),
      });

      const data = (await response.json()) as {
        deduplicated?: boolean;
        job?: ValidationJobItem;
        summary?: ValidationSummaryCounts;
        findings?: ValidationFindingItem[];
        error?: { message: string };
      };

      if (!response.ok || !data.job || !data.summary || !data.findings) {
        setErrorMessage(data.error?.message ?? "Engineering validation failed.");
        return;
      }

      const completedJob = data.job;
      setSelectedJobId(completedJob.id);
      setSummary(data.summary);
      setFindings(data.findings);
      setJobs((prev) => {
        const exists = prev.some((j) => j.id === completedJob.id);
        return exists ? prev : [completedJob, ...prev];
      });
      setBannerMessage(
        data.deduplicated
          ? "No extracted DPR changes or rule changes detected since the latest run — loaded cached validation run."
          : `Completed validation run ${completedJob.id.slice(0, 8)} with ${data.summary.totalFindings} finding(s).`
      );
    } catch {
      setErrorMessage("Failed to trigger engineering validation.");
    } finally {
      setIsRunning(false);
    }
  }

  async function handleToggleDetail(findingId: string) {
    if (expandedFindingId === findingId) {
      setExpandedFindingId(null);
      return;
    }
    setExpandedFindingId(findingId);

    if (!reviewHistoryById[findingId]) {
      try {
        const res = await fetch(
          `/api/findings/${findingId}?projectId=${encodeURIComponent(projectId)}`,
          { cache: "no-store" }
        );
        const data = (await res.json()) as {
          reviewHistory?: FindingReviewRecord[];
        };
        if (res.ok && data.reviewHistory) {
          setReviewHistoryById((prev) => ({ ...prev, [findingId]: data.reviewHistory! }));
        }
      } catch {
        // Non-blocking history lookup
      }
    }
  }

  async function handleSubmitReview(finding: ValidationFindingItem) {
    const chosenAction = reviewActionDraft[finding.id] ?? "ACKNOWLEDGED";
    const comment = (reviewCommentDraft[finding.id] ?? "").trim();

    if (comment.length < 2) {
      setErrorMessage("Please enter a concise engineering review comment (min 2 characters).");
      return;
    }

    setSavingReviewId(finding.id);
    setErrorMessage(null);

    try {
      const response = await fetch(
        `/api/findings/${finding.id}/review?projectId=${encodeURIComponent(projectId)}`,
        {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: chosenAction,
          comment,
          reviewerIdentity: reviewerName.trim() || "engineer",
        }),
      });
      const data = (await response.json()) as {
        finding?: ValidationFindingItem;
        reviewHistory?: FindingReviewRecord[];
        error?: { message: string };
      };
      if (!response.ok || !data.finding) {
        setErrorMessage(data.error?.message ?? "Failed to update finding review.");
        return;
      }

      const updated = data.finding;
      setFindings((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
      if (data.reviewHistory) {
        setReviewHistoryById((prev) => ({ ...prev, [updated.id]: data.reviewHistory! }));
      }
      setReviewCommentDraft((prev) => ({ ...prev, [updated.id]: "" }));
      setBannerMessage(`Saved reviewer decision (${updated.reviewerAction}) for ${updated.ruleCode}.`);
    } catch {
      setErrorMessage("Network error while saving finding review.");
    } finally {
      setSavingReviewId(null);
    }
  }

  const filteredFindings = findings.filter((f) => {
    if (categoryFilter !== "ALL" && f.checkCategory !== categoryFilter) return false;
    if (statusFilter !== "ALL" && f.validationStatus !== statusFilter) return false;
    if (severityFilter !== "ALL" && f.severity !== severityFilter) return false;
    return true;
  });

  const unverifiedRuleCount = rules.filter((r) => r.verificationStatus === "UNVERIFIED").length;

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
                href={`/projects/${projectId}`}
                className="font-mono hover:text-slate-900 hover:underline"
              >
                {projectCode}
              </Link>
              <span>/</span>
              <span className="font-semibold text-slate-800">Engineering Validation</span>
            </nav>

            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                Module 4 · Deterministic Engineering Validation Engine
              </span>
              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                Verified Rules: {rules.length - unverifiedRuleCount} · Unverified:{" "}
                {unverifiedRuleCount}
              </span>
            </div>

            <h1 className="mt-1.5 text-xl font-bold text-slate-950 sm:text-2xl">
              Engineering Validation — {projectName}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/projects/${projectId}/extractions`}
              className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              AI Extractions
            </Link>
            <Link
              href={`/projects/${projectId}`}
              className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              Documents
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
        {/* Governance & Engineering Integrity Banner */}
        <div className="rounded-2xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-950">
          <strong>Engineering Validation Policy:</strong> Arithmetic, geometric, and schedule checks
          preserve raw extracted values and never alter source figures automatically. Standard
          rules without verified local clauses remain tagged <strong>UNVERIFIED</strong> and do
          not issue compliance PASS/FAIL verdicts.
        </div>

        {/* Control Bar */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="block text-xs">
                <span className="font-semibold text-slate-700">Item Tolerance (±₹)</span>
                <input
                  type="number"
                  min={0}
                  step="0.5"
                  value={itemToleranceInr}
                  onChange={(e) => setItemToleranceInr(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
                />
              </label>

              <label className="block text-xs">
                <span className="font-semibold text-slate-700">Total Tolerance (±₹)</span>
                <input
                  type="number"
                  min={0}
                  step="1"
                  value={totalToleranceInr}
                  onChange={(e) => setTotalToleranceInr(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
                />
              </label>

              <label className="block text-xs">
                <span className="font-semibold text-slate-700">
                  Reviewer Label (Unauthenticated)
                </span>
                <input
                  type="text"
                  value={reviewerName}
                  onChange={(e) => setReviewerName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
                />
                <span className="mt-0.5 block text-[10px] text-slate-500">
                  Self-reported audit tag only (auth/RBAC not active).
                </span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={forceRevalidate}
                  onChange={(e) => setForceRevalidate(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Force fresh validation run
              </label>

              <button
                type="button"
                disabled={isRunning}
                onClick={handleRunValidation}
                className="inline-flex items-center justify-center rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-amber-700 disabled:opacity-60"
              >
                {isRunning ? "Running Validation..." : "Run Engineering Validation"}
              </button>
            </div>
          </div>

          {jobs.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs text-slate-600">
              <span className="font-semibold text-slate-700">Validation Runs:</span>
              <select
                value={selectedJobId ?? ""}
                onChange={(e) => {
                  if (e.target.value) void loadJobFindings(e.target.value);
                }}
                aria-label="Select validation run"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-800"
              >
                {jobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {formatDateTime(j.completedAt ?? j.createdAt)} · {j.status} ({j.totalChecks}{" "}
                    checks, {j.failedCount} failed)
                  </option>
                ))}
              </select>
            </div>
          )}

          {bannerMessage && (
            <p className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
              {bannerMessage}
            </p>
          )}
          {errorMessage && (
            <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
              {errorMessage}
            </p>
          )}
        </section>

        {/* Summary KPI Strip */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Total Findings
            </p>
            <p className="mt-1 text-2xl font-bold text-slate-950">{summary.totalFindings}</p>
          </div>
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">
              Passed
            </p>
            <p className="mt-1 text-2xl font-bold text-emerald-900">{summary.passedCount}</p>
          </div>
          <div className="rounded-2xl border border-amber-200 bg-amber-50/40 p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-700">
              Warnings
            </p>
            <p className="mt-1 text-2xl font-bold text-amber-900">{summary.warningCount}</p>
          </div>
          <div className="rounded-2xl border border-rose-200 bg-rose-50/40 p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-rose-700">
              Failed
            </p>
            <p className="mt-1 text-2xl font-bold text-rose-900">{summary.failedCount}</p>
          </div>
          <div className="rounded-2xl border border-sky-200 bg-sky-50/40 p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-sky-700">
              Needs Review
            </p>
            <p className="mt-1 text-2xl font-bold text-sky-900">{summary.needsReviewCount}</p>
          </div>
          <div className="rounded-2xl border border-slate-300 bg-slate-100/70 p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
              Unverified Rules
            </p>
            <p className="mt-1 text-2xl font-bold text-slate-800">{summary.unverifiedCount}</p>
          </div>
        </section>

        {/* Main Workspace Tabs */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setActiveTab("FINDINGS")}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  activeTab === "FINDINGS"
                    ? "bg-slate-900 text-white"
                    : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                Validation Findings ({filteredFindings.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("RULES")}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  activeTab === "RULES"
                    ? "bg-slate-900 text-white"
                    : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                Rule Library ({rules.length})
              </button>
            </div>

            {activeTab === "FINDINGS" && (
              <div className="flex flex-wrap gap-2 text-xs">
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  aria-label="Filter by check category"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="ALL">All Categories ({summary.totalFindings})</option>
                  <option value="BOQ">BOQ ({summary.byCategory.BOQ})</option>
                  <option value="QUANTITY">Quantity ({summary.byCategory.QUANTITY})</option>
                  <option value="SCHEDULE">Schedule ({summary.byCategory.SCHEDULE})</option>
                  <option value="RULE_CHECK">Rule Checks ({summary.byCategory.RULE_CHECK})</option>
                </select>

                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  aria-label="Filter by outcome status"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="ALL">All Outcomes</option>
                  <option value="FAIL">FAIL</option>
                  <option value="WARNING">WARNING</option>
                  <option value="NEEDS_REVIEW">NEEDS_REVIEW</option>
                  <option value="UNVERIFIED">UNVERIFIED</option>
                  <option value="PASS">PASS</option>
                </select>

                <select
                  value={severityFilter}
                  onChange={(e) => setSeverityFilter(e.target.value)}
                  aria-label="Filter by severity"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="ALL">All Severities</option>
                  <option value="CRITICAL">CRITICAL</option>
                  <option value="HIGH">HIGH</option>
                  <option value="MEDIUM">MEDIUM</option>
                  <option value="LOW">LOW</option>
                  <option value="INFO">INFO</option>
                </select>
              </div>
            )}
          </div>

          {activeTab === "FINDINGS" ? (
            filteredFindings.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500">
                {jobs.length === 0
                  ? 'No validation run has been executed yet. Click "Run Engineering Validation" above to validate extracted BOQ, quantities, and schedules.'
                  : "No validation findings match your selected filters."}
              </div>
            ) : (
              <div className="mt-4 space-y-4">
                {filteredFindings.map((finding) => {
                  const isExpanded = expandedFindingId === finding.id;
                  const history = reviewHistoryById[finding.id] ?? [];
                  const draftAction =
                    reviewActionDraft[finding.id] ??
                    (finding.reviewerAction === "PENDING_REVIEW"
                      ? "ACKNOWLEDGED"
                      : finding.reviewerAction);

                  return (
                    <article
                      key={finding.id}
                      className="rounded-xl border border-slate-200 bg-slate-50/40 p-4"
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                                OUTCOME_BADGE_CLASSES[finding.validationStatus]
                              }`}
                            >
                              {finding.validationStatus}
                            </span>
                            <span
                              className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                                SEVERITY_BADGE_CLASSES[finding.severity]
                              }`}
                            >
                              {finding.severity}
                            </span>
                            <span className="rounded bg-slate-200/70 px-2 py-0.5 text-[11px] font-semibold text-slate-800">
                              {CATEGORY_LABELS[finding.checkCategory]}
                            </span>
                            <span className="font-mono text-[11px] font-semibold text-amber-900">
                              {finding.ruleCode}
                            </span>
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                                REVIEW_ACTION_BADGE[finding.reviewerAction]
                              }`}
                            >
                              Review: {finding.reviewerAction}
                            </span>
                          </div>

                          <h3 className="text-sm font-semibold text-slate-950">{finding.title}</h3>
                          <p className="text-xs leading-relaxed text-slate-700">
                            {finding.explanation}
                          </p>
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-2 text-xs">
                          {finding.documentId && finding.sourcePageNumber !== null ? (
                            <Link
                              href={`/documents/${finding.documentId}?page=${finding.sourcePageNumber}`}
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-800 hover:bg-slate-50"
                            >
                              {finding.documentFileName ?? "Source PDF"} · Page{" "}
                              {finding.sourcePageNumber}
                            </Link>
                          ) : (
                            (() => {
                              const xlsxSource = extractXlsxSourceInfo(
                                finding.calculationEvidence
                              );
                              return xlsxSource ? (
                                <Link
                                  href={`/projects/${projectId}/xlsx`}
                                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-800 hover:bg-slate-50"
                                >
                                  {formatXlsxSourceLabel(xlsxSource)}
                                </Link>
                              ) : (
                                <span className="text-slate-400">Project-level check</span>
                              );
                            })()
                          )}
                          <button
                            type="button"
                            onClick={() => handleToggleDetail(finding.id)}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            {isExpanded ? "Hide Details" : "Inspect & Review"}
                          </button>
                        </div>
                      </div>

                      {/* Expected vs Actual vs Difference strip */}
                      <div className="mt-3 grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-white p-3 text-xs sm:grid-cols-3">
                        <div>
                          <span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                            Expected
                          </span>
                          <span className="font-mono font-medium text-slate-900">
                            {finding.expectedValue ?? "—"}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                            Actual
                          </span>
                          <span className="font-mono font-medium text-slate-900">
                            {finding.actualValue ?? "—"}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                            Difference
                          </span>
                          <span className="font-mono font-medium text-slate-900">
                            {finding.differenceValue ?? "—"}
                          </span>
                        </div>
                      </div>

                      {finding.calculationFormula && (
                        <p className="mt-2 font-mono text-[11px] text-slate-600">
                          Formula: {finding.calculationFormula}
                        </p>
                      )}

                      {isExpanded && (
                        <div className="mt-3 space-y-3 border-t border-slate-200 pt-3 text-xs">
                          {finding.suggestedAction && (
                            <div className="rounded-lg border border-sky-200 bg-sky-50/60 p-2.5 text-sky-950">
                              <strong>Suggested Corrective Action:</strong>{" "}
                              {finding.suggestedAction}
                            </div>
                          )}

                          {finding.calculationEvidence && (
                            <div>
                              <p className="font-semibold text-slate-700">Calculation Evidence</p>
                              <pre className="mt-1 overflow-x-auto rounded-lg border border-slate-200 bg-slate-900 p-2.5 font-mono text-[11px] text-slate-100">
                                {JSON.stringify(finding.calculationEvidence, null, 2)}
                              </pre>
                            </div>
                          )}

                          {/* Reviewer Action Form */}
                          <div className="rounded-lg border border-slate-200 bg-white p-3">
                            <p className="font-semibold text-slate-800">
                              Engineering Review Decision
                            </p>
                            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-4">
                              <select
                                value={draftAction}
                                onChange={(e) =>
                                  setReviewActionDraft((prev) => ({
                                    ...prev,
                                    [finding.id]: e.target.value as FindingReviewAction,
                                  }))
                                }
                                aria-label="Reviewer decision"
                                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                              >
                                <option value="ACKNOWLEDGED">Acknowledge</option>
                                <option value="RESOLVED">Mark Resolved</option>
                                <option value="ACCEPTED_OVERRIDE">Accept Override / Waive</option>
                                <option value="DISMISSED">Dismiss</option>
                              </select>
                              <input
                                type="text"
                                placeholder="Engineering justification / remarks..."
                                value={reviewCommentDraft[finding.id] ?? ""}
                                onChange={(e) =>
                                  setReviewCommentDraft((prev) => ({
                                    ...prev,
                                    [finding.id]: e.target.value,
                                  }))
                                }
                                className="sm:col-span-2 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                              />
                              <button
                                type="button"
                                disabled={savingReviewId === finding.id}
                                onClick={() => handleSubmitReview(finding)}
                                className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
                              >
                                {savingReviewId === finding.id ? "Saving..." : "Save Review"}
                              </button>
                            </div>

                            {history.length > 0 && (
                              <div className="mt-3 border-t border-slate-100 pt-2">
                                <p className="text-[11px] font-semibold text-slate-600">
                                  Review Audit History
                                </p>
                                <ul className="mt-1 space-y-1 text-[11px] text-slate-600">
                                  {history.map((rev) => (
                                    <li key={rev.id}>
                                      <span className="font-semibold text-slate-800">
                                        {rev.action}
                                      </span>{" "}
                                      by {rev.reviewerIdentity} ({formatDateTime(rev.createdAt)}):{" "}
                                      {rev.comment}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )
          ) : (
            <div className="mt-4 space-y-3">
              {rules.map((rule) => (
                <article
                  key={rule.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/40 p-4 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-amber-900">{rule.ruleCode}</span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                          rule.verificationStatus === "VERIFIED"
                            ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                            : "border-slate-300 bg-slate-200 text-slate-800"
                        }`}
                      >
                        {rule.verificationStatus}
                      </span>
                      <span className="rounded bg-slate-200/80 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                        {rule.standardBody}
                      </span>
                      <span className="text-slate-500">{rule.clauseRef}</span>
                    </div>
                    <span
                      className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                        SEVERITY_BADGE_CLASSES[rule.severity]
                      }`}
                    >
                      {rule.severity}
                    </span>
                  </div>

                  <h3 className="mt-2 text-sm font-semibold text-slate-900">{rule.title}</h3>
                  <p className="mt-1 text-slate-700">{rule.description}</p>
                  <div className="mt-2 grid grid-cols-1 gap-2 text-[11px] text-slate-600 sm:grid-cols-2">
                    <div>
                      <strong>Standard:</strong> {rule.standardName}
                      {rule.standardEdition ? ` (${rule.standardEdition})` : ""}
                    </div>
                    <div>
                      <strong>Source Reference:</strong> {rule.sourceReference ?? "—"}
                    </div>
                    <div className="sm:col-span-2 font-mono text-slate-700">
                      <strong>Check Logic:</strong> {rule.formulaDescription}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
