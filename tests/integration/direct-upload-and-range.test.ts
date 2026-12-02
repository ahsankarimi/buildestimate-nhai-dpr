import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getDocumentFile } from "@/app/api/documents/[documentId]/file/route";
import { POST as postCompleteUpload } from "@/app/api/projects/[projectId]/documents/complete/route";
import { POST as postUploadUrl } from "@/app/api/projects/[projectId]/documents/upload-url/route";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import { documents, projects } from "@/db/schema";
import {
  completeDirectDocumentUpload,
  initDirectDocumentUpload,
  openDocumentFileAccess,
  uploadDocumentsToProject,
} from "@/modules/documents/service";
import { S3CompatibleStorage } from "@/modules/documents/storage";
import {
  signDirectUploadToken,
  verifyDirectUploadToken,
} from "@/modules/documents/upload-token";
import { proxy } from "@/proxy";

interface GlobalWithTestDb {
  __nhaiDprDb?: DatabaseConnection;
}

const SAMPLE_PDF = Buffer.from(
  "%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
  "utf8"
);

describe("Phase 2X — Presigned Direct Upload, Download & HTTP Range Integration", () => {
  let conn: DatabaseConnection;
  let tempRoot: string;
  let storageDir: string;
  const projectAId = "11111111-1111-4111-8111-111111111111";
  const projectBId = "22222222-2222-4222-8222-222222222222";
  const envBackup = { ...process.env };

  beforeAll(async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), "nhai-dpr-phase2x-"));
    storageDir = path.join(tempRoot, "uploads");
    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);
    (globalThis as unknown as GlobalWithTestDb).__nhaiDprDb = conn;
  });

  beforeEach(async () => {
    process.env = { ...envBackup };
    process.env.DATABASE_URL = ":memory:";
    process.env.STORAGE_PROVIDER = "local";
    process.env.STORAGE_ROOT = storageDir;
    process.env.DEMO_ACCESS_PASSWORD = "Strong-Demo-Password-2026!";
    process.env.DEMO_SESSION_SECRET =
      "0123456789abcdef0123456789abcdef0123456789abcdef";

    await conn.db.delete(documents);
    await conn.db.delete(projects);

    const now = new Date().toISOString();
    await conn.db.insert(projects).values([
      {
        id: projectAId,
        name: "NH-753B Direct Upload Test A",
        projectCode: "NHAI-2X-A",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 42.5,
        projectType: "HAM" as const,
        status: "ACTIVE" as const,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: projectBId,
        name: "NH-753B Direct Upload Test B",
        projectCode: "NHAI-2X-B",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 42.5,
        projectType: "HAM" as const,
        status: "ACTIVE" as const,
        createdAt: now,
        updatedAt: now,
      },
    ]);
  });

  afterAll(async () => {
    process.env = { ...envBackup };
    delete (globalThis as unknown as GlobalWithTestDb).__nhaiDprDb;
    conn.client.close();
    await rm(tempRoot, { recursive: true, force: true });
  });

  function createMockS3Storage(store: Map<string, { body: Buffer; contentType: string }>) {
    const readSpy = vi.fn();
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const key = new URL(url).pathname.replace(/^\/nhai-dpr-demo\//, "");

      const entry = store.get(key);
      if (!entry) {
        return new Response(null, { status: 404 });
      }

      if (method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: {
            "content-length": String(entry.body.byteLength),
            "content-type": entry.contentType,
            etag: '"etag-phase2x"',
          },
        });
      }

      if (method === "DELETE") {
        store.delete(key);
        return new Response(null, { status: 204 });
      }

      if (method === "GET") {
        const rangeHeader = headers.Range ?? headers.range;
        if (rangeHeader) {
          const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
          if (match) {
            const start = Number(match[1]);
            const end = Number(match[2]);
            const slice = entry.body.subarray(start, end + 1);
            return new Response(new Uint8Array(slice), {
              status: 206,
              headers: {
                "content-length": String(slice.byteLength),
                "content-range": `bytes ${start}-${end}/${entry.body.byteLength}`,
              },
            });
          }
        }
        readSpy();
        return new Response(new Uint8Array(entry.body), {
          status: 200,
          headers: { "content-length": String(entry.body.byteLength) },
        });
      }

      return new Response(null, { status: 405 });
    });

    const storage = new S3CompatibleStorage({
      bucket: "nhai-dpr-demo",
      region: "auto",
      accessKeyId: "test-access-key",
      secretAccessKey: "test-secret-key-at-least-16-chars",
      endpoint: "https://acct.r2.cloudflarestorage.com",
      fetchFn: mockFetch,
    });

    return { storage, readSpy };
  }

  it("preserves local upload mode and supports Range 206 / 416 / full streaming on GET /file", async () => {
    const initRes = await postUploadUrl(
      new NextRequest(`http://localhost:3000/api/projects/${projectAId}/documents/upload-url`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          documentType: "BOQ",
          fileName: "local-test.pdf",
          contentType: "application/pdf",
          fileSizeBytes: SAMPLE_PDF.byteLength,
        }),
      }),
      { params: Promise.resolve({ projectId: projectAId }) }
    );
    expect(initRes.status).toBe(200);
    const initBody = (await initRes.json()) as { mode: string };
    expect(initBody.mode).toBe("local");

    const [created] = await uploadDocumentsToProject(
      {
        projectId: projectAId,
        documentType: "BOQ",
        files: [
          {
            name: "local-test.pdf",
            type: "application/pdf",
            buffer: SAMPLE_PDF,
          },
        ],
      },
      { db: conn.db }
    );

    // Valid byte range -> 206 Partial Content
    const rangeRes = await getDocumentFile(
      new NextRequest(
        `http://localhost:3000/api/documents/${created.id}/file?projectId=${projectAId}`,
        { headers: { range: "bytes=0-7" } }
      ),
      { params: Promise.resolve({ documentId: created.id }) }
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-range")).toBe(
      `bytes 0-7/${SAMPLE_PDF.byteLength}`
    );
    expect(rangeRes.headers.get("accept-ranges")).toBe("bytes");
    expect(await rangeRes.text()).toBe("%PDF-1.7");

    // Suffix byte range -> 206 Partial Content
    const suffixRes = await getDocumentFile(
      new NextRequest(
        `http://localhost:3000/api/documents/${created.id}/file?projectId=${projectAId}`,
        { headers: { range: "bytes=-6" } }
      ),
      { params: Promise.resolve({ documentId: created.id }) }
    );
    expect(suffixRes.status).toBe(206);
    expect(await suffixRes.text()).toBe("%%EOF\n");

    // Unsatisfiable range -> 416 Range Not Satisfiable
    const unsatisfiableRes = await getDocumentFile(
      new NextRequest(
        `http://localhost:3000/api/documents/${created.id}/file?projectId=${projectAId}`,
        { headers: { range: "bytes=99999-100000" } }
      ),
      { params: Promise.resolve({ documentId: created.id }) }
    );
    expect(unsatisfiableRes.status).toBe(416);
    expect(unsatisfiableRes.headers.get("content-range")).toBe(
      `bytes */${SAMPLE_PDF.byteLength}`
    );

    // Malformed & multi-range -> 416
    for (const badRange of ["bytes=abc-def", "bytes=0-1,2-3"]) {
      const badRangeRes = await getDocumentFile(
        new NextRequest(
          `http://localhost:3000/api/documents/${created.id}/file?projectId=${projectAId}`,
          { headers: { range: badRange } }
        ),
        { params: Promise.resolve({ documentId: created.id }) }
      );
      expect(badRangeRes.status).toBe(416);
    }

    // Full download without Range -> 200 OK streamed
    const fullRes = await getDocumentFile(
      new NextRequest(
        `http://localhost:3000/api/documents/${created.id}/file?projectId=${projectAId}&download=1`
      ),
      { params: Promise.resolve({ documentId: created.id }) }
    );
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get("content-disposition")).toContain("attachment");
    expect(Buffer.from(await fullRes.arrayBuffer()).equals(SAMPLE_PDF)).toBe(
      true
    );
  });

  it("completes S3/R2 direct upload, handles idempotent retries, and redirects downloads without buffering", async () => {
    const store = new Map<string, { body: Buffer; contentType: string }>();
    const { storage, readSpy } = createMockS3Storage(store);

    const init = await initDirectDocumentUpload(
      {
        projectId: projectAId,
        documentType: "ALIGNMENT_PLAN",
        fileName: "../../evil-path/NH-753B.pdf",
        contentType: "application/pdf",
        fileSizeBytes: SAMPLE_PDF.byteLength,
      },
      { db: conn.db, storage }
    );

    expect(init.mode).toBe("s3");
    if (init.mode !== "s3") throw new Error("Expected s3 mode");

    expect(init.method).toBe("PUT");
    expect(init.uploadUrl).toContain(
      `https://acct.r2.cloudflarestorage.com/nhai-dpr-demo/projects/${projectAId}/${init.uploadId}.pdf`
    );

    // Simulate direct browser PUT to R2
    const key = `projects/${projectAId}/${init.uploadId}.pdf`;
    store.set(key, { body: SAMPLE_PDF, contentType: "application/pdf" });

    // First completion -> registers document
    const first = await completeDirectDocumentUpload(
      { projectId: projectAId, uploadToken: init.uploadToken },
      { db: conn.db, storage }
    );
    expect(first.deduplicated).toBe(false);
    expect(first.document.id).toBe(init.uploadId);
    expect(first.document.fileName).toBe("NH-753B.pdf");
    expect(first.document.fileSizeBytes).toBe(SAMPLE_PDF.byteLength);

    // Duplicate completion -> idempotent
    const second = await completeDirectDocumentUpload(
      { projectId: projectAId, uploadToken: init.uploadToken },
      { db: conn.db, storage }
    );
    expect(second.deduplicated).toBe(true);
    expect(second.document.id).toBe(first.document.id);

    // S3 download returns presigned redirect without buffering file via storage.read()
    const access = await openDocumentFileAccess(
      first.document.id,
      { projectId: projectAId, download: true },
      { db: conn.db, storage }
    );
    expect(access.mode).toBe("presigned-redirect");
    if (access.mode === "presigned-redirect") {
      expect(access.url).toContain("X-Amz-Signature=");
      expect(access.url).toContain("response-content-disposition=");
    }
    expect(readSpy).not.toHaveBeenCalled();
  });

  it("rejects missing objects, size mismatches, non-PDF signatures, cross-project tokens, and expired tokens", async () => {
    const store = new Map<string, { body: Buffer; contentType: string }>();
    const { storage } = createMockS3Storage(store);

    const init = await initDirectDocumentUpload(
      {
        projectId: projectAId,
        documentType: "BOQ",
        fileName: "boq.pdf",
        contentType: "application/pdf",
        fileSizeBytes: SAMPLE_PDF.byteLength,
      },
      { db: conn.db, storage }
    );
    if (init.mode !== "s3") throw new Error("Expected s3 mode");

    // 1. Missing object -> StorageObjectNotFoundError (404 via route)
    await expect(
      completeDirectDocumentUpload(
        { projectId: projectAId, uploadToken: init.uploadToken },
        { db: conn.db, storage }
      )
    ).rejects.toThrow(/not found/i);

    const key = `projects/${projectAId}/${init.uploadId}.pdf`;

    // 2. Size mismatch -> 422
    store.set(key, {
      body: Buffer.from("%PDF-1.7 short"),
      contentType: "application/pdf",
    });
    await expect(
      completeDirectDocumentUpload(
        { projectId: projectAId, uploadToken: init.uploadToken },
        { db: conn.db, storage }
      )
    ).rejects.toThrow(/size does not match/i);

    // 3. Invalid Content-Type -> 415
    store.set(key, {
      body: SAMPLE_PDF,
      contentType: "text/html",
    });
    await expect(
      completeDirectDocumentUpload(
        { projectId: projectAId, uploadToken: init.uploadToken },
        { db: conn.db, storage }
      )
    ).rejects.toThrow(/unsupported Content-Type/i);

    // 4. Invalid %PDF- signature with exact expected byte length -> 415
    const fakeBytes = Buffer.alloc(SAMPLE_PDF.byteLength, 0x41);
    store.set(key, {
      body: fakeBytes,
      contentType: "application/pdf",
    });
    await expect(
      completeDirectDocumentUpload(
        { projectId: projectAId, uploadToken: init.uploadToken },
        { db: conn.db, storage }
      )
    ).rejects.toThrow(/valid PDF signature/i);

    // 5. Cross-project completion rejection -> 403
    store.set(key, { body: SAMPLE_PDF, contentType: "application/pdf" });
    const crossRes = await postCompleteUpload(
      new NextRequest(
        `http://localhost:3000/api/projects/${projectBId}/documents/complete`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ uploadToken: init.uploadToken }),
        }
      ),
      { params: Promise.resolve({ projectId: projectBId }) }
    );
    expect(crossRes.status).toBe(403);

    // 6. Expired uploadToken rejected
    const expiredToken = signDirectUploadToken({
      v: 1,
      uploadId: "33333333-3333-4333-8333-333333333333",
      projectId: projectAId,
      storageKey: `projects/${projectAId}/33333333-3333-4333-8333-333333333333.pdf`,
      fileName: "expired.pdf",
      title: "expired",
      documentType: "BOQ",
      expectedSizeBytes: SAMPLE_PDF.byteLength,
      expectedContentType: "application/pdf",
      exp: Math.floor(Date.now() / 1000) - 10,
    });
    expect(verifyDirectUploadToken(expiredToken)).toBeNull();
  });

  it("blocks unauthenticated requests to upload-url, complete, and file endpoints via proxy", async () => {
    Object.assign(process.env, { NODE_ENV: "production" });

    for (const [method, url] of [
      ["POST", `https://demo.example.com/api/projects/${projectAId}/documents/upload-url`],
      ["POST", `https://demo.example.com/api/projects/${projectAId}/documents/complete`],
      ["GET", "https://demo.example.com/api/documents/doc-1/file"],
    ] as const) {
      const res = await proxy(
        new NextRequest(url, {
          method,
          headers: {
            origin: "https://demo.example.com",
            host: "demo.example.com",
          },
        })
      );
      expect(res.status).toBe(401);
    }
  });
});
