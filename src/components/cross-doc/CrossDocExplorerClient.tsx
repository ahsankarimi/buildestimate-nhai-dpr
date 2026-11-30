"use client";

import { useState } from "react";
import type {
  CrossDocEvidenceItemRecord,
  CrossDocFindingRecord,
  CrossDocFindingReviewRecord,
  CrossDocJobRecord,
} from "@/db/schema/cross-doc";
import type {
  CrossDocClassification,
  CrossDocCoverageSummary,
  CrossDocReviewAction,
} from "@/modules/cross-doc/types";

export interface CrossDocOverviewClientProps {
  project: {
    id: string;
    projectCode: string;
    name: string;
    highwayNumber: string;
    state: string;
    corridorLengthKm: number;
  };
  initialJob: CrossDocJobRecord | null;
  initialCoverageSummary: CrossDocCoverageSummary | null;
  initialFindings: CrossDocFindingRecord[];
  initialPagination: {
    offset: number;
    limit: number;
    total: number;
  };
}

interface FindingDetailState {
  finding: CrossDocFindingRecord;
  evidence: Array<CrossDocEvidenceItemRecord & { role: string }>;
  reviews: CrossDocFindingReviewRecord[];
}

const CLASSIFICATION_STYLES: Record<
  CrossDocClassification,
  { label: string; className: string }
> = {
  CONFIRMED_DISCREPANCY: {
    label: "Confirmed Discrepancy",
    className: "bg-red-100 text-red-900 border-red-300",
  },
  POTENTIAL_DISCREPANCY: {
    label: "Potential Discrepancy",
    className: "bg-amber-100 text-amber-900 border-amber-300",
  },
  MISSING_EVIDENCE: {
    label: "Missing Evidence",
    className: "bg-slate-200 text-slate-900 border-slate-400",
  },
  EXTRACTION_UNCERTAINTY: {
    label: "Extraction Uncertainty",
    className: "bg-yellow-100 text-yellow-900 border-yellow-300",
  },
  UNVERIFIED_ENGINEERING_RULE: {
    label: "Unverified / Needs Review",
    className: "bg-blue-100 text-blue-900 border-blue-300",
  },
};

export function CrossDocExplorerClient(props: CrossDocOverviewClientProps) {
  const [job, setJob] = useState<CrossDocJobRecord | null>(props.initialJob);
  const [coverageSummary, setCoverageSummary] =
    useState<CrossDocCoverageSummary | null>(props.initialCoverageSummary);
  const [findings, setFindings] = useState<CrossDocFindingRecord[]>(
    props.initialFindings
  );
  const [pagination, setPagination] = useState(props.initialPagination);
  const [classificationFilter, setClassificationFilter] = useState<string>("");
  const [isRunning, setIsRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] =
    useState<FindingDetailState | null>(null);
  const [reviewAction, setReviewAction] =
    useState<CrossDocReviewAction>("ACKNOWLEDGED");
  const [reviewComment, setReviewComment] = useState("");
  const [isSubmittingReview, setIsSubmittingReview] = useState(false);

  async function refreshOverview(offset = 0, filter = classificationFilter) {
    const params = new URLSearchParams({
      offset: String(offset),
      limit: String(pagination.limit),
    });
    if (filter) {
      params.set("classification", filter);
    }
    const res = await fetch(
      `/api/projects/${props.project.id}/cross-doc?${params.toString()}`
    );
    const json = await res.json();
    if (!res.ok) {
      throw new Error(json.error?.message ?? "Failed to load overview");
    }
    setJob(json.job);
    setCoverageSummary(json.coverageSummary);
    setFindings(json.findings);
    setPagination(json.pagination);
  }

  async function handleRunAudit(force: boolean) {
    setIsRunning(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/projects/${props.project.id}/cross-doc/run`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ force }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error?.message ?? "Failed to run audit");
      }
      await refreshOverview(0, classificationFilter);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRunning(false);
    }
  }

  async function handleSelectFinding(findingId: string) {
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/projects/${props.project.id}/cross-doc/findings/${findingId}`
      );
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error?.message ?? "Failed to load finding detail");
      }
      setSelectedDetail(json);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleSubmitReview() {
    if (!selectedDetail) return;
    setIsSubmittingReview(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/projects/${props.project.id}/cross-doc/findings/${selectedDetail.finding.id}/review`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: reviewAction,
            comment: reviewComment.trim() || null,
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error?.message ?? "Failed to submit review");
      }
      setReviewComment("");
      await handleSelectFinding(selectedDetail.finding.id);
      await refreshOverview(pagination.offset, classificationFilter);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSubmittingReview(false);
    }
  }

  const partialSheets =
    coverageSummary?.xlsxSheets.filter((s) => s.coverageStatus === "PARTIAL") ??
    [];

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
        <strong>Local Demo Review Context (No Auth / RBAC):</strong> This
        dashboard performs deterministic cross-document evidence comparison. It
        does not assert engineering PASS/approval, and review entries are
        recorded under <code>unauthenticated-local-demo</code> (not
        production-secure multi-user access).
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Cross-Document Comparison Status
            </h2>
            {job ? (
              <p className="mt-1 text-xs text-slate-600">
                Job <code>{job.id}</code> · Identity:{" "}
                <span
                  className={
                    job.identityStatus === "MISMATCH_BLOCKED" ||
                    job.identityStatus === "UNRESOLVED"
                      ? "font-semibold text-red-700"
                      : "font-semibold text-amber-800"
                  }
                >
                  {job.identityStatus}
                </span>{" "}
                · Rule Set v{job.ruleSetVersion} ·{" "}
                {job.identityStatus === "MATCHED"
                  ? "Corroborated (Unknown Lineage — Needs Engineering Review)"
                  : "Project-Anchored Engineering Comparisons Blocked"}
              </p>
            ) : (
              <p className="mt-1 text-xs text-slate-600">
                No completed cross-document audit job found yet.
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={isRunning}
              onClick={() => handleRunAudit(false)}
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {isRunning ? "Running Audit..." : "Run Cross-Doc Audit"}
            </button>
            <button
              type="button"
              disabled={isRunning}
              onClick={() => handleRunAudit(true)}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              Force Re-run
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="mt-4 rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-900">
            {errorMsg}
          </div>
        )}

        {coverageSummary && (
          <div className="mt-4 grid gap-3 text-xs sm:grid-cols-3">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="font-semibold text-slate-700">PDF Evidence</div>
              <div className="mt-1 text-slate-900">
                {coverageSummary.pdfMissingCount} MISSING_EVIDENCE /{" "}
                {coverageSummary.pdfTotalCount} registered PDFs
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="font-semibold text-slate-700">XLSX Coverage</div>
              <div className="mt-1 text-slate-900">
                {partialSheets.length > 0
                  ? `${partialSheets.length} PARTIAL worksheet(s) (e.g. ${partialSheets[0].sheetName}: ${partialSheets[0].scannedRows}/${partialSheets[0].totalRows} rows)`
                  : `${coverageSummary.xlsxSheets.length} worksheet(s) COMPLETE`}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="font-semibold text-slate-700">
                Spatial Context
              </div>
              <div className="mt-1 text-slate-900">
                KMZ tagged CORROBORATING_GEOGRAPHY only (not identity proof)
              </div>
            </div>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-semibold text-slate-900">
            Findings ({pagination.total})
          </h3>
          <select
            aria-label="Filter by classification"
            value={classificationFilter}
            onChange={(e) => {
              const next = e.target.value;
              setClassificationFilter(next);
              void refreshOverview(0, next);
            }}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800"
          >
            <option value="">All Classifications</option>
            <option value="CONFIRMED_DISCREPANCY">Confirmed Discrepancy</option>
            <option value="POTENTIAL_DISCREPANCY">Potential Discrepancy</option>
            <option value="MISSING_EVIDENCE">Missing Evidence</option>
            <option value="EXTRACTION_UNCERTAINTY">
              Extraction Uncertainty
            </option>
            <option value="UNVERIFIED_ENGINEERING_RULE">
              Unverified / Needs Review
            </option>
          </select>
        </div>

        <div className="mt-4 divide-y divide-slate-200">
          {findings.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500">
              No findings match the current filter.
            </p>
          ) : (
            findings.map((finding) => {
              const badge =
                CLASSIFICATION_STYLES[
                  finding.classification as CrossDocClassification
                ];
              return (
                <div
                  key={finding.id}
                  className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-block rounded border px-2 py-0.5 text-[11px] font-semibold ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      <span className="font-mono text-[11px] text-slate-600">
                        {finding.ruleCode} · {finding.severity} ·{" "}
                        {finding.verificationStatus}
                      </span>
                    </div>
                    <div className="text-sm font-medium text-slate-900">
                      {finding.title}
                    </div>
                    <p className="text-xs text-slate-600">
                      {finding.explanation}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSelectFinding(finding.id)}
                    className="shrink-0 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    Inspect Evidence
                  </button>
                </div>
              );
            })
          )}
        </div>
      </section>

      {selectedDetail && (
        <section className="rounded-xl border border-slate-300 bg-white p-5 shadow-sm">
          <h3 className="text-base font-semibold text-slate-900">
            Finding Detail: {selectedDetail.finding.title}
          </h3>
          <p className="mt-1 text-xs text-slate-600">
            {selectedDetail.finding.explanation}
          </p>

          <div className="mt-4 space-y-2">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
              Linked Evidence ({selectedDetail.evidence.length})
            </h4>
            {selectedDetail.evidence.map((ev) => (
              <div
                key={ev.id}
                className="rounded border border-slate-200 bg-slate-50 p-2 text-xs"
              >
                <span className="font-semibold">[{ev.role}]</span>{" "}
                <code>{ev.sourceKind}</code> · <code>{ev.scopeKey}</code> ·{" "}
                {ev.originalValue ?? "(none)"}
              </div>
            ))}
          </div>

          <div className="mt-4 space-y-2 border-t border-slate-200 pt-4">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
              Submit Review (Append-Only)
            </h4>
            <div className="flex flex-wrap gap-2">
              <select
                value={reviewAction}
                onChange={(e) =>
                  setReviewAction(e.target.value as CrossDocReviewAction)
                }
                className="rounded border border-slate-300 px-2 py-1 text-xs"
              >
                <option value="ACKNOWLEDGED">ACKNOWLEDGED</option>
                <option value="ACCEPTED_OVERRIDE">ACCEPTED_OVERRIDE</option>
                <option value="DISMISSED">DISMISSED</option>
                <option value="RESOLVED">RESOLVED</option>
              </select>
              <input
                type="text"
                placeholder="Optional review comment..."
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                className="min-w-64 flex-1 rounded border border-slate-300 px-2 py-1 text-xs"
              />
              <button
                type="button"
                disabled={isSubmittingReview}
                onClick={handleSubmitReview}
                className="rounded bg-slate-900 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                Save Review
              </button>
            </div>

            {selectedDetail.reviews.length > 0 && (
              <div className="mt-3 space-y-1">
                {selectedDetail.reviews.map((rev) => (
                  <div key={rev.id} className="text-xs text-slate-600">
                    {rev.createdAt}: {rev.previousAction} → {rev.newAction} (
                    {rev.reviewerIdentity ?? "unauthenticated-local-demo"})
                    {rev.comment ? ` — "${rev.comment}"` : ""}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
