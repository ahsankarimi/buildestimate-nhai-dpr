import { randomUUID } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import { getDb, type AppDatabase } from "@/db";
import {
  auditLogs,
  datasetManifestFiles,
  datasetManifests,
  projects,
  type DatasetFileStatus,
  type DatasetManifestFileRecord,
  type DatasetManifestRecord,
  type DatasetManifestStatus,
} from "@/db/schema";
import { DatasetHttpError } from "./http-errors";
import {
  resolveApprovedDatasetRoot,
  scanDatasetDirectory,
  type DatasetScanResult,
} from "./scanner";
import { registerDatasetSchema, type RegisterDatasetInput } from "./schemas";

export interface DatasetServiceDeps {
  db?: AppDatabase;
  workspaceRoot?: string;
  approvedDataDir?: string;
}

export interface PublicDatasetManifestDto {
  id: string;
  projectId: string;
  datasetName: string;
  datasetRoot: string;
  registrationStatus: DatasetManifestStatus;
  totalFiles: number;
  sourceFileCount: number;
  inventoryFileCount: number;
  totalBytes: number;
  registeredAt: string;
  lastScannedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicDatasetFileDto {
  id: string;
  manifestId: string;
  relativePath: string;
  originalFilename: string;
  extension: string;
  mimeType: string;
  fileSizeBytes: number;
  sha256: string;
  sourceCategory: string;
  sourceRole: DatasetManifestFileRecord["sourceRole"];
  registrationStatus: DatasetFileStatus;
  lastVerifiedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface DatasetManifestDetailDto {
  manifest: PublicDatasetManifestDto;
  files: PublicDatasetFileDto[];
  summary: {
    verifiedCount: number;
    duplicateHashCount: number;
    changedCount: number;
    missingCount: number;
  };
}

function toManifestDto(row: DatasetManifestRecord): PublicDatasetManifestDto {
  return {
    id: row.id,
    projectId: row.projectId,
    datasetName: row.datasetName,
    datasetRoot: row.datasetRoot,
    registrationStatus: row.registrationStatus,
    totalFiles: row.totalFiles,
    sourceFileCount: row.sourceFileCount,
    inventoryFileCount: row.inventoryFileCount,
    totalBytes: row.totalBytes,
    registeredAt: row.registeredAt,
    lastScannedAt: row.lastScannedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toFileDto(row: DatasetManifestFileRecord): PublicDatasetFileDto {
  return {
    id: row.id,
    manifestId: row.manifestId,
    relativePath: row.relativePath,
    originalFilename: row.originalFilename,
    extension: row.extension,
    mimeType: row.mimeType,
    fileSizeBytes: row.fileSizeBytes,
    sha256: row.sha256,
    sourceCategory: row.sourceCategory,
    sourceRole: row.sourceRole,
    registrationStatus: row.registrationStatus,
    lastVerifiedAt: row.lastVerifiedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function summarizeFiles(files: PublicDatasetFileDto[]) {
  let verifiedCount = 0;
  let duplicateHashCount = 0;
  let changedCount = 0;
  let missingCount = 0;

  for (const f of files) {
    if (f.registrationStatus === "VERIFIED") verifiedCount++;
    else if (f.registrationStatus === "DUPLICATE_HASH") duplicateHashCount++;
    else if (f.registrationStatus === "CHANGED") changedCount++;
    else if (f.registrationStatus === "MISSING") missingCount++;
  }

  return {
    verifiedCount,
    duplicateHashCount,
    changedCount,
    missingCount,
  };
}

async function assertProjectExists(db: AppDatabase, projectId: string) {
  const [project] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) {
    throw new DatasetHttpError(
      `DPR project "${projectId}" was not found.`,
      404,
      "PROJECT_NOT_FOUND"
    );
  }
}

async function applyRescanInTransaction(
  db: AppDatabase,
  manifest: DatasetManifestRecord,
  scan: DatasetScanResult,
  action: "DATASET_REGISTERED" | "DATASET_RESCANNED"
): Promise<DatasetManifestDetailDto> {
  const now = new Date().toISOString();

  await db.transaction(async (tx) => {
    const existingRows = await tx
      .select()
      .from(datasetManifestFiles)
      .where(eq(datasetManifestFiles.manifestId, manifest.id));

    const existingByPath = new Map(
      existingRows.map((row) => [row.relativePath, row])
    );
    const scannedPaths = new Set(scan.files.map((f) => f.relativePath));

    let hasChanged = false;
    let hasMissing = false;

    for (const scanned of scan.files) {
      const prev = existingByPath.get(scanned.relativePath);
      if (!prev) {
        await tx.insert(datasetManifestFiles).values({
          id: randomUUID(),
          manifestId: manifest.id,
          relativePath: scanned.relativePath,
          originalFilename: scanned.originalFilename,
          extension: scanned.extension,
          mimeType: scanned.mimeType,
          fileSizeBytes: scanned.fileSizeBytes,
          sha256: scanned.sha256,
          sourceCategory: scanned.sourceCategory,
          sourceRole: scanned.sourceRole,
          registrationStatus: scanned.initialStatus,
          lastVerifiedAt: now,
          createdAt: now,
          updatedAt: now,
        });
      } else {
        const contentChanged =
          prev.sha256 !== scanned.sha256 ||
          prev.fileSizeBytes !== scanned.fileSizeBytes;
        const nextStatus: DatasetFileStatus = contentChanged
          ? "CHANGED"
          : scanned.initialStatus;
        if (contentChanged) {
          hasChanged = true;
        }
        await tx
          .update(datasetManifestFiles)
          .set({
            originalFilename: scanned.originalFilename,
            extension: scanned.extension,
            mimeType: scanned.mimeType,
            fileSizeBytes: scanned.fileSizeBytes,
            sha256: scanned.sha256,
            sourceCategory: scanned.sourceCategory,
            sourceRole: scanned.sourceRole,
            registrationStatus: nextStatus,
            lastVerifiedAt: now,
            updatedAt: now,
          })
          .where(eq(datasetManifestFiles.id, prev.id));
      }
    }

    for (const prev of existingRows) {
      if (!scannedPaths.has(prev.relativePath)) {
        hasMissing = true;
        await tx
          .update(datasetManifestFiles)
          .set({
            registrationStatus: "MISSING",
            updatedAt: now,
          })
          .where(eq(datasetManifestFiles.id, prev.id));
      }
    }

    const nextManifestStatus: DatasetManifestStatus = hasMissing
      ? "MISSING_FILES"
      : hasChanged
        ? "CHANGES_DETECTED"
        : "VERIFIED";

    await tx
      .update(datasetManifests)
      .set({
        registrationStatus: nextManifestStatus,
        totalFiles: scan.totalFiles,
        sourceFileCount: scan.sourceFileCount,
        inventoryFileCount: scan.inventoryFileCount,
        totalBytes: scan.totalBytes,
        lastScannedAt: now,
        updatedAt: now,
      })
      .where(eq(datasetManifests.id, manifest.id));

    await tx.insert(auditLogs).values({
      id: randomUUID(),
      projectId: manifest.projectId,
      entityType: "dataset_manifest",
      entityId: manifest.id,
      action,
      actor: "engineer",
      metadataJson: JSON.stringify({
        datasetRoot: manifest.datasetRoot,
        totalFiles: scan.totalFiles,
        sourceFileCount: scan.sourceFileCount,
        inventoryFileCount: scan.inventoryFileCount,
        totalBytes: scan.totalBytes,
        registrationStatus: nextManifestStatus,
      }),
      createdAt: now,
    });
  });

  return getProjectDatasetById(manifest.projectId, manifest.id, { db });
}

export async function registerProjectDataset(
  projectId: string,
  rawInput: Partial<RegisterDatasetInput>,
  deps?: DatasetServiceDeps
): Promise<{ created: boolean; detail: DatasetManifestDetailDto }> {
  const db = deps?.db ?? getDb();
  await assertProjectExists(db, projectId);

  const parsed = registerDatasetSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DatasetHttpError(
      parsed.error.issues[0]?.message ?? "Invalid dataset registration input.",
      400,
      "INVALID_DATASET_INPUT"
    );
  }

  const { relativeDatasetRoot, resolvedDatasetRoot } =
    await resolveApprovedDatasetRoot(parsed.data.datasetRoot, {
      workspaceRoot: deps?.workspaceRoot,
      approvedDataDir: deps?.approvedDataDir,
    });

  const scan = await scanDatasetDirectory(
    resolvedDatasetRoot,
    relativeDatasetRoot
  );

  const [existing] = await db
    .select()
    .from(datasetManifests)
    .where(
      and(
        eq(datasetManifests.projectId, projectId),
        eq(datasetManifests.datasetRoot, relativeDatasetRoot)
      )
    )
    .limit(1);

  if (existing) {
    const detail = await applyRescanInTransaction(
      db,
      existing,
      scan,
      "DATASET_RESCANNED"
    );
    return { created: false, detail };
  }

  const now = new Date().toISOString();
  const manifestId = randomUUID();

  await db.transaction(async (tx) => {
    await tx.insert(datasetManifests).values({
      id: manifestId,
      projectId,
      datasetName: parsed.data.datasetName,
      datasetRoot: relativeDatasetRoot,
      registrationStatus: "VERIFIED",
      totalFiles: scan.totalFiles,
      sourceFileCount: scan.sourceFileCount,
      inventoryFileCount: scan.inventoryFileCount,
      totalBytes: scan.totalBytes,
      registeredAt: now,
      lastScannedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    if (scan.files.length > 0) {
      await tx.insert(datasetManifestFiles).values(
        scan.files.map((f) => ({
          id: randomUUID(),
          manifestId,
          relativePath: f.relativePath,
          originalFilename: f.originalFilename,
          extension: f.extension,
          mimeType: f.mimeType,
          fileSizeBytes: f.fileSizeBytes,
          sha256: f.sha256,
          sourceCategory: f.sourceCategory,
          sourceRole: f.sourceRole,
          registrationStatus: f.initialStatus,
          lastVerifiedAt: now,
          createdAt: now,
          updatedAt: now,
        }))
      );
    }

    await tx.insert(auditLogs).values({
      id: randomUUID(),
      projectId,
      entityType: "dataset_manifest",
      entityId: manifestId,
      action: "DATASET_REGISTERED",
      actor: "engineer",
      metadataJson: JSON.stringify({
        datasetName: parsed.data.datasetName,
        datasetRoot: relativeDatasetRoot,
        totalFiles: scan.totalFiles,
        sourceFileCount: scan.sourceFileCount,
        inventoryFileCount: scan.inventoryFileCount,
        totalBytes: scan.totalBytes,
      }),
      createdAt: now,
    });
  });

  const detail = await getProjectDatasetById(projectId, manifestId, { db });
  return { created: true, detail };
}

export async function listProjectDatasets(
  projectId: string,
  deps?: DatasetServiceDeps
): Promise<{ projectId: string; manifests: PublicDatasetManifestDto[] }> {
  const db = deps?.db ?? getDb();
  await assertProjectExists(db, projectId);

  const rows = await db
    .select()
    .from(datasetManifests)
    .where(eq(datasetManifests.projectId, projectId))
    .orderBy(desc(datasetManifests.createdAt));

  return {
    projectId,
    manifests: rows.map(toManifestDto),
  };
}

export async function getProjectDatasetById(
  projectId: string,
  datasetId: string,
  deps?: DatasetServiceDeps
): Promise<DatasetManifestDetailDto> {
  const db = deps?.db ?? getDb();
  const [manifest] = await db
    .select()
    .from(datasetManifests)
    .where(eq(datasetManifests.id, datasetId))
    .limit(1);

  if (!manifest || manifest.projectId !== projectId) {
    throw new DatasetHttpError(
      `Dataset manifest "${datasetId}" was not found.`,
      404,
      "DATASET_MANIFEST_NOT_FOUND"
    );
  }

  const fileRows = await db
    .select()
    .from(datasetManifestFiles)
    .where(eq(datasetManifestFiles.manifestId, manifest.id))
    .orderBy(
      asc(datasetManifestFiles.sourceRole),
      asc(datasetManifestFiles.sourceCategory),
      asc(datasetManifestFiles.relativePath)
    );

  const files = fileRows.map(toFileDto);

  return {
    manifest: toManifestDto(manifest),
    files,
    summary: summarizeFiles(files),
  };
}

export async function rescanProjectDataset(
  projectId: string,
  datasetId: string,
  deps?: DatasetServiceDeps
): Promise<DatasetManifestDetailDto> {
  const db = deps?.db ?? getDb();
  const [manifest] = await db
    .select()
    .from(datasetManifests)
    .where(eq(datasetManifests.id, datasetId))
    .limit(1);

  if (!manifest || manifest.projectId !== projectId) {
    throw new DatasetHttpError(
      `Dataset manifest "${datasetId}" was not found.`,
      404,
      "DATASET_MANIFEST_NOT_FOUND"
    );
  }

  const { resolvedDatasetRoot } = await resolveApprovedDatasetRoot(
    manifest.datasetRoot,
    {
      workspaceRoot: deps?.workspaceRoot,
      approvedDataDir: deps?.approvedDataDir,
    }
  );

  const scan = await scanDatasetDirectory(
    resolvedDatasetRoot,
    manifest.datasetRoot
  );

  return applyRescanInTransaction(
    db,
    manifest,
    scan,
    "DATASET_RESCANNED"
  );
}
