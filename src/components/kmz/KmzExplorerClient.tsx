"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type {
  KmzDocumentPaginatedOverviewDto,
  KmzPlacemarkBlocksPageDto,
  ProjectKmzOverviewDto,
} from "@/modules/kmz/queries";

interface KmzExplorerClientProps {
  projectId: string;
  initialOverview: ProjectKmzOverviewDto;
  initialDocumentDetail?: KmzDocumentPaginatedOverviewDto | null;
  initialBlocksPage?: KmzPlacemarkBlocksPageDto | null;
  initialError?: string | null;
}

const PLACEMARK_PAGE_LIMIT = 25;
const BLOCK_PAGE_LIMIT = 50;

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

export function KmzExplorerClient({
  projectId,
  initialOverview,
  initialDocumentDetail = null,
  initialBlocksPage = null,
  initialError = null,
}: KmzExplorerClientProps) {
  const [overview, setOverview] =
    useState<ProjectKmzOverviewDto>(initialOverview);
  const [docDetail, setDocDetail] =
    useState<KmzDocumentPaginatedOverviewDto | null>(initialDocumentDetail);
  const [blocksPage, setBlocksPage] =
    useState<KmzPlacemarkBlocksPageDto | null>(initialBlocksPage);
  const [selectedPlacemarkId, setSelectedPlacemarkId] = useState<string | null>(
    initialBlocksPage?.placemark.id ??
      initialDocumentDetail?.placemarks[0]?.id ??
      null
  );

  const [loadingDoc, setLoadingDoc] = useState<boolean>(false);
  const [loadingBlocks, setLoadingBlocks] = useState<boolean>(false);
  const [ingestingManifestId, setIngestingManifestId] = useState<string | null>(
    null
  );
  const [confirmForceManifestId, setConfirmForceManifestId] = useState<
    string | null
  >(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialError);
  const [retryTarget, setRetryTarget] = useState<
    | { type: "doc"; kmzDocumentId: string; offset: number }
    | {
        type: "blocks";
        kmzDocumentId: string;
        placemarkId: string;
        offset: number;
      }
    | { type: "ingest"; manifestFileId: string; force: boolean }
    | null
  >(null);

  const docAbortRef = useRef<AbortController | null>(null);
  const blocksAbortRef = useRef<AbortController | null>(null);
  const docSeqRef = useRef(0);
  const blocksSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      docAbortRef.current?.abort();
      blocksAbortRef.current?.abort();
    };
  }, []);

  const refreshOverview = useCallback(async () => {
    const res = await fetch(`/api/projects/${projectId}/kmz`);
    const json = await res.json();
    if (!res.ok) {
      throw new Error(
        json?.error?.message ?? "Failed to refresh KMZ documents."
      );
    }
    setOverview(json as ProjectKmzOverviewDto);
  }, [projectId]);

  const loadPlacemarkBlocks = useCallback(
    async (kmzDocumentId: string, placemarkId: string, blockOffset = 0) => {
      blocksAbortRef.current?.abort();
      const controller = new AbortController();
      blocksAbortRef.current = controller;
      const seq = ++blocksSeqRef.current;

      setLoadingBlocks(true);
      setSelectedPlacemarkId(placemarkId);
      setErrorMessage(null);
      setRetryTarget(null);

      try {
        const res = await fetch(
          `/api/projects/${projectId}/kmz/${kmzDocumentId}/placemarks/${placemarkId}/blocks?blockOffset=${blockOffset}&blockLimit=${BLOCK_PAGE_LIMIT}`,
          { signal: controller.signal }
        );
        const json = await res.json();
        if (seq !== blocksSeqRef.current) return;

        if (!res.ok) {
          throw new Error(
            json?.error?.message ?? "Failed to load placemark coordinate blocks."
          );
        }
        setBlocksPage(json as KmzPlacemarkBlocksPageDto);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        if (seq !== blocksSeqRef.current) return;
        setErrorMessage(
          err instanceof Error
            ? err.message
            : "Failed to load placemark coordinate blocks."
        );
        setRetryTarget({
          type: "blocks",
          kmzDocumentId,
          placemarkId,
          offset: blockOffset,
        });
      } finally {
        if (seq === blocksSeqRef.current) {
          setLoadingBlocks(false);
        }
      }
    },
    [projectId]
  );

  const loadDocumentOverview = useCallback(
    async (kmzDocumentId: string, placemarkOffset = 0) => {
      docAbortRef.current?.abort();
      const controller = new AbortController();
      docAbortRef.current = controller;
      const seq = ++docSeqRef.current;

      setLoadingDoc(true);
      setErrorMessage(null);
      setRetryTarget(null);

      try {
        const res = await fetch(
          `/api/projects/${projectId}/kmz/${kmzDocumentId}?placemarkOffset=${placemarkOffset}&placemarkLimit=${PLACEMARK_PAGE_LIMIT}`,
          { signal: controller.signal }
        );
        const json = await res.json();
        if (seq !== docSeqRef.current) return;

        if (!res.ok) {
          throw new Error(
            json?.error?.message ?? "Failed to load KMZ document detail."
          );
        }

        const loaded = json as KmzDocumentPaginatedOverviewDto;
        setDocDetail(loaded);
        const firstPmId = loaded.placemarks[0]?.id ?? null;
        setSelectedPlacemarkId(firstPmId);
        if (firstPmId) {
          await loadPlacemarkBlocks(kmzDocumentId, firstPmId, 0);
        } else {
          setBlocksPage(null);
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        if (seq !== docSeqRef.current) return;
        setErrorMessage(
          err instanceof Error
            ? err.message
            : "Failed to load KMZ document detail."
        );
        setRetryTarget({
          type: "doc",
          kmzDocumentId,
          offset: placemarkOffset,
        });
      } finally {
        if (seq === docSeqRef.current) {
          setLoadingDoc(false);
        }
      }
    },
    [projectId, loadPlacemarkBlocks]
  );

  const handleIngest = async (manifestFileId: string, force: boolean) => {
    setIngestingManifestId(manifestFileId);
    setConfirmForceManifestId(null);
    setErrorMessage(null);
    setRetryTarget(null);

    try {
      const res = await fetch(
        `/api/projects/${projectId}/kmz/${manifestFileId}/ingest`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ force }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error?.message ?? "KMZ ingestion failed.");
      }

      const ingestedId = json.kmzDocumentId as string;
      await refreshOverview();
      await loadDocumentOverview(ingestedId, 0);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "KMZ ingestion failed."
      );
      setRetryTarget({ type: "ingest", manifestFileId, force });
    } finally {
      setIngestingManifestId(null);
    }
  };

  const handleRetry = () => {
    if (!retryTarget) return;
    if (retryTarget.type === "doc") {
      void loadDocumentOverview(retryTarget.kmzDocumentId, retryTarget.offset);
    } else if (retryTarget.type === "blocks") {
      void loadPlacemarkBlocks(
        retryTarget.kmzDocumentId,
        retryTarget.placemarkId,
        retryTarget.offset
      );
    } else {
      void handleIngest(retryTarget.manifestFileId, retryTarget.force);
    }
  };

  return (
    <div className="space-y-6">
      {/* Engineering Safety Notice */}
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950">
        <p className="font-semibold">
          Engineering Review Required — Raw Spatial Extraction Only
        </p>
        <p className="mt-1 text-amber-900">
          Extracted KMZ/KML placemarks, geometries, and coordinate tuples are
          preserved verbatim for human review. KMZ extraction does not validate
          highway alignment, chainage accuracy, CRS, or NHAI/MoRTH/IRC
          compliance.
        </p>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900 sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <p className="font-semibold">KMZ Processing / Inspection Error</p>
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

      {/* Registered KMZ/KML Manifest Files */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Registered KMZ / KML Files
            </h2>
            <p className="text-xs text-slate-500">
              PENDING indicates registered in manifest but not yet ingested.
            </p>
          </div>
          <span className="text-xs font-medium text-slate-500">
            {overview.registeredKmzFiles.length} registered file(s)
          </span>
        </div>

        {overview.registeredKmzFiles.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-600">
            No registered `.kmz` or `.kml` files found in this project&apos;s
            dataset manifests.
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">File</th>
                  <th className="px-3 py-2.5 font-semibold">Manifest Status</th>
                  <th className="px-3 py-2.5 font-semibold">Ingestion Status</th>
                  <th className="px-3 py-2.5 font-semibold">Size</th>
                  <th className="px-3 py-2.5 font-semibold text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {overview.registeredKmzFiles.map((file) => {
                  const isIngesting =
                    ingestingManifestId === file.manifestFileId;
                  const isIngested = Boolean(file.ingestedKmzDocumentId);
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
                      <td className="px-3 py-2.5 text-slate-700">
                        {file.registrationStatus}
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
                          {file.ingestedKmzDocumentId && (
                            <button
                              type="button"
                              onClick={() =>
                                void loadDocumentOverview(
                                  file.ingestedKmzDocumentId!,
                                  0
                                )
                              }
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                            >
                              Inspect
                            </button>
                          )}

                          {!isIngested ? (
                            <button
                              type="button"
                              disabled={isIngesting}
                              onClick={() =>
                                void handleIngest(file.manifestFileId, false)
                              }
                              className="rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                            >
                              {isIngesting ? "Ingesting..." : "Ingest KMZ"}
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

      {loadingDoc && (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-600">
          Loading KMZ document and placemark hierarchy...
        </div>
      )}

      {!loadingDoc && docDetail && (
        <section className="space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-bold text-slate-950">
                    {docDetail.document.fileName}
                  </h2>
                  <span
                    className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusBadgeClass(
                      docDetail.document.extractionStatus
                    )}`}
                  >
                    {docDetail.document.extractionStatus}
                  </span>
                </div>
                <p className="mt-1 font-mono text-xs text-slate-500">
                  Format: {docDetail.document.sourceFormat} · SHA-256:{" "}
                  {docDetail.document.sha256.slice(0, 12)}…
                </p>
              </div>
              <div className="text-xs text-slate-500">
                Ingested: {docDetail.document.ingestedAt ?? "Not ingested"}
              </div>
            </div>

            {/* LookAt Metadata */}
            {docDetail.document.kmlDocuments.map((kd, idx) => {
              const lookAt = kd.lookAt as
                | {
                    longitude?: number | null;
                    latitude?: number | null;
                    rawRange?: string | null;
                    range?: number | null;
                  }
                | null
                | undefined;
              return (
                <div
                  key={idx}
                  className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700"
                >
                  <span className="font-semibold">
                    KML Entry ({String(kd.sourceEntryPath ?? "doc.kml")}):
                  </span>{" "}
                  Namespace{" "}
                  <span className="font-mono">
                    {String(kd.kmlNamespace ?? "unknown")}
                  </span>
                  {lookAt && (
                    <span className="ml-2 font-mono">
                      · LookAt ({lookAt.longitude ?? "—"},{" "}
                      {lookAt.latitude ?? "—"}, rawRange:{" "}
                      {lookAt.rawRange ?? "—"})
                    </span>
                  )}
                </div>
              );
            })}

            {/* Warnings */}
            {(docDetail.document.extractionStatus === "NEEDS_REVIEW" ||
              docDetail.document.warnings.length > 0) && (
              <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <p className="font-semibold">
                  Extraction Warnings ({docDetail.document.warningCount}) ·
                  Zero-Origin Tuples: {docDetail.document.zeroOriginTupleCount}
                </p>
                {docDetail.document.warnings.length > 0 && (
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {docDetail.document.warnings.slice(0, 8).map((w, i) => (
                      <li key={i}>
                        [{w.code}] {w.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* Metrics */}
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] text-slate-500">Placemarks</div>
                <div className="mt-1 text-lg font-bold text-slate-900">
                  {docDetail.document.placemarkCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] text-slate-500">Points</div>
                <div className="mt-1 text-lg font-bold text-slate-900">
                  {docDetail.document.pointCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] text-slate-500">MultiGeometry</div>
                <div className="mt-1 text-lg font-bold text-slate-900">
                  {docDetail.document.multiGeometryCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] text-slate-500">LineStrings</div>
                <div className="mt-1 text-lg font-bold text-slate-900">
                  {docDetail.document.lineStringCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] text-slate-500">Coord Blocks</div>
                <div className="mt-1 text-lg font-bold text-slate-900">
                  {docDetail.document.coordinateBlockCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] text-slate-500">Total Tuples</div>
                <div className="mt-1 text-lg font-bold text-slate-900">
                  {docDetail.document.coordinateTupleCount}
                </div>
              </div>
            </div>
          </div>

          {docDetail.placemarks.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-600">
              {docDetail.document.extractionStatus === "FAILED"
                ? "KMZ processing failed before placemarks could be extracted."
                : "Extraction completed with 0 placemarks (EMPTY)."}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:col-span-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Placemarks ({docDetail.placemarkOffset + 1}–
                    {docDetail.placemarkOffset + docDetail.placemarks.length} of{" "}
                    {docDetail.totalPlacemarks})
                  </h3>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={docDetail.placemarkOffset === 0}
                      onClick={() =>
                        void loadDocumentOverview(
                          docDetail.document.id,
                          Math.max(
                            0,
                            docDetail.placemarkOffset - PLACEMARK_PAGE_LIMIT
                          )
                        )
                      }
                      className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                    >
                      Prev
                    </button>
                    <button
                      type="button"
                      disabled={!docDetail.hasMorePlacemarks}
                      onClick={() =>
                        void loadDocumentOverview(
                          docDetail.document.id,
                          docDetail.placemarkOffset + PLACEMARK_PAGE_LIMIT
                        )
                      }
                      className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>

                <div className="mt-3 max-h-[520px] space-y-1.5 overflow-y-auto pr-1">
                  {docDetail.placemarks.map((pm) => {
                    const isSelected = selectedPlacemarkId === pm.id;
                    return (
                      <button
                        key={pm.id}
                        type="button"
                        onClick={() =>
                          void loadPlacemarkBlocks(
                            docDetail.document.id,
                            pm.id,
                            0
                          )
                        }
                        className={`w-full rounded-xl border p-2.5 text-left text-xs transition ${
                          isSelected
                            ? "border-slate-900 bg-slate-900 text-white"
                            : "border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">
                            #{pm.placemarkIndex} {pm.name ?? "(Unnamed)"}
                          </span>
                          <span
                            className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${
                              isSelected
                                ? "border-white/30 bg-white/10 text-white"
                                : statusBadgeClass(pm.extractionStatus)
                            }`}
                          >
                            {pm.extractionStatus}
                          </span>
                        </div>
                        <div
                          className={`mt-1 truncate text-[11px] ${
                            isSelected ? "text-slate-300" : "text-slate-500"
                          }`}
                        >
                          {pm.folderPath.join(" / ") || "(root)"}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-8">
                {loadingBlocks && (
                  <p className="text-xs text-slate-500">
                    Loading coordinate blocks...
                  </p>
                )}

                {!loadingBlocks && blocksPage && (
                  <>
                    <div className="border-b border-slate-200 pb-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-base font-bold text-slate-950">
                          Placemark #{blocksPage.placemark.placemarkIndex}:{" "}
                          {blocksPage.placemark.name ?? "(Unnamed)"}
                        </h3>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${statusBadgeClass(
                            blocksPage.placemark.extractionStatus
                          )}`}
                        >
                          {blocksPage.placemark.extractionStatus}
                        </span>
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-slate-500">
                        Entry: {blocksPage.placemark.sourceEntryPath} · Folder:{" "}
                        {blocksPage.placemark.folderPath.join(" / ") || "(root)"}
                      </p>
                      {blocksPage.placemark.warnings.length > 0 && (
                        <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
                          {blocksPage.placemark.warnings
                            .map((w) => `[${w.code}] ${w.message}`)
                            .join(" | ")}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-700">
                        Coordinate Blocks ({blocksPage.totalBlocks} total)
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={blocksPage.blockOffset === 0}
                          onClick={() =>
                            void loadPlacemarkBlocks(
                              docDetail.document.id,
                              blocksPage.placemark.id,
                              Math.max(
                                0,
                                blocksPage.blockOffset - BLOCK_PAGE_LIMIT
                              )
                            )
                          }
                          className="rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                        >
                          Prev Blocks
                        </button>
                        <button
                          type="button"
                          disabled={!blocksPage.hasMoreBlocks}
                          onClick={() =>
                            void loadPlacemarkBlocks(
                              docDetail.document.id,
                              blocksPage.placemark.id,
                              blocksPage.blockOffset + BLOCK_PAGE_LIMIT
                            )
                          }
                          className="rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                        >
                          Next Blocks
                        </button>
                      </div>
                    </div>

                    <div className="space-y-2">
                      {blocksPage.blocks.map(({ block, geometry }) => (
                        <div
                          key={block.id}
                          className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-slate-800">
                              [{geometry?.geometryType ?? "Geometry"}] Block #
                              {block.blockIndex}
                              {block.ringRole !== "NONE"
                                ? ` (${block.ringRole} #${block.ringIndex})`
                                : ""}
                            </span>
                            <span className="font-mono text-[11px] text-slate-500">
                              altitudeMode:{" "}
                              {geometry?.altitudeMode ?? "unspecified"} ·{" "}
                              {block.tupleCount} tuple(s)
                              {block.zeroOriginCount > 0
                                ? ` · ${block.zeroOriginCount} zero-origin`
                                : ""}
                            </span>
                          </div>
                          <pre className="mt-2 max-h-28 overflow-auto rounded-lg bg-white p-2 font-mono text-[11px] text-slate-800">
                            {block.coordinateText}
                          </pre>
                        </div>
                      ))}
                    </div>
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
