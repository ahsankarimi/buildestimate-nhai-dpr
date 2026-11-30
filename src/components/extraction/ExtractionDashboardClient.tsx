"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { DOCUMENT_TYPE_LABELS } from "@/db/schema/documents";
import {
  EXTRACTION_CATEGORIES,
  EXTRACTION_CATEGORY_LABELS,
  EXTRACTION_FIELD_STATUSES,
  REVIEW_STATUSES,
  type ExtractionCategory,
  type ExtractionFieldStatus,
  type ExtractionReviewHistoryRecord,
  type ReviewStatus,
  type VerificationStatus,
} from "@/db/schema/extraction";
import type { PublicDocumentDto } from "@/modules/documents/service";
import type {
  ExtractionJobDto,
  ExtractionResultDto,
} from "@/modules/extraction/service";

interface SummaryCounts {
  totalResults: number;
  extractedCount: number;
  needsReviewCount: number;
  lowConfidenceCount: number;
  notFoundCount: number;
  pendingReviewCount: number;
  approvedCount: number;
  rejectedCount: number;
  editedCount: number;
}

interface ExtractionDashboardClientProps {
  projectId: string;
  projectCode: string;
  projectName: string;
  documents: PublicDocumentDto[];
  initialJobs: ExtractionJobDto[];
  initialResults: ExtractionResultDto[];
  initialSummary: SummaryCounts;
  geminiConfigured: boolean;
  geminiModel: string;
}

const EXTRACTION_STATUS_CLASSES: Record<ExtractionFieldStatus, string> = {
  EXTRACTED: "bg-emerald-50 text-emerald-800 border-emerald-200",
  NEEDS_REVIEW: "bg-amber-50 text-amber-900 border-amber-300",
  LOW_CONFIDENCE: "bg-orange-50 text-orange-800 border-orange-200",
  NOT_FOUND: "bg-slate-100 text-slate-600 border-slate-200",
};

const REVIEW_STATUS_CLASSES: Record<ReviewStatus, string> = {
  PENDING_REVIEW: "bg-slate-100 text-slate-700 border-slate-200",
  APPROVED: "bg-emerald-50 text-emerald-800 border-emerald-200",
  REJECTED: "bg-rose-50 text-rose-800 border-rose-200",
  EDITED: "bg-sky-50 text-sky-800 border-sky-200",
};

const VERIFICATION_CLASSES: Record<VerificationStatus, string> = {
  VERIFIED: "text-emerald-700",
  UNVERIFIED: "text-rose-700",
  PAGE_NOT_FOUND: "text-rose-700",
  SNIPPET_MISMATCH: "text-amber-800",
  SCHEMA_INVALID: "text-rose-700",
  NOT_APPLICABLE: "text-slate-500",
};

function formatDisplayValue(val: unknown): string {
  if (val === null || val === undefined) return "— (Not Found)";
  if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
    return String(val);
  }
  return JSON.stringify(val, null, 2);
}

export function ExtractionDashboardClient({
  projectId,
  projectCode,
  projectName,
  documents,
  initialJobs,
  initialResults,
  initialSummary,
  geminiConfigured,
  geminiModel,
}: ExtractionDashboardClientProps) {
  const [jobs, setJobs] = useState<ExtractionJobDto[]>(initialJobs);
  const [results, setResults] = useState<ExtractionResultDto[]>(initialResults);
  const [summary, setSummary] = useState<SummaryCounts>(initialSummary);

  const [selectedCategories, setSelectedCategories] = useState<
    ExtractionCategory[]
  >([...EXTRACTION_CATEGORIES]);
  const [forceReextract, setForceReextract] = useState(false);

  const [docFilter, setDocFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [reviewFilter, setReviewFilter] = useState("");

  const [extractingDocId, setExtractingDocId] = useState<string | null>(null);
  const [reviewerIdentity, setReviewerIdentity] =
    useState("prototype-reviewer");
  const [editingResultId, setEditingResultId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>(
    {}
  );
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [historyByResultId, setHistoryByResultId] = useState<
    Record<string, ExtractionReviewHistoryRecord[]>
  >({});

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const docMap = new Map(documents.map((d) => [d.id, d]));

  const refreshProjectExtractions = useCallback(
    async (filters?: {
      docId?: string;
      cat?: string;
      extStatus?: string;
      revStatus?: string;
    }) => {
      const params = new URLSearchParams();
      const d = filters?.docId ?? docFilter;
      const c = filters?.cat ?? categoryFilter;
      const e = filters?.extStatus ?? statusFilter;
      const r = filters?.revStatus ?? reviewFilter;

      if (d) params.set("documentId", d);
      if (c) params.set("category", c);
      if (e) params.set("extractionStatus", e);
      if (r) params.set("reviewStatus", r);

      const qs = params.toString();
      const url = qs
        ? `/api/projects/${projectId}/extractions?${qs}`
        : `/api/projects/${projectId}/extractions`;

      const response = await fetch(url, { cache: "no-store" });
      const data = (await response.json()) as {
        jobs?: ExtractionJobDto[];
        results?: ExtractionResultDto[];
        summary?: SummaryCounts;
        error?: { message: string };
      };

      if (!response.ok) {
        setErrorMessage(
          data.error?.message ?? "Failed to refresh extraction data."
        );
        return;
      }

      if (data.jobs) setJobs(data.jobs);
      if (data.results) setResults(data.results);
      if (data.summary) setSummary(data.summary);
    },
    [projectId, docFilter, categoryFilter, statusFilter, reviewFilter]
  );

  function toggleCategorySelection(category: ExtractionCategory) {
    setSelectedCategories((prev) =>
      prev.includes(category)
        ? prev.filter((c) => c !== category)
        : [...prev, category]
    );
  }

  async function handleStartExtraction(documentId: string, fileName: string) {
    if (selectedCategories.length === 0) {
      setErrorMessage("Select at least one extraction category.");
      return;
    }

    setExtractingDocId(documentId);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const response = await fetch(`/api/documents/${documentId}/extract`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          categories: selectedCategories,
          forceReextract,
        }),
      });

      const data = (await response.json()) as {
        job?: ExtractionJobDto;
        duplicatePrevented?: boolean;
        resultsCount?: number;
        error?: { message: string };
      };

      if (!response.ok) {
        setErrorMessage(
          data.error?.message ?? `Extraction failed for "${fileName}".`
        );
        await refreshProjectExtractions();
        return;
      }

      setStatusMessage(
        data.duplicatePrevented
          ? `Reused existing completed extraction job for "${fileName}" (${data.resultsCount ?? 0} items). Enable "Force re-extract" to run again.`
          : `Extracted ${data.resultsCount ?? 0} item(s) from "${fileName}" using ${data.job?.modelName ?? geminiModel}.`
      );
      await refreshProjectExtractions();
    } catch {
      setErrorMessage("Network error while running Gemini extraction.");
    } finally {
      setExtractingDocId(null);
    }
  }

  async function handleReviewAction(
    result: ExtractionResultDto,
    action: "APPROVED" | "REJECTED" | "EDITED"
  ) {
    setReviewingId(result.id);
    setErrorMessage(null);
    setStatusMessage(null);

    let editedValue: unknown = undefined;
    if (action === "EDITED") {
      const trimmed = editDraft.trim();
      if (!trimmed) {
        setErrorMessage("Edited value cannot be empty.");
        setReviewingId(null);
        return;
      }
      try {
        editedValue = JSON.parse(trimmed);
      } catch {
        editedValue = trimmed;
      }
    }

    try {
      const response = await fetch(
        `/api/extractions/results/${result.id}/review?projectId=${encodeURIComponent(
          projectId
        )}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            editedValue,
            comment: commentDrafts[result.id]?.trim() || undefined,
            reviewerIdentity: reviewerIdentity.trim() || "prototype-reviewer",
          }),
        }
      );

      const data = (await response.json()) as {
        result?: ExtractionResultDto;
        error?: { message: string };
      };

      if (!response.ok) {
        setErrorMessage(data.error?.message ?? "Failed to save review action.");
        return;
      }

      setEditingResultId(null);
      setStatusMessage(`Marked "${result.itemLabel}" as ${action}.`);
      await refreshProjectExtractions();
    } catch {
      setErrorMessage("Network error while saving review action.");
    } finally {
      setReviewingId(null);
    }
  }

  async function handleToggleHistory(resultId: string) {
    if (historyByResultId[resultId]) {
      setHistoryByResultId((prev) => {
        const next = { ...prev };
        delete next[resultId];
        return next;
      });
      return;
    }

    try {
      const response = await fetch(
        `/api/extractions/results/${resultId}?projectId=${encodeURIComponent(
          projectId
        )}`,
        { cache: "no-store" }
      );
      const data = (await response.json()) as {
        reviewHistory?: ExtractionReviewHistoryRecord[];
      };
      if (response.ok && data.reviewHistory) {
        setHistoryByResultId((prev) => ({
          ...prev,
          [resultId]: data.reviewHistory!,
        }));
      }
    } catch {
      setErrorMessage("Failed to load review audit history.");
    }
  }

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
              <span className="font-semibold text-slate-800">
                AI Extraction &amp; Review
              </span>
            </nav>

            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                Module 3 · Gemini DPR Extraction
              </span>
              <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700">
                Model: {geminiModel}
              </span>
              <span
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                  geminiConfigured
                    ? "bg-emerald-50 text-emerald-700"
                    : "bg-amber-50 text-amber-800"
                }`}
              >
                {geminiConfigured
                  ? "GEMINI_API_KEY configured"
                  : "GEMINI_API_KEY not set"}
              </span>
            </div>

            <h1 className="mt-1.5 text-xl font-bold text-slate-950 sm:text-2xl">
              AI Information Extraction — {projectName}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/projects/${projectId}/validations`}
              className="inline-flex items-center justify-center rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-700"
            >
              Engineering Validation
            </Link>
            <Link
              href={`/projects/${projectId}`}
              className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              Back to Documents
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
        {/* Governance & Prototype Notice */}
        <div className="rounded-2xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-950">
          <strong>Extraction Notice:</strong> Extracted items are AI-parsed
          candidates verified against source page text — they are{" "}
          <strong>not engineering-approved</strong> or rule-validated (MoRTH/IRC
          compliance checks belong to Module 4). Authentication is not yet
          implemented in this prototype; reviewer identity is self-reported.
        </div>

        {/* Summary KPIs */}
        <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Extracted Fields / Items
            </p>
            <p className="mt-2 font-mono text-2xl font-bold text-slate-900">
              {summary.totalResults}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Evidence Verified
            </p>
            <p className="mt-2 font-mono text-2xl font-bold text-emerald-700">
              {summary.extractedCount}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Needs Review / Low Conf.
            </p>
            <p className="mt-2 font-mono text-2xl font-bold text-amber-700">
              {summary.needsReviewCount + summary.lowConfidenceCount}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Human Reviewed
            </p>
            <p className="mt-2 font-mono text-2xl font-bold text-sky-700">
              {summary.approvedCount +
                summary.editedCount +
                summary.rejectedCount}{" "}
              <span className="text-xs font-normal text-slate-500">
                ({summary.pendingReviewCount} pending)
              </span>
            </p>
          </div>
        </section>

        {errorMessage && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800"
          >
            {errorMessage}
          </div>
        )}

        {statusMessage && (
          <div
            role="status"
            className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800"
          >
            {statusMessage}
          </div>
        )}

        {/* Document Extraction Launcher */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
          <div className="flex flex-col gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                1. Run Gemini Extraction on Processed Documents
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Select target DPR categories and trigger chunked extraction on
                any PARSED document.
              </p>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={forceReextract}
                onChange={(e) => setForceReextract(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-amber-700"
              />
              Force re-extract (bypass duplicate cache)
            </label>
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            {EXTRACTION_CATEGORIES.map((category) => {
              const active = selectedCategories.includes(category);
              return (
                <button
                  key={category}
                  type="button"
                  onClick={() => toggleCategorySelection(category)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  {EXTRACTION_CATEGORY_LABELS[category]}
                </button>
              );
            })}
          </div>

          {documents.length === 0 ? (
            <p className="mt-4 text-xs text-slate-500">
              No PDF documents uploaded to this project yet. Upload and process
              a PDF first.
            </p>
          ) : (
            <div className="mt-4 divide-y divide-slate-100 rounded-xl border border-slate-200">
              {documents.map((doc) => {
                const isRunning = extractingDocId === doc.id;
                const isParsed = doc.ingestionStatus === "PARSED";
                return (
                  <div
                    key={doc.id}
                    className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                          {DOCUMENT_TYPE_LABELS[doc.documentType]}
                        </span>
                        <span className="font-mono text-[11px] text-slate-600">
                          PDF Status: {doc.ingestionStatus} ·{" "}
                          {doc.pageCount ?? 0} page(s)
                        </span>
                      </div>
                      <p className="mt-1 truncate text-sm font-semibold text-slate-900">
                        {doc.title}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <Link
                        href={`/documents/${doc.id}`}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Inspect Pages
                      </Link>
                      <button
                        type="button"
                        disabled={!isParsed || isRunning}
                        onClick={() =>
                          void handleStartExtraction(doc.id, doc.fileName)
                        }
                        className="rounded-lg bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {isRunning
                          ? "Extracting..."
                          : isParsed
                            ? "Start Extraction"
                            : "Process PDF First"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {jobs.length > 0 && (
            <div className="mt-5">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Recent Extraction Jobs
              </h3>
              <div className="mt-2 space-y-2">
                {jobs.slice(0, 6).map((job) => (
                  <div
                    key={job.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs"
                  >
                    <div>
                      <span className="font-semibold text-slate-900">
                        {docMap.get(job.documentId)?.fileName ?? job.documentId}
                      </span>
                      <span className="ml-2 text-slate-600">
                        ({job.documentClassification})
                      </span>
                      {job.errorMessage && (
                        <p className="mt-1 text-rose-700">{job.errorMessage}</p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-600">
                      <span>
                        Chunks: {job.completedChunks}/{job.totalChunks} (failed{" "}
                        {job.failedChunks})
                      </span>
                      <span>{job.modelName}</span>
                      <span className="rounded bg-white px-2 py-0.5 font-semibold text-slate-800">
                        {job.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Extracted Results & Human Review */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
          <div className="flex flex-col gap-3 border-b border-slate-100 pb-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                2. Extracted Information &amp; Human Review ({results.length})
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Verify evidence snippets against source PDF pages before
                approving or editing values.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={reviewerIdentity}
                onChange={(e) => setReviewerIdentity(e.target.value)}
                aria-label="Reviewer identity"
                placeholder="Reviewer ID"
                className="w-36 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              />

              <select
                value={docFilter}
                onChange={(e) => {
                  const val = e.target.value;
                  setDocFilter(val);
                  void refreshProjectExtractions({ docId: val });
                }}
                aria-label="Filter by document"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              >
                <option value="">All Documents</option>
                {documents.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.fileName}
                  </option>
                ))}
              </select>

              <select
                value={categoryFilter}
                onChange={(e) => {
                  const val = e.target.value;
                  setCategoryFilter(val);
                  void refreshProjectExtractions({ cat: val });
                }}
                aria-label="Filter by category"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              >
                <option value="">All Categories</option>
                {EXTRACTION_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {EXTRACTION_CATEGORY_LABELS[c]}
                  </option>
                ))}
              </select>

              <select
                value={statusFilter}
                onChange={(e) => {
                  const val = e.target.value;
                  setStatusFilter(val);
                  void refreshProjectExtractions({ extStatus: val });
                }}
                aria-label="Filter by extraction status"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              >
                <option value="">All Extraction Statuses</option>
                {EXTRACTION_FIELD_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>

              <select
                value={reviewFilter}
                onChange={(e) => {
                  const val = e.target.value;
                  setReviewFilter(val);
                  void refreshProjectExtractions({ revStatus: val });
                }}
                aria-label="Filter by review status"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              >
                <option value="">All Review Statuses</option>
                {REVIEW_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {results.length === 0 ? (
            <p className="py-10 text-center text-xs text-slate-500">
              No extracted items match the current filters.
            </p>
          ) : (
            <div className="mt-4 space-y-4">
              {results.map((item) => {
                const doc = docMap.get(item.documentId);
                const isEditing = editingResultId === item.id;
                const isReviewing = reviewingId === item.id;
                const history = historyByResultId[item.id];

                return (
                  <article
                    key={item.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/40 p-4"
                  >
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-slate-200/70 px-2 py-0.5 text-[11px] font-semibold text-slate-800">
                            {EXTRACTION_CATEGORY_LABELS[item.category]}
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                              EXTRACTION_STATUS_CLASSES[item.extractionStatus]
                            }`}
                          >
                            {item.extractionStatus}
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                              REVIEW_STATUS_CLASSES[item.reviewStatus]
                            }`}
                          >
                            {item.reviewStatus}
                          </span>
                          <span
                            className={`font-mono text-[11px] font-semibold ${
                              VERIFICATION_CLASSES[item.verificationStatus]
                            }`}
                          >
                            Evidence: {item.verificationStatus}
                          </span>
                        </div>
                        <h3 className="mt-1.5 text-sm font-semibold text-slate-900">
                          {item.itemLabel}
                        </h3>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono text-slate-600">
                          Conf: {Math.round(item.confidence * 100)}%
                        </span>
                        {item.sourcePageNumber !== null ? (
                          <Link
                            href={`/documents/${item.documentId}?page=${item.sourcePageNumber}`}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-800 hover:bg-slate-50"
                          >
                            {doc?.fileName ?? "Document"} · Page{" "}
                            {item.sourcePageNumber}
                          </Link>
                        ) : (
                          <span className="text-slate-400">No Source Page</span>
                        )}
                      </div>
                    </div>

                    <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
                      <div className="rounded-lg border border-slate-200 bg-white p-3">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                          Original AI Extracted Value
                        </p>
                        <pre className="mt-1 overflow-x-auto whitespace-pre-wrap font-mono text-xs text-slate-900">
                          {formatDisplayValue(item.extractedValue)}
                        </pre>
                        {item.normalizedValue && (
                          <p className="mt-1.5 text-[11px] text-slate-500">
                            Deterministic Normalized:{" "}
                            <code className="rounded bg-slate-100 px-1 py-0.5">
                              {JSON.stringify(item.normalizedValue)}
                            </code>
                          </p>
                        )}
                        {item.reviewedValue !== null &&
                          item.reviewedValue !== undefined && (
                            <div className="mt-2 rounded border border-sky-200 bg-sky-50 p-2">
                              <p className="text-[11px] font-semibold text-sky-900">
                                Reviewer Override Value
                              </p>
                              <pre className="mt-0.5 whitespace-pre-wrap font-mono text-xs text-sky-950">
                                {formatDisplayValue(item.reviewedValue)}
                              </pre>
                            </div>
                          )}
                      </div>

                      <div className="rounded-lg border border-slate-200 bg-white p-3">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                          Source Evidence Snippet
                        </p>
                        <p className="mt-1 font-mono text-xs text-slate-700">
                          {item.evidenceSnippet
                            ? `"${item.evidenceSnippet}"`
                            : "— (No evidence snippet)"}
                        </p>
                        {item.verificationNote && (
                          <p className="mt-1.5 text-[11px] text-amber-800">
                            Note: {item.verificationNote}
                          </p>
                        )}
                        {item.reviewerComment && (
                          <p className="mt-1.5 text-[11px] text-slate-600">
                            Reviewer Comment ({item.reviewerIdentity ?? "reviewer"}
                            ): {item.reviewerComment}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Human Review Action Bar */}
                    <div className="mt-3 flex flex-col gap-2 border-t border-slate-200 pt-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex flex-1 flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={commentDrafts[item.id] ?? ""}
                          onChange={(e) =>
                            setCommentDrafts((prev) => ({
                              ...prev,
                              [item.id]: e.target.value,
                            }))
                          }
                          placeholder="Optional reviewer comment..."
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-800 sm:w-64"
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={isReviewing}
                          onClick={() =>
                            void handleReviewAction(item, "APPROVED")
                          }
                          className="rounded-lg bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={isReviewing}
                          onClick={() =>
                            void handleReviewAction(item, "REJECTED")
                          }
                          className="rounded-lg bg-rose-600 px-3 py-1 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                        >
                          Reject
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (isEditing) {
                              setEditingResultId(null);
                            } else {
                              setEditingResultId(item.id);
                              setEditDraft(
                                typeof item.extractedValue === "string"
                                  ? item.extractedValue
                                  : JSON.stringify(
                                      item.reviewedValue ?? item.extractedValue,
                                      null,
                                      2
                                    )
                              );
                            }
                          }}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50"
                        >
                          {isEditing ? "Cancel Edit" : "Edit Value"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleHistory(item.id)}
                          className="rounded-lg border border-slate-200 bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200"
                        >
                          {history ? "Hide History" : "Audit History"}
                        </button>
                      </div>
                    </div>

                    {isEditing && (
                      <div className="mt-3 space-y-2 rounded-lg border border-sky-200 bg-sky-50/70 p-3">
                        <label className="block text-xs font-semibold text-sky-900">
                          Corrected Value (JSON or plain text; original AI
                          extraction remains preserved)
                        </label>
                        <textarea
                          rows={3}
                          value={editDraft}
                          onChange={(e) => setEditDraft(e.target.value)}
                          className="w-full rounded-lg border border-sky-300 bg-white p-2 font-mono text-xs text-slate-900"
                        />
                        <button
                          type="button"
                          disabled={isReviewing}
                          onClick={() =>
                            void handleReviewAction(item, "EDITED")
                          }
                          className="rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
                        >
                          Save Edited Value
                        </button>
                      </div>
                    )}

                    {history && (
                      <div className="mt-3 rounded-lg border border-slate-200 bg-white p-3">
                        <p className="text-xs font-semibold text-slate-800">
                          Review Audit History ({history.length})
                        </p>
                        {history.length === 0 ? (
                          <p className="mt-1 text-xs text-slate-500">
                            No review actions recorded yet.
                          </p>
                        ) : (
                          <ul className="mt-2 space-y-1.5 text-xs text-slate-600">
                            {history.map((entry) => (
                              <li key={entry.id} className="border-l-2 border-slate-300 pl-2">
                                <span className="font-semibold text-slate-800">
                                  {entry.action}
                                </span>{" "}
                                by {entry.reviewerIdentity} on{" "}
                                {new Date(entry.createdAt).toLocaleString()}
                                {entry.comment ? ` — "${entry.comment}"` : ""}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
