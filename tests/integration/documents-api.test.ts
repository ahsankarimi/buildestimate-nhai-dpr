import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getDocumentFile } from "@/app/api/documents/[documentId]/file/route";
import { GET as getDocumentPages } from "@/app/api/documents/[documentId]/pages/route";
import { POST as processDocument } from "@/app/api/documents/[documentId]/process/route";
import {
  DELETE as deleteDocument,
  GET as getDocument,
} from "@/app/api/documents/[documentId]/route";
import {
  GET as listProjectDocs,
  POST as uploadProjectDocs,
} from "@/app/api/projects/[projectId]/documents/route";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import {
  createCorruptedPdfWithHeaderAndEof,
  createEmptyBuffer,
  createInvalidFileTypeBuffer,
  createOversizedPdfBuffer,
  createTablePdf,
} from "../fixtures/pdf-fixtures";

interface GlobalWithTestDb {
  __nhaiDprDb?: DatabaseConnection;
}

describe("Module 2 Document API Routes (Integration)", () => {
  let tempStorageDir: string;
  let originalDbUrl: string | undefined;
  let originalStorageRoot: string | undefined;
  let originalMaxUpload: string | undefined;
  let originalOcrProvider: string | undefined;
  let projectId: string;
  let otherProjectId: string;

  beforeEach(async () => {
    originalDbUrl = process.env.DATABASE_URL;
    originalStorageRoot = process.env.STORAGE_ROOT;
    originalMaxUpload = process.env.MAX_UPLOAD_SIZE_BYTES;
    originalOcrProvider = process.env.OCR_PROVIDER;

    tempStorageDir = mkdtempSync(path.join(os.tmpdir(), "nhai-doc-api-"));
    process.env.DATABASE_URL = ":memory:";
    process.env.STORAGE_ROOT = tempStorageDir;
    process.env.MAX_UPLOAD_SIZE_BYTES = String(512 * 1024);
    process.env.OCR_PROVIDER = "disabled";

    const conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);

    const globalCache = globalThis as unknown as GlobalWithTestDb;
    globalCache.__nhaiDprDb = conn;

    const project = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-API-DOC-01",
        name: "API Test NH-44 Corridor",
        highwayNumber: "NH-44",
        state: "Punjab",
        corridorLengthKm: 32,
        projectType: "HAM",
      }),
      conn.db
    );
    const otherProject = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-API-DOC-02",
        name: "Other Corridor",
        highwayNumber: "NH-48",
        state: "Rajasthan",
        corridorLengthKm: 18,
        projectType: "EPC",
      }),
      conn.db
    );
    projectId = project.id;
    otherProjectId = otherProject.id;
  });

  afterEach(() => {
    const globalCache = globalThis as unknown as GlobalWithTestDb;
    if (globalCache.__nhaiDprDb) {
      globalCache.__nhaiDprDb.client.close();
      delete globalCache.__nhaiDprDb;
    }

    if (originalDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDbUrl;

    if (originalStorageRoot === undefined) delete process.env.STORAGE_ROOT;
    else process.env.STORAGE_ROOT = originalStorageRoot;

    if (originalMaxUpload === undefined)
      delete process.env.MAX_UPLOAD_SIZE_BYTES;
    else process.env.MAX_UPLOAD_SIZE_BYTES = originalMaxUpload;

    if (originalOcrProvider === undefined) delete process.env.OCR_PROVIDER;
    else process.env.OCR_PROVIDER = originalOcrProvider;

    rmSync(tempStorageDir, { recursive: true, force: true });
  });

  function buildUploadRequest(
    targetProjectId: string,
    documentType: string,
    files: Array<{ name: string; type: string; buffer: Buffer }>
  ): NextRequest {
    const formData = new FormData();
    formData.append("documentType", documentType);
    for (const f of files) {
      const blob = new Blob([new Uint8Array(f.buffer)], { type: f.type });
      formData.append("files", blob, f.name);
    }

    return new NextRequest(
      `http://localhost:3000/api/projects/${targetProjectId}/documents`,
      {
        method: "POST",
        body: formData,
      }
    );
  }

  it("validates uploads (empty, invalid type, oversized, missing project) and runs full upload -> process -> pages -> file -> delete lifecycle", async () => {
    // 404 for unknown project
    const tablePdf = await createTablePdf();
    const missingProjRes = await uploadProjectDocs(
      buildUploadRequest("missing-project", "BOQ", [
        { name: "boq.pdf", type: "application/pdf", buffer: tablePdf },
      ]),
      { params: Promise.resolve({ projectId: "missing-project" }) }
    );
    expect(missingProjRes.status).toBe(404);

    // 400 for empty PDF
    const emptyRes = await uploadProjectDocs(
      buildUploadRequest(projectId, "BOQ", [
        {
          name: "empty.pdf",
          type: "application/pdf",
          buffer: createEmptyBuffer(),
        },
      ]),
      { params: Promise.resolve({ projectId }) }
    );
    expect(emptyRes.status).toBe(400);

    // 415 for fake extension (PNG bytes named .pdf)
    const invalidTypeRes = await uploadProjectDocs(
      buildUploadRequest(projectId, "BOQ", [
        {
          name: "fake.pdf",
          type: "application/pdf",
          buffer: createInvalidFileTypeBuffer(),
        },
      ]),
      { params: Promise.resolve({ projectId }) }
    );
    expect(invalidTypeRes.status).toBe(415);

    // 413 for oversized PDF
    const oversizedRes = await uploadProjectDocs(
      buildUploadRequest(projectId, "BOQ", [
        {
          name: "huge.pdf",
          type: "application/pdf",
          buffer: createOversizedPdfBuffer(512 * 1024),
        },
      ]),
      { params: Promise.resolve({ projectId }) }
    );
    expect(oversizedRes.status).toBe(413);

    // 201 valid upload
    const uploadRes = await uploadProjectDocs(
      buildUploadRequest(projectId, "BOQ", [
        { name: "nh44-boq.pdf", type: "application/pdf", buffer: tablePdf },
      ]),
      { params: Promise.resolve({ projectId }) }
    );
    expect(uploadRes.status).toBe(201);
    const uploadBody = await uploadRes.json();
    const docId = uploadBody.documents[0].id as string;

    // 409 duplicate upload to same project
    const dupRes = await uploadProjectDocs(
      buildUploadRequest(projectId, "BOQ", [
        { name: "nh44-boq.pdf", type: "application/pdf", buffer: tablePdf },
      ]),
      { params: Promise.resolve({ projectId }) }
    );
    expect(dupRes.status).toBe(409);

    // GET project documents
    const listRes = await listProjectDocs(
      new NextRequest(
        `http://localhost:3000/api/projects/${projectId}/documents`
      ),
      { params: Promise.resolve({ projectId }) }
    );
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.total).toBe(1);

    // POST process document
    const processRes = await processDocument(
      new NextRequest(`http://localhost:3000/api/documents/${docId}/process`, {
        method: "POST",
        body: JSON.stringify({ projectId }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ documentId: docId }) }
    );
    expect(processRes.status).toBe(200);
    const processBody = await processRes.json();
    expect(processBody.document.ingestionStatus).toBe("PARSED");
    expect(processBody.document.pageCount).toBe(1);
    expect(processBody.document.tableCount).toBeGreaterThanOrEqual(1);

    // Retry process -> still 1 page, no duplicates
    const retryRes = await processDocument(
      new NextRequest(`http://localhost:3000/api/documents/${docId}/process`, {
        method: "POST",
        body: JSON.stringify({ projectId }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ documentId: docId }) }
    );
    expect(retryRes.status).toBe(200);

    // GET document details + cross-project isolation
    const detailRes = await getDocument(
      new NextRequest(`http://localhost:3000/api/documents/${docId}`),
      { params: Promise.resolve({ documentId: docId }) }
    );
    expect(detailRes.status).toBe(200);

    const crossProjectDetail = await getDocument(
      new NextRequest(
        `http://localhost:3000/api/documents/${docId}?projectId=${otherProjectId}`
      ),
      { params: Promise.resolve({ documentId: docId }) }
    );
    expect(crossProjectDetail.status).toBe(404);

    const crossProjectPages = await getDocumentPages(
      new NextRequest(
        `http://localhost:3000/api/documents/${docId}/pages?projectId=${otherProjectId}`
      ),
      { params: Promise.resolve({ documentId: docId }) }
    );
    expect(crossProjectPages.status).toBe(404);

    const crossProjectProcess = await processDocument(
      new NextRequest(`http://localhost:3000/api/documents/${docId}/process`, {
        method: "POST",
        body: JSON.stringify({ projectId: otherProjectId }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ documentId: docId }) }
    );
    expect(crossProjectProcess.status).toBe(404);

    const crossProjectFile = await getDocumentFile(
      new NextRequest(
        `http://localhost:3000/api/documents/${docId}/file?projectId=${otherProjectId}`
      ),
      { params: Promise.resolve({ documentId: docId }) }
    );
    expect(crossProjectFile.status).toBe(404);

    const crossProjectDelete = await deleteDocument(
      new NextRequest(
        `http://localhost:3000/api/documents/${docId}?projectId=${otherProjectId}`,
        { method: "DELETE" }
      ),
      { params: Promise.resolve({ documentId: docId }) }
    );
    expect(crossProjectDelete.status).toBe(404);

    // GET pages filtered by hasTables=true
    const pagesRes = await getDocumentPages(
      new NextRequest(
        `http://localhost:3000/api/documents/${docId}/pages?hasTables=true`
      ),
      { params: Promise.resolve({ documentId: docId }) }
    );
    expect(pagesRes.status).toBe(200);
    const pagesBody = await pagesRes.json();
    expect(pagesBody.total).toBe(1);
    expect(pagesBody.pages[0].tables[0].headers).toContain("MoRTH Clause");

    // GET controlled original PDF file
    const fileRes = await getDocumentFile(
      new NextRequest(
        `http://localhost:3000/api/documents/${docId}/file?download=1`
      ),
      { params: Promise.resolve({ documentId: docId }) }
    );
    expect(fileRes.status).toBe(200);
    expect(fileRes.headers.get("content-type")).toBe("application/pdf");
    expect(fileRes.headers.get("content-disposition")).toContain("attachment");
    const streamedBytes = Buffer.from(await fileRes.arrayBuffer());
    expect(streamedBytes.equals(tablePdf)).toBe(true);

    // DELETE document + cleanup
    const deleteRes = await deleteDocument(
      new NextRequest(
        `http://localhost:3000/api/documents/${docId}?projectId=${projectId}`,
        { method: "DELETE" }
      ),
      { params: Promise.resolve({ documentId: docId }) }
    );
    expect(deleteRes.status).toBe(200);

    const afterDeleteRes = await getDocument(
      new NextRequest(`http://localhost:3000/api/documents/${docId}`),
      { params: Promise.resolve({ documentId: docId }) }
    );
    expect(afterDeleteRes.status).toBe(404);
  });

  it("returns 422 when processing a corrupted PDF and records FAILED status", async () => {
    const corrupted = createCorruptedPdfWithHeaderAndEof();
    const uploadRes = await uploadProjectDocs(
      buildUploadRequest(projectId, "OTHER", [
        { name: "corrupt.pdf", type: "application/pdf", buffer: corrupted },
      ]),
      { params: Promise.resolve({ projectId }) }
    );
    expect(uploadRes.status).toBe(201);
    const docId = (await uploadRes.json()).documents[0].id as string;

    const processRes = await processDocument(
      new NextRequest(`http://localhost:3000/api/documents/${docId}/process`, {
        method: "POST",
      }),
      { params: Promise.resolve({ documentId: docId }) }
    );
    expect(processRes.status).toBe(422);

    const detailRes = await getDocument(
      new NextRequest(`http://localhost:3000/api/documents/${docId}`),
      { params: Promise.resolve({ documentId: docId }) }
    );
    const detailBody = await detailRes.json();
    expect(detailBody.document.ingestionStatus).toBe("FAILED");
    expect(detailBody.document.processingError).toBeTruthy();
  });
});
