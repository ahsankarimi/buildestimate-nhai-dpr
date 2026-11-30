import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getFindingDetail } from "@/app/api/findings/[findingId]/route";
import { PATCH as patchFindingReview } from "@/app/api/findings/[findingId]/review/route";
import { GET as getProjectFindings } from "@/app/api/projects/[projectId]/findings/route";
import { POST as postProjectValidate } from "@/app/api/projects/[projectId]/validate/route";
import { POST as postValidationRule } from "@/app/api/validation/rules/route";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  extractedBoqItems,
  extractedFacts,
  extractedSchedules,
  extractedStructures,
  extractionJobs,
  extractionResults,
  pages,
} from "@/db/schema";
import {
  processDocumentById,
  uploadDocumentsToProject,
} from "@/modules/documents/service";
import { LocalFileStorage } from "@/modules/documents/storage/local-storage";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";

interface GlobalWithTestDb {
  __nhaiDprDb?: DatabaseConnection;
}

async function createSyntheticDprPdfBuffer(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const p1 = doc.addPage([595, 842]);
  p1.drawText("BOQ Schedule of Quantities - NH-48 Package IV", { x: 40, y: 780, size: 13, font });
  p1.drawText("1.1 Earthwork Excavation | cum | 250 | 1425.50 | 356375.00", { x: 40, y: 740, size: 10, font });
  p1.drawText("1.2 Subgrade Compaction | cum | 100 | 850.00 | 92000.00", { x: 40, y: 720, size: 10, font });
  p1.drawText("1.3 Prime Coat Application | sqm | 5000 | | 125000.00", { x: 40, y: 700, size: 10, font });

  const p2 = doc.addPage([595, 842]);
  p2.drawText("Bridge Inventory & Technical Schedule", { x: 40, y: 780, size: 13, font });
  p2.drawText("Major Bridge MJB-2: 2x25m + 1x35m, Total Length 85 m, Deck W=12m, t=0.45m", { x: 40, y: 740, size: 10, font });
  p2.drawText("Activity A: Subgrade Prep | Start: Month 1 | End: Month 6 | Duration: 6 months", { x: 40, y: 720, size: 10, font });
  p2.drawText("Activity B: Deck Slab | Start: 2026-08-01 | End: 2026-06-01 | Duration: -30 days", { x: 40, y: 700, size: 10, font });

  return Buffer.from(await doc.save());
}

describe("Module 4 Audit — Realistic E2E Validation, Evidence & Security (Integration)", () => {
  let tempStorageDir: string;
  let originalDbUrl: string | undefined;
  let originalStorageRoot: string | undefined;
  let conn: DatabaseConnection;
  let projectAId: string;
  let projectBId: string;
  let documentId: string;
  let boqCorrectResId: string;

  beforeEach(async () => {
    originalDbUrl = process.env.DATABASE_URL;
    originalStorageRoot = process.env.STORAGE_ROOT;
    tempStorageDir = mkdtempSync(path.join(os.tmpdir(), "nhai-val-e2e-"));
    process.env.DATABASE_URL = ":memory:";
    process.env.STORAGE_ROOT = tempStorageDir;

    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);
    const globalCache = globalThis as unknown as GlobalWithTestDb;
    globalCache.__nhaiDprDb = conn;

    const projectA = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-E2E-AUD-1",
        name: "NH-48 Audit Corridor",
        highwayNumber: "NH-48",
        state: "Rajasthan",
        corridorLengthKm: 35.5,
        projectType: "HAM",
      }),
      conn.db
    );
    const projectB = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-E2E-AUD-2",
        name: "Isolated Foreign Corridor",
        highwayNumber: "NH-19",
        state: "Bihar",
        corridorLengthKm: 18,
        projectType: "EPC",
      }),
      conn.db
    );
    projectAId = projectA.id;
    projectBId = projectB.id;

    // Step 1: Real PDF upload + Module 2 PDF processing
    const storage = new LocalFileStorage(tempStorageDir);
    const pdfBuf = await createSyntheticDprPdfBuffer();
    const [uploaded] = await uploadDocumentsToProject(
      {
        projectId: projectAId,
        documentType: "MAIN_REPORT",
        files: [{ name: "nh48-dpr-audit.pdf", type: "application/pdf", buffer: pdfBuf }],
      },
      { db: conn.db, storage }
    );
    documentId = uploaded.id;
    await processDocumentById(
      documentId,
      { projectId: projectAId },
      { db: conn.db, storage }
    );

    const docPages = await conn.db.select().from(pages).where(eq(pages.documentId, documentId));
    const page1 = docPages.find((p) => p.pageNumber === 1)!;
    const page2 = docPages.find((p) => p.pageNumber === 2)!;

    // Step 2: Persist realistic extracted records referencing real processed pages (0 Gemini calls)
    const extJobId = randomUUID();
    const now = new Date().toISOString();
    boqCorrectResId = randomUUID();
    const boqWrongResId = randomUUID();
    const boqMissingResId = randomUUID();
    const bridgeResId = randomUUID();
    const schValidResId = randomUUID();
    const schInvalidResId = randomUUID();
    const chainageResId = randomUUID();

    await conn.db.insert(extractionJobs).values({
      id: extJobId,
      projectId: projectAId,
      documentId,
      documentClassification: "MAIN_REPORT",
      targetCategoriesJson: JSON.stringify(["BOQ_INFORMATION", "BRIDGES_STRUCTURES", "TECHNICAL_SCHEDULE"]),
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
      contentHash: "e2e-audit-hash",
      createdAt: now,
      updatedAt: now,
    });

    const resBase = {
      jobId: extJobId,
      projectId: projectAId,
      documentId,
      extractedValueJson: "{}",
      confidence: 0.95,
      extractionStatus: "EXTRACTED" as const,
      verificationStatus: "VERIFIED" as const,
      modelName: "gemini-2.5-flash",
      promptVersion: "v1",
      schemaVersion: "v1",
      createdAt: now,
      updatedAt: now,
    };

    await conn.db.insert(extractionResults).values([
      { ...resBase, id: boqCorrectResId, category: "BOQ_INFORMATION", fieldKey: "boq_1_1", itemLabel: "1.1 Excavation", sourcePageNumber: 1, dedupKey: "e2e-1" },
      { ...resBase, id: boqWrongResId, category: "BOQ_INFORMATION", fieldKey: "boq_1_2", itemLabel: "1.2 Compaction", sourcePageNumber: 1, dedupKey: "e2e-2" },
      { ...resBase, id: boqMissingResId, category: "BOQ_INFORMATION", fieldKey: "boq_1_3", itemLabel: "1.3 Prime Coat", sourcePageNumber: 1, dedupKey: "e2e-3" },
      { ...resBase, id: bridgeResId, category: "BRIDGES_STRUCTURES", fieldKey: "bridge_mjb2", itemLabel: "MJB-2", sourcePageNumber: 2, dedupKey: "e2e-4" },
      { ...resBase, id: schValidResId, category: "TECHNICAL_SCHEDULE", fieldKey: "sch_valid", itemLabel: "Subgrade Prep", sourcePageNumber: 2, dedupKey: "e2e-5" },
      { ...resBase, id: schInvalidResId, category: "TECHNICAL_SCHEDULE", fieldKey: "sch_invalid", itemLabel: "Deck Slab", sourcePageNumber: 2, dedupKey: "e2e-6" },
      { ...resBase, id: chainageResId, category: "HIGHWAY_ALIGNMENT", fieldKey: "chainage", itemLabel: "Chainage", sourcePageNumber: 2, dedupKey: "e2e-7" },
    ]);

    await conn.db.insert(extractedBoqItems).values([
      {
        id: randomUUID(),
        jobId: extJobId,
        extractionResultId: boqCorrectResId,
        projectId: projectAId,
        documentId,
        pageId: page1.id,
        sourcePageNumber: 1,
        itemNumber: "1.1",
        description: "Earthwork Excavation",
        unit: "cum",
        rawQuantity: "250",
        rawRate: "1425.50",
        rawAmount: "356375.00", // 250 * 1425.50 = 356,375.00 EXACT PASS
        normalizedQuantity: 250,
        normalizedRateInr: 1425.5,
        normalizedAmountInr: 356375,
        confidence: 0.96,
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
      {
        id: randomUUID(),
        jobId: extJobId,
        extractionResultId: boqWrongResId,
        projectId: projectAId,
        documentId,
        pageId: page1.id,
        sourcePageNumber: 1,
        itemNumber: "1.2",
        description: "Subgrade Compaction",
        unit: "cum",
        rawQuantity: "100",
        rawRate: "850.00",
        rawAmount: "92000.00", // Expected 85,000.00, Actual 92,000.00 -> FAIL (+7,000)
        normalizedQuantity: 100,
        normalizedRateInr: 850,
        normalizedAmountInr: 92000,
        confidence: 0.94,
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
      {
        id: randomUUID(),
        jobId: extJobId,
        extractionResultId: boqMissingResId,
        projectId: projectAId,
        documentId,
        pageId: page1.id,
        sourcePageNumber: 1,
        itemNumber: "1.3",
        description: "Prime Coat Application",
        unit: "sqm",
        rawQuantity: "5000",
        rawRate: null, // Missing rate -> WARNING
        rawAmount: "125000.00",
        normalizedQuantity: 5000,
        normalizedRateInr: null,
        normalizedAmountInr: 125000,
        confidence: 0.9,
        extractionStatus: "NEEDS_REVIEW",
        createdAt: now,
      },
    ]);

    await conn.db.insert(extractedStructures).values({
      id: randomUUID(),
      jobId: extJobId,
      extractionResultId: bridgeResId,
      projectId: projectAId,
      documentId,
      pageId: page2.id,
      sourcePageNumber: 2,
      structureIdCode: "MJB-2",
      structureType: "MAJOR_BRIDGE",
      spanArrangement: "2x25m + 1x35m", // Expected length = 85.00 m (PASS)
      totalLength: "85 m",
      carriagewayWidth: "12 m",
      numberOfSpans: 3,
      otherDimensionsJson: JSON.stringify({
        thicknessM: 0.45,
        reportedVolumeCum: 500, // Expected 85 * 12 * 0.45 = 459.00 cum -> FAIL (+41.00 cum)
      }),
      confidence: 0.95,
      extractionStatus: "EXTRACTED",
      createdAt: now,
    });

    await conn.db.insert(extractedSchedules).values([
      {
        id: randomUUID(),
        jobId: extJobId,
        extractionResultId: schValidResId,
        projectId: projectAId,
        documentId,
        pageId: page2.id,
        sourcePageNumber: 2,
        activityName: "Subgrade Prep",
        durationText: "6 months",
        startInfo: "Month 1",
        endInfo: "Month 6", // Inclusive Month 1..6 = 180d -> PASS
        confidence: 0.92,
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
      {
        id: randomUUID(),
        jobId: extJobId,
        extractionResultId: schInvalidResId,
        projectId: projectAId,
        documentId,
        pageId: page2.id,
        sourcePageNumber: 2,
        activityName: "Deck Slab",
        durationText: "-30 days", // Negative duration + Start > End -> FAIL
        startInfo: "2026-08-01",
        endInfo: "2026-06-01",
        confidence: 0.91,
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
    ]);

    await conn.db.insert(extractedFacts).values({
      id: randomUUID(),
      projectId: projectAId,
      documentId,
      pageId: page2.id,
      jobId: extJobId,
      extractionResultId: chainageResId,
      factCategory: "ALIGNMENT",
      factKey: "project_chainage",
      factValue: "Km 10.0 to Km 45.5",
      numericValue: 35.5,
      unit: "km",
      chainageFromKm: 10,
      chainageToKm: 45.5,
      sourcePageNumber: 2,
      extractionStatus: "EXTRACTED",
      reviewStatus: "PENDING_REVIEW",
      confidence: 0.96,
      createdAt: now,
    });
  }, 15000);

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
    rmSync(tempStorageDir, { recursive: true, force: true });
  });

  it("verifies independent calculations, evidence attribution, UNVERIFIED rules, and cross-project isolation", async () => {
    const runRes = await postProjectValidate(
      new NextRequest(`http://localhost:3000/api/projects/${projectAId}/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ triggeredBy: "independent-auditor" }),
      }),
      { params: Promise.resolve({ projectId: projectAId }) }
    );
    expect(runRes.status).toBe(201);

    const body = (await runRes.json()) as {
      job: { id: string };
      findings: Array<{
        id: string;
        projectId: string;
        ruleId: string | null;
        ruleCode: string;
        documentId: string | null;
        sourcePageNumber: number | null;
        validationStatus: string;
        expectedValue: string | null;
        actualValue: string | null;
        differenceValue: string | null;
        relatedResultIds: string[];
        calculationEvidence: Record<string, unknown> | null;
      }>;
    };

    // 1. Correct BOQ item (250 * 1425.50 = 356,375.00) -> PASS on Page 1 with evidence & links
    const boq1Pass = body.findings.find(
      (f) => f.ruleCode === "DET-BOQ-001" && f.validationStatus === "PASS"
    );
    expect(boq1Pass).toBeDefined();
    expect(boq1Pass!.expectedValue).toContain("3,56,375.00");
    expect(boq1Pass!.documentId).toBe(documentId);
    expect(boq1Pass!.sourcePageNumber).toBe(1);
    expect(boq1Pass!.relatedResultIds).toContain(boqCorrectResId);
    expect(boq1Pass!.ruleId).not.toBeNull();
    expect(boq1Pass!.projectId).toBe(projectAId);

    // 2. Incorrect BOQ amount (100 * 850 = 85,000 vs 92,000) -> FAIL (+7,000)
    const boq2Fail = body.findings.find(
      (f) => f.ruleCode === "DET-BOQ-001" && f.validationStatus === "FAIL"
    );
    expect(boq2Fail?.expectedValue).toContain("85,000.00");
    expect(boq2Fail?.actualValue).toContain("92,000.00");
    expect(boq2Fail?.differenceValue).toContain("7,000.00");

    // 3. Missing rate -> WARNING
    const boq3Missing = body.findings.find(
      (f) => f.ruleCode === "DET-BOQ-002" && f.actualValue?.includes("rate")
    );
    expect(boq3Missing?.validationStatus).toBe("WARNING");

    // 4. Bridge length (2*25 + 1*35 = 85.00 m) -> PASS on Page 2
    const bridgePass = body.findings.find(
      (f) => f.ruleCode === "DET-QTY-002" && f.validationStatus === "PASS"
    );
    expect(bridgePass?.expectedValue).toBe("85.00 m");
    expect(bridgePass?.sourcePageNumber).toBe(2);

    // 5. Geometric volume (85 * 12 * 0.45 = 459.00 cum vs 500.00 cum) -> FAIL (+41.00 cum)
    const volFail = body.findings.find(
      (f) => f.ruleCode === "DET-QTY-003" && f.validationStatus === "FAIL"
    );
    expect(volFail?.expectedValue).toBe("459.00 cum");
    expect(volFail?.actualValue).toBe("500.00 cum");
    expect(volFail?.differenceValue).toBe("41.00 cum");

    // 6. Valid schedule (Month 1..6 = 180d inclusive vs 6 months) -> PASS
    const schPass = body.findings.find(
      (f) => f.ruleCode === "DET-SCH-001" && f.validationStatus === "PASS"
    );
    expect(schPass).toBeDefined();

    // 7. Invalid schedule (-30 days & Start > End) -> FAIL
    const schNeg = body.findings.find(
      (f) => f.ruleCode === "DET-SCH-001" && f.validationStatus === "FAIL"
    );
    expect(schNeg).toBeDefined();

    // 8. Unverified IRC / MoRTH rules strictly emit UNVERIFIED
    const unverified = body.findings.filter((f) => f.ruleCode.startsWith("STD-"));
    expect(unverified.length).toBeGreaterThanOrEqual(2);
    expect(unverified.every((u) => u.validationStatus === "UNVERIFIED")).toBe(true);

    // 9. Cross-project & single-finding isolation matrix (all 5 cases on GET and PATCH)
    const crossJobRes = await getProjectFindings(
      new NextRequest(
        `http://localhost:3000/api/projects/${projectBId}/findings?jobId=${body.job.id}`
      ),
      { params: Promise.resolve({ projectId: projectBId }) }
    );
    expect(crossJobRes.status).toBe(404);

    // 9a. Correct projectId -> 200
    const okDetail = await getFindingDetail(
      new NextRequest(
        `http://localhost:3000/api/findings/${boq2Fail!.id}?projectId=${projectAId}`
      ),
      { params: Promise.resolve({ findingId: boq2Fail!.id }) }
    );
    expect(okDetail.status).toBe(200);

    // 9b. Incorrect (random) projectId -> 404
    const randomProjId = randomUUID();
    const wrongProjDetail = await getFindingDetail(
      new NextRequest(
        `http://localhost:3000/api/findings/${boq2Fail!.id}?projectId=${randomProjId}`
      ),
      { params: Promise.resolve({ findingId: boq2Fail!.id }) }
    );
    expect(wrongProjDetail.status).toBe(404);

    // 9c. Missing projectId -> 400 (required scope parameter)
    const missingProjDetail = await getFindingDetail(
      new NextRequest(`http://localhost:3000/api/findings/${boq2Fail!.id}`),
      { params: Promise.resolve({ findingId: boq2Fail!.id }) }
    );
    expect(missingProjDetail.status).toBe(400);

    // 9d. Nonexistent finding ID -> 404
    const missingFindingId = randomUUID();
    const missingFindingRes = await getFindingDetail(
      new NextRequest(
        `http://localhost:3000/api/findings/${missingFindingId}?projectId=${projectAId}`
      ),
      { params: Promise.resolve({ findingId: missingFindingId }) }
    );
    expect(missingFindingRes.status).toBe(404);

    // 9e. Finding belonging to Project A requested under Project B -> 404
    const crossFindingDetail = await getFindingDetail(
      new NextRequest(
        `http://localhost:3000/api/findings/${boq2Fail!.id}?projectId=${projectBId}`
      ),
      { params: Promise.resolve({ findingId: boq2Fail!.id }) }
    );
    expect(crossFindingDetail.status).toBe(404);

    // PATCH matrix: wrong projectId (404), nonexistent finding (404), foreign project (404), missing projectId (200), correct projectId (200)
    const wrongProjReview = await patchFindingReview(
      new NextRequest(
        `http://localhost:3000/api/findings/${boq2Fail!.id}/review?projectId=${randomProjId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "ACKNOWLEDGED", comment: "Wrong project ID" }),
        }
      ),
      { params: Promise.resolve({ findingId: boq2Fail!.id }) }
    );
    expect(wrongProjReview.status).toBe(404);

    const nonexistentPatchRes = await patchFindingReview(
      new NextRequest(
        `http://localhost:3000/api/findings/${missingFindingId}/review?projectId=${projectAId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "ACKNOWLEDGED", comment: "Missing finding" }),
        }
      ),
      { params: Promise.resolve({ findingId: missingFindingId }) }
    );
    expect(nonexistentPatchRes.status).toBe(404);

    const crossReviewRes = await patchFindingReview(
      new NextRequest(
        `http://localhost:3000/api/findings/${boq2Fail!.id}/review?projectId=${projectBId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "ACKNOWLEDGED", comment: "Cross project attempt" }),
        }
      ),
      { params: Promise.resolve({ findingId: boq2Fail!.id }) }
    );
    expect(crossReviewRes.status).toBe(404);

    const missingProjReview = await patchFindingReview(
      new NextRequest(
        `http://localhost:3000/api/findings/${boq2Fail!.id}/review`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "ACKNOWLEDGED", comment: "Attempt without projectId scope" }),
        }
      ),
      { params: Promise.resolve({ findingId: boq2Fail!.id }) }
    );
    expect(missingProjReview.status).toBe(400);

    const okReview = await patchFindingReview(
      new NextRequest(
        `http://localhost:3000/api/findings/${boq2Fail!.id}/review?projectId=${projectAId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "RESOLVED", comment: "Resolved with projectId scope" }),
        }
      ),
      { params: Promise.resolve({ findingId: boq2Fail!.id }) }
    );
    expect(okReview.status).toBe(200);
  });

  it("blocks unsafe custom rule field identifiers, unverified-source VERIFIED assertions, and malformed BETWEEN bounds", async () => {
    // 1. Prototype pollution attempt blocked by schema
    const protoRes = await postValidationRule(
      new NextRequest("http://localhost:3000/api/validation/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ruleCode: "SEC-PROTO-1",
          standardBody: "NHAI",
          standardName: "Security Test",
          clauseRef: "Cl 1",
          title: "Proto injection",
          description: "Attempt prototype field access.",
          sourceReference: "Internal QA Standard Document",
          verificationStatus: "UNVERIFIED",
          expression: {
            targetScope: "PROJECT",
            requiredFields: ["__proto__"],
            check: { leftField: "constructor", operator: "NOT_EMPTY", formulaLabel: "bad" },
          },
        }),
      })
    );
    expect(protoRes.status).toBe(400);

    // 2. Placeholder sourceReference rejected when marking VERIFIED
    const placeholderSourceRes = await postValidationRule(
      new NextRequest("http://localhost:3000/api/validation/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ruleCode: "SEC-SRC-1",
          standardBody: "IRC",
          standardName: "IRC Standard",
          clauseRef: "Cl 2",
          title: "Fake source",
          description: "Verify placeholder source blocked when VERIFIED.",
          sourceReference: "N/A",
          verificationStatus: "VERIFIED",
          expression: {
            targetScope: "PROJECT",
            requiredFields: ["projectLengthKm"],
            check: { leftField: "projectLengthKm", operator: "GT", rightValue: 5, formulaLabel: "L > 5" },
          },
        }),
      })
    );
    expect(placeholderSourceRes.status).toBe(400);

    // 3. BETWEEN without maxValue rejected
    const badBetweenRes = await postValidationRule(
      new NextRequest("http://localhost:3000/api/validation/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ruleCode: "SEC-BETWEEN-1",
          standardBody: "DETERMINISTIC",
          standardName: "Bounds Check",
          clauseRef: "Cl 3",
          title: "Incomplete BETWEEN",
          description: "Missing maxValue should be rejected.",
          sourceReference: "Deterministic engineering domain check",
          verificationStatus: "VERIFIED",
          expression: {
            targetScope: "PROJECT",
            requiredFields: ["projectLengthKm"],
            check: { leftField: "projectLengthKm", operator: "BETWEEN", rightValue: 10, formulaLabel: "10..?" },
          },
        }),
      })
    );
    expect(badBetweenRes.status).toBe(400);
  });
});
