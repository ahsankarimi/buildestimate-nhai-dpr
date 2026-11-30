import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getFindingDetail } from "@/app/api/findings/[findingId]/route";
import { PATCH as patchFindingReview } from "@/app/api/findings/[findingId]/review/route";
import { GET as getProjectFindings } from "@/app/api/projects/[projectId]/findings/route";
import {
  GET as getProjectValidationJobs,
  POST as postProjectValidate,
} from "@/app/api/projects/[projectId]/validate/route";
import {
  GET as getValidationRules,
  POST as postValidationRule,
} from "@/app/api/validation/rules/route";
import { GET as getValidationJob } from "@/app/api/validations/jobs/[jobId]/route";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  documents,
  extractedBoqItems,
  extractionJobs,
  extractionResults,
} from "@/db/schema";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";

interface GlobalWithTestDb {
  __nhaiDprDb?: DatabaseConnection;
}

describe("Module 4 Validation API Routes (Integration)", () => {
  let originalDbUrl: string | undefined;
  let conn: DatabaseConnection;
  let projectId: string;

  beforeEach(async () => {
    originalDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = ":memory:";

    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);

    const globalCache = globalThis as unknown as GlobalWithTestDb;
    globalCache.__nhaiDprDb = conn;

    const project = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-VAL-API-1",
        name: "Validation API Test Highway",
        highwayNumber: "NH-66",
        state: "Maharashtra",
        corridorLengthKm: 32,
        projectType: "EPC",
      }),
      conn.db
    );
    projectId = project.id;

    const docId = randomUUID();
    const extJobId = randomUUID();
    const extResId = randomUUID();
    const now = new Date().toISOString();

    await conn.db.insert(documents).values({
      id: docId,
      projectId,
      title: "BOQ Volume II",
      documentType: "BOQ",
      fileName: "vol2-boq.pdf",
      storageKey: "test/vol2-boq.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: 1024,
      sha256Checksum: "api-test-checksum-1",
      ingestionStatus: "PARSED",
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(extractionJobs).values({
      id: extJobId,
      projectId,
      documentId: docId,
      documentClassification: "BOQ",
      targetCategoriesJson: JSON.stringify(["BOQ_INFORMATION"]),
      status: "COMPLETED",
      modelName: "gemini-2.5-flash",
      promptVersion: "v1",
      schemaVersion: "v1",
      totalPages: 2,
      totalChunks: 1,
      completedChunks: 1,
      failedChunks: 0,
      chunkMaxPages: 5,
      chunkMaxChars: 12000,
      contentHash: "hash-val-api-1",
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(extractionResults).values({
      id: extResId,
      jobId: extJobId,
      projectId,
      documentId: docId,
      category: "BOQ_INFORMATION",
      fieldKey: "boq_3_1",
      itemLabel: "3.1 Bituminous Macadam",
      extractedValueJson: "{}",
      sourcePageNumber: 2,
      confidence: 0.94,
      extractionStatus: "EXTRACTED",
      verificationStatus: "VERIFIED",
      modelName: "gemini-2.5-flash",
      promptVersion: "v1",
      schemaVersion: "v1",
      dedupKey: "api-boq-res-1",
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(extractedBoqItems).values({
      id: randomUUID(),
      jobId: extJobId,
      extractionResultId: extResId,
      projectId,
      documentId: docId,
      sourcePageNumber: 2,
      itemNumber: "3.1",
      description: "Bituminous Macadam",
      unit: "cum",
      rawQuantity: "50",
      rawRate: "8000",
      rawAmount: "450000", // Expected 400,000 -> FAIL
      normalizedQuantity: 50,
      normalizedRateInr: 8000,
      normalizedAmountInr: 450000,
      confidence: 0.94,
      extractionStatus: "EXTRACTED",
      createdAt: now,
    });
  });

  afterEach(() => {
    const globalCache = globalThis as unknown as GlobalWithTestDb;
    if (globalCache.__nhaiDprDb) {
      globalCache.__nhaiDprDb.client.close();
      delete globalCache.__nhaiDprDb;
    }

    if (originalDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDbUrl;
  });

  it("handles validation run, job status, filtered findings, detail lookup, review updates, and error codes", async () => {
    const badIdRes = await postProjectValidate(
      new NextRequest("http://localhost:3000/api/projects/not-a-uuid/validate", {
        method: "POST",
      }),
      { params: Promise.resolve({ projectId: "not-a-uuid" }) }
    );
    expect(badIdRes.status).toBe(400);

    const missingProjId = randomUUID();
    const notFoundRes = await postProjectValidate(
      new NextRequest(`http://localhost:3000/api/projects/${missingProjId}/validate`, {
        method: "POST",
      }),
      { params: Promise.resolve({ projectId: missingProjId }) }
    );
    expect(notFoundRes.status).toBe(404);

    const runRes = await postProjectValidate(
      new NextRequest(`http://localhost:3000/api/projects/${projectId}/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          triggeredBy: "api-reviewer",
          tolerance: { amountAbsoluteToleranceInr: 1 },
        }),
      }),
      { params: Promise.resolve({ projectId }) }
    );
    expect(runRes.status).toBe(201);
    const runBody = (await runRes.json()) as {
      deduplicated: boolean;
      job: { id: string; status: string };
      findings: Array<{ id: string; ruleCode: string; validationStatus: string }>;
    };
    expect(runBody.deduplicated).toBe(false);
    expect(runBody.job.status).toBe("COMPLETED");

    const jobsRes = await getProjectValidationJobs(
      new NextRequest(`http://localhost:3000/api/projects/${projectId}/validate`),
      { params: Promise.resolve({ projectId }) }
    );
    expect(jobsRes.status).toBe(200);
    const jobsBody = (await jobsRes.json()) as { jobs: Array<{ id: string }> };
    expect(jobsBody.jobs).toHaveLength(1);

    const jobRes = await getValidationJob(
      new NextRequest(
        `http://localhost:3000/api/validations/jobs/${runBody.job.id}?projectId=${projectId}`
      ),
      { params: Promise.resolve({ jobId: runBody.job.id }) }
    );
    expect(jobRes.status).toBe(200);

    const findingsRes = await getProjectFindings(
      new NextRequest(
        `http://localhost:3000/api/projects/${projectId}/findings?category=BOQ&status=FAIL`
      ),
      { params: Promise.resolve({ projectId }) }
    );
    expect(findingsRes.status).toBe(200);
    const findingsBody = (await findingsRes.json()) as {
      findings: Array<{ id: string; ruleCode: string; validationStatus: string }>;
    };
    expect(findingsBody.findings).toHaveLength(1);
    expect(findingsBody.findings[0].ruleCode).toBe("DET-BOQ-001");

    const targetFindingId = findingsBody.findings[0].id;

    const detailRes = await getFindingDetail(
      new NextRequest(
        `http://localhost:3000/api/findings/${targetFindingId}?projectId=${projectId}`
      ),
      { params: Promise.resolve({ findingId: targetFindingId }) }
    );
    expect(detailRes.status).toBe(200);

    const badReviewRes = await patchFindingReview(
      new NextRequest(
        `http://localhost:3000/api/findings/${targetFindingId}/review?projectId=${projectId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "PENDING_REVIEW", comment: "nope" }),
        }
      ),
      { params: Promise.resolve({ findingId: targetFindingId }) }
    );
    expect(badReviewRes.status).toBe(400);

    const reviewRes = await patchFindingReview(
      new NextRequest(
        `http://localhost:3000/api/findings/${targetFindingId}/review?projectId=${projectId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "RESOLVED",
            comment: "Consultant revised BOQ sheet in addendum #1.",
            reviewerIdentity: "PD NHAI",
          }),
        }
      ),
      { params: Promise.resolve({ findingId: targetFindingId }) }
    );
    expect(reviewRes.status).toBe(200);
    const reviewBody = (await reviewRes.json()) as {
      finding: { reviewerAction: string; legacyStatus: string };
      reviewHistory: Array<{ action: string }>;
    };
    expect(reviewBody.finding.reviewerAction).toBe("RESOLVED");
    expect(reviewBody.finding.legacyStatus).toBe("RESOLVED");
    expect(reviewBody.reviewHistory).toHaveLength(1);
  });

  it("lists configurable rules and supports creating custom rules with duplicate prevention", async () => {
    const listRes = await getValidationRules(
      new NextRequest("http://localhost:3000/api/validation/rules")
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      rules: Array<{ ruleCode: string; verificationStatus: string }>;
    };
    expect(listBody.rules.some((r) => r.ruleCode === "DET-BOQ-001")).toBe(true);
    expect(
      listBody.rules.some(
        (r) => r.ruleCode === "STD-IRC-SP84-UNVERIFIED" && r.verificationStatus === "UNVERIFIED"
      )
    ).toBe(true);

    const payload = {
      ruleCode: "CUST-MORTH-SPEC",
      standardBody: "MORTH",
      standardName: "MoRTH Reference Tag Presence",
      clauseRef: "Project Manual Cl 1.2",
      title: "BOQ MoRTH Reference Check",
      description: "Verifies BOQ items carry an extracted MoRTH specification reference.",
      severity: "LOW",
      sourceReference: "Internal DPR QA Checklist",
      verificationStatus: "VERIFIED",
      expression: {
        targetScope: "BOQ_ITEM",
        requiredFields: ["description"],
        check: {
          leftField: "morthSpecRef",
          operator: "NOT_EMPTY",
          formulaLabel: "morthSpecRef != empty",
        },
      },
    };

    const createRes = await postValidationRule(
      new NextRequest("http://localhost:3000/api/validation/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
    );
    expect(createRes.status).toBe(201);

    const dupRes = await postValidationRule(
      new NextRequest("http://localhost:3000/api/validation/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
    );
    expect(dupRes.status).toBe(409);
  });
});
