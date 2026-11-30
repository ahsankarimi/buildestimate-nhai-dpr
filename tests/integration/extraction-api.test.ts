import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GET as getDocExtractions,
  POST as postDocExtract,
} from "@/app/api/documents/[documentId]/extract/route";
import { GET as getJob } from "@/app/api/extractions/jobs/[jobId]/route";
import { PATCH as patchReview } from "@/app/api/extractions/results/[resultId]/review/route";
import { GET as getResult } from "@/app/api/extractions/results/[resultId]/route";
import { GET as getProjectExtractions } from "@/app/api/projects/[projectId]/extractions/route";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  evidenceReferences,
  extractionJobs,
  extractionResults,
} from "@/db/schema";
import { processDocumentById, uploadDocumentsToProject } from "@/modules/documents/service";
import { LocalFileStorage } from "@/modules/documents/storage/local-storage";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import { createDigitalTextPdf } from "../fixtures/pdf-fixtures";

interface GlobalWithTestDb {
  __nhaiDprDb?: DatabaseConnection;
}

describe("Module 3 Extraction API Routes (Integration)", () => {
  let tempStorageDir: string;
  let originalDbUrl: string | undefined;
  let originalStorageRoot: string | undefined;
  let originalGeminiKey: string | undefined;
  let conn: DatabaseConnection;
  let projectId: string;
  let otherProjectId: string;
  let documentId: string;

  beforeEach(async () => {
    originalDbUrl = process.env.DATABASE_URL;
    originalStorageRoot = process.env.STORAGE_ROOT;
    originalGeminiKey = process.env.GEMINI_API_KEY;

    tempStorageDir = mkdtempSync(path.join(os.tmpdir(), "nhai-ext-api-"));
    process.env.DATABASE_URL = ":memory:";
    process.env.STORAGE_ROOT = tempStorageDir;
    delete process.env.GEMINI_API_KEY;

    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);

    const globalCache = globalThis as unknown as GlobalWithTestDb;
    globalCache.__nhaiDprDb = conn;

    const projectA = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-API-EXT-1",
        name: "API Extraction Corridor",
        highwayNumber: "NH-44",
        state: "Haryana",
        corridorLengthKm: 42.5,
        projectType: "HAM",
      }),
      conn.db
    );
    const projectB = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-API-EXT-2",
        name: "Other Extraction Corridor",
        highwayNumber: "NH-48",
        state: "Gujarat",
        corridorLengthKm: 20,
        projectType: "EPC",
      }),
      conn.db
    );

    projectId = projectA.id;
    otherProjectId = projectB.id;

    const storage = new LocalFileStorage(tempStorageDir);
    const pdf = await createDigitalTextPdf();
    const [doc] = await uploadDocumentsToProject(
      {
        projectId,
        documentType: "MAIN_REPORT",
        files: [{ name: "dpr.pdf", type: "application/pdf", buffer: pdf }],
      },
      { db: conn.db, storage }
    );
    documentId = doc.id;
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

    if (originalGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalGeminiKey;

    rmSync(tempStorageDir, { recursive: true, force: true });
  });

  it("enforces preconditions, API key configuration errors, cross-project isolation, and review endpoints", async () => {
    // 422 when document has not been processed by Module 2 yet
    const unprocessedRes = await postDocExtract(
      new NextRequest(
        `http://localhost:3000/api/documents/${documentId}/extract`,
        { method: "POST" }
      ),
      { params: Promise.resolve({ documentId }) }
    );
    expect(unprocessedRes.status).toBe(422);

    // Process PDF first
    await processDocumentById(
      documentId,
      { projectId },
      { db: conn.db, storage: new LocalFileStorage(tempStorageDir) }
    );

    // 503 when GEMINI_API_KEY is not configured
    const missingKeyRes = await postDocExtract(
      new NextRequest(
        `http://localhost:3000/api/documents/${documentId}/extract`,
        {
          method: "POST",
          body: JSON.stringify({ projectId }),
          headers: { "Content-Type": "application/json" },
        }
      ),
      { params: Promise.resolve({ documentId }) }
    );
    expect(missingKeyRes.status).toBe(503);

    // 404 on cross-project document mismatch
    const mismatchGet = await getDocExtractions(
      new NextRequest(
        `http://localhost:3000/api/documents/${documentId}/extract?projectId=${otherProjectId}`
      ),
      { params: Promise.resolve({ documentId }) }
    );
    expect(mismatchGet.status).toBe(404);

    // Seed an extraction job + result directly to test GET & PATCH review API endpoints cleanly.
    const now = new Date().toISOString();
    const jobId = "job-api-1";
    const resultId = "res-api-1";

    await conn.db.insert(extractionJobs).values({
      id: jobId,
      projectId,
      documentId,
      documentClassification: "Main DPR Technical Report",
      targetCategoriesJson: JSON.stringify(["PROJECT_METADATA"]),
      status: "COMPLETED",
      modelName: "gemini-2.5-flash-mock",
      promptVersion: "v1",
      schemaVersion: "m3-v1",
      totalPages: 1,
      totalChunks: 1,
      completedChunks: 1,
      failedChunks: 0,
      chunkMaxPages: 4,
      chunkMaxChars: 18000,
      contentHash: "hash-1",
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(extractionResults).values({
      id: resultId,
      jobId,
      projectId,
      documentId,
      category: "PROJECT_METADATA",
      fieldKey: "nationalHighwayNumber",
      itemLabel: "National Highway Number",
      extractedValueJson: JSON.stringify("NH-44"),
      sourcePageNumber: 1,
      evidenceSnippet: "NH-44 corridor",
      confidence: 0.95,
      extractionStatus: "EXTRACTED",
      verificationStatus: "VERIFIED",
      reviewStatus: "PENDING_REVIEW",
      modelName: "gemini-2.5-flash-mock",
      promptVersion: "v1",
      schemaVersion: "m3-v1",
      dedupKey: "PROJECT_METADATA:nationalHighwayNumber",
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(evidenceReferences).values({
      id: "ev-api-1",
      extractionResultId: resultId,
      documentId,
      pageNumber: 1,
      evidenceSnippet: "NH-44 corridor",
      verified: true,
      verificationMethod: "EXACT",
      matchOffset: 10,
      createdAt: now,
    });

    const jobRes = await getJob(
      new NextRequest(`http://localhost:3000/api/extractions/jobs/${jobId}`),
      { params: Promise.resolve({ jobId }) }
    );
    expect(jobRes.status).toBe(200);

    const listProjRes = await getProjectExtractions(
      new NextRequest(
        `http://localhost:3000/api/projects/${projectId}/extractions?category=PROJECT_METADATA`
      ),
      { params: Promise.resolve({ projectId }) }
    );
    expect(listProjRes.status).toBe(200);
    const listProjBody = await listProjRes.json();
    expect(listProjBody.total).toBe(1);

    // 400 invalid review payload (EDITED without editedValue)
    const badReviewRes = await patchReview(
      new NextRequest(
        `http://localhost:3000/api/extractions/results/${resultId}/review`,
        {
          method: "PATCH",
          body: JSON.stringify({ action: "EDITED" }),
          headers: { "Content-Type": "application/json" },
        }
      ),
      { params: Promise.resolve({ resultId }) }
    );
    expect(badReviewRes.status).toBe(400);

    // 404 cross-project review attempt
    const crossReviewRes = await patchReview(
      new NextRequest(
        `http://localhost:3000/api/extractions/results/${resultId}/review?projectId=${otherProjectId}`,
        {
          method: "PATCH",
          body: JSON.stringify({ action: "APPROVED" }),
          headers: { "Content-Type": "application/json" },
        }
      ),
      { params: Promise.resolve({ resultId }) }
    );
    expect(crossReviewRes.status).toBe(404);

    // 200 valid review
    const okReviewRes = await patchReview(
      new NextRequest(
        `http://localhost:3000/api/extractions/results/${resultId}/review?projectId=${projectId}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            action: "APPROVED",
            comment: "Matches PDF page 1",
            reviewerIdentity: "audit-tester",
          }),
          headers: { "Content-Type": "application/json" },
        }
      ),
      { params: Promise.resolve({ resultId }) }
    );
    expect(okReviewRes.status).toBe(200);

    const resultDetailsRes = await getResult(
      new NextRequest(
        `http://localhost:3000/api/extractions/results/${resultId}?projectId=${projectId}`
      ),
      { params: Promise.resolve({ resultId }) }
    );
    expect(resultDetailsRes.status).toBe(200);
    const resultDetailsBody = await resultDetailsRes.json();
    expect(resultDetailsBody.result.reviewStatus).toBe("APPROVED");
    expect(resultDetailsBody.reviewHistory).toHaveLength(1);
    expect(resultDetailsBody.evidenceReferences).toHaveLength(1);
  });
});
