import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, sql, type SQL } from "drizzle-orm";
import { getDb, type AppDatabase } from "@/db";
import {
  auditLogs,
  documents,
  pages,
  projects,
  type DocumentRecord,
  type DocumentType,
  type PageRecord,
} from "@/db/schema";
import { getEnv } from "@/lib/env";
import { createDefaultOcrAdapter, type OcrAdapter } from "./ocr/adapter";
import {
  processPdfDocument,
  type PdfDocumentMetadata,
} from "./pdf/processor";
import type { ExtractedTable } from "./pdf/table-extractor";
import type { ListDocumentPagesQuery } from "./schemas";
import { createStorageAdapter } from "./storage/local-storage";
import type { FileStorageAdapter } from "./storage/types";
import {
  DocumentValidationError,
  validatePdfUpload,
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

export interface DocumentServiceDeps {
  db?: AppDatabase;
  storage?: FileStorageAdapter;
  ocrAdapter?: OcrAdapter;
  maxUploadSizeBytes?: number;
}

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

export async function processDocumentById(
  documentId: string,
  options: { projectId?: string } = {},
  deps: DocumentServiceDeps = {}
): Promise<PublicDocumentDto> {
  const db = deps.db ?? getDb();
  const storage = deps.storage ?? createStorageAdapter();
  const ocrAdapter = deps.ocrAdapter ?? createDefaultOcrAdapter();

  const doc = await getDocumentOrThrow(documentId, db, options.projectId);
  const startedAt = new Date().toISOString();

  await db
    .update(documents)
    .set({
      ingestionStatus: "PROCESSING",
      processingStartedAt: startedAt,
      processingError: null,
      updatedAt: startedAt,
    })
    .where(eq(documents.id, doc.id));

  try {
    const pdfBuffer = await storage.read(doc.storageKey);
    const processed = await processPdfDocument(pdfBuffer, { ocrAdapter });
    const completedAt = new Date().toISOString();

    const updatedDoc = await db.transaction(async (tx) => {
      for (const page of processed.pages) {
        const pageId = randomUUID();
        await tx
          .insert(pages)
          .values({
            id: pageId,
            documentId: doc.id,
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
            createdAt: completedAt,
            updatedAt: completedAt,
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
              updatedAt: completedAt,
            },
          });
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

      const [nextDoc] = await tx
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
        .where(eq(documents.id, doc.id))
        .returning();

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
    const failedAt = new Date().toISOString();
    const message =
      error instanceof Error ? error.message : "PDF processing failed.";

    await db.transaction(async (tx) => {
      await tx
        .update(documents)
        .set({
          ingestionStatus: "FAILED",
          processingCompletedAt: failedAt,
          processingError: message,
          updatedAt: failedAt,
        })
        .where(eq(documents.id, doc.id));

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
    });

    throw new DocumentProcessingError(message);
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

  await storage.delete(doc.storageKey);

  return {
    deletedId: doc.id,
    fileName: doc.fileName,
  };
}
