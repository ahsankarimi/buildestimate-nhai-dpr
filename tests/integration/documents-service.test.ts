import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import { auditLogs, documents, pages } from "@/db/schema";
import {
  TesseractCliOcrAdapter,
  type OcrAdapter,
} from "@/modules/documents/ocr/adapter";
import {
  deleteDocumentById,
  DocumentNotFoundError,
  DocumentProcessingError,
  DuplicateDocumentError,
  getDocumentDetails,
  getDocumentFileBuffer,
  getDocumentPages,
  listProjectDocuments,
  processDocumentById,
  uploadDocumentsToProject,
} from "@/modules/documents/service";
import { LocalFileStorage } from "@/modules/documents/storage/local-storage";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import {
  createCorruptedPdfWithHeaderAndEof,
  createDigitalTextPdf,
  createMultiPagePdf,
  createScannedImagePdf,
  createTablePdf,
} from "../fixtures/pdf-fixtures";

describe("Documents Service & Persistence (Integration)", () => {
  let conn: DatabaseConnection;
  let storageDir: string;
  let storage: LocalFileStorage;
  let projectAId: string;
  let projectBId: string;

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);

    storageDir = mkdtempSync(path.join(os.tmpdir(), "nhai-doc-svc-"));
    storage = new LocalFileStorage(storageDir);

    const projectA = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-DOC-A",
        name: "Project Alpha Corridor",
        highwayNumber: "NH-44",
        state: "Haryana",
        corridorLengthKm: 25,
        projectType: "HAM",
      }),
      conn.db
    );
    const projectB = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-DOC-B",
        name: "Project Beta Corridor",
        highwayNumber: "NH-27",
        state: "Gujarat",
        corridorLengthKm: 50,
        projectType: "EPC",
      }),
      conn.db
    );

    projectAId = projectA.id;
    projectBId = projectB.id;
  });

  afterEach(() => {
    conn.client.close();
    rmSync(storageDir, { recursive: true, force: true });
  });

  const deps = () => ({
    db: conn.db,
    storage,
    ocrAdapter: new TesseractCliOcrAdapter({
      provider: "disabled",
      language: "eng",
    }),
    maxUploadSizeBytes: 10 * 1024 * 1024,
  });

  it("uploads multiple PDFs, prevents per-project duplicates, and isolates across projects", async () => {
    const pdf1 = await createDigitalTextPdf();
    const pdf2 = await createTablePdf();

    const uploaded = await uploadDocumentsToProject(
      {
        projectId: projectAId,
        documentType: "MAIN_REPORT",
        files: [
          { name: "main-report.pdf", type: "application/pdf", buffer: pdf1 },
          { name: "boq-abstract.pdf", type: "application/pdf", buffer: pdf2 },
        ],
      },
      deps()
    );

    expect(uploaded).toHaveLength(2);
    expect(uploaded[0].ingestionStatus).toBe("PENDING");

    // Duplicate upload in same project is rejected with DuplicateDocumentError.
    await expect(
      uploadDocumentsToProject(
        {
          projectId: projectAId,
          documentType: "MAIN_REPORT",
          files: [
            {
              name: "duplicate-copy.pdf",
              type: "application/pdf",
              buffer: pdf1,
            },
          ],
        },
        deps()
      )
    ).rejects.toThrow(DuplicateDocumentError);

    // Same file uploaded to Project B is allowed.
    const uploadedToB = await uploadDocumentsToProject(
      {
        projectId: projectBId,
        documentType: "MAIN_REPORT",
        files: [
          { name: "main-report.pdf", type: "application/pdf", buffer: pdf1 },
        ],
      },
      deps()
    );
    expect(uploadedToB).toHaveLength(1);

    // Cross-project isolation check.
    await expect(
      getDocumentDetails(
        uploaded[0].id,
        { projectId: projectBId },
        deps()
      )
    ).rejects.toThrow(DocumentNotFoundError);

    await expect(
      getDocumentFileBuffer(
        uploaded[0].id,
        { projectId: projectBId },
        deps()
      )
    ).rejects.toThrow(DocumentNotFoundError);

    const listingA = await listProjectDocuments(projectAId, deps());
    expect(listingA.total).toBe(2);
  });

  it("processes PDFs idempotently across retries without creating duplicate pages", async () => {
    const multiPdf = await createMultiPagePdf();
    const [doc] = await uploadDocumentsToProject(
      {
        projectId: projectAId,
        documentType: "PAVEMENT_DESIGN",
        files: [
          { name: "pavement.pdf", type: "application/pdf", buffer: multiPdf },
        ],
      },
      deps()
    );

    const firstPass = await processDocumentById(doc.id, {}, deps());
    expect(firstPass.ingestionStatus).toBe("PARSED");
    expect(firstPass.pageCount).toBe(3);

    // Reprocess the exact same document and confirm zero duplicate pages.
    const secondPass = await processDocumentById(doc.id, {}, deps());
    expect(secondPass.ingestionStatus).toBe("PARSED");
    expect(secondPass.pageCount).toBe(3);

    const storedPages = await getDocumentPages(doc.id, {}, deps());
    expect(storedPages.total).toBe(3);
    expect(storedPages.pages.map((p) => p.pageNumber)).toEqual([1, 2, 3]);
  });

  it("records failure diagnostics on corrupted PDFs and recovers cleanly on valid file replacement or deletion", async () => {
    const corrupted = createCorruptedPdfWithHeaderAndEof();
    const [doc] = await uploadDocumentsToProject(
      {
        projectId: projectAId,
        documentType: "OTHER",
        files: [
          { name: "broken.pdf", type: "application/pdf", buffer: corrupted },
        ],
      },
      deps()
    );

    await expect(processDocumentById(doc.id, {}, deps())).rejects.toThrow(
      DocumentProcessingError
    );

    const failedDoc = await getDocumentDetails(doc.id, {}, deps());
    expect(failedDoc.ingestionStatus).toBe("FAILED");
    expect(failedDoc.processingError).toBeTruthy();

    const logs = await conn.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityId, doc.id));
    expect(logs.some((l) => l.action === "DOCUMENT_PROCESSING_FAILED")).toBe(
      true
    );

    // Recover by replacing the broken stored file with a valid PDF and retrying.
    const [storedRow] = await conn.db
      .select({ storageKey: documents.storageKey })
      .from(documents)
      .where(eq(documents.id, doc.id));
    await storage.delete(storedRow.storageKey);
    await storage.put(storedRow.storageKey, await createDigitalTextPdf());

    const recovered = await processDocumentById(doc.id, {}, deps());
    expect(recovered.ingestionStatus).toBe("PARSED");
    expect(recovered.processingError).toBeNull();
    expect(recovered.pageCount).toBe(1);
  });

  it("deletes document records, cascades pages, writes audit log, and deletes physical file", async () => {
    const pdf = await createDigitalTextPdf();
    const [doc] = await uploadDocumentsToProject(
      {
        projectId: projectAId,
        documentType: "BOQ",
        files: [{ name: "boq.pdf", type: "application/pdf", buffer: pdf }],
      },
      deps()
    );

    await processDocumentById(doc.id, {}, deps());

    const dbRowsBefore = await conn.db
      .select({ storageKey: documents.storageKey })
      .from(documents)
      .where(eq(documents.id, doc.id));
    const storageKey = dbRowsBefore[0].storageKey;
    expect(await storage.exists(storageKey)).toBe(true);

    const deleted = await deleteDocumentById(
      doc.id,
      { projectId: projectAId },
      deps()
    );
    expect(deleted.deletedId).toBe(doc.id);

    expect(await storage.exists(storageKey)).toBe(false);

    const remainingPages = await conn.db
      .select()
      .from(pages)
      .where(eq(pages.documentId, doc.id));
    expect(remainingPages).toHaveLength(0);

    const auditEntries = await conn.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityId, doc.id));
    expect(auditEntries.some((l) => l.action === "DOCUMENT_DELETED")).toBe(
      true
    );
  });

  it("persists OCR confidence, text, and language in SQLite and returns them via getDocumentPages", async () => {
    const scanned = await createScannedImagePdf();
    const ocrAdapter: OcrAdapter = {
      async getAvailability() {
        return { available: true, provider: "stub-ocr", language: "eng" };
      },
      async recognizePdfPage() {
        return {
          status: "OCR_COMPLETED",
          language: "eng",
          text: "NHAI ROB DRAWING CH 18+500",
          confidence: 0.91,
          error: null,
        };
      },
    };

    const [doc] = await uploadDocumentsToProject(
      {
        projectId: projectAId,
        documentType: "GAD",
        files: [{ name: "gad-rob.pdf", type: "application/pdf", buffer: scanned }],
      },
      deps()
    );

    await processDocumentById(doc.id, {}, { ...deps(), ocrAdapter });

    const pageResult = await getDocumentPages(doc.id, {}, deps());
    expect(pageResult.pages).toHaveLength(1);
    expect(pageResult.pages[0].ocrStatus).toBe("OCR_COMPLETED");
    expect(pageResult.pages[0].ocrConfidence).toBe(0.91);
    expect(pageResult.pages[0].ocrLanguage).toBe("eng");
    expect(pageResult.pages[0].ocrText).toBe("NHAI ROB DRAWING CH 18+500");
  });

  it("rolls back written files when DB persistence fails during upload (no orphan files or DB rows)", async () => {
    const pdf = await createDigitalTextPdf();
    const brokenDb = {
      ...conn.db,
      select: conn.db.select.bind(conn.db),
      transaction: async () => {
        throw new Error("Simulated DB transaction failure");
      },
    } as unknown as typeof conn.db;

    await expect(
      uploadDocumentsToProject(
        {
          projectId: projectAId,
          documentType: "MAIN_REPORT",
          files: [
            { name: "rollback-test.pdf", type: "application/pdf", buffer: pdf },
          ],
        },
        { ...deps(), db: brokenDb }
      )
    ).rejects.toThrow(/Simulated DB transaction failure/);

    const dbDocs = await conn.db.select().from(documents);
    expect(dbDocs).toHaveLength(0);

    const projectUploadDir = path.join(storageDir, "projects", projectAId);
    const remainingFiles = readdirSync(projectUploadDir);
    expect(remainingFiles).toHaveLength(0);
  });
});
