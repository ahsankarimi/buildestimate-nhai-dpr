"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import {
  DOCUMENT_TYPE_LABELS,
  MODULE2_DOCUMENT_CATEGORIES,
  type DocumentType,
  type IngestionStatus,
} from "@/db/schema/documents";
import type { PublicDocumentDto } from "@/modules/documents/service";

interface DocumentUploadWorkspaceProps {
  projectId: string;
  projectCode: string;
  projectName: string;
  maxUploadSizeBytes: number;
  storageDisabled?: boolean;
  initialDocuments?: PublicDocumentDto[];
}

const STATUS_CLASSES: Record<IngestionStatus, string> = {
  PENDING: "bg-slate-100 text-slate-700 border-slate-200",
  PROCESSING: "bg-amber-50 text-amber-800 border-amber-200",
  PARSED: "bg-emerald-50 text-emerald-800 border-emerald-200",
  FAILED: "bg-rose-50 text-rose-800 border-rose-200",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DocumentUploadWorkspace({
  projectId,
  projectCode,
  projectName,
  maxUploadSizeBytes,
  storageDisabled = false,
  initialDocuments,
}: DocumentUploadWorkspaceProps) {
  const [documents, setDocuments] = useState<PublicDocumentDto[]>(
    initialDocuments ?? []
  );
  const [loadingDocs, setLoadingDocs] = useState(!initialDocuments);
  const [selectedCategory, setSelectedCategory] =
    useState<DocumentType>("MAIN_REPORT");
  const [customTitle, setCustomTitle] = useState("");
  const [autoProcess, setAutoProcess] = useState(true);
  const [queuedFiles, setQueuedFiles] = useState<File[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [processingIds, setProcessingIds] = useState<Record<string, boolean>>(
    {}
  );
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const fetchDocuments = useCallback(async () => {
    setLoadingDocs(true);
    try {
      const response = await fetch(`/api/projects/${projectId}/documents`, {
        cache: "no-store",
      });
      const data = (await response.json()) as {
        documents?: PublicDocumentDto[];
        error?: { message: string };
      };
      if (!response.ok || !data.documents) {
        setErrorMessage(
          data.error?.message ?? "Failed to load project documents."
        );
        return;
      }
      setDocuments(data.documents);
    } catch {
      setErrorMessage("Network error while loading project documents.");
    } finally {
      setLoadingDocs(false);
    }
  }, [projectId]);

  useEffect(() => {
    if (initialDocuments) {
      return;
    }

    let cancelled = false;
    fetch(`/api/projects/${projectId}/documents`, { cache: "no-store" })
      .then(async (response) => {
        const data = (await response.json()) as {
          documents?: PublicDocumentDto[];
          error?: { message: string };
        };
        if (cancelled) return;
        if (!response.ok || !data.documents) {
          setErrorMessage(
            data.error?.message ?? "Failed to load project documents."
          );
          return;
        }
        setDocuments(data.documents);
      })
      .catch(() => {
        if (!cancelled) {
          setErrorMessage("Network error while loading project documents.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingDocs(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [projectId, initialDocuments]);

  const handleProcessDocument = useCallback(
    async (documentId: string) => {
      setProcessingIds((prev) => ({ ...prev, [documentId]: true }));
      setErrorMessage(null);

      try {
        const response = await fetch(`/api/documents/${documentId}/process`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId }),
        });

        const data = (await response.json()) as {
          document?: PublicDocumentDto;
          error?: { message: string };
        };

        if (!response.ok) {
          setErrorMessage(data.error?.message ?? "PDF processing failed.");
          await fetchDocuments();
          return;
        }

        if (data.document) {
          setDocuments((prev) =>
            prev.map((doc) => (doc.id === documentId ? data.document! : doc))
          );
          setStatusMessage(
            `Processed "${data.document.fileName}": ${
              data.document.pageCount ?? 0
            } page(s), ${data.document.tableCount ?? 0} table(s).`
          );
        }
      } catch {
        setErrorMessage("Network error while processing PDF.");
      } finally {
        setProcessingIds((prev) => {
          const next = { ...prev };
          delete next[documentId];
          return next;
        });
      }
    },
    [projectId, fetchDocuments]
  );

  function addFiles(incoming: FileList | null) {
    if (!incoming || incoming.length === 0) return;
    setErrorMessage(null);
    setStatusMessage(null);

    const nextFiles = Array.from(incoming);
    setQueuedFiles((prev) => {
      const existingKeys = new Set(prev.map((f) => `${f.name}:${f.size}`));
      const uniqueNew = nextFiles.filter(
        (f) => !existingKeys.has(`${f.name}:${f.size}`)
      );
      return [...prev, ...uniqueNew];
    });
  }

  function handleFileInputChange(event: ChangeEvent<HTMLInputElement>) {
    addFiles(event.target.files);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(true);
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
    addFiles(event.dataTransfer.files);
  }

  function removeQueuedFile(index: number) {
    setQueuedFiles((prev) => prev.filter((_, idx) => idx !== index));
  }

  async function handleUpload() {
    if (queuedFiles.length === 0) {
      setErrorMessage("Select one or more PDF files before uploading.");
      return;
    }

    for (const file of queuedFiles) {
      if (file.size === 0) {
        setErrorMessage(`File "${file.name}" is empty (0 bytes).`);
        return;
      }
      if (file.size > maxUploadSizeBytes) {
        setErrorMessage(
          `File "${file.name}" exceeds the ${formatBytes(
            maxUploadSizeBytes
          )} upload limit.`
        );
        return;
      }
    }

    setUploading(true);
    setUploadProgress(0);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const firstFile = queuedFiles[0];
      const probeResponse = await fetch(
        `/api/projects/${projectId}/documents/upload-url`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            documentType: selectedCategory,
            title:
              queuedFiles.length === 1 && customTitle.trim().length > 0
                ? customTitle.trim()
                : undefined,
            fileName: firstFile.name,
            contentType: firstFile.type || "application/pdf",
            fileSizeBytes: firstFile.size,
          }),
        }
      );

      const probeBody = (await probeResponse.json().catch(() => null)) as
        | {
            mode?: "local" | "s3";
            uploadEndpoint?: string;
            uploadUrl?: string;
            method?: "PUT";
            headers?: Record<string, string>;
            uploadToken?: string;
            error?: { message: string };
          }
        | null;

      if (!probeResponse.ok || !probeBody?.mode) {
        setErrorMessage(
          probeBody?.error?.message ??
            `Upload initialization failed with status ${probeResponse.status}.`
        );
        return;
      }

      let uploadedDocs: PublicDocumentDto[] = [];

      if (probeBody.mode === "s3") {
        const totalBytes = queuedFiles.reduce((sum, f) => sum + f.size, 0);
        let uploadedBytesBeforeCurrent = 0;

        for (let idx = 0; idx < queuedFiles.length; idx += 1) {
          const file = queuedFiles[idx];
          let initPayload = probeBody;

          if (idx > 0) {
            const nextInitRes = await fetch(
              `/api/projects/${projectId}/documents/upload-url`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  documentType: selectedCategory,
                  fileName: file.name,
                  contentType: file.type || "application/pdf",
                  fileSizeBytes: file.size,
                }),
              }
            );
            const nextInitBody = (await nextInitRes
              .json()
              .catch(() => null)) as typeof probeBody;
            if (!nextInitRes.ok || nextInitBody?.mode !== "s3") {
              setErrorMessage(
                nextInitBody?.error?.message ??
                  `Failed to initialize upload for "${file.name}".`
              );
              return;
            }
            initPayload = nextInitBody;
          }

          if (!initPayload.uploadUrl || !initPayload.uploadToken) {
            setErrorMessage("Invalid direct upload response from server.");
            return;
          }

          await new Promise<void>((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open(initPayload.method ?? "PUT", initPayload.uploadUrl!);

            for (const [headerName, headerValue] of Object.entries(
              initPayload.headers ?? {}
            )) {
              // Content-Length is automatically set by the browser for File bodies.
              if (headerName.toLowerCase() === "content-length") {
                continue;
              }
              xhr.setRequestHeader(headerName, headerValue);
            }

            xhr.upload.onprogress = (event) => {
              if (event.lengthComputable && totalBytes > 0) {
                const overall =
                  ((uploadedBytesBeforeCurrent + event.loaded) / totalBytes) *
                  100;
                setUploadProgress(Math.min(99, Math.round(overall)));
              }
            };

            xhr.onload = () => {
              if (xhr.status >= 200 && xhr.status < 300) {
                resolve();
              } else {
                reject(
                  new Error(
                    `Direct object storage upload failed for "${file.name}" (HTTP ${xhr.status}).`
                  )
                );
              }
            };

            xhr.onerror = () => {
              reject(
                new Error(
                  `Network or CORS error during direct upload for "${file.name}".`
                )
              );
            };

            xhr.send(file);
          });

          uploadedBytesBeforeCurrent += file.size;

          const completeRes = await fetch(
            `/api/projects/${projectId}/documents/complete`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                uploadToken: initPayload.uploadToken,
              }),
            }
          );

          const completeBody = (await completeRes.json().catch(() => null)) as {
            document?: PublicDocumentDto;
            error?: { message: string };
          } | null;

          if (!completeRes.ok || !completeBody?.document) {
            setErrorMessage(
              completeBody?.error?.message ??
                `Upload verification failed for "${file.name}" (status ${completeRes.status}).`
            );
            return;
          }

          uploadedDocs.push(completeBody.document);
        }
      } else {
        const formData = new FormData();
        formData.append("documentType", selectedCategory);
        if (queuedFiles.length === 1 && customTitle.trim().length > 0) {
          formData.append("title", customTitle.trim());
        }
        for (const file of queuedFiles) {
          formData.append("files", file);
        }

        const result = await new Promise<{
          ok: boolean;
          status: number;
          body: {
            documents?: PublicDocumentDto[];
            error?: { message: string };
          };
        }>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open(
            "POST",
            probeBody.uploadEndpoint ?? `/api/projects/${projectId}/documents`
          );

          xhr.upload.onprogress = (event) => {
            if (event.lengthComputable && event.total > 0) {
              setUploadProgress(Math.round((event.loaded / event.total) * 100));
            }
          };

          xhr.onload = () => {
            try {
              const parsed = JSON.parse(xhr.responseText) as {
                documents?: PublicDocumentDto[];
                error?: { message: string };
              };
              resolve({
                ok: xhr.status >= 200 && xhr.status < 300,
                status: xhr.status,
                body: parsed,
              });
            } catch {
              reject(
                new Error("Invalid response received from upload endpoint.")
              );
            }
          };

          xhr.onerror = () => {
            reject(new Error("Network error during PDF upload."));
          };

          xhr.send(formData);
        });

        if (!result.ok || !result.body.documents) {
          setErrorMessage(
            result.body.error?.message ??
              `Upload failed with status ${result.status}.`
          );
          return;
        }

        uploadedDocs = result.body.documents;
      }

      setDocuments((prev) => [...uploadedDocs, ...prev]);
      setQueuedFiles([]);
      setCustomTitle("");
      setUploadProgress(100);
      setStatusMessage(
        `Uploaded ${uploadedDocs.length} PDF document${
          uploadedDocs.length === 1 ? "" : "s"
        } to ${projectCode}.`
      );

      if (autoProcess) {
        for (const doc of uploadedDocs) {
          await handleProcessDocument(doc.id);
        }
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Upload failed."
      );
    } finally {
      setUploading(false);
    }
  }

  async function handleDeleteDocument(documentId: string, fileName: string) {
    setDeletingIds((prev) => ({ ...prev, [documentId]: true }));
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const response = await fetch(
        `/api/documents/${documentId}?projectId=${encodeURIComponent(projectId)}`,
        { method: "DELETE" }
      );
      const data = (await response.json()) as {
        error?: { message: string };
      };

      if (!response.ok) {
        setErrorMessage(data.error?.message ?? "Failed to delete document.");
        return;
      }

      setDocuments((prev) => prev.filter((doc) => doc.id !== documentId));
      setStatusMessage(`Deleted "${fileName}" and cleaned up stored file.`);
    } catch {
      setErrorMessage("Network error while deleting document.");
    } finally {
      setDeletingIds((prev) => {
        const next = { ...prev };
        delete next[documentId];
        return next;
      });
    }
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
      <div className="flex flex-col gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs font-semibold text-amber-800">
              {projectCode}
            </span>
            <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
              Module 2 · PDF Upload &amp; Extraction
            </span>
          </div>
          <h2 className="mt-1 text-base font-semibold text-slate-900">
            DPR Documents — {projectName}
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Upload multiple PDF packages (max {formatBytes(maxUploadSizeBytes)}{" "}
            per file), extract page-wise text and tables, and inspect OCR
            status.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/projects/${projectId}/extractions`}
            className="inline-flex items-center justify-center rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800"
          >
            Gemini AI Extraction
          </Link>
          <Link
            href={`/projects/${projectId}`}
            className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
          >
            Dedicated Project Workspace
          </Link>
        </div>
      </div>

      {storageDisabled && (
        <div
          role="status"
          className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
        >
          <strong>Cloud Object Storage Unavailable:</strong> PDF upload, binary
          PDF download, and raw PDF reprocessing are disabled in this preview (
          <code>STORAGE_PROVIDER=disabled</code>). Extracted pages, findings,
          validations, and report exports remain available.
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
        >
          {errorMessage}
        </div>
      )}

      {statusMessage && (
        <div
          role="status"
          className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800"
        >
          {statusMessage}
        </div>
      )}

      {/* Upload Form */}
      <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-[340px_1fr]">
        <div className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
          <div>
            <label
              htmlFor="documentType"
              className="block text-xs font-medium text-slate-700"
            >
              Document Category
            </label>
            <select
              id="documentType"
              value={selectedCategory}
              onChange={(e) =>
                setSelectedCategory(e.target.value as DocumentType)
              }
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-amber-600 focus:outline-none"
            >
              {MODULE2_DOCUMENT_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {DOCUMENT_TYPE_LABELS[category]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="documentTitle"
              className="block text-xs font-medium text-slate-700"
            >
              Custom Title (optional, single-file upload)
            </label>
            <input
              id="documentTitle"
              type="text"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              placeholder="Defaults to PDF filename"
              disabled={queuedFiles.length > 1}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-600 focus:outline-none disabled:bg-slate-100"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={autoProcess}
              onChange={(e) => setAutoProcess(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-amber-700 focus:ring-amber-600"
            />
            Process PDF pages &amp; tables immediately after upload
          </label>

          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className={`cursor-pointer rounded-xl border-2 border-dashed p-5 text-center transition ${
              isDragging
                ? "border-amber-600 bg-amber-50/70"
                : "border-slate-300 bg-white hover:border-slate-400"
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,application/pdf"
              multiple
              onChange={handleFileInputChange}
              className="hidden"
              aria-label="Select PDF files"
            />
            <p className="text-xs font-semibold text-slate-800">
              Drag &amp; drop PDF files here, or click to browse
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              Validates PDF magic bytes, integrity, and duplicate SHA-256 hash
            </p>
          </div>

          {queuedFiles.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-slate-700">
                Queued ({queuedFiles.length} file
                {queuedFiles.length === 1 ? "" : "s"})
              </p>
              <ul className="max-h-36 space-y-1.5 overflow-y-auto">
                {queuedFiles.map((file, idx) => (
                  <li
                    key={`${file.name}-${file.size}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <span className="truncate font-medium text-slate-800">
                      {file.name}{" "}
                      <span className="font-normal text-slate-500">
                        ({formatBytes(file.size)})
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => removeQueuedFile(idx)}
                      className="text-rose-600 hover:underline"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {uploading && (
            <div className="space-y-1">
              <div className="flex justify-between text-[11px] text-slate-600">
                <span>Uploading PDFs...</span>
                <span>{uploadProgress}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                <div
                  className="h-full bg-amber-600 transition-all"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={handleUpload}
            disabled={storageDisabled || uploading || queuedFiles.length === 0}
            className="w-full rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {storageDisabled
              ? "PDF Upload Disabled (No Object Storage)"
              : uploading
                ? `Uploading (${uploadProgress}%)...`
                : `Upload ${
                    queuedFiles.length > 0 ? `${queuedFiles.length} ` : ""
                  }PDF Document${queuedFiles.length === 1 ? "" : "s"}`}
          </button>
        </div>

        {/* Uploaded Documents List */}
        <div>
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              Uploaded Documents ({documents.length})
            </h3>
            <button
              type="button"
              onClick={() => void fetchDocuments()}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Refresh
            </button>
          </div>

          {loadingDocs ? (
            <div className="rounded-xl border border-slate-200 p-8 text-center text-xs text-slate-500">
              Loading project documents...
            </div>
          ) : documents.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-8 text-center">
              <p className="text-sm font-medium text-slate-700">
                No DPR documents uploaded yet
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Attach one or more PDF documents using the upload panel to
                extract page text, dimensions, tables, and OCR status.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {documents.map((doc) => {
                const isProcessing =
                  Boolean(processingIds[doc.id]) ||
                  doc.ingestionStatus === "PROCESSING";
                const isDeleting = Boolean(deletingIds[doc.id]);

                return (
                  <article
                    key={doc.id}
                    className="rounded-xl border border-slate-200 bg-white p-4 transition hover:border-slate-300"
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                            {DOCUMENT_TYPE_LABELS[doc.documentType]}
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                              STATUS_CLASSES[doc.ingestionStatus]
                            }`}
                          >
                            {isProcessing ? "PROCESSING" : doc.ingestionStatus}
                          </span>
                        </div>

                        <h4 className="mt-1.5 truncate text-sm font-semibold text-slate-900">
                          {doc.title}
                        </h4>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-slate-500">
                          {doc.fileName} · {formatBytes(doc.fileSizeBytes)} ·
                          SHA-256 {doc.sha256Checksum.slice(0, 12)}…
                        </p>

                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
                          <span>
                            Pages:{" "}
                            <strong className="text-slate-900">
                              {doc.pageCount ?? "—"}
                            </strong>
                          </span>
                          <span>
                            Tables:{" "}
                            <strong className="text-slate-900">
                              {doc.tableCount ?? "—"}
                            </strong>
                          </span>
                          {doc.pageSummary &&
                            doc.pageSummary.totalStoredPages > 0 && (
                              <>
                                <span>
                                  Extracted:{" "}
                                  <strong className="text-emerald-700">
                                    {doc.pageSummary.extractedPages}
                                  </strong>
                                </span>
                                {doc.pageSummary.ocrRequiredPages > 0 && (
                                  <span>
                                    OCR Needed:{" "}
                                    <strong className="text-amber-700">
                                      {doc.pageSummary.ocrRequiredPages}
                                    </strong>{" "}
                                    (Unavailable:{" "}
                                    {doc.pageSummary.ocrUnavailablePages})
                                  </span>
                                )}
                              </>
                            )}
                        </div>

                        {doc.processingError && (
                          <p className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs text-rose-700">
                            Error: {doc.processingError}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleProcessDocument(doc.id)}
                          disabled={isProcessing || isDeleting}
                          className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {isProcessing
                            ? "Processing..."
                            : doc.ingestionStatus === "PARSED"
                              ? "Reprocess"
                              : "Process PDF"}
                        </button>

                        <Link
                          href={`/documents/${doc.id}`}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition hover:bg-slate-50"
                        >
                          View Pages
                        </Link>

                        <a
                          href={`/api/documents/${doc.id}/file?projectId=${encodeURIComponent(
                            projectId
                          )}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          PDF
                        </a>

                        <button
                          type="button"
                          onClick={() =>
                            void handleDeleteDocument(doc.id, doc.fileName)
                          }
                          disabled={isDeleting || isProcessing}
                          className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                        >
                          {isDeleting ? "Deleting..." : "Delete"}
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
