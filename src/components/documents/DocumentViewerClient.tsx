"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  DOCUMENT_TYPE_LABELS,
  type OcrStatus,
} from "@/db/schema/documents";
import type {
  PublicDocumentDto,
  PublicPageDto,
} from "@/modules/documents/service";

interface DocumentViewerClientProps {
  initialDocument: PublicDocumentDto;
  initialPages: PublicPageDto[];
  initialPageNumber?: number;
}

const OCR_BADGE_CLASSES: Record<OcrStatus, string> = {
  NOT_NEEDED: "bg-emerald-50 text-emerald-700 border-emerald-200",
  OCR_COMPLETED: "bg-sky-50 text-sky-700 border-sky-200",
  OCR_REQUIRED: "bg-amber-50 text-amber-800 border-amber-200",
  OCR_UNAVAILABLE: "bg-amber-50 text-amber-900 border-amber-300",
  OCR_FAILED: "bg-rose-50 text-rose-700 border-rose-200",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DocumentViewerClient({
  initialDocument,
  initialPages,
  initialPageNumber,
}: DocumentViewerClientProps) {
  const [document, setDocument] = useState<PublicDocumentDto>(initialDocument);
  const [pages, setPages] = useState<PublicPageDto[]>(initialPages);
  const [filterMode, setFilterMode] = useState<"ALL" | "TABLES" | "OCR">(
    "ALL"
  );
  const [selectedPageNumber, setSelectedPageNumber] = useState<number>(
    initialPageNumber &&
      initialPages.some((p) => p.pageNumber === initialPageNumber)
      ? initialPageNumber
      : (initialPages[0]?.pageNumber ?? 1)
  );
  const [processing, setProcessing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const filteredPages = useMemo(() => {
    if (filterMode === "TABLES") {
      return pages.filter((p) => p.tables.length > 0);
    }
    if (filterMode === "OCR") {
      return pages.filter((p) => p.ocrRequired);
    }
    return pages;
  }, [pages, filterMode]);

  const activePage = useMemo(() => {
    return (
      filteredPages.find((p) => p.pageNumber === selectedPageNumber) ??
      filteredPages[0] ??
      null
    );
  }, [filteredPages, selectedPageNumber]);

  const activeIndex = activePage
    ? filteredPages.findIndex((p) => p.pageNumber === activePage.pageNumber)
    : -1;

  async function handleProcessOrRetry() {
    setProcessing(true);
    setActionError(null);

    try {
      const processRes = await fetch(`/api/documents/${document.id}/process`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: document.projectId }),
      });

      const processJson = (await processRes.json()) as {
        document?: PublicDocumentDto;
        error?: { message: string };
      };

      if (!processRes.ok) {
        setActionError(
          processJson.error?.message ?? "Failed to process PDF document."
        );
      }

      const pagesRes = await fetch(
        `/api/documents/${document.id}/pages?projectId=${encodeURIComponent(
          document.projectId
        )}&limit=200`,
        { cache: "no-store" }
      );
      const pagesJson = (await pagesRes.json()) as {
        document?: PublicDocumentDto;
        pages?: PublicPageDto[];
      };

      if (pagesJson.document) {
        setDocument(pagesJson.document);
      } else if (processJson.document) {
        setDocument(processJson.document);
      }
      if (pagesJson.pages) {
        setPages(pagesJson.pages);
        if (pagesJson.pages.length > 0) {
          setSelectedPageNumber(pagesJson.pages[0].pageNumber);
        }
      }
    } catch {
      setActionError("Network error while processing PDF.");
    } finally {
      setProcessing(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-5 sm:px-6 lg:flex-row lg:items-center lg:justify-between lg:px-8">
          <div className="min-w-0">
            <nav className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <Link href="/" className="hover:text-slate-900 hover:underline">
                Dashboard
              </Link>
              <span>/</span>
              <Link
                href={`/projects/${document.projectId}`}
                className="hover:text-slate-900 hover:underline"
              >
                Project Documents
              </Link>
              <span>/</span>
              <span className="truncate font-medium text-slate-800">
                {document.fileName}
              </span>
            </nav>

            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                {DOCUMENT_TYPE_LABELS[document.documentType]}
              </span>
              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                {document.ingestionStatus}
              </span>
            </div>

            <h1 className="mt-1.5 truncate text-xl font-bold text-slate-950 sm:text-2xl">
              {document.title}
            </h1>
            <p className="mt-1 font-mono text-xs text-slate-500">
              {document.fileName} · {formatBytes(document.fileSizeBytes)} ·
              SHA-256 {document.sha256Checksum.slice(0, 16)}…
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleProcessOrRetry()}
              disabled={processing}
              className="rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-amber-700 disabled:opacity-60"
            >
              {processing
                ? "Processing..."
                : document.ingestionStatus === "PARSED"
                  ? "Reprocess PDF"
                  : "Process PDF"}
            </button>

            <a
              href={`/api/documents/${document.id}/file?projectId=${encodeURIComponent(
                document.projectId
              )}`}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              View Original PDF
            </a>

            <a
              href={`/api/documents/${document.id}/file?projectId=${encodeURIComponent(
                document.projectId
              )}&download=1`}
              className="rounded-xl border border-slate-300 bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-200"
            >
              Download PDF
            </a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
        {(actionError || document.processingError) && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
          >
            <strong>Processing Error:</strong>{" "}
            {actionError ?? document.processingError}
          </div>
        )}

        {/* Summary Cards */}
        <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Total Pages
            </p>
            <p className="mt-2 font-mono text-2xl font-bold text-slate-900">
              {document.pageCount ?? 0}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Extracted Pages
            </p>
            <p className="mt-2 font-mono text-2xl font-bold text-emerald-700">
              {document.pageSummary?.extractedPages ?? 0}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              OCR Required / Pending
            </p>
            <p className="mt-2 font-mono text-2xl font-bold text-amber-700">
              {document.pageSummary?.ocrRequiredPages ?? 0}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Extracted Tables
            </p>
            <p className="mt-2 font-mono text-2xl font-bold text-slate-900">
              {document.tableCount ?? 0}
            </p>
          </div>
        </section>

        {/* PDF Metadata */}
        {document.pdfMetadata && (
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5">
            <h2 className="text-sm font-semibold text-slate-900">
              Document Metadata
            </h2>
            <dl className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
              <div>
                <dt className="text-slate-500">PDF Title</dt>
                <dd className="font-medium text-slate-800">
                  {document.pdfMetadata.title ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Author</dt>
                <dd className="font-medium text-slate-800">
                  {document.pdfMetadata.author ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Producer</dt>
                <dd className="font-medium text-slate-800">
                  {document.pdfMetadata.producer ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">PDF Version</dt>
                <dd className="font-medium text-slate-800">
                  {document.pdfMetadata.pdfFormatVersion ?? "—"}
                </dd>
              </div>
            </dl>
          </section>
        )}

        {/* Page Explorer */}
        {pages.length === 0 ? (
          <section className="rounded-2xl border border-slate-200 bg-white p-10 text-center shadow-xs">
            <p className="text-sm font-semibold text-slate-800">
              No extracted pages stored yet
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Click &ldquo;Process PDF&rdquo; above to parse pages, extract
              text/tables, and evaluate OCR status.
            </p>
          </section>
        ) : (
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
            <div className="flex flex-col gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                {(["ALL", "TABLES", "OCR"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setFilterMode(mode)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      filterMode === mode
                        ? "bg-slate-900 text-white"
                        : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {mode === "ALL"
                      ? `All Pages (${pages.length})`
                      : mode === "TABLES"
                        ? `With Tables (${
                            pages.filter((p) => p.tables.length > 0).length
                          })`
                        : `OCR Required (${
                            pages.filter((p) => p.ocrRequired).length
                          })`}
                  </button>
                ))}
              </div>

              {activePage && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={activeIndex <= 0}
                    onClick={() =>
                      setSelectedPageNumber(
                        filteredPages[activeIndex - 1].pageNumber
                      )
                    }
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <span className="font-mono text-xs text-slate-600">
                    Page {activePage.pageNumber} of {document.pageCount ?? pages.length}
                  </span>
                  <button
                    type="button"
                    disabled={
                      activeIndex === -1 ||
                      activeIndex >= filteredPages.length - 1
                    }
                    onClick={() =>
                      setSelectedPageNumber(
                        filteredPages[activeIndex + 1].pageNumber
                      )
                    }
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              )}
            </div>

            {filteredPages.length === 0 ? (
              <p className="py-10 text-center text-xs text-slate-500">
                No pages match the selected filter.
              </p>
            ) : (
              <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-[220px_1fr]">
                {/* Page List Sidebar */}
                <aside className="max-h-[520px] space-y-1.5 overflow-y-auto pr-1">
                  {filteredPages.map((p) => {
                    const isSelected = activePage?.pageNumber === p.pageNumber;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setSelectedPageNumber(p.pageNumber)}
                        className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-left text-xs transition ${
                          isSelected
                            ? "border-amber-600 bg-amber-50/70 text-slate-950"
                            : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        <div>
                          <span className="font-mono font-semibold">
                            Page {p.pageNumber}
                          </span>
                          <span className="block text-[11px] text-slate-500">
                            {p.charCount} chars · {p.tables.length} tbl
                          </span>
                        </div>
                        <span
                          className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
                            OCR_BADGE_CLASSES[p.ocrStatus]
                          }`}
                        >
                          {p.ocrRequired ? "OCR" : "TXT"}
                        </span>
                      </button>
                    );
                  })}
                </aside>

                {/* Active Page Details */}
                {activePage && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="font-semibold text-slate-900">
                          Page {activePage.pageNumber}
                        </span>
                        <span className="text-slate-600">
                          {activePage.widthPoints ?? "?"} ×{" "}
                          {activePage.heightPoints ?? "?"} pt
                        </span>
                        <span className="text-slate-600">
                          Source: <strong>{activePage.textSource}</strong>
                        </span>
                        <span className="text-slate-600">
                          Status:{" "}
                          <strong>{activePage.extractionStatus}</strong>
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                            OCR_BADGE_CLASSES[activePage.ocrStatus]
                          }`}
                        >
                          {activePage.ocrStatus}
                        </span>
                        {activePage.ocrConfidence !== null && (
                          <span className="text-slate-600">
                            Confidence:{" "}
                            {Math.round(activePage.ocrConfidence * 100)}%
                          </span>
                        )}
                      </div>
                    </div>

                    {activePage.sectionHeading && (
                      <p className="text-xs text-slate-600">
                        Detected Heading:{" "}
                        <strong className="text-slate-900">
                          {activePage.sectionHeading}
                        </strong>
                      </p>
                    )}

                    {activePage.ocrError && (
                      <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                        <strong>OCR Fallback Notice:</strong>{" "}
                        {activePage.ocrError}
                      </div>
                    )}

                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Extracted Page Text
                      </h3>
                      <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-xl border border-slate-200 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100">
                        {activePage.rawText && activePage.rawText.trim().length > 0
                          ? activePage.rawText
                          : "[No selectable text extracted on this page. See OCR status above.]"}
                      </pre>
                    </div>

                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Extracted Tables ({activePage.tables.length})
                      </h3>
                      {activePage.tables.length === 0 ? (
                        <p className="mt-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-500">
                          No multi-column tables detected on this page.
                        </p>
                      ) : (
                        <div className="mt-2 space-y-4">
                          {activePage.tables.map((table) => (
                            <div
                              key={table.tableIndex}
                              className="overflow-x-auto rounded-xl border border-slate-200"
                            >
                              <div className="border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] font-semibold text-slate-700">
                                Table {table.tableIndex} · {table.rowCount} data
                                row{table.rowCount === 1 ? "" : "s"} ×{" "}
                                {table.columnCount} columns
                              </div>
                              <table className="w-full border-collapse text-left text-xs">
                                <thead className="bg-slate-100/80">
                                  <tr>
                                    {table.headers.map((header, hIdx) => (
                                      <th
                                        key={hIdx}
                                        className="border-b border-slate-200 px-3 py-2 font-semibold text-slate-800"
                                      >
                                        {header || `Col ${hIdx + 1}`}
                                      </th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {table.rows.map((row, rIdx) => (
                                    <tr key={rIdx}>
                                      {row.map((cell, cIdx) => (
                                        <td
                                          key={cIdx}
                                          className="px-3 py-2 text-slate-700"
                                        >
                                          {cell}
                                        </td>
                                      ))}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
