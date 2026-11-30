"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createXlsxRequestCoordinator,
  executeLoadWorkbookDetail,
  executeLoadWorksheetRows,
  type RetryDescriptor as SharedRetryDescriptor,
  type XlsxRequestCoordinator,
} from "./request-coordinator";
import type {
  ProjectXlsxOverviewDto,
  PublicXlsxWorkbookListItemDto,
  PublicXlsxWorksheetDto,
  RegisteredXlsxManifestFileDto,
  XlsxWorkbookDetailDto,
  XlsxWorksheetRowsPageDto,
} from "@/modules/xlsx/ingestion-service";
import type { ParsedXlsxCell } from "@/modules/xlsx/types";

type RetryDescriptor =
  | SharedRetryDescriptor
  | { type: "ingest"; file: RegisteredXlsxManifestFileDto; force: boolean };

interface XlsxWorkbookExplorerClientProps {
  projectId: string;
  initialOverview: ProjectXlsxOverviewDto;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function truncateSha256(hash: string): string {
  if (hash.length <= 16) return hash;
  return `${hash.slice(0, 12)}…${hash.slice(-6)}`;
}

function renderSheetNameWithWhitespaceIndicator(sheetName: string) {
  const hasTrailingOrLeadingWs = sheetName !== sheetName.trim();
  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-slate-900">
      <span className="whitespace-pre">{sheetName}</span>
      {hasTrailingOrLeadingWs ? (
        <span
          title={`Exact sheet name length: ${sheetName.length} chars (contains leading/trailing whitespace)`}
          className="rounded bg-amber-100 px-1.5 py-0.5 font-sans text-[10px] font-medium text-amber-900"
        >
          whitespace
        </span>
      ) : null}
    </span>
  );
}

function renderCellValueDisplay(cell: ParsedXlsxCell): string {
  if (cell.formula !== null) {
    if (cell.cachedValueState === "EMPTY_ELEMENT") return "(empty <v/>)";
    if (cell.cachedValueState === "MISSING_ELEMENT") return "(no <v> element)";
    if (cell.cachedValue === null) return "—";
    return String(cell.cachedValue);
  }
  if (cell.rawValue === null) return "—";
  return String(cell.rawValue);
}

export function XlsxWorkbookExplorerClient({
  projectId,
  initialOverview,
}: XlsxWorkbookExplorerClientProps) {
  const [overview, setOverview] =
    useState<ProjectXlsxOverviewDto>(initialOverview);
  const [selectedWorkbook, setSelectedWorkbook] =
    useState<XlsxWorkbookDetailDto | null>(null);
  const [selectedWorksheetId, setSelectedWorksheetId] = useState<string | null>(
    null
  );
  const [rowsPage, setRowsPage] = useState<XlsxWorksheetRowsPageDto | null>(
    null
  );
  const [page, setPage] = useState<number>(1);
  const [limit, setLimit] = useState<number>(50);
  const [onlyErrors, setOnlyErrors] = useState<boolean>(false);

  const [ingestingManifestId, setIngestingManifestId] = useState<string | null>(
    null
  );
  const [confirmForceFile, setConfirmForceFile] =
    useState<RegisteredXlsxManifestFileDto | null>(null);
  const [loadingWorkbook, setLoadingWorkbook] = useState<boolean>(false);
  const [loadingRows, setLoadingRows] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [retryRequest, setRetryRequest] = useState<RetryDescriptor | null>(
    null
  );

  const coordinatorRef = useRef<XlsxRequestCoordinator | null>(null);
  const getCoordinator = useCallback((): XlsxRequestCoordinator => {
    if (!coordinatorRef.current) {
      coordinatorRef.current = createXlsxRequestCoordinator();
    }
    return coordinatorRef.current;
  }, []);

  useEffect(() => {
    return () => {
      coordinatorRef.current?.invalidateAll();
    };
  }, []);

  const workbookById = useMemo(() => {
    const map = new Map<string, PublicXlsxWorkbookListItemDto>();
    for (const wb of overview.workbooks) {
      map.set(wb.id, wb);
    }
    return map;
  }, [overview.workbooks]);

  const refreshOverview = useCallback(async () => {
    const res = await fetch(`/api/projects/${projectId}/xlsx`, {
      cache: "no-store",
    });
    const body = await res.json();
    if (!res.ok) {
      throw new Error(body?.error?.message ?? "Failed to refresh XLSX list.");
    }
    setOverview(body as ProjectXlsxOverviewDto);
  }, [projectId]);

  const loadWorksheetRows = useCallback(
    async (
      workbookId: string,
      worksheetId: string,
      nextPage: number,
      nextLimit: number,
      nextOnlyErrors: boolean
    ) => {
      await executeLoadWorksheetRows(
        getCoordinator(),
        {
          projectId,
          workbookId,
          worksheetId,
          nextPage,
          nextLimit,
          nextOnlyErrors,
        },
        {
          setLoadingRows,
          setErrorMessage,
          setRetryRequest,
          setSelectedWorksheetId,
          setPage,
          setLimit,
          setOnlyErrors,
          setRowsPage,
        }
      );
    },
    [getCoordinator, projectId]
  );

  const loadWorkbookDetail = useCallback(
    async (workbookId: string) => {
      await executeLoadWorkbookDetail(
        getCoordinator(),
        {
          projectId,
          workbookId,
          limit,
        },
        {
          setLoadingWorkbook,
          setSelectedWorkbook,
          setLoadingRows,
          setErrorMessage,
          setRetryRequest,
          setSelectedWorksheetId,
          setPage,
          setLimit,
          setOnlyErrors,
          setRowsPage,
        }
      );
    },
    [getCoordinator, limit, projectId]
  );

  const handleIngest = useCallback(
    async (file: RegisteredXlsxManifestFileDto, force: boolean) => {
      getCoordinator().invalidateAll();
      setLoadingWorkbook(false);
      setLoadingRows(false);
      setIngestingManifestId(file.manifestFileId);
      setConfirmForceFile(null);
      setErrorMessage(null);
      setStatusMessage(null);
      setRetryRequest({ type: "ingest", file, force });

      try {
        const res = await fetch(
          `/api/projects/${projectId}/xlsx/${file.manifestFileId}/ingest`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ force }),
          }
        );
        const body = await res.json();
        if (!res.ok) {
          throw new Error(
            body?.error?.message ?? `Failed to ingest ${file.fileName}.`
          );
        }

        await refreshOverview();
        const detail = body.detail as XlsxWorkbookDetailDto;
        setSelectedWorkbook(detail);
        setSelectedWorksheetId(null);
        setRowsPage(null);
        setStatusMessage(
          body.cached
            ? `Returned cached ingestion for ${file.fileName} (${detail.workbook.worksheetCount} sheets).`
            : `${body.reprocessed ? "Reprocessed" : "Ingested"} ${file.fileName} (${detail.workbook.worksheetCount} sheets).`
        );
        setRetryRequest(null);

        if (detail.worksheets.length > 0) {
          await loadWorksheetRows(
            detail.workbook.id,
            detail.worksheets[0].id,
            1,
            limit,
            false
          );
        }
      } catch (err) {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : `Failed to ingest ${file.fileName}.`
        );
      } finally {
        setIngestingManifestId(null);
      }
    },
    [getCoordinator, limit, loadWorksheetRows, projectId, refreshOverview]
  );

  const handleRetry = useCallback(() => {
    if (!retryRequest) return;
    if (retryRequest.type === "rows") {
      void loadWorksheetRows(
        retryRequest.workbookId,
        retryRequest.worksheetId,
        retryRequest.page,
        retryRequest.limit,
        retryRequest.onlyErrors
      );
    } else if (retryRequest.type === "workbook") {
      void loadWorkbookDetail(retryRequest.workbookId);
    } else {
      void handleIngest(retryRequest.file, retryRequest.force);
    }
  }, [handleIngest, loadWorkbookDetail, loadWorksheetRows, retryRequest]);

  const totalPages = rowsPage
    ? Math.max(1, Math.ceil(rowsPage.totalRows / rowsPage.limit))
    : 1;

  return (
    <div className="space-y-6">
      {errorMessage ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
        >
          <span>{errorMessage}</span>
          {retryRequest ? (
            <button
              type="button"
              onClick={handleRetry}
              className="rounded-lg border border-rose-300 bg-white px-3 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-100"
            >
              Retry
            </button>
          ) : null}
        </div>
      ) : null}

      {statusMessage ? (
        <div
          role="status"
          className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
        >
          {statusMessage}
        </div>
      ) : null}

      {confirmForceFile ? (
        <div
          role="dialog"
          aria-label="Confirm Forced Reprocessing"
          className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-950"
        >
          <div>
            <p className="font-semibold">
              Confirm forced reprocessing for {confirmForceFile.fileName}?
            </p>
            <p className="mt-0.5 text-xs text-amber-900">
              This will re-stream the workbook and atomically replace all stored
              worksheets and row records for this manifest entry.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmForceFile(null)}
              className="rounded-xl border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleIngest(confirmForceFile, true)}
              className="rounded-xl bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800"
            >
              Confirm Reprocess
            </button>
          </div>
        </div>
      ) : null}

      {/* Registered XLSX Source Files */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-950">
              Registered XLSX Source Files
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">
              Only verified registered `.xlsx` source documents from the project
              manifest can be ingested.
            </p>
          </div>
        </div>

        {overview.registeredXlsxFiles.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-600">
            No registered `.xlsx` source documents found for this project.
            Register a local dataset in Dataset Manifests first.
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-3 py-2.5">File</th>
                  <th className="px-3 py-2.5">Size</th>
                  <th className="px-3 py-2.5">SHA-256</th>
                  <th className="px-3 py-2.5">Manifest Status</th>
                  <th className="px-3 py-2.5">Ingestion Status</th>
                  <th className="px-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {overview.registeredXlsxFiles.map((file) => {
                  const isEligible =
                    file.registrationStatus === "VERIFIED" ||
                    file.registrationStatus === "DUPLICATE_HASH";
                  const isIngesting =
                    ingestingManifestId === file.manifestFileId;
                  const linkedWb = file.ingestedWorkbookId
                    ? workbookById.get(file.ingestedWorkbookId)
                    : undefined;

                  return (
                    <tr key={file.manifestFileId} className="hover:bg-slate-50">
                      <td className="px-3 py-2.5">
                        <div className="font-semibold text-slate-900">
                          {file.fileName}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {file.relativePath}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-slate-700">
                        {formatBytes(file.fileSizeBytes)}
                      </td>
                      <td
                        className="px-3 py-2.5 font-mono text-[11px] text-slate-600"
                        title={file.sha256}
                      >
                        {truncateSha256(file.sha256)}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-800">
                          {file.registrationStatus}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                          {file.ingestionStatus ?? "NOT_INGESTED"}
                        </span>
                        {linkedWb ? (
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            {linkedWb.worksheetCount} sheets ·{" "}
                            {linkedWb.totalRowCount.toLocaleString()} rows
                          </div>
                        ) : null}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="inline-flex items-center gap-2">
                          {file.ingestedWorkbookId ? (
                            <button
                              type="button"
                              onClick={() =>
                                void loadWorkbookDetail(
                                  file.ingestedWorkbookId!
                                )
                              }
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                            >
                              Inspect
                            </button>
                          ) : null}
                          {isEligible ? (
                            file.ingestionStatus === "PARSED" ? (
                              <button
                                type="button"
                                disabled={isIngesting}
                                onClick={() => setConfirmForceFile(file)}
                                className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                              >
                                {isIngesting ? "Ingesting…" : "Reprocess"}
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={isIngesting}
                                onClick={() => void handleIngest(file, false)}
                                className="rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                              >
                                {isIngesting ? "Ingesting…" : "Ingest"}
                              </button>
                            )
                          ) : (
                            <span className="text-[11px] text-slate-500">
                              Rescan required
                            </span>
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

      {/* Ingested Workbooks Summary */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-base font-bold text-slate-950">
          Ingested Workbooks ({overview.workbooks.length})
        </h2>

        {overview.workbooks.length === 0 ? (
          <p className="mt-3 text-sm text-slate-600">
            No workbooks ingested yet. Use the Ingest button above to stream and
            persist a registered XLSX workbook.
          </p>
        ) : (
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {overview.workbooks.map((wb) => {
              const isSelected = selectedWorkbook?.workbook.id === wb.id;
              return (
                <div
                  key={wb.id}
                  className={`rounded-xl border p-4 transition ${
                    isSelected
                      ? "border-amber-500 bg-amber-50/40"
                      : "border-slate-200 bg-slate-50/50"
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold text-slate-950">
                        {wb.fileName}
                      </h3>
                      <p
                        className="mt-0.5 font-mono text-[11px] text-slate-600"
                        title={wb.sha256}
                      >
                        SHA-256: {truncateSha256(wb.sha256)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadWorkbookDetail(wb.id)}
                      className="rounded-lg bg-slate-900 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-800"
                    >
                      {isSelected ? "Viewing" : "Open Workbook"}
                    </button>
                  </div>

                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-3">
                    <div>
                      <dt className="text-slate-500">File Size</dt>
                      <dd className="font-semibold text-slate-900">
                        {formatBytes(wb.fileSizeBytes)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Worksheets</dt>
                      <dd className="font-semibold text-slate-900">
                        {wb.worksheetCount} ({wb.hiddenSheetCount} hidden,{" "}
                        {wb.veryHiddenSheetCount} veryHidden)
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Stored Rows</dt>
                      <dd className="font-semibold text-slate-900">
                        {wb.totalRowCount.toLocaleString()}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Formulas</dt>
                      <dd className="font-semibold text-slate-900">
                        {wb.totalFormulas.toLocaleString()}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Error Cells</dt>
                      <dd className="font-semibold text-slate-900">
                        {wb.totalErrorCells.toLocaleString()}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Ingested At</dt>
                      <dd className="font-semibold text-slate-900">
                        {wb.ingestedAt
                          ? new Date(wb.ingestedAt).toLocaleString()
                          : "—"}
                      </dd>
                    </div>
                  </dl>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Selected Workbook Worksheets */}
      {loadingWorkbook ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
          Loading workbook metadata and worksheets…
        </div>
      ) : selectedWorkbook ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-slate-950">
                Worksheets — {selectedWorkbook.workbook.fileName}
              </h2>
              <p className="mt-0.5 text-xs text-slate-600">
                Excel formula and error cells are preserved as workbook
                data-quality observations, not engineering validation findings.
              </p>
            </div>
          </div>

          <div className="mt-4 max-h-96 overflow-auto rounded-xl border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-3 py-2">#</th>
                  <th className="px-3 py-2">Sheet Name</th>
                  <th className="px-3 py-2">Visibility</th>
                  <th className="px-3 py-2">Rows</th>
                  <th className="px-3 py-2">Merged</th>
                  <th className="px-3 py-2">Hidden Rows / Cols</th>
                  <th className="px-3 py-2">Formulas</th>
                  <th className="px-3 py-2">Formula / Non-Formula Errors</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {selectedWorkbook.worksheets.map(
                  (ws: PublicXlsxWorksheetDto) => {
                    const isWsSelected = selectedWorksheetId === ws.id;
                    return (
                      <tr
                        key={ws.id}
                        onClick={() =>
                          void loadWorksheetRows(
                            selectedWorkbook.workbook.id,
                            ws.id,
                            1,
                            limit,
                            onlyErrors
                          )
                        }
                        className={`cursor-pointer transition ${
                          isWsSelected ? "bg-amber-50" : "hover:bg-slate-50"
                        }`}
                      >
                        <td className="px-3 py-2 text-slate-500">
                          {ws.sheetIndex}
                        </td>
                        <td className="px-3 py-2">
                          {renderSheetNameWithWhitespaceIndicator(ws.sheetName)}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                              ws.visibilityState === "visible"
                                ? "bg-emerald-50 text-emerald-800"
                                : ws.visibilityState === "hidden"
                                  ? "bg-amber-100 text-amber-900"
                                  : "bg-rose-100 text-rose-900"
                            }`}
                          >
                            {ws.visibilityState}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-slate-800">
                          {ws.rowCount.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 text-slate-800">
                          {ws.mergedRanges.length}
                        </td>
                        <td className="px-3 py-2 text-slate-700">
                          {ws.hiddenRowCount} rows / {ws.hiddenColCount} cols (
                          {ws.hiddenColRanges.length} ranges)
                        </td>
                        <td className="px-3 py-2 text-slate-800">
                          {ws.formulaCount.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 text-slate-800">
                          {ws.formulaErrorCount} formula /{" "}
                          {ws.nonFormulaErrorCount} non-formula
                        </td>
                      </tr>
                    );
                  }
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* Paginated Worksheet Rows */}
      {loadingRows ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
          Loading paginated worksheet rows…
        </div>
      ) : rowsPage && selectedWorkbook ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-950">
                Rows —{" "}
                {renderSheetNameWithWhitespaceIndicator(
                  rowsPage.worksheet.sheetName
                )}
              </h3>
              <p className="mt-0.5 text-xs text-slate-600">
                Showing page {page} of {totalPages} ({rowsPage.totalRows}{" "}
                matching rows)
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={onlyErrors}
                  onChange={(e) =>
                    void loadWorksheetRows(
                      selectedWorkbook.workbook.id,
                      rowsPage.worksheet.id,
                      1,
                      limit,
                      e.target.checked
                    )
                  }
                />
                Error rows only
              </label>

              <label className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                Rows/page:
                <select
                  value={limit}
                  onChange={(e) =>
                    void loadWorksheetRows(
                      selectedWorkbook.workbook.id,
                      rowsPage.worksheet.id,
                      1,
                      Number(e.target.value),
                      onlyErrors
                    )
                  }
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
                >
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={250}>250</option>
                </select>
              </label>

              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() =>
                    void loadWorksheetRows(
                      selectedWorkbook.workbook.id,
                      rowsPage.worksheet.id,
                      page - 1,
                      limit,
                      onlyErrors
                    )
                  }
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() =>
                    void loadWorksheetRows(
                      selectedWorkbook.workbook.id,
                      rowsPage.worksheet.id,
                      page + 1,
                      limit,
                      onlyErrors
                    )
                  }
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </div>

          {rowsPage.rows.length === 0 ? (
            <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-600">
              No rows match the current filter in this worksheet.
            </div>
          ) : (
            <div className="mt-4 space-y-2">
              {rowsPage.rows.map((row) => (
                <div
                  key={row.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/60 p-3"
                >
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono font-bold text-slate-900">
                      Row {row.rowNumber}
                    </span>
                    {row.isHidden ? (
                      <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                        HIDDEN ROW
                      </span>
                    ) : null}
                    {row.hasFormula ? (
                      <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-900">
                        HAS FORMULA
                      </span>
                    ) : null}
                    {row.hasEmptyCachedFormula ? (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                        EMPTY/MISSING CACHE
                      </span>
                    ) : null}
                    {row.hasError ? (
                      <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-900">
                        HAS ERROR
                      </span>
                    ) : null}
                  </div>

                  <div className="mt-2 overflow-x-auto">
                    <table className="min-w-full divide-y divide-slate-200 bg-white text-left text-[11px]">
                      <thead className="bg-slate-100 text-[10px] font-semibold uppercase text-slate-600">
                        <tr>
                          <th className="px-2 py-1.5">Cell</th>
                          <th className="px-2 py-1.5">Type</th>
                          <th className="px-2 py-1.5">Formula Expression</th>
                          <th className="px-2 py-1.5">Cached / Raw Value</th>
                          <th className="px-2 py-1.5">Cache State</th>
                          <th className="px-2 py-1.5">Error Classification</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {row.cells.map((cell) => (
                          <tr key={cell.address}>
                            <td className="px-2 py-1.5 font-mono font-semibold text-slate-900">
                              {cell.address}
                              {cell.mergeRange ? (
                                <span className="ml-1 text-[10px] text-slate-500">
                                  [{cell.mergeRange}]
                                </span>
                              ) : null}
                            </td>
                            <td className="px-2 py-1.5 text-slate-700">
                              {cell.valueType}
                            </td>
                            <td className="px-2 py-1.5 font-mono text-sky-900">
                              {cell.formula !== null ? `=${cell.formula}` : "—"}
                            </td>
                            <td className="px-2 py-1.5 font-mono text-slate-900">
                              {renderCellValueDisplay(cell)}
                            </td>
                            <td className="px-2 py-1.5">
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                                {cell.cachedValueState}
                              </span>
                            </td>
                            <td className="px-2 py-1.5">
                              {cell.errorLiteral ? (
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                    cell.isFormulaError
                                      ? "bg-rose-100 text-rose-900"
                                      : "bg-orange-100 text-orange-900"
                                  }`}
                                >
                                  {cell.isFormulaError
                                    ? `FORMULA ERROR: ${cell.errorLiteral}`
                                    : `NON-FORMULA ERROR: ${cell.errorLiteral}`}
                                </span>
                              ) : (
                                "—"
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
