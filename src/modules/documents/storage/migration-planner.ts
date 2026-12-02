import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { normalizeSafeStorageKey } from "./errors";

export type MigrationEntryStatus =
  | "READY_DRY_RUN"
  | "UPLOADED"
  | "VERIFIED"
  | "MISSING_SOURCE"
  | "SIZE_MISMATCH"
  | "CHECKSUM_MISMATCH"
  | "AMBIGUOUS_SOURCE"
  | "DUPLICATE_DOCUMENT_ID"
  | "DUPLICATE_TARGET_KEY"
  | "INVALID_TARGET_KEY";

export interface MigrationDocumentInput {
  id: string;
  projectId: string;
  fileName: string;
  storageKey: string;
  mimeType: string;
  fileSizeBytes: number;
  sha256Checksum: string;
}

export interface MigrationManifestFileInput {
  id: string;
  projectId: string;
  datasetRoot: string;
  relativePath: string;
  fileSizeBytes: number;
  sha256: string;
}

export interface R2MigrationManifestEntry {
  documentId: string;
  projectId: string;
  fileName: string;
  sourceKind: "manifest-file" | "upload-key";
  sourceIdentifier: string;
  resolvedRelativePath: string | null;
  expectedSha256: string;
  actualSha256: string | null;
  expectedSizeBytes: number;
  actualSizeBytes: number | null;
  contentType: "application/pdf";
  targetObjectKey: string;
  requiresDbStorageKeyUpdate: boolean;
  migrationStatus: MigrationEntryStatus;
  errorReason?: string;
}

export interface R2MigrationManifest {
  version: 1;
  dryRun: true;
  generatedAt: string;
  totalDocuments: number;
  totalReadyBytes: number;
  summary: Record<MigrationEntryStatus, number>;
  entries: R2MigrationManifestEntry[];
}

const MANIFEST_PREFIX = "manifest-file:";

async function computeFileSha256Upper(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", (err) => reject(err));
    stream.on("end", () => resolve(hash.digest("hex").toUpperCase()));
  });
}

function isWithinRoot(rootDir: string, candidatePath: string): boolean {
  const rel = path.relative(rootDir, candidatePath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function emptySummary(): Record<MigrationEntryStatus, number> {
  return {
    READY_DRY_RUN: 0,
    UPLOADED: 0,
    VERIFIED: 0,
    MISSING_SOURCE: 0,
    SIZE_MISMATCH: 0,
    CHECKSUM_MISMATCH: 0,
    AMBIGUOUS_SOURCE: 0,
    DUPLICATE_DOCUMENT_ID: 0,
    DUPLICATE_TARGET_KEY: 0,
    INVALID_TARGET_KEY: 0,
  };
}

export async function planR2MigrationDryRun(params: {
  documents: MigrationDocumentInput[];
  manifestFiles: MigrationManifestFileInput[];
  workspaceRoot: string;
  storageRoot: string;
  existingManifest?: R2MigrationManifest | null;
  overwriteExisting?: boolean;
  nowFn?: () => Date;
}): Promise<R2MigrationManifest> {
  const workspaceRoot = path.resolve(params.workspaceRoot);
  const storageRoot = path.resolve(params.storageRoot);
  const nowFn = params.nowFn ?? (() => new Date());
  const overwriteExisting = params.overwriteExisting ?? false;

  const manifestById = new Map<string, MigrationManifestFileInput>();
  for (const mf of params.manifestFiles) {
    manifestById.set(mf.id, mf);
  }

  const existingByDocId = new Map<string, R2MigrationManifestEntry>();
  for (const prev of params.existingManifest?.entries ?? []) {
    existingByDocId.set(prev.documentId, prev);
  }

  const seenDocIds = new Set<string>();
  const seenTargetKeys = new Set<string>();
  const entries: R2MigrationManifestEntry[] = [];

  for (const doc of params.documents) {
    const expectedSha256 = doc.sha256Checksum.trim().toUpperCase();
    const isManifestDoc = doc.storageKey.startsWith(MANIFEST_PREFIX);
    const sourceKind = isManifestDoc ? "manifest-file" : "upload-key";

    let targetObjectKey = `projects/${doc.projectId}/${doc.id}.pdf`;
    try {
      targetObjectKey = normalizeSafeStorageKey(targetObjectKey);
    } catch {
      entries.push({
        documentId: doc.id,
        projectId: doc.projectId,
        fileName: doc.fileName,
        sourceKind,
        sourceIdentifier: doc.storageKey,
        resolvedRelativePath: null,
        expectedSha256,
        actualSha256: null,
        expectedSizeBytes: doc.fileSizeBytes,
        actualSizeBytes: null,
        contentType: "application/pdf",
        targetObjectKey,
        requiresDbStorageKeyUpdate: isManifestDoc,
        migrationStatus: "INVALID_TARGET_KEY",
        errorReason: "Generated target object key failed safety validation.",
      });
      continue;
    }

    if (seenDocIds.has(doc.id)) {
      entries.push({
        documentId: doc.id,
        projectId: doc.projectId,
        fileName: doc.fileName,
        sourceKind,
        sourceIdentifier: doc.storageKey,
        resolvedRelativePath: null,
        expectedSha256,
        actualSha256: null,
        expectedSizeBytes: doc.fileSizeBytes,
        actualSizeBytes: null,
        contentType: "application/pdf",
        targetObjectKey,
        requiresDbStorageKeyUpdate: isManifestDoc,
        migrationStatus: "DUPLICATE_DOCUMENT_ID",
        errorReason: `Duplicate documentId "${doc.id}" detected.`,
      });
      continue;
    }
    seenDocIds.add(doc.id);

    if (seenTargetKeys.has(targetObjectKey)) {
      entries.push({
        documentId: doc.id,
        projectId: doc.projectId,
        fileName: doc.fileName,
        sourceKind,
        sourceIdentifier: doc.storageKey,
        resolvedRelativePath: null,
        expectedSha256,
        actualSha256: null,
        expectedSizeBytes: doc.fileSizeBytes,
        actualSizeBytes: null,
        contentType: "application/pdf",
        targetObjectKey,
        requiresDbStorageKeyUpdate: isManifestDoc,
        migrationStatus: "DUPLICATE_TARGET_KEY",
        errorReason: `Duplicate targetObjectKey "${targetObjectKey}" detected.`,
      });
      continue;
    }
    seenTargetKeys.add(targetObjectKey);

    // Safe resume: preserve already UPLOADED or VERIFIED entries unless overwriteExisting=true.
    const previous = existingByDocId.get(doc.id);
    if (
      previous &&
      !overwriteExisting &&
      (previous.migrationStatus === "UPLOADED" ||
        previous.migrationStatus === "VERIFIED")
    ) {
      if (
        previous.targetObjectKey !== targetObjectKey ||
        previous.expectedSha256 !== expectedSha256
      ) {
        entries.push({
          ...previous,
          migrationStatus: "CHECKSUM_MISMATCH",
          errorReason:
            "Existing completed manifest entry conflicts with current document checksum or target key (overwriteExisting=false).",
        });
      } else {
        entries.push(previous);
      }
      continue;
    }

    let resolvedCandidatePath: string | null = null;
    let resolvedRelativePath: string | null = null;
    let candidateError: {
      status: MigrationEntryStatus;
      reason: string;
    } | null = null;

    if (isManifestDoc) {
      const mfId = doc.storageKey.slice(MANIFEST_PREFIX.length);
      const mf = manifestById.get(mfId);
      if (!mf) {
        candidateError = {
          status: "MISSING_SOURCE",
          reason: `Manifest file record "${mfId}" not found.`,
        };
      } else {
        const candidate = path.resolve(
          workspaceRoot,
          mf.datasetRoot,
          mf.relativePath
        );
        if (!isWithinRoot(workspaceRoot, candidate)) {
          candidateError = {
            status: "MISSING_SOURCE",
            reason: "Resolved manifest source path escapes workspace root.",
          };
        } else {
          resolvedCandidatePath = candidate;
          resolvedRelativePath = `${mf.datasetRoot}/${mf.relativePath}`.replaceAll(
            "\\",
            "/"
          );
        }
      }
    } else {
      // First check local storageRoot/<storageKey>
      const normalizedUploadKey = normalizeSafeStorageKey(doc.storageKey);
      const directUploadPath = path.resolve(storageRoot, normalizedUploadKey);
      let directExists = false;
      if (isWithinRoot(storageRoot, directUploadPath)) {
        try {
          const info = await stat(directUploadPath);
          if (info.isFile()) {
            directExists = true;
            resolvedCandidatePath = directUploadPath;
            resolvedRelativePath = path
              .relative(workspaceRoot, directUploadPath)
              .replaceAll("\\", "/");
          }
        } catch {
          directExists = false;
        }
      }

      if (!directExists) {
        // Fallback: deterministic lookup in project's manifest files by exact SHA-256 (or unique path across manifests)
        const projectMatches = params.manifestFiles.filter(
          (mf) =>
            mf.projectId === doc.projectId &&
            mf.sha256.trim().toUpperCase() === expectedSha256
        );
        const allMatches =
          projectMatches.length > 0
            ? projectMatches
            : params.manifestFiles.filter(
                (mf) => mf.sha256.trim().toUpperCase() === expectedSha256
              );

        const uniqueByRelPath = new Map<string, MigrationManifestFileInput>();
        for (const mf of allMatches) {
          const rel = `${mf.datasetRoot}/${mf.relativePath}`.replaceAll(
            "\\",
            "/"
          );
          uniqueByRelPath.set(rel, mf);
        }

        if (uniqueByRelPath.size === 0) {
          candidateError = {
            status: "MISSING_SOURCE",
            reason: `Source PDF not found in storageRoot or manifest records for sha256 ${expectedSha256}.`,
          };
        } else if (uniqueByRelPath.size > 1) {
          candidateError = {
            status: "AMBIGUOUS_SOURCE",
            reason: `Multiple distinct source files (${uniqueByRelPath.size}) match sha256 ${expectedSha256}; refusing to guess.`,
          };
        } else {
          const [[rel, mf]] = Array.from(uniqueByRelPath.entries());
          const candidate = path.resolve(
            workspaceRoot,
            mf.datasetRoot,
            mf.relativePath
          );
          if (!isWithinRoot(workspaceRoot, candidate)) {
            candidateError = {
              status: "MISSING_SOURCE",
              reason: "Resolved manifest fallback path escapes workspace root.",
            };
          } else {
            resolvedCandidatePath = candidate;
            resolvedRelativePath = rel;
          }
        }
      }
    }

    if (candidateError || !resolvedCandidatePath) {
      entries.push({
        documentId: doc.id,
        projectId: doc.projectId,
        fileName: doc.fileName,
        sourceKind,
        sourceIdentifier: doc.storageKey,
        resolvedRelativePath,
        expectedSha256,
        actualSha256: null,
        expectedSizeBytes: doc.fileSizeBytes,
        actualSizeBytes: null,
        contentType: "application/pdf",
        targetObjectKey,
        requiresDbStorageKeyUpdate: isManifestDoc,
        migrationStatus: candidateError?.status ?? "MISSING_SOURCE",
        errorReason: candidateError?.reason ?? "Source file could not be resolved.",
      });
      continue;
    }

    let fileInfo;
    try {
      fileInfo = await stat(resolvedCandidatePath);
      if (!fileInfo.isFile()) {
        throw new Error("Resolved source path is not a regular file.");
      }
    } catch {
      entries.push({
        documentId: doc.id,
        projectId: doc.projectId,
        fileName: doc.fileName,
        sourceKind,
        sourceIdentifier: doc.storageKey,
        resolvedRelativePath,
        expectedSha256,
        actualSha256: null,
        expectedSizeBytes: doc.fileSizeBytes,
        actualSizeBytes: null,
        contentType: "application/pdf",
        targetObjectKey,
        requiresDbStorageKeyUpdate: isManifestDoc,
        migrationStatus: "MISSING_SOURCE",
        errorReason: "Source file does not exist on disk.",
      });
      continue;
    }

    const actualSizeBytes = fileInfo.size;
    if (actualSizeBytes !== doc.fileSizeBytes) {
      entries.push({
        documentId: doc.id,
        projectId: doc.projectId,
        fileName: doc.fileName,
        sourceKind,
        sourceIdentifier: doc.storageKey,
        resolvedRelativePath,
        expectedSha256,
        actualSha256: null,
        expectedSizeBytes: doc.fileSizeBytes,
        actualSizeBytes,
        contentType: "application/pdf",
        targetObjectKey,
        requiresDbStorageKeyUpdate: isManifestDoc,
        migrationStatus: "SIZE_MISMATCH",
        errorReason: `Expected ${doc.fileSizeBytes} bytes, found ${actualSizeBytes} bytes.`,
      });
      continue;
    }

    const actualSha256 = await computeFileSha256Upper(resolvedCandidatePath);
    if (actualSha256 !== expectedSha256) {
      entries.push({
        documentId: doc.id,
        projectId: doc.projectId,
        fileName: doc.fileName,
        sourceKind,
        sourceIdentifier: doc.storageKey,
        resolvedRelativePath,
        expectedSha256,
        actualSha256,
        expectedSizeBytes: doc.fileSizeBytes,
        actualSizeBytes,
        contentType: "application/pdf",
        targetObjectKey,
        requiresDbStorageKeyUpdate: isManifestDoc,
        migrationStatus: "CHECKSUM_MISMATCH",
        errorReason: `Expected sha256 ${expectedSha256}, found ${actualSha256}.`,
      });
      continue;
    }

    entries.push({
      documentId: doc.id,
      projectId: doc.projectId,
      fileName: doc.fileName,
      sourceKind,
      sourceIdentifier: doc.storageKey,
      resolvedRelativePath,
      expectedSha256,
      actualSha256,
      expectedSizeBytes: doc.fileSizeBytes,
      actualSizeBytes,
      contentType: "application/pdf",
      targetObjectKey,
      requiresDbStorageKeyUpdate: isManifestDoc,
      migrationStatus: "READY_DRY_RUN",
    });
  }

  const summary = emptySummary();
  let totalReadyBytes = 0;
  for (const entry of entries) {
    summary[entry.migrationStatus] += 1;
    if (
      entry.migrationStatus === "READY_DRY_RUN" ||
      entry.migrationStatus === "UPLOADED" ||
      entry.migrationStatus === "VERIFIED"
    ) {
      totalReadyBytes += entry.expectedSizeBytes;
    }
  }

  return {
    version: 1,
    dryRun: true,
    generatedAt: nowFn().toISOString(),
    totalDocuments: entries.length,
    totalReadyBytes,
    summary,
    entries,
  };
}
