import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import type { DatasetFileStatus, DatasetSourceRole } from "@/db/schema/datasets";
import { DatasetHttpError } from "./http-errors";

const PERMITTED_SOURCE_EXTENSIONS = new Map<string, string>([
  [".pdf", "application/pdf"],
  [
    ".xlsx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ],
  [
    ".pptx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ],
  [".kmz", "application/vnd.google-earth.kmz"],
  [".kml", "application/vnd.google-earth.kml+xml"],
]);

const PERMITTED_INVENTORY_EXTENSIONS = new Map<string, string>([
  [".md", "text/markdown"],
]);

export interface ScannedDatasetFile {
  relativePath: string;
  originalFilename: string;
  extension: string;
  mimeType: string;
  fileSizeBytes: number;
  sha256: string;
  sourceCategory: string;
  sourceRole: DatasetSourceRole;
  initialStatus: DatasetFileStatus;
}

export interface DatasetScanResult {
  datasetRoot: string;
  files: ScannedDatasetFile[];
  totalFiles: number;
  sourceFileCount: number;
  inventoryFileCount: number;
  totalBytes: number;
}

function isWithinDirectory(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Resolves a requested dataset root strictly inside `<workspaceRoot>/data/`
 * without permitting path traversal, absolute paths, or symlink escapes.
 */
export async function resolveApprovedDatasetRoot(
  rawRoot: string,
  options?: {
    workspaceRoot?: string;
    approvedDataDir?: string;
  }
): Promise<{
  relativeDatasetRoot: string;
  resolvedDatasetRoot: string;
  approvedBaseDir: string;
}> {
  if (!rawRoot || rawRoot.includes("\0")) {
    throw new DatasetHttpError(
      "Dataset root path is empty or contains null bytes.",
      400,
      "INVALID_DATASET_ROOT"
    );
  }

  const normalizedInput = rawRoot.trim().replaceAll("\\", "/");
  if (
    normalizedInput.startsWith("/") ||
    /^[a-zA-Z]:/.test(normalizedInput) ||
    normalizedInput.split("/").some((seg) => seg === ".." || seg === ".")
  ) {
    throw new DatasetHttpError(
      "Path traversal or absolute paths are not permitted for datasetRoot.",
      400,
      "PATH_TRAVERSAL_REJECTED"
    );
  }

  const workspaceRoot = path.resolve(
    options?.workspaceRoot ?? /*turbopackIgnore: true*/ process.cwd()
  );
  const approvedBaseDir = path.resolve(
    options?.approvedDataDir ?? path.join(workspaceRoot, "data")
  );
  const candidate = path.resolve(workspaceRoot, normalizedInput);

  if (!isWithinDirectory(approvedBaseDir, candidate) || candidate === approvedBaseDir) {
    throw new DatasetHttpError(
      "Dataset root must point to a subdirectory inside the approved data directory.",
      400,
      "DATASET_ROOT_OUTSIDE_APPROVED_DIR"
    );
  }

  let baseReal: string;
  let targetStat: Awaited<ReturnType<typeof lstat>>;
  let targetReal: string;

  try {
    baseReal = await realpath(approvedBaseDir);
    targetStat = await lstat(candidate);
    if (targetStat.isSymbolicLink()) {
      throw new DatasetHttpError(
        "Dataset root symlink is not permitted.",
        400,
        "SYMLINK_ESCAPE_REJECTED"
      );
    }
    if (!targetStat.isDirectory()) {
      throw new DatasetHttpError(
        "Dataset root must be an existing directory.",
        400,
        "DATASET_ROOT_NOT_DIRECTORY"
      );
    }
    targetReal = await realpath(candidate);
  } catch (error) {
    if (error instanceof DatasetHttpError) {
      throw error;
    }
    throw new DatasetHttpError(
      `Dataset root "${normalizedInput}" does not exist or cannot be accessed.`,
      404,
      "DATASET_ROOT_NOT_FOUND"
    );
  }

  if (!isWithinDirectory(baseReal, targetReal)) {
    throw new DatasetHttpError(
      "Dataset root resolves outside the approved data directory.",
      400,
      "SYMLINK_ESCAPE_REJECTED"
    );
  }

  const relativeDatasetRoot = path
    .relative(workspaceRoot, candidate)
    .replaceAll("\\", "/");

  return {
    relativeDatasetRoot,
    resolvedDatasetRoot: targetReal,
    approvedBaseDir: baseReal,
  };
}

/**
 * Computes SHA-256 via streaming reads so 280-356 MB PDFs are never loaded into memory.
 */
export function computeFileSha256Streaming(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath, { highWaterMark: 128 * 1024 });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", (err) => reject(err));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function classifyFile(
  relativePath: string,
  filename: string
): {
  extension: string;
  mimeType: string;
  sourceRole: DatasetSourceRole;
  sourceCategory: string;
} {
  const ext = path.extname(filename).toLowerCase();

  const inventoryMime = PERMITTED_INVENTORY_EXTENSIONS.get(ext);
  if (inventoryMime) {
    return {
      extension: ext,
      mimeType: inventoryMime,
      sourceRole: "INVENTORY_METADATA",
      sourceCategory: "INVENTORY_METADATA",
    };
  }

  const sourceMime = PERMITTED_SOURCE_EXTENSIONS.get(ext);
  if (sourceMime) {
    const firstSegment = relativePath.split("/")[0];
    const sourceCategory =
      relativePath.includes("/") && firstSegment.length > 0
        ? firstSegment
        : "UNCLASSIFIED";
    return {
      extension: ext,
      mimeType: sourceMime,
      sourceRole: "SOURCE_DOCUMENT",
      sourceCategory,
    };
  }

  throw new DatasetHttpError(
    `Unsupported file type "${ext || "(none)"}" at "${relativePath}". Permitted source formats: .pdf, .xlsx, .pptx, .kmz, .kml, and .md inventory files.`,
    400,
    "UNSUPPORTED_FILE_TYPE"
  );
}

/**
 * Recursively scans an approved dataset directory in read-only mode,
 * rejecting symlinks escaping the dataset root and unsupported file types.
 */
export async function scanDatasetDirectory(
  resolvedDatasetRoot: string,
  relativeDatasetRoot: string
): Promise<DatasetScanResult> {
  const rootReal = await realpath(resolvedDatasetRoot);
  const discoveredPaths: Array<{
    fullPath: string;
    relativePath: string;
    filename: string;
    sizeBytes: number;
  }> = [];

  async function walk(currentDir: string): Promise<void> {
    const entries = await readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const stat = await lstat(fullPath);

      if (stat.isSymbolicLink()) {
        let linkTargetReal: string;
        try {
          linkTargetReal = await realpath(fullPath);
        } catch {
          throw new DatasetHttpError(
            `Broken or escaping symlink detected at "${entry.name}".`,
            400,
            "SYMLINK_ESCAPE_REJECTED"
          );
        }
        if (!isWithinDirectory(rootReal, linkTargetReal)) {
          throw new DatasetHttpError(
            `Symlink "${entry.name}" points outside the approved dataset root.`,
            400,
            "SYMLINK_ESCAPE_REJECTED"
          );
        }
        throw new DatasetHttpError(
          `Symlink entries are not permitted inside dataset manifest (${entry.name}).`,
          400,
          "SYMLINK_ESCAPE_REJECTED"
        );
      }

      if (stat.isDirectory()) {
        await walk(fullPath);
      } else if (stat.isFile()) {
        const rel = path.relative(rootReal, fullPath).replaceAll("\\", "/");
        discoveredPaths.push({
          fullPath,
          relativePath: rel,
          filename: entry.name,
          sizeBytes: stat.size,
        });
      }
    }
  }

  await walk(rootReal);

  const files: ScannedDatasetFile[] = [];
  const sourceHashCounts = new Map<string, number>();

  for (const item of discoveredPaths) {
    const classified = classifyFile(item.relativePath, item.filename);
    const sha256 = await computeFileSha256Streaming(item.fullPath);

    if (classified.sourceRole === "SOURCE_DOCUMENT") {
      sourceHashCounts.set(sha256, (sourceHashCounts.get(sha256) ?? 0) + 1);
    }

    files.push({
      relativePath: item.relativePath,
      originalFilename: item.filename,
      extension: classified.extension,
      mimeType: classified.mimeType,
      fileSizeBytes: item.sizeBytes,
      sha256,
      sourceCategory: classified.sourceCategory,
      sourceRole: classified.sourceRole,
      initialStatus: "VERIFIED",
    });
  }

  // Flag duplicate source hashes without deleting any file.
  const seenSourceHashes = new Set<string>();
  for (const f of files) {
    if (f.sourceRole === "SOURCE_DOCUMENT") {
      if (seenSourceHashes.has(f.sha256)) {
        f.initialStatus = "DUPLICATE_HASH";
      } else {
        seenSourceHashes.add(f.sha256);
      }
    }
  }

  const sourceFileCount = files.filter(
    (f) => f.sourceRole === "SOURCE_DOCUMENT"
  ).length;
  const inventoryFileCount = files.filter(
    (f) => f.sourceRole === "INVENTORY_METADATA"
  ).length;
  const totalBytes = files.reduce((sum, f) => sum + f.fileSizeBytes, 0);

  return {
    datasetRoot: relativeDatasetRoot,
    files,
    totalFiles: files.length,
    sourceFileCount,
    inventoryFileCount,
    totalBytes,
  };
}
