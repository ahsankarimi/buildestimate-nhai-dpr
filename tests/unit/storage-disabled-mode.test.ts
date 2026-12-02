import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as getDocumentFile } from "@/app/api/documents/[documentId]/file/route";
import { POST as postProcessDocument } from "@/app/api/documents/[documentId]/process/route";
import { POST as postCompleteUpload } from "@/app/api/projects/[projectId]/documents/complete/route";
import {
  GET as getProjectDocuments,
  POST as postUploadDocuments,
} from "@/app/api/projects/[projectId]/documents/route";
import { POST as postUploadUrl } from "@/app/api/projects/[projectId]/documents/upload-url/route";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import { documents, projects } from "@/db/schema";
import { parseEnv } from "@/lib/env";
import {
  createStorageAdapter,
  StorageDisabledError,
} from "@/modules/documents/storage";

interface GlobalWithTestDb {
  __nhaiDprDb?: DatabaseConnection;
}

describe("Phase 2AG — Disabled Object Storage Mode", () => {
  let conn: DatabaseConnection;
  const projectId = "11111111-1111-4111-8111-111111111111";
  const documentId = "22222222-2222-4222-8222-222222222222";
  const envBackup = { ...process.env };

  beforeAll(async () => {
    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);
    (globalThis as unknown as GlobalWithTestDb).__nhaiDprDb = conn;
  });

  beforeEach(async () => {
    process.env = { ...envBackup };
    process.env.DATABASE_URL = ":memory:";
    process.env.STORAGE_PROVIDER = "disabled";

    await conn.db.delete(documents);
    await conn.db.delete(projects);

    const now = new Date().toISOString();
    await conn.db.insert(projects).values({
      id: projectId,
      name: "NH-753B Disabled Storage Test",
      projectCode: "NHAI-2AG-1",
      highwayNumber: "NH-753B",
      state: "Gujarat",
      corridorLengthKm: 42.5,
      projectType: "HAM",
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(documents).values({
      id: documentId,
      projectId,
      title: "Schedule A",
      documentType: "SCHEDULE",
      fileName: "Schedule A.pdf",
      storageKey: `projects/${projectId}/${documentId}.pdf`,
      mimeType: "application/pdf",
      fileSizeBytes: 1234,
      sha256Checksum: "a".repeat(64),
      ingestionStatus: "PARSED",
      createdAt: now,
      updatedAt: now,
    });
  });

  afterAll(() => {
    process.env = { ...envBackup };
    delete (globalThis as unknown as GlobalWithTestDb).__nhaiDprDb;
    conn.client.close();
  });

  it("parses STORAGE_PROVIDER=disabled without S3 credentials and throws StorageDisabledError in createStorageAdapter", () => {
    const env = parseEnv({
      DATABASE_URL: "libsql://example-db.turso.io",
      DATABASE_AUTH_TOKEN: "sample-token",
      STORAGE_PROVIDER: "disabled",
    });
    expect(env.STORAGE_PROVIDER).toBe("disabled");

    expect(() => createStorageAdapter()).toThrow(StorageDisabledError);
  });

  it("returns HTTP 503 on upload, upload-url, complete, file download, and process endpoints when STORAGE_PROVIDER=disabled", async () => {
    const uploadRes = await postUploadDocuments(
      new NextRequest(`http://localhost:3000/api/projects/${projectId}/documents`, {
        method: "POST",
      }),
      { params: Promise.resolve({ projectId }) }
    );
    expect(uploadRes.status).toBe(503);

    const initRes = await postUploadUrl(
      new NextRequest(
        `http://localhost:3000/api/projects/${projectId}/documents/upload-url`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            documentType: "BOQ",
            fileName: "test.pdf",
            contentType: "application/pdf",
            fileSizeBytes: 1024,
          }),
        }
      ),
      { params: Promise.resolve({ projectId }) }
    );
    expect(initRes.status).toBe(503);

    const completeRes = await postCompleteUpload(
      new NextRequest(
        `http://localhost:3000/api/projects/${projectId}/documents/complete`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ uploadToken: "dummy" }),
        }
      ),
      { params: Promise.resolve({ projectId }) }
    );
    expect(completeRes.status).toBe(503);

    const fileRes = await getDocumentFile(
      new NextRequest(
        `http://localhost:3000/api/documents/${documentId}/file?projectId=${projectId}`
      ),
      { params: Promise.resolve({ documentId }) }
    );
    expect(fileRes.status).toBe(503);

    const processRes = await postProcessDocument(
      new NextRequest(
        `http://localhost:3000/api/documents/${documentId}/process`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ projectId }),
        }
      ),
      { params: Promise.resolve({ documentId }) }
    );
    expect(processRes.status).toBe(503);
  });

  it("keeps database-only project document listing working when STORAGE_PROVIDER=disabled", async () => {
    const listRes = await getProjectDocuments(
      new NextRequest(`http://localhost:3000/api/projects/${projectId}/documents`),
      { params: Promise.resolve({ projectId }) }
    );
    expect(listRes.status).toBe(200);
    const body = (await listRes.json()) as {
      documents: Array<{ id: string }>;
    };
    expect(body.documents).toHaveLength(1);
    expect(body.documents[0].id).toBe(documentId);
  });
});
