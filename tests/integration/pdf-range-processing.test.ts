import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import { datasetManifestFiles, datasetManifests, pages } from "@/db/schema";
import type { OcrAdapter } from "@/modules/documents/ocr/adapter";
import { processPdfDocument } from "@/modules/documents/pdf/processor";
import {
  deleteDocumentById,
  DuplicateDocumentError,
  getDocumentDetails,
  processDocumentById,
  registerManifestPdfDocument,
} from "@/modules/documents/service";
import {
  createFileRangeReader,
  LocalFileStorage,
} from "@/modules/documents/storage/local-storage";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { createScannedImagePdf } from "../fixtures/pdf-fixtures";

async function createSevenPagePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 7; i++) {
    const page = doc.addPage([612, 792]);
    page.drawText(`Page ${i} - NH-753B Range Test`, {
      x: 50,
      y: 720,
      size: 12,
      font,
    });
  }
  return Buffer.from(await doc.save());
}

describe("Phase 2I — Range-Based PDF Processing & Manifest Registration", () => {
  let conn: DatabaseConnection;
  let tempRoot: string;
  let storageDir: string;
  let dataDir: string;
  let storage: LocalFileStorage;
  let projectId: string;

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);

    tempRoot = mkdtempSync(path.join(os.tmpdir(), "nhai-range-int-"));
    storageDir = path.join(tempRoot, "storage");
    dataDir = path.join(tempRoot, "data");
    mkdirSync(path.join(dataDir, "nhai-test"), { recursive: true });
    storage = new LocalFileStorage(storageDir);

    const project = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-RANGE-2I",
        name: "Range Processing Test Project",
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
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("processes a multi-page PDF via PDFDataRangeTransport in 5-page batches without full-buffer read", async () => {
    const pdfBuffer = await createSevenPagePdf();
    const pdfPath = path.join(tempRoot, "multi-7.pdf");
    writeFileSync(pdfPath, pdfBuffer);

    const reader = await createFileRangeReader(pdfPath);
    const readSpy = vi.spyOn(reader, "readRange");
    const batches: number[] = [];

    try {
      const result = await processPdfDocument(
        { rangeReader: reader },
        {
          pageBatchSize: 5,
          onBatch: async (batch) => {
            batches.push(batch.length);
          },
        }
      );

      expect(result.pageCount).toBe(7);
      expect(batches).toEqual([5, 2]);
      expect(readSpy).toHaveBeenCalled();
      expect(result.pages[0]?.rawText).toContain("Page 1");
      expect(result.pages[6]?.rawText).toContain("Page 7");
    } finally {
      await reader.close();
    }
  });

  it("handles scanned pages safely under range transport via file-path OCR or OCR_UNAVAILABLE fallback", async () => {
    const scannedPdf = await createScannedImagePdf();
    const pdfPath = path.join(tempRoot, "scanned-range.pdf");
    writeFileSync(pdfPath, scannedPdf);

    const fileOcrAdapter: OcrAdapter = {
      getAvailability: async () => ({
        available: true,
        provider: "mock-file-ocr",
        language: "eng",
      }),
      recognizePdfPage: async () => {
        throw new Error("Should not be called for rangeReader with filePath");
      },
      recognizePdfFilePage: async (filePath, pageNumber) => {
        expect(filePath).toBe(pdfPath);
        expect(pageNumber).toBe(1);
        return {
          status: "OCR_COMPLETED",
          language: "eng",
          text: "Recognized via file path",
          confidence: 0.91,
          error: null,
        };
      },
    };

    const reader1 = await createFileRangeReader(pdfPath);
    try {
      const res1 = await processPdfDocument(
        { rangeReader: reader1 },
        { ocrAdapter: fileOcrAdapter }
      );
      expect(res1.pages[0]?.ocrStatus).toBe("OCR_COMPLETED");
      expect(res1.pages[0]?.rawText).toBe("Recognized via file path");
    } finally {
      await reader1.close();
    }

    // Without filePath or recognizePdfFilePage, falls back cleanly to OCR_UNAVAILABLE.
    const reader2 = await createFileRangeReader(pdfPath);
    const rangeOnlyReader = {
      sizeBytes: reader2.sizeBytes,
      readRange: reader2.readRange.bind(reader2),
      close: reader2.close.bind(reader2),
    };
    const unavailableOcr: OcrAdapter = {
      getAvailability: async () => ({
        available: false,
        provider: "tesseract-cli",
        language: "eng",
        reason: "Missing binaries",
      }),
      recognizePdfPage: async () => {
        throw new Error("Should not allocate buffer");
      },
    };
    try {
      const res2 = await processPdfDocument(
        { rangeReader: rangeOnlyReader },
        { ocrAdapter: unavailableOcr }
      );
      expect(res2.pages[0]?.ocrStatus).toBe("OCR_UNAVAILABLE");
      expect(res2.pages[0]?.extractionStatus).toBe("NEEDS_REVIEW");
    } finally {
      await reader2.close();
    }
  });

  it("registers and processes a manifest PDF via streaming SHA-256 and range reading without duplicating or deleting source", async () => {
    const pdfBuffer = await createSevenPagePdf();
    const sourcePdfPath = path.join(dataDir, "nhai-test", "drawing-7p.pdf");
    writeFileSync(sourcePdfPath, pdfBuffer);
    const sha256 = createHash("sha256").update(pdfBuffer).digest("hex");

    const now = new Date().toISOString();
    const manifestId = randomUUID();
    const manifestFileId = randomUUID();

    await conn.db.insert(datasetManifests).values({
      id: manifestId,
      projectId,
      datasetName: "Test Dataset",
      datasetRoot: "data/nhai-test",
      registrationStatus: "VERIFIED",
      totalFiles: 1,
      sourceFileCount: 1,
      inventoryFileCount: 0,
      totalBytes: pdfBuffer.byteLength,
      registeredAt: now,
      lastScannedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(datasetManifestFiles).values({
      id: manifestFileId,
      manifestId,
      relativePath: "drawing-7p.pdf",
      originalFilename: "drawing-7p.pdf",
      extension: ".pdf",
      mimeType: "application/pdf",
      fileSizeBytes: pdfBuffer.byteLength,
      sha256,
      sourceCategory: "05-Plan-Profile-Alignment",
      sourceRole: "SOURCE_DOCUMENT",
      registrationStatus: "VERIFIED",
      lastVerifiedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    const deps = {
      db: conn.db,
      storage,
      workspaceRoot: tempRoot,
      approvedDataDir: dataDir,
    };

    const registered = await registerManifestPdfDocument(
      {
        projectId,
        manifestFileId,
        documentType: "DRAWINGS",
      },
      deps
    );
    expect(registered.ingestionStatus).toBe("PENDING");
    expect(registered.fileSizeBytes).toBe(pdfBuffer.byteLength);

    // Duplicate registration is rejected.
    await expect(
      registerManifestPdfDocument(
        { projectId, manifestFileId, documentType: "DRAWINGS" },
        deps
      )
    ).rejects.toBeInstanceOf(DuplicateDocumentError);

    const processed = await processDocumentById(
      registered.id,
      { projectId, pageBatchSize: 5 },
      deps
    );
    expect(processed.ingestionStatus).toBe("PARSED");
    expect(processed.pageCount).toBe(7);

    const storedPages = await conn.db
      .select()
      .from(pages)
      .where(eq(pages.documentId, registered.id))
      .orderBy(asc(pages.pageNumber));
    expect(storedPages.map((p) => p.pageNumber)).toEqual([1, 2, 3, 4, 5, 6, 7]);

    // Deleting the document record must NEVER delete the original manifest file in data/.
    await deleteDocumentById(registered.id, { projectId }, deps);
    expect(existsSync(sourcePdfPath)).toBe(true);
    await expect(
      getDocumentDetails(registered.id, { projectId }, deps)
    ).rejects.toThrow();
  });
});
