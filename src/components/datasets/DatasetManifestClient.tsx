"use client";

import { useState } from "react";
import type {
  DatasetManifestDetailDto,
  PublicDatasetManifestDto,
} from "@/modules/datasets/service";

interface DatasetManifestClientProps {
  projectId: string;
  initialManifests: PublicDatasetManifestDto[];
  initialSelectedDetail: DatasetManifestDetailDto | null;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case "VERIFIED":
      return "bg-emerald-100 text-emerald-800 border-emerald-200";
    case "DUPLICATE_HASH":
      return "bg-amber-100 text-amber-800 border-amber-200";
    case "CHANGED":
    case "CHANGES_DETECTED":
      return "bg-orange-100 text-orange-800 border-orange-200";
    case "MISSING":
    case "MISSING_FILES":
    case "FAILED":
      return "bg-red-100 text-red-800 border-red-200";
    default:
      return "bg-slate-100 text-slate-800 border-slate-200";
  }
}

export function DatasetManifestClient({
  projectId,
  initialManifests,
  initialSelectedDetail,
}: DatasetManifestClientProps) {
  const [manifests, setManifests] =
    useState<PublicDatasetManifestDto[]>(initialManifests);
  const [detail, setDetail] = useState<DatasetManifestDetailDto | null>(
    initialSelectedDetail
  );
  const [datasetName, setDatasetName] = useState("NH-753B DPR Dataset");
  const [datasetRoot, setDatasetRoot] = useState("data/nhai-nh753b");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRescanning, setIsRescanning] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  async function handleSelectManifest(datasetId: string) {
    setErrorMessage(null);
    try {
      const res = await fetch(
        `/api/datasets/${datasetId}?projectId=${encodeURIComponent(projectId)}`
      );
      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data.error ?? "Failed to load dataset manifest.");
        return;
      }
      setDetail(data as DatasetManifestDetailDto);
    } catch {
      setErrorMessage("Network error while loading dataset manifest.");
    }
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);
    setIsSubmitting(true);

    try {
      const res = await fetch(`/api/projects/${projectId}/datasets/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ datasetName, datasetRoot }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data.error ?? "Dataset registration failed.");
        return;
      }

      const nextDetail: DatasetManifestDetailDto = {
        manifest: data.manifest,
        files: data.files,
        summary: data.summary,
      };
      setDetail(nextDetail);
      setManifests((prev) => {
        const filtered = prev.filter((m) => m.id !== nextDetail.manifest.id);
        return [nextDetail.manifest, ...filtered];
      });
      setStatusMessage(
        data.created
          ? `Registered ${nextDetail.manifest.sourceFileCount} source files and ${nextDetail.manifest.inventoryFileCount} inventory file(s).`
          : `Verified existing manifest (${nextDetail.manifest.totalFiles} files).`
      );
    } catch {
      setErrorMessage("Network error while registering dataset.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleRescan() {
    if (!detail) return;
    setErrorMessage(null);
    setStatusMessage(null);
    setIsRescanning(true);

    try {
      const res = await fetch(
        `/api/datasets/${detail.manifest.id}/rescan?projectId=${encodeURIComponent(projectId)}`,
        { method: "POST" }
      );
      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data.error ?? "Rescan failed.");
        return;
      }
      const nextDetail = data as DatasetManifestDetailDto;
      setDetail(nextDetail);
      setManifests((prev) =>
        prev.map((m) =>
          m.id === nextDetail.manifest.id ? nextDetail.manifest : m
        )
      );
      setStatusMessage(
        `Rescan completed (${nextDetail.manifest.registrationStatus}).`
      );
    } catch {
      setErrorMessage("Network error while rescanning dataset.");
    } finally {
      setIsRescanning(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Registration Panel */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">
          Register Local Read-Only Dataset
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Registers files under an approved <code>data/</code> directory by
          streaming SHA-256 without copying, moving, or altering source files.
        </p>

        <form
          onSubmit={handleRegister}
          className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3"
        >
          <div>
            <label className="block text-xs font-medium text-slate-700">
              Dataset Name
            </label>
            <input
              type="text"
              value={datasetName}
              onChange={(e) => setDatasetName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-amber-600 focus:outline-none"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">
              Approved Dataset Root
            </label>
            <input
              type="text"
              value={datasetRoot}
              onChange={(e) => setDatasetRoot(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-amber-600 focus:outline-none"
              required
            />
          </div>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {isSubmitting ? "Scanning..." : "Register / Verify Manifest"}
            </button>
          </div>
        </form>

        {errorMessage && (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
            {errorMessage}
          </div>
        )}
        {statusMessage && (
          <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
            {statusMessage}
          </div>
        )}
      </section>

      {/* Registered Manifests Selector */}
      {manifests.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="text-sm font-semibold text-slate-900">
            Registered Datasets ({manifests.length})
          </h3>
          <div className="mt-3 flex flex-wrap gap-2">
            {manifests.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => handleSelectManifest(m.id)}
                className={`rounded-xl border px-3 py-2 text-left text-xs transition ${
                  detail?.manifest.id === m.id
                    ? "border-amber-600 bg-amber-50 text-amber-950"
                    : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                <div className="font-semibold">{m.datasetName}</div>
                <div className="font-mono text-[11px] text-slate-500">
                  {m.datasetRoot} · {m.sourceFileCount} source +{" "}
                  {m.inventoryFileCount} inventory
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Selected Manifest Detail */}
      {detail && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-bold text-slate-900">
                  {detail.manifest.datasetName}
                </h2>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${statusBadgeClass(
                    detail.manifest.registrationStatus
                  )}`}
                >
                  {detail.manifest.registrationStatus}
                </span>
              </div>
              <p className="mt-1 font-mono text-xs text-slate-500">
                Root: {detail.manifest.datasetRoot} · Last Scan:{" "}
                {new Date(detail.manifest.lastScannedAt).toLocaleString()}
              </p>
            </div>
            <button
              type="button"
              onClick={handleRescan}
              disabled={isRescanning}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
            >
              {isRescanning ? "Rescanning..." : "Rescan Integrity"}
            </button>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-6">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-[11px] text-slate-500">Source Files</div>
              <div className="mt-1 text-lg font-bold text-slate-900">
                {detail.manifest.sourceFileCount}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-[11px] text-slate-500">Inventory Files</div>
              <div className="mt-1 text-lg font-bold text-slate-900">
                {detail.manifest.inventoryFileCount}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-[11px] text-slate-500">Total Size</div>
              <div className="mt-1 text-lg font-bold text-slate-900">
                {formatBytes(detail.manifest.totalBytes)}
              </div>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
              <div className="text-[11px] text-emerald-700">Verified</div>
              <div className="mt-1 text-lg font-bold text-emerald-900">
                {detail.summary.verifiedCount}
              </div>
            </div>
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
              <div className="text-[11px] text-amber-700">
                Changed / Duplicate
              </div>
              <div className="mt-1 text-lg font-bold text-amber-900">
                {detail.summary.changedCount} /{" "}
                {detail.summary.duplicateHashCount}
              </div>
            </div>
            <div className="rounded-xl border border-red-200 bg-red-50 p-3">
              <div className="text-[11px] text-red-700">Missing</div>
              <div className="mt-1 text-lg font-bold text-red-900">
                {detail.summary.missingCount}
              </div>
            </div>
          </div>

          <div className="mt-5 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-3 py-2.5">File &amp; Relative Path</th>
                  <th className="px-3 py-2.5">Category</th>
                  <th className="px-3 py-2.5">Role</th>
                  <th className="px-3 py-2.5">Format</th>
                  <th className="px-3 py-2.5 text-right">Size</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">SHA-256</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {detail.files.map((file) => (
                  <tr key={file.id} className="hover:bg-slate-50/80">
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-900">
                        {file.originalFilename}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {file.relativePath}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-slate-700">
                      {file.sourceCategory}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`rounded-md px-2 py-0.5 text-[10px] font-semibold ${
                          file.sourceRole === "INVENTORY_METADATA"
                            ? "bg-indigo-100 text-indigo-800"
                            : "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {file.sourceRole}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono uppercase text-slate-700">
                      {file.extension.replace(".", "")}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-slate-700">
                      {formatBytes(file.fileSizeBytes)}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadgeClass(
                          file.registrationStatus
                        )}`}
                      >
                        {file.registrationStatus}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-slate-500">
                      {file.sha256.slice(0, 12)}…
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
