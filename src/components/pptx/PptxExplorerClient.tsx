"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type {
  PptxPresentationPaginatedDetailDto,
  PptxSlideDetailView,
  ProjectPptxOverviewDto,
} from "@/modules/pptx/queries";

interface PptxExplorerClientProps {
  projectId: string;
  initialOverview: ProjectPptxOverviewDto;
  initialDetail?: PptxPresentationPaginatedDetailDto | null;
  initialError?: string | null;
}

const SLIDE_PAGE_LIMIT = 25;

function statusBadgeClass(status: string | null): string {
  switch (status) {
    case "EXTRACTED":
      return "bg-emerald-100 text-emerald-800 border-emerald-200";
    case "NEEDS_REVIEW":
      return "bg-amber-100 text-amber-800 border-amber-200";
    case "EMPTY":
      return "bg-slate-100 text-slate-700 border-slate-200";
    case "FAILED":
    case "ERROR":
      return "bg-rose-100 text-rose-800 border-rose-200";
    case "PROCESSING":
      return "bg-sky-100 text-sky-800 border-sky-200";
    default:
      return "bg-slate-100 text-slate-600 border-slate-200";
  }
}

export function PptxExplorerClient({
  projectId,
  initialOverview,
  initialDetail = null,
  initialError = null,
}: PptxExplorerClientProps) {
  const [overview, setOverview] =
    useState<ProjectPptxOverviewDto>(initialOverview);
  const [detail, setDetail] =
    useState<PptxPresentationPaginatedDetailDto | null>(initialDetail);
  const [selectedSlideId, setSelectedSlideId] = useState<string | null>(
    initialDetail?.slides[0]?.slide.id ?? null
  );
  const [slideOffset, setSlideOffset] = useState<number>(
    initialDetail?.slideOffset ?? 0
  );
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
  const [ingestingManifestId, setIngestingManifestId] = useState<string | null>(
    null
  );
  const [confirmForceManifestId, setConfirmForceManifestId] = useState<
    string | null
  >(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialError);
  const [retryTarget, setRetryTarget] = useState<
    | { type: "detail"; presentationId: string; offset: number }
    | { type: "ingest"; manifestFileId: string; force: boolean }
    | null
  >(null);

  const detailAbortRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);

  const refreshOverview = useCallback(async () => {
    const res = await fetch(`/api/projects/${projectId}/pptx`);
    const json = await res.json();
    if (!res.ok) {
      throw new Error(json?.error?.message ?? "Failed to refresh PPTX overview.");
    }
    setOverview(json as ProjectPptxOverviewDto);
  }, [projectId]);

  const loadPresentationDetail = useCallback(
    async (presentationId: string, nextOffset = 0) => {
      detailAbortRef.current?.abort();
      const controller = new AbortController();
      detailAbortRef.current = controller;
      const seq = ++detailSeqRef.current;

      setLoadingDetail(true);
      setErrorMessage(null);
      setRetryTarget(null);

      try {
        const res = await fetch(
          `/api/projects/${projectId}/pptx/${presentationId}?slideOffset=${nextOffset}&slideLimit=${SLIDE_PAGE_LIMIT}`,
          { signal: controller.signal }
        );
        const json = await res.json();
        if (seq !== detailSeqRef.current) return;

        if (!res.ok) {
          throw new Error(
            json?.error?.message ?? "Failed to load PPTX presentation detail."
          );
        }

        const loaded = json as PptxPresentationPaginatedDetailDto;
        setDetail(loaded);
        setSlideOffset(loaded.slideOffset);
        setSelectedSlideId(loaded.slides[0]?.slide.id ?? null);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        if (seq !== detailSeqRef.current) return;
        const msg =
          err instanceof Error
            ? err.message
            : "Failed to load PPTX presentation detail.";
        setErrorMessage(msg);
        setRetryTarget({
          type: "detail",
          presentationId,
          offset: nextOffset,
        });
      } finally {
        if (seq === detailSeqRef.current) {
          setLoadingDetail(false);
        }
      }
    },
    [projectId]
  );

  useEffect(() => {
    return () => {
      detailAbortRef.current?.abort();
    };
  }, []);

  const handleIngest = async (manifestFileId: string, force: boolean) => {
    setIngestingManifestId(manifestFileId);
    setConfirmForceManifestId(null);
    setErrorMessage(null);
    setRetryTarget(null);

    try {
      const res = await fetch(
        `/api/projects/${projectId}/pptx/${manifestFileId}/ingest`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ force }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error?.message ?? "PPTX ingestion failed.");
      }

      const ingestedId = json.presentationId as string;
      await refreshOverview();
      await loadPresentationDetail(ingestedId, 0);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "PPTX ingestion failed.";
      setErrorMessage(msg);
      setRetryTarget({ type: "ingest", manifestFileId, force });
    } finally {
      setIngestingManifestId(null);
    }
  };

  const handleRetry = () => {
    if (!retryTarget) return;
    if (retryTarget.type === "detail") {
      void loadPresentationDetail(
        retryTarget.presentationId,
        retryTarget.offset
      );
    } else {
      void handleIngest(retryTarget.manifestFileId, retryTarget.force);
    }
  };

  const activeSlide: PptxSlideDetailView | null =
    detail?.slides.find((s) => s.slide.id === selectedSlideId) ??
    detail?.slides[0] ??
    null;

  return (
    <div className="space-y-6">
      {errorMessage && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900 sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <p className="font-semibold">PPTX Processing / Inspection Error</p>
            <p className="mt-0.5 text-xs text-rose-800">{errorMessage}</p>
          </div>
          {retryTarget && (
            <button
              type="button"
              onClick={handleRetry}
              className="inline-flex items-center justify-center rounded-xl border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {/* Registered PPTX Manifest Files */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Registered PPTX Presentations
            </h2>
            <p className="text-xs text-slate-500">
              Select a registered PowerPoint file to run security preflight and
              slide-wise extraction.
            </p>
          </div>
          <span className="text-xs font-medium text-slate-500">
            {overview.registeredPptxFiles.length} registered file(s)
          </span>
        </div>

        {overview.registeredPptxFiles.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-600">
            No registered `.pptx` files found in this project&apos;s dataset
            manifests. Register a dataset first under Dataset Manifests.
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">File</th>
                  <th className="px-3 py-2.5 font-semibold">Dataset</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  <th className="px-3 py-2.5 font-semibold">Size</th>
                  <th className="px-3 py-2.5 font-semibold text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {overview.registeredPptxFiles.map((file) => {
                  const isIngesting =
                    ingestingManifestId === file.manifestFileId;
                  const isAlreadyIngested = Boolean(file.ingestedPresentationId);
                  return (
                    <tr key={file.manifestFileId} className="hover:bg-slate-50">
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-900">
                          {file.fileName}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {file.relativePath}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-slate-600">
                        {file.datasetName}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusBadgeClass(
                            file.extractionStatus ?? "PENDING"
                          )}`}
                        >
                          {file.extractionStatus ?? "PENDING"}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-slate-600">
                        {(file.fileSizeBytes / 1024).toFixed(1)} KB
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="flex flex-wrap justify-end gap-2">
                          {file.ingestedPresentationId && (
                            <button
                              type="button"
                              onClick={() => {
                                void loadPresentationDetail(
                                  file.ingestedPresentationId!,
                                  0
                                );
                              }}
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                            >
                              Inspect
                            </button>
                          )}

                          {!isAlreadyIngested ? (
                            <button
                              type="button"
                              disabled={isIngesting}
                              onClick={() =>
                                void handleIngest(file.manifestFileId, false)
                              }
                              className="rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                            >
                              {isIngesting ? "Ingesting..." : "Ingest PPTX"}
                            </button>
                          ) : confirmForceManifestId === file.manifestFileId ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isIngesting}
                                onClick={() =>
                                  void handleIngest(file.manifestFileId, true)
                                }
                                className="rounded-lg bg-amber-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                              >
                                {isIngesting
                                  ? "Reprocessing..."
                                  : "Confirm Force"}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmForceManifestId(null)}
                                className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 hover:bg-slate-100"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isIngesting}
                              onClick={() =>
                                setConfirmForceManifestId(file.manifestFileId)
                              }
                              className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                            >
                              Reprocess
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Loading State */}
      {loadingDetail && (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-600">
          Loading PPTX presentation and slide details...
        </div>
      )}

      {/* Presentation Summary & Slide-Wise Inspector */}
      {!loadingDetail && detail && (
        <section className="space-y-4">
          {/* Summary Header */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-bold text-slate-950">
                    {detail.presentation.fileName}
                  </h2>
                  <span
                    className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusBadgeClass(
                      detail.presentation.extractionStatus
                    )}`}
                  >
                    {detail.presentation.extractionStatus}
                  </span>
                </div>
                <p className="mt-1 font-mono text-xs text-slate-500">
                  Source: {detail.presentation.relativePath} · SHA-256:{" "}
                  {detail.presentation.sha256.slice(0, 12)}…
                </p>
              </div>
              <div className="text-xs text-slate-500">
                Ingested:{" "}
                {detail.presentation.ingestedAt ?? "Not yet ingested"}
              </div>
            </div>

            {/* NEEDS_REVIEW / Warnings Callout */}
            {(detail.presentation.extractionStatus === "NEEDS_REVIEW" ||
              detail.presentation.warnings.length > 0) && (
              <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <p className="font-semibold">
                  Review Required ({detail.presentation.warningCount} warning(s))
                </p>
                {detail.presentation.warnings.length > 0 && (
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
                    {detail.presentation.warnings.slice(0, 10).map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                    {detail.presentation.warnings.length > 10 && (
                      <li>
                        +{detail.presentation.warnings.length - 10} more
                        warning(s)
                      </li>
                    )}
                  </ul>
                )}
              </div>
            )}

            {/* Metrics Grid */}
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] font-medium text-slate-500">
                  Slides
                </div>
                <div className="mt-1 text-lg font-bold text-slate-900">
                  {detail.presentation.slideCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] font-medium text-slate-500">
                  Extracted Items
                </div>
                <div className="mt-1 text-lg font-bold text-slate-900">
                  {detail.presentation.extractedItemCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] font-medium text-slate-500">
                  Tables
                </div>
                <div className="mt-1 text-lg font-bold text-slate-900">
                  {detail.presentation.tableCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] font-medium text-slate-500">
                  Media Refs
                </div>
                <div className="mt-1 text-lg font-bold text-slate-900">
                  {detail.presentation.mediaReferenceCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] font-medium text-slate-500">
                  Speaker Notes
                </div>
                <div className="mt-1 text-lg font-bold text-slate-900">
                  {detail.presentation.notesCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] font-medium text-slate-500">
                  Charts / Errors
                </div>
                <div className="mt-1 text-lg font-bold text-slate-900">
                  {detail.presentation.chartCount} /{" "}
                  {detail.presentation.errorCount}
                </div>
              </div>
            </div>
          </div>

          {/* Slide Pagination & Inspector */}
          {detail.slides.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-600">
              {detail.presentation.extractionStatus === "FAILED"
                ? "Presentation processing failed before slides could be extracted."
                : "Extraction completed with 0 slides (empty presentation)."}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Left: Slide List + Pagination */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:col-span-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Slides ({slideOffset + 1}–
                    {slideOffset + detail.slides.length} of {detail.totalSlides})
                  </h3>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={slideOffset === 0}
                      onClick={() =>
                        void loadPresentationDetail(
                          detail.presentation.id,
                          Math.max(0, slideOffset - SLIDE_PAGE_LIMIT)
                        )
                      }
                      className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                    >
                      Prev
                    </button>
                    <button
                      type="button"
                      disabled={!detail.hasMoreSlides}
                      onClick={() =>
                        void loadPresentationDetail(
                          detail.presentation.id,
                          slideOffset + SLIDE_PAGE_LIMIT
                        )
                      }
                      className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>

                <div className="mt-3 max-h-[540px] space-y-1.5 overflow-y-auto pr-1">
                  {detail.slides.map((entry) => {
                    const isSelected = activeSlide?.slide.id === entry.slide.id;
                    return (
                      <button
                        key={entry.slide.id}
                        type="button"
                        onClick={() => setSelectedSlideId(entry.slide.id)}
                        className={`w-full rounded-xl border p-2.5 text-left text-xs transition ${
                          isSelected
                            ? "border-slate-900 bg-slate-900 text-white"
                            : "border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">
                            Slide {entry.slide.slideNumber}
                            {entry.slide.isHidden ? " (Hidden)" : ""}
                          </span>
                          <span
                            className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${
                              isSelected
                                ? "border-white/30 bg-white/10 text-white"
                                : statusBadgeClass(entry.slide.extractionStatus)
                            }`}
                          >
                            {entry.slide.extractionStatus}
                          </span>
                        </div>
                        <div
                          className={`mt-1 truncate ${
                            isSelected ? "text-slate-200" : "text-slate-600"
                          }`}
                        >
                          {entry.slide.title ?? "(Untitled slide)"}
                        </div>
                        <div
                          className={`mt-1 font-mono text-[10px] ${
                            isSelected ? "text-slate-300" : "text-slate-500"
                          }`}
                        >
                          {entry.items.length} items · {entry.tables.length}{" "}
                          tables · {entry.mediaReferences.length} media
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Right: Active Slide Provenance & Contents */}
              <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-8">
                {activeSlide && (
                  <>
                    <div className="border-b border-slate-200 pb-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-base font-bold text-slate-950">
                          Slide {activeSlide.slide.slideNumber}:{" "}
                          {activeSlide.slide.title ?? "(Untitled)"}
                        </h3>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${statusBadgeClass(
                            activeSlide.slide.extractionStatus
                          )}`}
                        >
                          {activeSlide.slide.extractionStatus}
                        </span>
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-slate-500">
                        Part: {activeSlide.slide.sourcePartPath} · Slide ID:{" "}
                        {activeSlide.slide.slideIdAttr ?? "—"} · Order:{" "}
                        {activeSlide.slide.slideOrder}
                      </p>
                      {activeSlide.slide.warnings.length > 0 && (
                        <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
                          {activeSlide.slide.warnings.join(" | ")}
                        </div>
                      )}
                    </div>

                    {/* Extracted Items */}
                    <div>
                      <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Extracted Items ({activeSlide.items.length})
                      </h4>
                      {activeSlide.items.length === 0 ? (
                        <p className="mt-1.5 text-xs text-slate-500">
                          No text or chart/object items extracted on this slide
                          (empty extraction).
                        </p>
                      ) : (
                        <div className="mt-2 space-y-2">
                          {activeSlide.items.map((item) => (
                            <div
                              key={item.id}
                              className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-mono font-semibold text-slate-700">
                                  [{item.contentType}]
                                </span>
                                <span className="font-mono text-[11px] text-slate-500">
                                  {item.sourcePartPath}
                                  {item.shapeId ? ` · shape:${item.shapeId}` : ""}
                                  {item.shapeName ? ` (${item.shapeName})` : ""}
                                  {item.relationshipId
                                    ? ` · rel:${item.relationshipId}`
                                    : ""}
                                </span>
                              </div>
                              <p className="mt-1.5 whitespace-pre-wrap text-slate-900">
                                {item.text}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Tables */}
                    {activeSlide.tables.length > 0 && (
                      <div>
                        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Tables ({activeSlide.tables.length})
                        </h4>
                        <div className="mt-2 space-y-3">
                          {activeSlide.tables.map((tbl) => (
                            <div
                              key={tbl.id}
                              className="rounded-xl border border-slate-200 p-3 text-xs"
                            >
                              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-slate-900">
                                  Table #{tbl.tableIndex + 1} ({tbl.rowCount}×
                                  {tbl.colCount})
                                </span>
                                <div className="flex items-center gap-2">
                                  {tbl.hasMergedCells && (
                                    <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                                      Merged Cells · Review Required
                                    </span>
                                  )}
                                  <span className="font-mono text-[11px] text-slate-500">
                                    {tbl.sourcePartPath}
                                  </span>
                                </div>
                              </div>
                              <div className="overflow-x-auto">
                                <table className="min-w-full border-collapse border border-slate-200 text-[11px]">
                                  <tbody>
                                    {tbl.rows.map((row) => (
                                      <tr key={row.rowIndex}>
                                        {row.cells.map((cell) => (
                                          <td
                                            key={`${row.rowIndex}-${cell.colIndex}`}
                                            className="border border-slate-200 px-2 py-1 text-slate-800"
                                          >
                                            {cell.cellText || (
                                              <span className="text-slate-400">
                                                —
                                              </span>
                                            )}
                                          </td>
                                        ))}
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Media References */}
                    {activeSlide.mediaReferences.length > 0 && (
                      <div>
                        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Media References ({activeSlide.mediaReferences.length})
                        </h4>
                        <div className="mt-2 space-y-1.5">
                          {activeSlide.mediaReferences.map((m) => (
                            <div
                              key={m.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[11px] text-slate-700"
                            >
                              <span>
                                [{m.mediaType}] {m.targetPartPath}
                              </span>
                              <span className="text-slate-500">
                                rel:{m.relationshipId}
                                {m.shapeId ? ` · shape:${m.shapeId}` : ""}
                                {m.shapeName ? ` (${m.shapeName})` : ""}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Speaker Notes */}
                    {activeSlide.speakerNote && (
                      <div>
                        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Speaker Notes ({activeSlide.speakerNote.sourcePartPath})
                        </h4>
                        <div className="mt-1.5 whitespace-pre-wrap rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-800">
                          {activeSlide.speakerNote.notesText}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
