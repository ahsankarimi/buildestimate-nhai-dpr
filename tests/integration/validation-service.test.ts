import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  auditLogs,
  documents,
  extractedBoqItems,
  extractedFacts,
  extractedSchedules,
  extractedStructures,
  extractionJobs,
  extractionResults,
  pages,
  validationFindingReviews,
  validationFindings,
  validationJobs,
} from "@/db/schema";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import {
  createCustomValidationRule,
  getFindingDetails,
  listProjectFindings,
  listValidationRules,
  reviewValidationFinding,
  runProjectValidation,
} from "@/modules/validation/service";

describe("Module 4 Validation Service (Integration)", () => {
  let conn: DatabaseConnection;
  let projectAId: string;
  let projectBId: string;
  let docAId: string;

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);

    const projectA = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-VAL-SVC-1",
        name: "Validation Service Test Corridor",
        highwayNumber: "NH-44",
        state: "Karnataka",
        corridorLengthKm: 40,
        projectType: "HAM",
      }),
      conn.db
    );
    const projectB = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-VAL-SVC-2",
        name: "Isolated Corridor B",
        highwayNumber: "NH-27",
        state: "Assam",
        corridorLengthKm: 15,
        projectType: "EPC",
      }),
      conn.db
    );

    projectAId = projectA.id;
    projectBId = projectB.id;
    docAId = randomUUID();
    const pageId = randomUUID();
    const extJobId = randomUUID();
    const boqResId = randomUUID();
    const strResId = randomUUID();
    const schResId = randomUUID();
    const factResId = randomUUID();
    const now = new Date().toISOString();

    await conn.db.insert(documents).values({
      id: docAId,
      projectId: projectAId,
      title: "BOQ & Main Report",
      documentType: "BOQ",
      fileName: "nh44-boq.pdf",
      storageKey: "test/nh44-boq.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: 2048,
      sha256Checksum: "checksum-val-svc-1",
      ingestionStatus: "PARSED",
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(pages).values({
      id: pageId,
      documentId: docAId,
      pageNumber: 4,
      rawText: "Sample BOQ page 4",
      charCount: 17,
      textSource: "DIGITAL",
      extractionStatus: "EXTRACTED",
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(extractionJobs).values({
      id: extJobId,
      projectId: projectAId,
      documentId: docAId,
      documentClassification: "BOQ",
      targetCategoriesJson: JSON.stringify(["BOQ_INFORMATION"]),
      status: "COMPLETED",
      modelName: "gemini-2.5-flash",
      promptVersion: "v1",
      schemaVersion: "v1",
      totalPages: 1,
      totalChunks: 1,
      completedChunks: 1,
      failedChunks: 0,
      chunkMaxPages: 5,
      chunkMaxChars: 12000,
      contentHash: "hash-val-svc-1",
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(extractionResults).values([
      {
        id: boqResId,
        jobId: extJobId,
        projectId: projectAId,
        documentId: docAId,
        category: "BOQ_INFORMATION",
        fieldKey: "boq_item_1_1",
        itemLabel: "BOQ 1.1 Granular Sub Base",
        extractedValueJson: "{}",
        sourcePageNumber: 4,
        confidence: 0.92,
        extractionStatus: "EXTRACTED",
        verificationStatus: "VERIFIED",
        modelName: "gemini-2.5-flash",
        promptVersion: "v1",
        schemaVersion: "v1",
        dedupKey: "res-boq-1",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: strResId,
        jobId: extJobId,
        projectId: projectAId,
        documentId: docAId,
        category: "BRIDGES_STRUCTURES",
        fieldKey: "structure_mnb_1",
        itemLabel: "MNB-1 Minor Bridge",
        extractedValueJson: "{}",
        sourcePageNumber: 4,
        confidence: 0.9,
        extractionStatus: "EXTRACTED",
        verificationStatus: "VERIFIED",
        modelName: "gemini-2.5-flash",
        promptVersion: "v1",
        schemaVersion: "v1",
        dedupKey: "res-str-1",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: schResId,
        jobId: extJobId,
        projectId: projectAId,
        documentId: docAId,
        category: "TECHNICAL_SCHEDULE",
        fieldKey: "sch_culvert",
        itemLabel: "Culvert Construction",
        extractedValueJson: "{}",
        sourcePageNumber: 4,
        confidence: 0.88,
        extractionStatus: "EXTRACTED",
        verificationStatus: "VERIFIED",
        modelName: "gemini-2.5-flash",
        promptVersion: "v1",
        schemaVersion: "v1",
        dedupKey: "res-sch-1",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: factResId,
        jobId: extJobId,
        projectId: projectAId,
        documentId: docAId,
        category: "HIGHWAY_ALIGNMENT",
        fieldKey: "project_chainage_bounds",
        itemLabel: "Project Chainage Bounds",
        extractedValueJson: "{}",
        sourcePageNumber: 4,
        confidence: 0.95,
        extractionStatus: "EXTRACTED",
        verificationStatus: "VERIFIED",
        modelName: "gemini-2.5-flash",
        promptVersion: "v1",
        schemaVersion: "v1",
        dedupKey: "res-fact-1",
        createdAt: now,
        updatedAt: now,
      },
    ]);

    await conn.db.insert(extractedBoqItems).values([
      {
        id: randomUUID(),
        jobId: extJobId,
        extractionResultId: boqResId,
        projectId: projectAId,
        documentId: docAId,
        pageId,
        sourcePageNumber: 4,
        itemNumber: "1.1",
        description: "Granular Sub Base",
        unit: "cum",
        rawQuantity: "100",
        rawRate: "1200",
        rawAmount: "150000", // Expected 120,000 -> Arithmetic FAIL!
        normalizedQuantity: 100,
        normalizedRateInr: 1200,
        normalizedAmountInr: 150000,
        confidence: 0.92,
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
    ]);

    await conn.db.insert(extractedStructures).values([
      {
        id: randomUUID(),
        jobId: extJobId,
        extractionResultId: strResId,
        projectId: projectAId,
        documentId: docAId,
        pageId,
        sourcePageNumber: 4,
        structureIdCode: "MNB-1",
        structureType: "MINOR_BRIDGE",
        spanArrangement: "2 x 15m",
        totalLength: "30 m",
        numberOfSpans: 2,
        confidence: 0.9,
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
    ]);

    await conn.db.insert(extractedSchedules).values([
      {
        id: randomUUID(),
        jobId: extJobId,
        extractionResultId: schResId,
        projectId: projectAId,
        documentId: docAId,
        pageId,
        sourcePageNumber: 4,
        activityName: "Culvert Construction",
        durationText: "90 days",
        startInfo: "2026-02-01",
        endInfo: "2026-05-02",
        confidence: 0.88,
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
    ]);

    await conn.db.insert(extractedFacts).values([
      {
        id: randomUUID(),
        projectId: projectAId,
        documentId: docAId,
        pageId,
        jobId: extJobId,
        extractionResultId: factResId,
        factCategory: "ALIGNMENT",
        factKey: "project_chainage_bounds",
        factValue: "Km 0 to Km 40",
        numericValue: 40,
        unit: "km",
        chainageFromKm: 0,
        chainageToKm: 40,
        sourcePageNumber: 4,
        extractionStatus: "EXTRACTED",
        reviewStatus: "PENDING_REVIEW",
        confidence: 0.95,
        createdAt: now,
      },
    ]);
  });

  afterEach(() => {
    conn.client.close();
  });

  it("persists findings cleanly, prevents duplicate runs unless forced, and enforces project isolation", async () => {
    const run1 = await runProjectValidation(conn.db, projectAId, {
      forceRevalidate: false,
      triggeredBy: "qa-tester",
    });

    expect(run1.deduplicated).toBe(false);
    expect(run1.job.status).toBe("COMPLETED");
    expect(run1.summary.failedCount).toBeGreaterThanOrEqual(1);
    expect(run1.summary.passedCount).toBeGreaterThanOrEqual(3);
    expect(run1.summary.unverifiedCount).toBeGreaterThanOrEqual(2);

    const run2 = await runProjectValidation(conn.db, projectAId, {
      forceRevalidate: false,
      triggeredBy: "qa-tester",
    });
    expect(run2.deduplicated).toBe(true);
    expect(run2.job.id).toBe(run1.job.id);

    const run3 = await runProjectValidation(conn.db, projectAId, {
      forceRevalidate: true,
      triggeredBy: "qa-tester",
    });
    expect(run3.deduplicated).toBe(false);
    expect(run3.job.id).not.toBe(run1.job.id);

    const projectJobs = await conn.db
      .select()
      .from(validationJobs)
      .where(eq(validationJobs.projectId, projectAId));
    expect(projectJobs).toHaveLength(2);

    const projectBFindings = await listProjectFindings(conn.db, projectBId, {});
    expect(projectBFindings.jobId).toBeNull();
    expect(projectBFindings.findings).toHaveLength(0);
  });

  it("records finding review history, updates statuses, writes audit logs, and runs custom rules", async () => {
    await createCustomValidationRule(conn.db, {
      ruleCode: "NHAI-CUSTOM-LEN",
      standardBody: "NHAI",
      standardName: "Project Scope Check",
      standardEdition: "2026",
      clauseRef: "Schedule A",
      title: "Minimum Corridor Length Check",
      description: "Verifies corridor length is >= 50 km.",
      severity: "HIGH",
      sourceReference: "Concession Agreement Schedule A (Verified)",
      verificationStatus: "VERIFIED",
      isActive: true,
      expression: {
        targetScope: "PROJECT",
        requiredFields: ["projectLengthKm"],
        check: {
          leftField: "projectLengthKm",
          operator: "GTE",
          rightValue: 50,
          formulaLabel: "projectLengthKm >= 50",
        },
      },
    });

    const rules = await listValidationRules(conn.db);
    expect(rules.some((r) => r.ruleCode === "NHAI-CUSTOM-LEN")).toBe(true);

    const runResult = await runProjectValidation(conn.db, projectAId, {
      forceRevalidate: true,
      triggeredBy: "senior-engineer",
    });

    const customFinding = runResult.findings.find((f) => f.ruleCode === "NHAI-CUSTOM-LEN");
    expect(customFinding?.validationStatus).toBe("FAIL");

    const boqFail = runResult.findings.find((f) => f.ruleCode === "DET-BOQ-001");
    expect(boqFail).toBeDefined();

    const reviewed = await reviewValidationFinding(conn.db, boqFail!.id, {
      action: "ACKNOWLEDGED",
      comment: "Flagged in Pre-Bid DPR query #12.",
      reviewerIdentity: "Chief Engineer",
    });

    expect(reviewed.finding.reviewerAction).toBe("ACKNOWLEDGED");
    expect(reviewed.finding.legacyStatus).toBe("ACKNOWLEDGED");
    expect(reviewed.reviewHistory).toHaveLength(1);
    expect(reviewed.reviewHistory[0].comment).toBe("Flagged in Pre-Bid DPR query #12.");

    const details = await getFindingDetails(conn.db, boqFail!.id);
    expect(details.finding.reviewerComment).toBe("Flagged in Pre-Bid DPR query #12.");

    const reviewRows = await conn.db
      .select()
      .from(validationFindingReviews)
      .where(eq(validationFindingReviews.findingId, boqFail!.id));
    expect(reviewRows).toHaveLength(1);

    const logs = await conn.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.projectId, projectAId));
    expect(logs.some((l) => l.action === "VALIDATION_RUN")).toBe(true);
    expect(logs.some((l) => l.action === "FINDING_REVIEWED")).toBe(true);

    const [dbFinding] = await conn.db
      .select()
      .from(validationFindings)
      .where(eq(validationFindings.id, boqFail!.id));
    expect(dbFinding.sourcePageNumber).toBe(4);
  });
});
