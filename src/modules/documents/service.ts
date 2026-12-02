import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { and, asc, desc, eq, gt, ne, sql, type SQL } from "drizzle-orm";
import { getDb, type AppDatabase } from "@/db";
import {
  auditLogs,
  datasetManifestFiles,
  datasetManifests,
  documents,
  pages,
  projects,
  type DocumentRecord,
  type DocumentType,
  type PageRecord,
} from "@/db/schema";
import { getEnv } from "@/lib/env";
import { resolveApprovedDatasetRoot } from "@/modules/datasets/scanner";
import { createDefaultOcrAdapter, type OcrAdapter } from "./ocr/adapter";
import {
  DEFAULT_PAGE_BATCH_SIZE,
  processPdfDocument,
  type PdfDocumentMetadata,
  type PdfInputSource,
  type ProcessedPdfPage,
} from "./pdf/processor";
import type { ExtractedTable } from "./pdf/table-extractor";
import type { ListDocumentPagesQuery } from "./schemas";
import {
  createFileRangeReader,
  createStorageAdapter,
} from "./storage";
import type { FileStorageAdapter, StorageRangeReader } from "./storage/types";
import {
  signDirectUploadToken,
  verifyDirectUploadToken,
} from "./upload-token";
import {
  assertPdfMagicSignature,
  deriveDocumentTitle,
  DocumentValidationError,
  sanitizeFilename,
  validatePdfUpload,
  validatePdfUploadMetadata,
  type ValidatedPdfUpload,
} from "./validation";

export class ProjectNotFoundError extends Error {
  constructor(projectId: string) {
    super(`DPR project "${projectId}" was not found.`);
    this.name = "ProjectNotFoundError";
  }
}

export class DocumentNotFoundError extends Error {
  constructor(documentId: string) {
    super(`DPR document "${documentId}" was not found.`);
    this.name = "DocumentNotFoundError";
  }
}

export class DuplicateDocumentError extends Error {
  readonly fileName: string;

  constructor(fileName: string) {
    super(
      `Duplicate upload rejected: "${fileName}" has already been uploaded to this project.`
    );
    this.name = "DuplicateDocumentError";
    this.fileName = fileName;
  }
}

export class DocumentProcessingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocumentProcessingError";
  }
}

export class DocumentProcessingConflictError extends Error {
  constructor(documentId: string) {
    super(`DPR document "${documentId}" is currently being processed.`);
    this.name = "DocumentProcessingConflictError";
  }
}

export const DEFAULT_STALE_PROCESSING_MS = 5 * 60 * 1000;
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 30 * 1000;

const activeProcessingRuns = new Map<string, string>();

export interface DocumentServiceDeps {
  db?: AppDatabase;
  storage?: FileStorageAdapter;
  ocrAdapter?: OcrAdapter;
  maxUploadSizeBytes?: number;
  pdfProcessor?: typeof processPdfDocument;
  workspaceRoot?: string;
  approvedDataDir?: string;
  uploadTokenSecret?: string;
}

const MANIFEST_FILE_STORAGE_PREFIX = "manifest-file:";

export interface PublicDocumentDto {
  id: string;
  projectId: string;
  title: string;
  documentType: DocumentType;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  sha256Checksum: string;
  pageCount: number | null;
  tableCount: number | null;
  ingestionStatus: DocumentRecord["ingestionStatus"];
  processingStartedAt: string | null;
  processingCompletedAt: string | null;
  processingError: string | null;
  pdfMetadata: PdfDocumentMetadata | null;
  createdAt: string;
  updatedAt: string;
  pageSummary?: {
    totalStoredPages: number;
    extractedPages: number;
    needsReviewPages: number;
    ocrUnavailablePages: number;
    ocrRequiredPages: number;
    ocrCompletedPages: number;
  };
}

export interface PublicPageDto {
  id: string;
  documentId: string;
  pageNumber: number;
  sectionHeading: string | null;
  rawText: string | null;
  widthPoints: number | null;
  heightPoints: number | null;
  rotation: number | null;
  charCount: number;
  textSource: PageRecord["textSource"];
  ocrRequired: boolean;
  ocrStatus: PageRecord["ocrStatus"];
  ocrLanguage: string | null;
  ocrText: string | null;
  ocrConfidence: number | null;
  ocrError: string | null;
  tables: ExtractedTable[];
  extractionStatus: PageRecord["extractionStatus"];
  extractionMeta: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string | null;
}

function parseJsonSafe<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function toPublicDocument(
  record: DocumentRecord,
  pageSummary?: PublicDocumentDto["pageSummary"]
): PublicDocumentDto {
  return {
    id: record.id,
    projectId: record.projectId,
    title: record.title,
    documentType: record.documentType,
    fileName: record.fileName,
    mimeType: record.mimeType,
    fileSizeBytes: record.fileSizeBytes,
    sha256Checksum: record.sha256Checksum,
    pageCount: record.pageCount,
    tableCount: record.tableCount,
    ingestionStatus: record.ingestionStatus,
    processingStartedAt: record.processingStartedAt,
    processingCompletedAt: record.processingCompletedAt,
    processingError: record.processingError,
    pdfMetadata: parseJsonSafe<PdfDocumentMetadata>(record.pdfMetadataJson),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(pageSummary ? { pageSummary } : {}),
  };
}

export function toPublicPage(record: PageRecord): PublicPageDto {
  return {
    id: record.id,
    documentId: record.documentId,
    pageNumber: record.pageNumber,
    sectionHeading: record.sectionHeading,
    rawText: record.rawText,
    widthPoints: record.widthPoints,
    heightPoints: record.heightPoints,
    rotation: record.rotation,
    charCount: record.charCount,
    textSource: record.textSource,
    ocrRequired: record.ocrRequired,
    ocrStatus: record.ocrStatus,
    ocrLanguage: record.ocrLanguage,
    ocrText: record.ocrText,
    ocrConfidence: record.ocrConfidence,
    ocrError: record.ocrError,
    tables: parseJsonSafe<ExtractedTable[]>(record.tablesJson) ?? [],
    extractionStatus: record.extractionStatus,
    extractionMeta: parseJsonSafe<Record<string, unknown>>(
      record.extractionMetaJson
    ),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

async function assertProjectExists(
  projectId: string,
  db: AppDatabase
): Promise<void> {
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (rows.length === 0) {
    throw new ProjectNotFoundError(projectId);
  }
}

async function getDocumentOrThrow(
  documentId: string,
  db: AppDatabase,
  projectId?: string
): Promise<DocumentRecord> {
  const condition = projectId
    ? and(eq(documents.id, documentId), eq(documents.projectId, projectId))
    : eq(documents.id, documentId);

  const rows = await db.select().from(documents).where(condition).limit(1);
  if (rows.length === 0) {
    throw new DocumentNotFoundError(documentId);
  }
  return rows[0];
}

async function getPageSummaryForDocument(
  documentId: string,
  db: AppDatabase
): Promise<NonNullable<PublicDocumentDto["pageSummary"]>> {
  const [row] = await db
    .select({
      totalStoredPages: sql<number>`count(*)`,
      extractedPages: sql<number>`coalesce(sum(case when ${pages.extractionStatus} = 'EXTRACTED' then 1 else 0 end), 0)`,
      needsReviewPages: sql<number>`coalesce(sum(case when ${pages.extractionStatus} = 'NEEDS_REVIEW' then 1 else 0 end), 0)`,
      ocrUnavailablePages: sql<number>`coalesce(sum(case when ${pages.ocrStatus} = 'OCR_UNAVAILABLE' then 1 else 0 end), 0)`,
      ocrRequiredPages: sql<number>`coalesce(sum(case when ${pages.ocrRequired} = 1 then 1 else 0 end), 0)`,
      ocrCompletedPages: sql<number>`coalesce(sum(case when ${pages.ocrStatus} = 'OCR_COMPLETED' then 1 else 0 end), 0)`,
    })
    .from(pages)
    .where(eq(pages.documentId, documentId));

  return {
    totalStoredPages: Number(row?.totalStoredPages ?? 0),
    extractedPages: Number(row?.extractedPages ?? 0),
    needsReviewPages: Number(row?.needsReviewPages ?? 0),
    ocrUnavailablePages: Number(row?.ocrUnavailablePages ?? 0),
    ocrRequiredPages: Number(row?.ocrRequiredPages ?? 0),
    ocrCompletedPages: Number(row?.ocrCompletedPages ?? 0),
  };
}

async function resolveManifestPdfFilePath(
  manifestFileId: string,
  projectId: string,
  db: AppDatabase,
  deps: Pick<DocumentServiceDeps, "workspaceRoot" | "approvedDataDir">
): Promise<{
  filePath: string;
  manifestFile: typeof datasetManifestFiles.$inferSelect;
}> {
  const rows = await db
    .select({
      file: datasetManifestFiles,
      manifest: datasetManifests,
    })
    .from(datasetManifestFiles)
    .innerJoin(
      datasetManifests,
      eq(datasetManifestFiles.manifestId, datasetManifests.id)
    )
    .where(
      and(
        eq(datasetManifestFiles.id, manifestFileId),
        eq(datasetManifests.projectId, projectId)
      )
    )
    .limit(1);

  if (rows.length === 0) {
    throw new DocumentNotFoundError(manifestFileId);
  }

  const { file, manifest } = rows[0];
  if (file.extension.toLowerCase() !== ".pdf") {
    throw new DocumentValidationError(
      `Manifest file "${file.originalFilename}" is not a PDF document.`,
      415,
      "UNSUPPORTED_MEDIA_TYPE"
    );
  }

  const rootCheck = await resolveApprovedDatasetRoot(manifest.datasetRoot, {
    workspaceRoot: deps.workspaceRoot,
    approvedDataDir: deps.approvedDataDir,
  });

  const candidatePath = path.resolve(
    rootCheck.resolvedDatasetRoot,
    file.relativePath
  );
  const rel = path.relative(rootCheck.resolvedDatasetRoot, candidatePath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new DocumentValidationError(
      "Manifest file path escapes approved dataset directory.",
      400,
      "UNSAFE_PATH"
    );
  }

  const targetStat = await lstat(candidatePath);
  if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
    throw new DocumentValidationError(
      "Manifest file must be a regular file (symlinks rejected).",
      400,
      "UNSAFE_FILE"
    );
  }

  const targetReal = await realpath(candidatePath);
  const realRel = path.relative(rootCheck.resolvedDatasetRoot, targetReal);
  if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) {
    throw new DocumentValidationError(
      "Manifest file realpath escapes approved dataset directory.",
      400,
      "UNSAFE_PATH"
    );
  }

  return { filePath: targetReal, manifestFile: file };
}

async function streamVerifyLocalPdfFile(
  filePath: string,
  safeFileName: string
): Promise<{ fileSizeBytes: number; sha256Checksum: string }> {
  const fileInfo = await stat(filePath);
  if (fileInfo.size === 0) {
    throw new DocumentValidationError(
      `File "${safeFileName}" is empty (0 bytes).`,
      400,
      "EMPTY_FILE"
    );
  }

  const handle = await open(filePath, "r");
  try {
    const headLen = Math.min(1024, fileInfo.size);
    const headBuf = Buffer.allocUnsafe(headLen);
    const { bytesRead: headRead } = await handle.read(headBuf, 0, headLen, 0);
    const trimmedHeader = headBuf
      .subarray(0, headRead)
      .toString("latin1")
      .replace(/^\uFEFF/, "")
      .trimStart();

    if (!trimmedHeader.startsWith("%PDF-")) {
      throw new DocumentValidationError(
        `File "${safeFileName}" does not have a valid PDF signature (%PDF-).`,
        415,
        "INVALID_PDF_SIGNATURE"
      );
    }

    const tailLen = Math.min(2048, fileInfo.size);
    const tailOffset = Math.max(0, fileInfo.size - tailLen);
    const tailBuf = Buffer.allocUnsafe(tailLen);
    const { bytesRead: tailRead } = await handle.read(
      tailBuf,
      0,
      tailLen,
      tailOffset
    );
    if (!tailBuf.subarray(0, tailRead).toString("latin1").includes("%%EOF")) {
      throw new DocumentValidationError(
        `File "${safeFileName}" appears corrupted or truncated (missing %%EOF trailer).`,
        400,
        "CORRUPTED_PDF"
      );
    }
  } finally {
    await handle.close();
  }

  const sha256Checksum = await new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });

  return { fileSizeBytes: fileInfo.size, sha256Checksum };
}

export async function registerManifestPdfDocument(
  params: {
    projectId: string;
    manifestFileId: string;
    documentType: DocumentType;
    title?: string;
  },
  deps: DocumentServiceDeps = {}
): Promise<PublicDocumentDto> {
  const db = deps.db ?? getDb();
  await assertProjectExists(params.projectId, db);

  const { filePath, manifestFile } = await resolveManifestPdfFilePath(
    params.manifestFileId,
    params.projectId,
    db,
    deps
  );

  const safeFileName = sanitizeFilename(manifestFile.originalFilename);
  const { fileSizeBytes, sha256Checksum } = await streamVerifyLocalPdfFile(
    filePath,
    safeFileName
  );

  if (sha256Checksum !== manifestFile.sha256.toLowerCase()) {
    throw new DocumentValidationError(
      `Manifest checksum mismatch for "${safeFileName}". Rescan dataset manifest before registering.`,
      409,
      "MANIFEST_CHECKSUM_MISMATCH"
    );
  }

  const existingDocs = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.projectId, params.projectId),
        eq(documents.sha256Checksum, sha256Checksum)
      )
    )
    .limit(1);

  if (existingDocs.length > 0) {
    throw new DuplicateDocumentError(safeFileName);
  }

  const now = new Date().toISOString();
  const id = randomUUID();
  const storageKey = `${MANIFEST_FILE_STORAGE_PREFIX}${manifestFile.id}`;
  const title = deriveDocumentTitle(safeFileName, params.title);

  const [created] = await db.transaction(async (tx) => {
    const [doc] = await tx
      .insert(documents)
      .values({
        id,
        projectId: params.projectId,
        title,
        documentType: params.documentType,
        fileName: safeFileName,
        storageKey,
        mimeType: "application/pdf",
        fileSizeBytes,
        sha256Checksum,
        ingestionStatus: "PENDING",
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await tx.insert(auditLogs).values({
      id: randomUUID(),
      projectId: params.projectId,
      entityType: "document",
      entityId: doc.id,
      action: "DOCUMENT_UPLOADED",
      actor: "system",
      metadataJson: JSON.stringify({
        fileName: doc.fileName,
        documentType: doc.documentType,
        fileSizeBytes: doc.fileSizeBytes,
        sha256Checksum: doc.sha256Checksum,
        sourceMode: "manifest-range",
        manifestFileId: manifestFile.id,
      }),
      createdAt: now,
    });

    return [doc];
  });

  return toPublicDocument(created);
}

export async function uploadDocumentsToProject(
  params: {
    projectId: string;
    documentType: DocumentType;
    title?: string;
    files: Array<{
      name: string;
      type: string;
      buffer: Buffer;
    }>;
  },
  deps: DocumentServiceDeps = {}
): Promise<PublicDocumentDto[]> {
  const db = deps.db ?? getDb();
  const storage = deps.storage ?? createStorageAdapter();
  const maxUploadSizeBytes =
    deps.maxUploadSizeBytes ?? getEnv().MAX_UPLOAD_SIZE_BYTES;

  if (params.files.length === 0) {
    throw new DocumentValidationError(
      "At least one PDF file is required.",
      400,
      "NO_FILES"
    );
  }

  await assertProjectExists(params.projectId, db);

  // Validate all uploaded files up front so invalid batches write zero files.
  const validated: ValidatedPdfUpload[] = params.files.map((file, index) =>
    validatePdfUpload({
      rawFileName: file.name,
      declaredMimeType: file.type,
      buffer: file.buffer,
      maxUploadSizeBytes,
      explicitTitle:
        params.files.length === 1 && index === 0 ? params.title : undefined,
    })
  );

  // Reject duplicate files within the same batch.
  const batchChecksums = new Set<string>();
  for (const item of validated) {
    if (batchChecksums.has(item.sha256Checksum)) {
      throw new DuplicateDocumentError(item.safeFileName);
    }
    batchChecksums.add(item.sha256Checksum);
  }

  // Reject files already uploaded to this project by SHA-256 checksum.
  const existingDocs = await db
    .select({ sha256Checksum: documents.sha256Checksum })
    .from(documents)
    .where(eq(documents.projectId, params.projectId));

  const existingChecksums = new Set(existingDocs.map((d) => d.sha256Checksum));
  for (const item of validated) {
    if (existingChecksums.has(item.sha256Checksum)) {
      throw new DuplicateDocumentError(item.safeFileName);
    }
  }

  const storedKeys: string[] = [];
  const preparedRecords: Array<{
    id: string;
    storageKey: string;
    upload: ValidatedPdfUpload;
  }> = [];

  try {
    for (const item of validated) {
      const id = randomUUID();
      const storageKey = `projects/${params.projectId}/${id}.pdf`;
      await storage.put(storageKey, item.buffer);
      storedKeys.push(storageKey);
      preparedRecords.push({ id, storageKey, upload: item });
    }

    const now = new Date().toISOString();
    const createdRecords = await db.transaction(async (tx) => {
      const inserted: DocumentRecord[] = [];

      for (const entry of preparedRecords) {
        const [doc] = await tx
          .insert(documents)
          .values({
            id: entry.id,
            projectId: params.projectId,
            title: entry.upload.title,
            documentType: params.documentType,
            fileName: entry.upload.safeFileName,
            storageKey: entry.storageKey,
            mimeType: entry.upload.mimeType,
            fileSizeBytes: entry.upload.fileSizeBytes,
            sha256Checksum: entry.upload.sha256Checksum,
            ingestionStatus: "PENDING",
            createdAt: now,
            updatedAt: now,
          })
          .returning();

        await tx.insert(auditLogs).values({
          id: randomUUID(),
          projectId: params.projectId,
          entityType: "document",
          entityId: doc.id,
          action: "DOCUMENT_UPLOADED",
          actor: "system",
          metadataJson: JSON.stringify({
            fileName: doc.fileName,
            documentType: doc.documentType,
            fileSizeBytes: doc.fileSizeBytes,
            sha256Checksum: doc.sha256Checksum,
          }),
          createdAt: now,
        });

        inserted.push(doc);
      }

      return inserted;
    });

    return createdRecords.map((record) => toPublicDocument(record));
  } catch (error) {
    // Roll back any written files so failed uploads leave zero orphaned files.
    await Promise.all(
      storedKeys.map((key) => storage.delete(key).catch(() => {}))
    );

    if (
      error instanceof Error &&
      error.message
        .toLowerCase()
        .includes("unique constraint failed: documents.project_id")
    ) {
      throw new DuplicateDocumentError(validated[0]?.safeFileName ?? "document");
    }

    throw error;
  }
}

export async function listProjectDocuments(
  projectId: string,
  deps: DocumentServiceDeps = {}
): Promise<{
  documents: PublicDocumentDto[];
  total: number;
}> {
  const db = deps.db ?? getDb();
  await assertProjectExists(projectId, db);

  const rows = await db
    .select()
    .from(documents)
    .where(eq(documents.projectId, projectId))
    .orderBy(desc(documents.createdAt));

  const enriched = await Promise.all(
    rows.map(async (doc) => {
      const summary = await getPageSummaryForDocument(doc.id, db);
      return toPublicDocument(doc, summary);
    })
  );

  return {
    documents: enriched,
    total: enriched.length,
  };
}

export async function getDocumentDetails(
  documentId: string,
  options: { projectId?: string } = {},
  deps: DocumentServiceDeps = {}
): Promise<PublicDocumentDto> {
  const db = deps.db ?? getDb();
  const doc = await getDocumentOrThrow(documentId, db, options.projectId);
  const summary = await getPageSummaryForDocument(doc.id, db);
  return toPublicDocument(doc, summary);
}

export async function getDocumentPages(
  documentId: string,
  query: Partial<ListDocumentPagesQuery> = {},
  deps: DocumentServiceDeps = {}
): Promise<{
  document: PublicDocumentDto;
  pages: PublicPageDto[];
  total: number;
}> {
  const db = deps.db ?? getDb();
  const doc = await getDocumentOrThrow(documentId, db, query.projectId);

  const conditions: SQL[] = [eq(pages.documentId, doc.id)];
  if (query.pageNumber !== undefined) {
    conditions.push(eq(pages.pageNumber, query.pageNumber));
  }
  if (query.ocrStatus !== undefined) {
    conditions.push(eq(pages.ocrStatus, query.ocrStatus));
  }
  if (query.hasTables === true) {
    conditions.push(
      sql`${pages.tablesJson} IS NOT NULL AND ${pages.tablesJson} != '[]'`
    );
  } else if (query.hasTables === false) {
    conditions.push(
      sql`(${pages.tablesJson} IS NULL OR ${pages.tablesJson} = '[]')`
    );
  }

  const whereClause = and(...conditions);
  const limit = query.limit ?? 50;
  const offset = query.offset ?? 0;

  const [rows, countRows, summary] = await Promise.all([
    db
      .select()
      .from(pages)
      .where(whereClause)
      .orderBy(asc(pages.pageNumber))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)` })
      .from(pages)
      .where(whereClause),
    getPageSummaryForDocument(doc.id, db),
  ]);

  return {
    document: toPublicDocument(doc, summary),
    pages: rows.map(toPublicPage),
    total: Number(countRows[0]?.count ?? 0),
  };
}

function isProcessingHeartbeatFresh(
  record: Pick<DocumentRecord, "updatedAt" | "processingStartedAt" | "createdAt">,
  nowMs: number,
  staleThresholdMs: number
): boolean {
  const rawTimestamp =
    record.updatedAt ?? record.processingStartedAt ?? record.createdAt;
  const parsedMs = Date.parse(rawTimestamp);
  return Number.isFinite(parsedMs) && nowMs - parsedMs < staleThresholdMs;
}

async function upsertProcessedPageBatch(
  tx: Parameters<Parameters<AppDatabase["transaction"]>[0]>[0],
  documentId: string,
  batch: ProcessedPdfPage[],
  timestamp: string
): Promise<void> {
  for (const page of batch) {
    const pageId = randomUUID();
    await tx
      .insert(pages)
      .values({
        id: pageId,
        documentId,
        pageNumber: page.pageNumber,
        sectionHeading: page.sectionHeading,
        rawText: page.rawText,
        widthPoints: page.widthPoints,
        heightPoints: page.heightPoints,
        rotation: page.rotation,
        charCount: page.charCount,
        textSource: page.textSource,
        ocrRequired: page.ocrRequired,
        ocrStatus: page.ocrStatus,
        ocrLanguage: page.ocrLanguage,
        ocrText: page.ocrText,
        ocrConfidence: page.ocrConfidence,
        ocrError: page.ocrError,
        tablesJson: JSON.stringify(page.tables),
        extractionMetaJson: JSON.stringify(page.extractionMeta),
        extractionStatus: page.extractionStatus,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .onConflictDoUpdate({
        target: [pages.documentId, pages.pageNumber],
        set: {
          sectionHeading: page.sectionHeading,
          rawText: page.rawText,
          widthPoints: page.widthPoints,
          heightPoints: page.heightPoints,
          rotation: page.rotation,
          charCount: page.charCount,
          textSource: page.textSource,
          ocrRequired: page.ocrRequired,
          ocrStatus: page.ocrStatus,
          ocrLanguage: page.ocrLanguage,
          ocrText: page.ocrText,
          ocrConfidence: page.ocrConfidence,
          ocrError: page.ocrError,
          tablesJson: JSON.stringify(page.tables),
          extractionMetaJson: JSON.stringify(page.extractionMeta),
          extractionStatus: page.extractionStatus,
          updatedAt: timestamp,
        },
      });
  }
}

export async function recoverStaleProcessingDocuments(
  options: {
    projectId?: string;
    staleThresholdMs?: number;
    now?: () => Date;
  } = {},
  deps: Pick<DocumentServiceDeps, "db"> = {}
): Promise<{ recoveredDocumentIds: string[] }> {
  const db = deps.db ?? getDb();
  const nowFn = options.now ?? (() => new Date());
  const nowMs = nowFn().getTime();
  const failedAt = new Date(nowMs).toISOString();
  const staleThresholdMs =
    options.staleThresholdMs ?? DEFAULT_STALE_PROCESSING_MS;

  const condition = options.projectId
    ? and(
        eq(documents.ingestionStatus, "PROCESSING"),
        eq(documents.projectId, options.projectId)
      )
    : eq(documents.ingestionStatus, "PROCESSING");

  const candidates = await db.select().from(documents).where(condition);
  const recoveredDocumentIds: string[] = [];

  for (const candidate of candidates) {
    if (activeProcessingRuns.has(candidate.id)) {
      continue;
    }
    if (isProcessingHeartbeatFresh(candidate, nowMs, staleThresholdMs)) {
      continue;
    }

    const reason =
      "Recovered stale PROCESSING state after missing heartbeat beyond threshold.";
    const updated = await db.transaction(async (tx) => {
      const rows = await tx
        .update(documents)
        .set({
          ingestionStatus: "FAILED",
          processingCompletedAt: failedAt,
          processingError: reason,
          updatedAt: failedAt,
        })
        .where(
          and(
            eq(documents.id, candidate.id),
            eq(documents.ingestionStatus, "PROCESSING"),
            eq(documents.updatedAt, candidate.updatedAt)
          )
        )
        .returning({ id: documents.id });

      if (rows.length > 0) {
        await tx.insert(auditLogs).values({
          id: randomUUID(),
          projectId: candidate.projectId,
          entityType: "document",
          entityId: candidate.id,
          action: "DOCUMENT_STALE_PROCESSING_RECOVERED",
          actor: "system",
          metadataJson: JSON.stringify({
            previousUpdatedAt: candidate.updatedAt,
            reason,
          }),
          createdAt: failedAt,
        });
      }

      return rows;
    });

    if (updated.length > 0) {
      recoveredDocumentIds.push(candidate.id);
    }
  }

  return { recoveredDocumentIds };
}

export async function processDocumentById(
  documentId: string,
  options: {
    projectId?: string;
    staleThresholdMs?: number;
    heartbeatIntervalMs?: number;
    pageBatchSize?: number;
    maxTableExtractionRuns?: number;
    now?: () => Date;
  } = {},
  deps: DocumentServiceDeps = {}
): Promise<PublicDocumentDto> {
  const db = deps.db ?? getDb();
  const storage = deps.storage ?? createStorageAdapter();
  const ocrAdapter = deps.ocrAdapter ?? createDefaultOcrAdapter();
  const pdfProcessor = deps.pdfProcessor ?? processPdfDocument;
  const nowFn = options.now ?? (() => new Date());
  const staleThresholdMs =
    options.staleThresholdMs ?? DEFAULT_STALE_PROCESSING_MS;
  const heartbeatIntervalMs =
    options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const pageBatchSize = options.pageBatchSize ?? DEFAULT_PAGE_BATCH_SIZE;

  const doc = await getDocumentOrThrow(documentId, db, options.projectId);
  if (activeProcessingRuns.has(doc.id)) {
    throw new DocumentProcessingConflictError(doc.id);
  }

  const nowMs = nowFn().getTime();
  const startedAt = new Date(nowMs).toISOString();
  let recoveredStale = false;

  if (doc.ingestionStatus === "PROCESSING") {
    if (isProcessingHeartbeatFresh(doc, nowMs, staleThresholdMs)) {
      throw new DocumentProcessingConflictError(doc.id);
    }

    const claimed = await db
      .update(documents)
      .set({
        ingestionStatus: "PROCESSING",
        processingStartedAt: startedAt,
        processingError: null,
        updatedAt: startedAt,
      })
      .where(
        and(
          eq(documents.id, doc.id),
          eq(documents.ingestionStatus, "PROCESSING"),
          eq(documents.updatedAt, doc.updatedAt)
        )
      )
      .returning({ id: documents.id });

    if (claimed.length === 0) {
      throw new DocumentProcessingConflictError(doc.id);
    }
    recoveredStale = true;
  } else {
    const claimed = await db
      .update(documents)
      .set({
        ingestionStatus: "PROCESSING",
        processingStartedAt: startedAt,
        processingError: null,
        updatedAt: startedAt,
      })
      .where(
        and(
          eq(documents.id, doc.id),
          ne(documents.ingestionStatus, "PROCESSING")
        )
      )
      .returning({ id: documents.id });

    if (claimed.length === 0) {
      throw new DocumentProcessingConflictError(doc.id);
    }
  }

  const runToken = randomUUID();
  activeProcessingRuns.set(doc.id, runToken);

  if (recoveredStale) {
    await db.insert(auditLogs).values({
      id: randomUUID(),
      projectId: doc.projectId,
      entityType: "document",
      entityId: doc.id,
      action: "DOCUMENT_STALE_PROCESSING_RECOVERED",
      actor: "system",
      metadataJson: JSON.stringify({
        previousUpdatedAt: doc.updatedAt,
      }),
      createdAt: startedAt,
    });
  }

  let heartbeatQueue = Promise.resolve();
  const writeHeartbeat = () => {
    if (activeProcessingRuns.get(doc.id) !== runToken) {
      return Promise.resolve();
    }
    heartbeatQueue = heartbeatQueue
      .then(async () => {
        if (activeProcessingRuns.get(doc.id) !== runToken) {
          return;
        }
        const beatAt = nowFn().toISOString();
        const beatRows = await db
          .update(documents)
          .set({ updatedAt: beatAt })
          .where(
            and(
              eq(documents.id, doc.id),
              eq(documents.ingestionStatus, "PROCESSING"),
              eq(documents.processingStartedAt, startedAt)
            )
          )
          .returning({ id: documents.id });
        if (beatRows.length === 0 && activeProcessingRuns.get(doc.id) === runToken) {
          activeProcessingRuns.delete(doc.id);
        }
      })
      .catch(() => {});
    return heartbeatQueue;
  };

  const heartbeatTimer =
    heartbeatIntervalMs > 0
      ? setInterval(() => {
          void writeHeartbeat();
        }, heartbeatIntervalMs)
      : null;
  heartbeatTimer?.unref?.();

  let persistedViaBatches = false;
  let rangeReader: StorageRangeReader | null = null;

  try {
    let inputSource: PdfInputSource;
    if (doc.storageKey.startsWith(MANIFEST_FILE_STORAGE_PREFIX)) {
      const manifestFileId = doc.storageKey.slice(
        MANIFEST_FILE_STORAGE_PREFIX.length
      );
      const { filePath } = await resolveManifestPdfFilePath(
        manifestFileId,
        doc.projectId,
        db,
        deps
      );
      rangeReader = await createFileRangeReader(filePath);
      inputSource = { rangeReader };
    } else if (storage.openRangeReader) {
      rangeReader = await storage.openRangeReader(doc.storageKey);
      inputSource = { rangeReader };
    } else {
      inputSource = await storage.read(doc.storageKey);
    }

    const processed = await pdfProcessor(inputSource, {
      ocrAdapter,
      pageBatchSize,
      maxTableExtractionRuns: options.maxTableExtractionRuns,
      onHeartbeat: writeHeartbeat,
      onBatch: async (batch) => {
        if (batch.length === 0) return;
        const batchAt = nowFn().toISOString();
        await db.transaction(async (tx) => {
          const leaseRows = await tx
            .update(documents)
            .set({ updatedAt: batchAt })
            .where(
              and(
                eq(documents.id, doc.id),
                eq(documents.ingestionStatus, "PROCESSING"),
                eq(documents.processingStartedAt, startedAt)
              )
            )
            .returning({ id: documents.id });
          if (leaseRows.length === 0) {
            throw new DocumentProcessingConflictError(doc.id);
          }
          await upsertProcessedPageBatch(tx, doc.id, batch, batchAt);
        });
        persistedViaBatches = true;
      },
    });
    const completedAt = nowFn().toISOString();

    const updatedDoc = await db.transaction(async (tx) => {
      const leaseCheck = await tx
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(
            eq(documents.id, doc.id),
            eq(documents.ingestionStatus, "PROCESSING"),
            eq(documents.processingStartedAt, startedAt)
          )
        )
        .limit(1);

      if (leaseCheck.length === 0) {
        throw new DocumentProcessingConflictError(doc.id);
      }

      if (!persistedViaBatches && processed.pages.length > 0) {
        await upsertProcessedPageBatch(tx, doc.id, processed.pages, completedAt);
      }

      // Clean up any stale page numbers if a document was replaced/shortened.
      await tx
        .delete(pages)
        .where(
          and(
            eq(pages.documentId, doc.id),
            gt(pages.pageNumber, processed.pageCount)
          )
        );

      const [persistedCountRow] = await tx
        .select({ count: sql<number>`count(*)` })
        .from(pages)
        .where(eq(pages.documentId, doc.id));
      const persistedPageCount = Number(persistedCountRow?.count ?? 0);

      if (persistedPageCount !== processed.pageCount) {
        throw new Error(
          `Incomplete page persistence for document "${doc.id}": expected ${processed.pageCount} pages, found ${persistedPageCount}.`
        );
      }

      const claimedFinal = await tx
        .update(documents)
        .set({
          pageCount: processed.pageCount,
          tableCount: processed.totalTables,
          ingestionStatus: "PARSED",
          processingCompletedAt: completedAt,
          processingError: null,
          pdfMetadataJson: JSON.stringify(processed.metadata),
          updatedAt: completedAt,
        })
        .where(
          and(
            eq(documents.id, doc.id),
            eq(documents.ingestionStatus, "PROCESSING"),
            eq(documents.processingStartedAt, startedAt)
          )
        )
        .returning();

      if (claimedFinal.length === 0) {
        throw new DocumentProcessingConflictError(doc.id);
      }
      const nextDoc = claimedFinal[0];

      await tx.insert(auditLogs).values({
        id: randomUUID(),
        projectId: doc.projectId,
        entityType: "document",
        entityId: doc.id,
        action: "DOCUMENT_PROCESSED",
        actor: "system",
        metadataJson: JSON.stringify({
          pageCount: processed.pageCount,
          totalTables: processed.totalTables,
          ocrRequiredPages: processed.pages.filter((p) => p.ocrRequired).length,
        }),
        createdAt: completedAt,
      });

      return nextDoc;
    });

    const summary = await getPageSummaryForDocument(doc.id, db);
    return toPublicDocument(updatedDoc, summary);
  } catch (error) {
    if (error instanceof DocumentProcessingConflictError) {
      throw error;
    }

    const failedAt = nowFn().toISOString();
    const message =
      error instanceof Error ? error.message : "PDF processing failed.";

    const failedClaimed = await db.transaction(async (tx) => {
      const updatedRows = await tx
        .update(documents)
        .set({
          ingestionStatus: "FAILED",
          processingCompletedAt: failedAt,
          processingError: message,
          updatedAt: failedAt,
        })
        .where(
          and(
            eq(documents.id, doc.id),
            eq(documents.ingestionStatus, "PROCESSING"),
            eq(documents.processingStartedAt, startedAt)
          )
        )
        .returning({ id: documents.id });

      if (updatedRows.length > 0) {
        await tx.insert(auditLogs).values({
          id: randomUUID(),
          projectId: doc.projectId,
          entityType: "document",
          entityId: doc.id,
          action: "DOCUMENT_PROCESSING_FAILED",
          actor: "system",
          metadataJson: JSON.stringify({ error: message }),
          createdAt: failedAt,
        });
      }

      return updatedRows.length > 0;
    });

    if (!failedClaimed) {
      throw new DocumentProcessingConflictError(doc.id);
    }

    throw new DocumentProcessingError(message);
  } finally {
    if (rangeReader) {
      await rangeReader.close().catch(() => {});
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
    }
    await heartbeatQueue.catch(() => {});
    if (activeProcessingRuns.get(doc.id) === runToken) {
      activeProcessingRuns.delete(doc.id);
    }
  }
}

export async function getDocumentFileBuffer(
  documentId: string,
  options: { projectId?: string } = {},
  deps: DocumentServiceDeps = {}
): Promise<{
  document: PublicDocumentDto;
  buffer: Buffer;
}> {
  const db = deps.db ?? getDb();
  const storage = deps.storage ?? createStorageAdapter();
  const doc = await getDocumentOrThrow(documentId, db, options.projectId);
  if (doc.storageKey.startsWith(MANIFEST_FILE_STORAGE_PREFIX)) {
    throw new DocumentValidationError(
      "Direct full-buffer download is disabled for manifest-referenced large PDFs.",
      413,
      "RANGE_ONLY_DOCUMENT"
    );
  }
  const buffer = await storage.read(doc.storageKey);

  return {
    document: toPublicDocument(doc),
    buffer,
  };
}

export async function deleteDocumentById(
  documentId: string,
  options: { projectId?: string } = {},
  deps: DocumentServiceDeps = {}
): Promise<{ deletedId: string; fileName: string }> {
  const db = deps.db ?? getDb();
  const storage = deps.storage ?? createStorageAdapter();
  const doc = await getDocumentOrThrow(documentId, db, options.projectId);
  const now = new Date().toISOString();

  await db.transaction(async (tx) => {
    await tx.delete(documents).where(eq(documents.id, doc.id));

    await tx.insert(auditLogs).values({
      id: randomUUID(),
      projectId: doc.projectId,
      entityType: "document",
      entityId: doc.id,
      action: "DOCUMENT_DELETED",
      actor: "system",
      metadataJson: JSON.stringify({
        fileName: doc.fileName,
        sha256Checksum: doc.sha256Checksum,
      }),
      createdAt: now,
    });
  });

  if (!doc.storageKey.startsWith(MANIFEST_FILE_STORAGE_PREFIX)) {
    await storage.delete(doc.storageKey);
  }

  return {
    deletedId: doc.id,
    fileName: doc.fileName,
  };
}

export type DirectUploadInitResult =
  | {
      mode: "local";
      uploadEndpoint: string;
      maxUploadSizeBytes: number;
    }
  | {
      mode: "s3";
      uploadId: string;
      uploadUrl: string;
      method: "PUT";
      headers: Record<string, string>;
      expiresAt: string;
      uploadToken: string;
      maxUploadSizeBytes: number;
    };

export async function initDirectDocumentUpload(
  params: {
    projectId: string;
    documentType: DocumentType;
    title?: string;
    fileName: string;
    contentType: string;
    fileSizeBytes: number;
  },
  deps: DocumentServiceDeps = {}
): Promise<DirectUploadInitResult> {
  const db = deps.db ?? getDb();
  const storage = deps.storage ?? createStorageAdapter();
  const maxUploadSizeBytes =
    deps.maxUploadSizeBytes ?? getEnv().MAX_UPLOAD_SIZE_BYTES;

  await assertProjectExists(params.projectId, db);

  const meta = validatePdfUploadMetadata({
    rawFileName: params.fileName,
    declaredMimeType: params.contentType,
    fileSizeBytes: params.fileSizeBytes,
    maxUploadSizeBytes,
    explicitTitle: params.title,
  });

  if (!storage.createPresignedUploadUrl) {
    return {
      mode: "local",
      uploadEndpoint: `/api/projects/${params.projectId}/documents`,
      maxUploadSizeBytes,
    };
  }

  const uploadId = randomUUID();
  const storageKey = `projects/${params.projectId}/${uploadId}.pdf`;
  const expiresInSeconds = 300;

  const presigned = await storage.createPresignedUploadUrl({
    storageKey,
    contentType: meta.mimeType,
    contentLength: meta.fileSizeBytes,
    expiresInSeconds,
  });

  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
  const uploadToken = signDirectUploadToken(
    {
      v: 1,
      uploadId,
      projectId: params.projectId,
      storageKey,
      fileName: meta.safeFileName,
      title: meta.title,
      documentType: params.documentType,
      expectedSizeBytes: meta.fileSizeBytes,
      expectedContentType: meta.mimeType,
      exp,
    },
    deps.uploadTokenSecret
  );

  return {
    mode: "s3",
    uploadId,
    uploadUrl: presigned.url,
    method: presigned.method,
    headers: presigned.headers,
    expiresAt: presigned.expiresAt,
    uploadToken,
    maxUploadSizeBytes,
  };
}

const STREAM_CHECKSUM_MAX_BYTES = 10 * 1024 * 1024;
const STREAM_CHECKSUM_CHUNK_BYTES = 1024 * 1024;

export async function completeDirectDocumentUpload(
  params: {
    projectId: string;
    uploadToken: string;
  },
  deps: DocumentServiceDeps = {}
): Promise<{ document: PublicDocumentDto; deduplicated: boolean }> {
  const db = deps.db ?? getDb();
  const storage = deps.storage ?? createStorageAdapter();
  const maxUploadSizeBytes =
    deps.maxUploadSizeBytes ?? getEnv().MAX_UPLOAD_SIZE_BYTES;

  await assertProjectExists(params.projectId, db);

  const tokenPayload = verifyDirectUploadToken(params.uploadToken, {
    secretOverride: deps.uploadTokenSecret,
  });
  if (!tokenPayload) {
    throw new DocumentValidationError(
      "Invalid or expired uploadToken.",
      400,
      "INVALID_UPLOAD_TOKEN"
    );
  }

  if (tokenPayload.projectId !== params.projectId) {
    throw new DocumentValidationError(
      "Upload token does not belong to the requested project.",
      403,
      "CROSS_PROJECT_UPLOAD_FORBIDDEN"
    );
  }

  // Idempotent retry handling: return existing document if already completed.
  const [existingById] = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.id, tokenPayload.uploadId),
        eq(documents.projectId, params.projectId)
      )
    )
    .limit(1);

  if (existingById) {
    return {
      document: toPublicDocument(existingById),
      deduplicated: true,
    };
  }

  if (!storage.stat) {
    throw new DocumentValidationError(
      "Configured storage adapter does not support object verification.",
      500,
      "STORAGE_STAT_UNSUPPORTED"
    );
  }

  const stat = await storage.stat(tokenPayload.storageKey);

  if (stat.sizeBytes <= 0) {
    throw new DocumentValidationError(
      "Uploaded object is empty (0 bytes).",
      400,
      "EMPTY_FILE"
    );
  }

  if (stat.sizeBytes > maxUploadSizeBytes) {
    throw new DocumentValidationError(
      `Uploaded object exceeds maximum allowed size (${maxUploadSizeBytes} bytes).`,
      413,
      "FILE_TOO_LARGE"
    );
  }

  if (stat.sizeBytes !== tokenPayload.expectedSizeBytes) {
    throw new DocumentValidationError(
      "Uploaded object size does not match initialized upload metadata.",
      422,
      "UPLOAD_SIZE_MISMATCH"
    );
  }

  if (stat.contentType) {
    const normalizedType = stat.contentType.split(";")[0].trim().toLowerCase();
    if (
      normalizedType !== "application/pdf" &&
      normalizedType !== "application/octet-stream"
    ) {
      throw new DocumentValidationError(
        `Uploaded object has unsupported Content-Type "${stat.contentType}".`,
        415,
        "UNSUPPORTED_MEDIA_TYPE"
      );
    }
  }

  let sha256Checksum: string;
  if (storage.openRangeReader) {
    const reader = await storage.openRangeReader(tokenPayload.storageKey);
    try {
      const headerEnd = Math.min(64, stat.sizeBytes);
      const headerBytes = await reader.readRange(0, headerEnd);
      assertPdfMagicSignature(headerBytes, tokenPayload.fileName);

      if (stat.sizeBytes <= STREAM_CHECKSUM_MAX_BYTES) {
        const hasher = createHash("sha256");
        hasher.update(headerBytes);
        for (
          let offset = headerEnd;
          offset < stat.sizeBytes;
          offset += STREAM_CHECKSUM_CHUNK_BYTES
        ) {
          const end = Math.min(offset + STREAM_CHECKSUM_CHUNK_BYTES, stat.sizeBytes);
          const chunk = await reader.readRange(offset, end);
          hasher.update(chunk);
        }
        sha256Checksum = hasher.digest("hex");
      } else {
        sha256Checksum = createHash("sha256")
          .update(
            `s3-object:${tokenPayload.storageKey}:${stat.sizeBytes}:${stat.etag ?? tokenPayload.uploadId}`
          )
          .digest("hex");
      }
    } finally {
      await reader.close();
    }
  } else {
    sha256Checksum = createHash("sha256")
      .update(
        `s3-object:${tokenPayload.storageKey}:${stat.sizeBytes}:${stat.etag ?? tokenPayload.uploadId}`
      )
      .digest("hex");
  }

  // Reject duplicate checksum within the same project.
  const [duplicateDoc] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.projectId, params.projectId),
        eq(documents.sha256Checksum, sha256Checksum)
      )
    )
    .limit(1);

  if (duplicateDoc) {
    await storage.delete(tokenPayload.storageKey).catch(() => {});
    throw new DuplicateDocumentError(tokenPayload.fileName);
  }

  const now = new Date().toISOString();
  const created = await db.transaction(async (tx) => {
    const [doc] = await tx
      .insert(documents)
      .values({
        id: tokenPayload.uploadId,
        projectId: params.projectId,
        title: tokenPayload.title,
        documentType: tokenPayload.documentType,
        fileName: tokenPayload.fileName,
        storageKey: tokenPayload.storageKey,
        mimeType: "application/pdf",
        fileSizeBytes: stat.sizeBytes,
        sha256Checksum,
        ingestionStatus: "PENDING",
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await tx.insert(auditLogs).values({
      id: randomUUID(),
      projectId: params.projectId,
      entityType: "document",
      entityId: doc.id,
      action: "DOCUMENT_UPLOADED",
      actor: "system",
      metadataJson: JSON.stringify({
        fileName: doc.fileName,
        documentType: doc.documentType,
        fileSizeBytes: doc.fileSizeBytes,
        sha256Checksum: doc.sha256Checksum,
        uploadMode: "direct-presigned",
      }),
      createdAt: now,
    });

    return doc;
  });

  return {
    document: toPublicDocument(created),
    deduplicated: false,
  };
}

export type DocumentFileAccessResult =
  | {
      mode: "presigned-redirect";
      document: PublicDocumentDto;
      url: string;
      expiresAt: string;
    }
  | {
      mode: "range-reader";
      document: PublicDocumentDto;
      rangeReader: StorageRangeReader;
    };

export async function openDocumentFileAccess(
  documentId: string,
  options: { projectId?: string; download?: boolean } = {},
  deps: DocumentServiceDeps = {}
): Promise<DocumentFileAccessResult> {
  const db = deps.db ?? getDb();
  const storage = deps.storage ?? createStorageAdapter();
  const doc = await getDocumentOrThrow(documentId, db, options.projectId);

  if (doc.storageKey.startsWith(MANIFEST_FILE_STORAGE_PREFIX)) {
    const manifestFileId = doc.storageKey.slice(
      MANIFEST_FILE_STORAGE_PREFIX.length
    );
    const { filePath } = await resolveManifestPdfFilePath(
      manifestFileId,
      doc.projectId,
      db,
      deps
    );
    const rangeReader = await createFileRangeReader(filePath);
    return {
      mode: "range-reader",
      document: toPublicDocument(doc),
      rangeReader,
    };
  }

  if (storage.createPresignedDownloadUrl) {
    const signed = await storage.createPresignedDownloadUrl({
      storageKey: doc.storageKey,
      fileName: doc.fileName,
      download: options.download,
      expiresInSeconds: 120,
    });
    return {
      mode: "presigned-redirect",
      document: toPublicDocument(doc),
      url: signed.url,
      expiresAt: signed.expiresAt,
    };
  }

  if (storage.openRangeReader) {
    const rangeReader = await storage.openRangeReader(doc.storageKey);
    return {
      mode: "range-reader",
      document: toPublicDocument(doc),
      rangeReader,
    };
  }

  throw new DocumentValidationError(
    "Configured storage adapter does not support range or presigned file access.",
    500,
    "STORAGE_ACCESS_UNSUPPORTED"
  );
}
