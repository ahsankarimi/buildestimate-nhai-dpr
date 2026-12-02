import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import { auditLogs, documents, pages } from "@/db/schema";
import { handleDocumentApiError } from "@/modules/documents/http-errors";
import type {
  PdfInputSource,
  ProcessedPdfDocument,
  ProcessedPdfPage,
} from "@/modules/documents/pdf/processor";
import {
  DocumentProcessingConflictError,
  DocumentProcessingError,
  getDocumentDetails,
  processDocumentById,
  recoverStaleProcessingDocuments,
  uploadDocumentsToProject,
} from "@/modules/documents/service";
import { LocalFileStorage } from "@/modules/documents/storage/local-storage";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import { createDigitalTextPdf } from "../fixtures/pdf-fixtures";

function makeSyntheticPage(pageNumber: number): ProcessedPdfPage {
  const text = `TCS Sheet ${pageNumber} — Chainage 10+000`;
  return {
    pageNumber,
    widthPoints: 1191,
    heightPoints: 842,
    rotation: 270,
    sectionHeading: `Section ${pageNumber}`,
    rawText: text,
    charCount: text.length,
    textSource: "DIGITAL",
    ocrRequired: false,
    ocrStatus: "NOT_NEEDED",
    ocrLanguage: null,
    ocrText: null,
    ocrConfidence: null,
    ocrError: null,
    tables: [],
    extractionStatus: "EXTRACTED",
    extractionMeta: {
      hasImages: false,
      textItemCount: 10,
      tableCount: 0,
      isScanned: false,
    },
  };
}

describe("Phase 2B P0-1 & P0-3 — Stale Recovery, Heartbeat, and Batched Persistence", () => {
  let conn: DatabaseConnection;
  let storageDir: string;
  let storage: LocalFileStorage;
  let projectId: string;

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);
    storageDir = mkdtempSync(path.join(os.tmpdir(), "nhai-p0-stability-"));
    storage = new LocalFileStorage(storageDir);

    const project = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-P0-TEST",
        name: "P0 Stability Test Project",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 56.23,
        projectType: "HAM",
      }),
      conn.db
    );
    projectId = project.id;
  });

  afterEach(() => {
    conn.client.close();
    rmSync(storageDir, { recursive: true, force: true });
  });

  it("protects an active job exceeding the stale threshold via heartbeat and rejects concurrent processing with 409", async () => {
    const pdfBuffer = await createDigitalTextPdf({ title: "Active Heartbeat Test" });
    const [uploaded] = await uploadDocumentsToProject(
      {
        projectId,
        documentType: "DRAWINGS",
        files: [{ name: "active.pdf", type: "application/pdf", buffer: pdfBuffer }],
      },
      { db: conn.db, storage }
    );

    let releaseProcessing!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseProcessing = resolve;
    });

    const slowProcessor = async (
      _source: PdfInputSource,
      opts?: { onBatch?: (batch: ProcessedPdfPage[]) => Promise<void> }
    ): Promise<ProcessedPdfDocument> => {
      await new Promise((r) => setTimeout(r, 120));
      const page = makeSyntheticPage(1);
      if (opts?.onBatch) {
        await opts.onBatch([page]);
      }
      await gate;
      return {
        pageCount: 1,
        totalTables: 0,
        metadata: {
          title: "Active",
          author: null,
          subject: null,
          creator: null,
          producer: null,
          pdfFormatVersion: "1.7",
          creationDate: null,
          modificationDate: null,
        },
        pages: [page],
      };
    };

    const activePromise = processDocumentById(
      uploaded.id,
      { staleThresholdMs: 50, heartbeatIntervalMs: 15 },
      { db: conn.db, storage, pdfProcessor: slowProcessor }
    );

    await new Promise((r) => setTimeout(r, 70));

    // Concurrent request must be rejected with 409 Conflict.
    await expect(
      processDocumentById(
        uploaded.id,
        { staleThresholdMs: 50 },
        { db: conn.db, storage }
      )
    ).rejects.toBeInstanceOf(DocumentProcessingConflictError);

    const apiResponse = handleDocumentApiError(
      new DocumentProcessingConflictError(uploaded.id),
      "fallback"
    );
    expect(apiResponse.status).toBe(409);

    // Stale recovery must NOT reset an active in-flight job.
    const recovery = await recoverStaleProcessingDocuments(
      { projectId, staleThresholdMs: 50 },
      { db: conn.db }
    );
    expect(recovery.recoveredDocumentIds).toEqual([]);

    releaseProcessing();
    const completed = await activePromise;
    expect(completed.ingestionStatus).toBe("PARSED");
    expect(completed.pageCount).toBe(1);
  });

  it("recovers stale PROCESSING documents and allows clean reprocessing", async () => {
    const pdfBuffer = await createDigitalTextPdf({ title: "Stale Recovery Test" });
    const [uploaded] = await uploadDocumentsToProject(
      {
        projectId,
        documentType: "DRAWINGS",
        files: [{ name: "stale.pdf", type: "application/pdf", buffer: pdfBuffer }],
      },
      { db: conn.db, storage }
    );

    const staleTime = "2026-11-30T13:05:23.120Z";
    await conn.db
      .update(documents)
      .set({
        ingestionStatus: "PROCESSING",
        processingStartedAt: staleTime,
        updatedAt: staleTime,
      })
      .where(eq(documents.id, uploaded.id));

    const recovery = await recoverStaleProcessingDocuments(
      { projectId, staleThresholdMs: 5 * 60 * 1000 },
      { db: conn.db }
    );
    expect(recovery.recoveredDocumentIds).toEqual([uploaded.id]);

    const afterRecovery = await getDocumentDetails(
      uploaded.id,
      { projectId },
      { db: conn.db }
    );
    expect(afterRecovery.ingestionStatus).toBe("FAILED");
    expect(afterRecovery.processingError).toContain("stale PROCESSING");

    const reprocessed = await processDocumentById(
      uploaded.id,
      { projectId },
      { db: conn.db, storage }
    );
    expect(reprocessed.ingestionStatus).toBe("PARSED");
    expect(reprocessed.pageCount).toBe(1);

    const logs = await conn.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityId, uploaded.id));
    expect(logs.some((l) => l.action === "DOCUMENT_STALE_PROCESSING_RECOVERED")).toBe(
      true
    );
  });

  it("persists 5-page batches, preserves committed pages on failure, and retries idempotently without duplicates", async () => {
    const pdfBuffer = await createDigitalTextPdf({ title: "Batch Retry Test" });
    const [uploaded] = await uploadDocumentsToProject(
      {
        projectId,
        documentType: "DRAWINGS",
        files: [{ name: "batched.pdf", type: "application/pdf", buffer: pdfBuffer }],
      },
      { db: conn.db, storage }
    );

    const failingBatchProcessor = async (
      _source: PdfInputSource,
      opts?: {
        pageBatchSize?: number;
        onBatch?: (batch: ProcessedPdfPage[]) => Promise<void>;
      }
    ): Promise<ProcessedPdfDocument> => {
      const batchSize = opts?.pageBatchSize ?? 5;
      expect(batchSize).toBe(5);
      const batch1 = [1, 2, 3, 4, 5].map(makeSyntheticPage);
      await opts?.onBatch?.(batch1);
      throw new Error("Simulated failure on batch 2 (page 6)");
    };

    await expect(
      processDocumentById(
        uploaded.id,
        { projectId, pageBatchSize: 5 },
        { db: conn.db, storage, pdfProcessor: failingBatchProcessor }
      )
    ).rejects.toBeInstanceOf(DocumentProcessingError);

    const failedDoc = await getDocumentDetails(
      uploaded.id,
      { projectId },
      { db: conn.db }
    );
    expect(failedDoc.ingestionStatus).toBe("FAILED");
    expect(failedDoc.processingError).toContain("Simulated failure on batch 2");

    const pagesAfterFailure = await conn.db
      .select()
      .from(pages)
      .where(eq(pages.documentId, uploaded.id))
      .orderBy(asc(pages.pageNumber));
    expect(pagesAfterFailure.map((p) => p.pageNumber)).toEqual([1, 2, 3, 4, 5]);

    const succeedingBatchProcessor = async (
      _source: PdfInputSource,
      opts?: { onBatch?: (batch: ProcessedPdfPage[]) => Promise<void> }
    ): Promise<ProcessedPdfDocument> => {
      const allPages = [1, 2, 3, 4, 5, 6, 7].map(makeSyntheticPage);
      await opts?.onBatch?.(allPages.slice(0, 5));
      await opts?.onBatch?.(allPages.slice(5, 7));
      return {
        pageCount: 7,
        totalTables: 0,
        metadata: {
          title: "Batched",
          author: null,
          subject: null,
          creator: null,
          producer: null,
          pdfFormatVersion: "1.7",
          creationDate: null,
          modificationDate: null,
        },
        pages: allPages,
      };
    };

    const retried = await processDocumentById(
      uploaded.id,
      { projectId, pageBatchSize: 5 },
      { db: conn.db, storage, pdfProcessor: succeedingBatchProcessor }
    );
    expect(retried.ingestionStatus).toBe("PARSED");
    expect(retried.pageCount).toBe(7);

    const pagesAfterRetry = await conn.db
      .select()
      .from(pages)
      .where(eq(pages.documentId, uploaded.id))
      .orderBy(asc(pages.pageNumber));
    expect(pagesAfterRetry.map((p) => p.pageNumber)).toEqual([
      1, 2, 3, 4, 5, 6, 7,
    ]);
  });

  it("refuses PARSED and preserves committed pages when persisted page count mismatches processed.pageCount", async () => {
    const pdfBuffer = await createDigitalTextPdf({ title: "Page Integrity PDF" });
    const [uploaded] = await uploadDocumentsToProject(
      {
        projectId,
        documentType: "DRAWINGS",
        files: [{ name: "incomplete.pdf", type: "application/pdf", buffer: pdfBuffer }],
      },
      { db: conn.db, storage }
    );

    const incompleteProcessor = async (
      _source: PdfInputSource,
      opts?: { onBatch?: (batch: ProcessedPdfPage[]) => Promise<void> }
    ): Promise<ProcessedPdfDocument> => {
      const partialPages = [1, 2, 3].map(makeSyntheticPage);
      await opts?.onBatch?.(partialPages);
      return {
        pageCount: 5,
        totalTables: 0,
        metadata: {
          title: "Incomplete",
          author: null,
          subject: null,
          creator: null,
          producer: null,
          pdfFormatVersion: "1.7",
          creationDate: null,
          modificationDate: null,
        },
        pages: partialPages,
      };
    };

    await expect(
      processDocumentById(
        uploaded.id,
        { projectId, pageBatchSize: 5 },
        { db: conn.db, storage, pdfProcessor: incompleteProcessor }
      )
    ).rejects.toBeInstanceOf(DocumentProcessingError);

    const afterFailure = await getDocumentDetails(
      uploaded.id,
      { projectId },
      { db: conn.db }
    );
    expect(afterFailure.ingestionStatus).toBe("FAILED");
    expect(afterFailure.processingError).toContain("expected 5 pages, found 3");

    const preservedPages = await conn.db
      .select()
      .from(pages)
      .where(eq(pages.documentId, uploaded.id))
      .orderBy(asc(pages.pageNumber));
    expect(preservedPages.map((p) => p.pageNumber)).toEqual([1, 2, 3]);
  });
});
