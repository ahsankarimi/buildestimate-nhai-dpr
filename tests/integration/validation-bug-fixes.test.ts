import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getFindingDetail } from "@/app/api/findings/[findingId]/route";
import { PATCH as patchFindingReview } from "@/app/api/findings/[findingId]/review/route";
import { POST as postProjectValidate } from "@/app/api/projects/[projectId]/validate/route";
import { POST as postValidationRule } from "@/app/api/validation/rules/route";
import { GET as getValidationJob } from "@/app/api/validations/jobs/[jobId]/route";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  auditLogs,
  documents,
  extractedBoqItems,
  extractedFacts,
  extractionJobs,
  extractionResults,
  standardRules,
} from "@/db/schema";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import { evaluateRuleDefinition } from "@/modules/validation/rules/registry";
import type { EngineeringRuleDefinition } from "@/modules/validation/rules/types";
import {
  createCustomValidationRule,
  runProjectValidation,
} from "@/modules/validation/service";
import { DEFAULT_VALIDATION_TOLERANCE, type ProjectValidationInputs } from "@/modules/validation/types";
import { validateBoqItems } from "@/modules/validation/validators/boq-validator";
import {
  parseSpanArrangement,
  validateProjectQuantities,
} from "@/modules/validation/validators/quantity-validator";
import {
  parseScheduleTimePoint,
  validateProjectSchedules,
} from "@/modules/validation/validators/schedule-validator";
import { eq } from "drizzle-orm";

interface GlobalWithTestDb {
  __nhaiDprDb?: DatabaseConnection;
}

describe("Module 4 Remediation Regression Tests (BUG-01 through BUG-06)", () => {
  let originalDbUrl: string | undefined;
  let conn: DatabaseConnection;
  let projectAId: string;
  let projectBId: string;
  let docAId: string;
  let extJobAId: string;

  beforeEach(async () => {
    originalDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = ":memory:";

    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);

    const globalCache = globalThis as unknown as GlobalWithTestDb;
    globalCache.__nhaiDprDb = conn;

    const projA = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-BUGFIX-A",
        name: "Bugfix Test Corridor A",
        highwayNumber: "NH-48",
        state: "Gujarat",
        corridorLengthKm: 10,
        projectType: "EPC",
      }),
      conn.db
    );
    projectAId = projA.id;

    const projB = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-BUGFIX-B",
        name: "Bugfix Test Corridor B",
        highwayNumber: "NH-58",
        state: "Rajasthan",
        corridorLengthKm: 20,
        projectType: "HAM",
      }),
      conn.db
    );
    projectBId = projB.id;

    docAId = randomUUID();
    extJobAId = randomUUID();
    const now = new Date().toISOString();

    await conn.db.insert(documents).values({
      id: docAId,
      projectId: projectAId,
      title: "BOQ & Facts Volume",
      documentType: "BOQ",
      fileName: "bugfix-vol.pdf",
      storageKey: "test/bugfix-vol.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: 2048,
      sha256Checksum: "bugfix-checksum-1",
      ingestionStatus: "PARSED",
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(extractionJobs).values({
      id: extJobAId,
      projectId: projectAId,
      documentId: docAId,
      documentClassification: "BOQ",
      targetCategoriesJson: JSON.stringify(["BOQ_INFORMATION"]),
      status: "COMPLETED",
      modelName: "gemini-2.5-flash",
      promptVersion: "v1",
      schemaVersion: "v1",
      totalPages: 5,
      totalChunks: 1,
      completedChunks: 1,
      failedChunks: 0,
      chunkMaxPages: 5,
      chunkMaxChars: 12000,
      contentHash: "hash-bugfix-1",
      createdAt: now,
      updatedAt: now,
    });
  });

  afterEach(() => {
    const globalCache = globalThis as unknown as GlobalWithTestDb;
    delete globalCache.__nhaiDprDb;
    conn.client.close();
    if (originalDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDbUrl;
    }
  });

  async function seedBoqForProjectA(opts: {
    itemNumber: string;
    qty: number;
    rate: number;
    amount: number;
    reviewStatus?: "PENDING_REVIEW" | "APPROVED" | "REJECTED" | "EDITED";
    reviewedValueJson?: string | null;
  }) {
    const resId = randomUUID();
    const boqId = randomUUID();
    const now = new Date().toISOString();

    await conn.db.insert(extractionResults).values({
      id: resId,
      jobId: extJobAId,
      projectId: projectAId,
      documentId: docAId,
      category: "BOQ_INFORMATION",
      fieldKey: `boq_${opts.itemNumber}`,
      itemLabel: `Item ${opts.itemNumber}`,
      extractedValueJson: JSON.stringify({}),
      sourcePageNumber: 1,
      confidence: 0.95,
      extractionStatus: "EXTRACTED",
      verificationStatus: "VERIFIED",
      reviewStatus: opts.reviewStatus ?? "PENDING_REVIEW",
      reviewedValueJson: opts.reviewedValueJson ?? null,
      modelName: "gemini-2.5-flash",
      promptVersion: "v1",
      schemaVersion: "v1",
      dedupKey: `res-${resId}`,
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(extractedBoqItems).values({
      id: boqId,
      jobId: extJobAId,
      extractionResultId: resId,
      projectId: projectAId,
      documentId: docAId,
      sourcePageNumber: 1,
      itemNumber: opts.itemNumber,
      description: `Earthwork ${opts.itemNumber}`,
      unit: "cum",
      rawQuantity: String(opts.qty),
      rawRate: String(opts.rate),
      rawAmount: String(opts.amount),
      normalizedQuantity: opts.qty,
      normalizedRateInr: opts.rate,
      normalizedAmountInr: opts.amount,
      extractionStatus: "EXTRACTED",
      createdAt: now,
    });

    return { resId, boqId };
  }

  it("BUG-01 & BUG-02: enforces mandatory projectId scoping on job, finding detail, and finding review routes", async () => {
    await seedBoqForProjectA({ itemNumber: "1.1", qty: 10, rate: 100, amount: 9999 });

    const runRes = await postProjectValidate(
      new NextRequest(`http://localhost:3000/api/projects/${projectAId}/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ projectId: projectAId }) }
    );
    expect(runRes.status).toBe(201);
    const runBody = (await runRes.json()) as {
      job: { id: string };
      findings: Array<{ id: string; ruleCode: string }>;
    };
    const jobId = runBody.job.id;
    const findingId = runBody.findings[0].id;

    // BUG-01: GET /api/validations/jobs/[jobId]
    const jobMissingProj = await getValidationJob(
      new NextRequest(`http://localhost:3000/api/validations/jobs/${jobId}`),
      { params: Promise.resolve({ jobId }) }
    );
    expect(jobMissingProj.status).toBe(400);

    const jobForeignProj = await getValidationJob(
      new NextRequest(`http://localhost:3000/api/validations/jobs/${jobId}?projectId=${projectBId}`),
      { params: Promise.resolve({ jobId }) }
    );
    expect(jobForeignProj.status).toBe(404);

    const jobNotFound = await getValidationJob(
      new NextRequest(
        `http://localhost:3000/api/validations/jobs/${randomUUID()}?projectId=${projectAId}`
      ),
      { params: Promise.resolve({ jobId: randomUUID() }) }
    );
    expect(jobNotFound.status).toBe(404);

    const jobOk = await getValidationJob(
      new NextRequest(`http://localhost:3000/api/validations/jobs/${jobId}?projectId=${projectAId}`),
      { params: Promise.resolve({ jobId }) }
    );
    expect(jobOk.status).toBe(200);

    // BUG-02: GET /api/findings/[findingId]
    const detailMissingProj = await getFindingDetail(
      new NextRequest(`http://localhost:3000/api/findings/${findingId}`),
      { params: Promise.resolve({ findingId }) }
    );
    expect(detailMissingProj.status).toBe(400);

    const detailForeignProj = await getFindingDetail(
      new NextRequest(
        `http://localhost:3000/api/findings/${findingId}?projectId=${projectBId}`
      ),
      { params: Promise.resolve({ findingId }) }
    );
    expect(detailForeignProj.status).toBe(404);

    const detailOk = await getFindingDetail(
      new NextRequest(
        `http://localhost:3000/api/findings/${findingId}?projectId=${projectAId}`
      ),
      { params: Promise.resolve({ findingId }) }
    );
    expect(detailOk.status).toBe(200);

    // BUG-02: PATCH /api/findings/[findingId]/review
    const reviewMissingProj = await patchFindingReview(
      new NextRequest(`http://localhost:3000/api/findings/${findingId}/review`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "ACKNOWLEDGED", comment: "Missing projectId" }),
      }),
      { params: Promise.resolve({ findingId }) }
    );
    expect(reviewMissingProj.status).toBe(400);

    const reviewForeignProj = await patchFindingReview(
      new NextRequest(
        `http://localhost:3000/api/findings/${findingId}/review?projectId=${projectBId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "ACKNOWLEDGED", comment: "Foreign project" }),
        }
      ),
      { params: Promise.resolve({ findingId }) }
    );
    expect(reviewForeignProj.status).toBe(404);

    const reviewOk = await patchFindingReview(
      new NextRequest(
        `http://localhost:3000/api/findings/${findingId}/review?projectId=${projectAId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "ACKNOWLEDGED", comment: "Verified under Project A" }),
        }
      ),
      { params: Promise.resolve({ findingId }) }
    );
    expect(reviewOk.status).toBe(200);
  });

  it("BUG-03: preserves cycles when duplicate activity names exist and flags ambiguous predecessors", () => {
    const findings = validateProjectSchedules(
      [
        {
          id: "sch-1",
          extractionResultId: "res-1",
          documentId: docAId,
          sourcePageNumber: 1,
          activityName: "Earthwork",
          durationText: "30 days",
          startInfo: "Day 1",
          endInfo: "Day 30",
          dependenciesText: "Paving",
          milestoneName: null,
          extractionStatus: "EXTRACTED",
        },
        {
          id: "sch-2",
          extractionResultId: "res-2",
          documentId: docAId,
          sourcePageNumber: 1,
          activityName: "Paving",
          durationText: "20 days",
          startInfo: "Day 31",
          endInfo: "Day 50",
          dependenciesText: "Earthwork",
          milestoneName: null,
          extractionStatus: "EXTRACTED",
        },
        {
          id: "sch-3",
          extractionResultId: "res-3",
          documentId: docAId,
          sourcePageNumber: 2,
          activityName: "Earthwork",
          durationText: "15 days",
          startInfo: "Day 51",
          endInfo: "Day 65",
          dependenciesText: null,
          milestoneName: null,
          extractionStatus: "EXTRACTED",
        },
      ],
      DEFAULT_VALIDATION_TOLERANCE
    );

    const cycleFinding = findings.find(
      (f) => f.title === "Circular Schedule Dependency Detected" && f.validationStatus === "FAIL"
    );
    expect(cycleFinding).toBeDefined();

    const ambiguousDep = findings.find(
      (f) => f.title.startsWith("Ambiguous Predecessor Name") && f.validationStatus === "NEEDS_REVIEW"
    );
    expect(ambiguousDep).toBeDefined();

    const falseAcyclicPass = findings.find(
      (f) => f.title === "Schedule Dependency Network Verified (Acyclic)"
    );
    expect(falseAcyclicPass).toBeUndefined();
  });

  it("BUG-04: rejects negative/zero span counts, garbage span tails, and negative bridge dimensions", () => {
    expect(parseSpanArrangement("-2 x 25m")).toBeNull();
    expect(parseSpanArrangement("0 x 25m")).toBeNull();
    expect(parseSpanArrangement("2 x 25m garbage")).toBeNull();
    expect(parseSpanArrangement("2 x -25m")).toBeNull();
    expect(parseSpanArrangement("2 x 25m + 1 x 30m")).toEqual({
      totalSpans: 3,
      totalLengthM: 80,
      expression: "2×25m + 1×30m",
    });

    const inputs: ProjectValidationInputs = {
      projectId: projectAId,
      projectLengthKm: null,
      carriagewayWidthM: null,
      boqItems: [],
      structures: [
        {
          id: "str-neg",
          extractionResultId: "res-str-neg",
          documentId: docAId,
          sourcePageNumber: 3,
          structureIdCode: "MJB-01",
          chainage: "12+500",
          structureType: "Major Bridge",
          spanArrangement: "-2 x 25m",
          totalLength: "-50m",
          carriagewayWidth: "-12m",
          numberOfSpans: 2,
          foundationType: "Pile",
          otherDimensionsJson: { thicknessM: -0.5 },
          extractionStatus: "EXTRACTED",
        },
      ],
      schedules: [],
      facts: [],
    };

    const findings = validateProjectQuantities(inputs, DEFAULT_VALIDATION_TOLERANCE);
    expect(findings.some((f) => f.validationStatus === "PASS")).toBe(false);
    expect(
      findings.some(
        (f) =>
          f.validationStatus === "FAIL" &&
          f.title.startsWith("Non-Positive Dimension Value")
      )
    ).toBe(true);
  });

  it("BUG-05: converts carriageway width units (mm/cm) and never passes NEQ on null leftField", async () => {
    // 1. Carriageway width unit conversion: 7000 mm = 7 m, pavement area = 1000m * 7m = 7000 sqm
    const now = new Date().toISOString();
    await conn.db.insert(extractedFacts).values({
      id: randomUUID(),
      jobId: extJobAId,
      extractionResultId: null,
      projectId: projectAId,
      documentId: docAId,
      sourcePageNumber: 1,
      factCategory: "PAVEMENT",
      factKey: "carriageway_width",
      factValue: "7000 mm",
      numericValue: 7000,
      unit: "mm",
      chainageFromKm: null,
      chainageToKm: null,
      sourceQuote: "Carriageway width: 7000 mm",
      extractionStatus: "EXTRACTED",
      createdAt: now,
    });

    await conn.db.insert(extractedFacts).values({
      id: randomUUID(),
      jobId: extJobAId,
      extractionResultId: null,
      projectId: projectAId,
      documentId: docAId,
      sourcePageNumber: 1,
      factCategory: "PAVEMENT",
      factKey: "pavement_area",
      factValue: "7000 sqm",
      numericValue: 7000,
      unit: "sqm",
      chainageFromKm: 0,
      chainageToKm: 1,
      sourceQuote: "Pavement area 0+000 to 1+000: 7000 sqm",
      extractionStatus: "EXTRACTED",
      createdAt: now,
    });

    const valResult = await runProjectValidation(conn.db, projectAId, {
      forceRevalidate: false,
      triggeredBy: "test",
    });
    const areaVerified = valResult.findings.find(
      (f) => f.ruleCode === "DET-QTY-003" && f.title.startsWith("Pavement Area Verified")
    );
    expect(areaVerified).toBeDefined();
    expect(areaVerified?.validationStatus).toBe("PASS");

    // 2. NEQ on null leftField must emit NEEDS_REVIEW, never PASS
    const neqRule: EngineeringRuleDefinition = {
      ruleCode: "CUSTOM-NEQ-NULL",
      title: "Custom NEQ Null Guard",
      checkCategory: "RULE_CHECK",
      standardBody: "IRC",
      standardName: "IRC:SP:84",
      standardEdition: null,
      clauseRef: "Clause 2.1",
      description: "Ensure rate is non-zero",
      applicability: [],
      requiredFields: [],
      formulaDescription: "rate != 0",
      severity: "HIGH",
      verificationStatus: "VERIFIED",
      sourceReference: "IRC:SP:84",
      isActive: true,
      isBuiltin: false,
      declarativeExpression: {
        targetScope: "BOQ_ITEM",
        requiredFields: [],
        check: {
          leftField: "normalizedRateInr",
          operator: "NEQ",
          rightValue: 0,
          formulaLabel: "rate != 0",
        },
      },
    };

    const neqFindings = evaluateRuleDefinition(neqRule, {
      projectId: projectAId,
      projectLengthKm: 10,
      carriagewayWidthM: 7,
      boqItems: [
        {
          id: "boq-null-rate",
          extractionResultId: null,
          documentId: docAId,
          sourcePageNumber: 1,
          itemNumber: "1.1",
          morthSpecRef: null,
          description: "Item with null rate",
          unit: "cum",
          rawQuantity: "10",
          rawRate: null,
          rawAmount: null,
          normalizedQuantity: 10,
          normalizedRateInr: null,
          normalizedAmountInr: null,
          extractionStatus: "EXTRACTED",
        },
      ],
      structures: [],
      schedules: [],
      facts: [],
    });

    expect(neqFindings).toHaveLength(1);
    expect(neqFindings[0].validationStatus).toBe("NEEDS_REVIEW");
  });

  it("BUG-06: excludes REJECTED extractions, applies EDITED reviewedValueJson, and updates snapshot hash on revalidation", async () => {
    // Seed one EDITED item (raw amount wrong 5000, edited amount correct 2000)
    // and one REJECTED item (wrong amount 99999 that should be excluded completely).
    const edited = await seedBoqForProjectA({
      itemNumber: "2.1",
      qty: 10,
      rate: 200,
      amount: 5000, // raw wrong
      reviewStatus: "EDITED",
      reviewedValueJson: JSON.stringify({
        normalizedAmountInr: 2000,
        rawAmount: "2000",
      }),
    });

    const rejected = await seedBoqForProjectA({
      itemNumber: "2.2",
      qty: 10,
      rate: 100,
      amount: 99999, // would fail if included
      reviewStatus: "REJECTED",
    });

    const run1 = await runProjectValidation(conn.db, projectAId, {
      forceRevalidate: false,
      triggeredBy: "test",
    });
    const boqFindings1 = run1.findings.filter((f) => f.ruleCode === "DET-BOQ-001");
    expect(boqFindings1).toHaveLength(1);
    expect(boqFindings1[0].validationStatus).toBe("PASS");

    // Now simulate user rejecting the EDITED override or changing reviewedValueJson to 3000
    await conn.db
      .update(extractionResults)
      .set({
        reviewedValueJson: JSON.stringify({
          normalizedAmountInr: 3000,
          rawAmount: "3000",
        }),
      })
      .where(eq(extractionResults.id, edited.resId));

    // Also un-reject item 2.2 (approve it) so it now enters validation
    await conn.db
      .update(extractionResults)
      .set({ reviewStatus: "APPROVED" })
      .where(eq(extractionResults.id, rejected.resId));

    const run2 = await runProjectValidation(conn.db, projectAId, {
      forceRevalidate: false,
      triggeredBy: "test",
    });
    expect(run2.job.inputSnapshotHash).not.toBe(run1.job.inputSnapshotHash);
    const boqFails2 = run2.findings.filter(
      (f) => f.ruleCode === "DET-BOQ-001" && f.validationStatus === "FAIL"
    );
    expect(boqFails2).toHaveLength(2);
  });

  it("BUG-08: handles Month YYYY inclusive calendar months, invalid/reversed ranges, mixed precision, and relative Month N / Week N", () => {
    const checkSchedule = (
      activityName: string,
      startInfo: string,
      endInfo: string,
      durationText: string
    ) =>
      validateProjectSchedules(
        [
          {
            id: `sch-${activityName}`,
            extractionResultId: `res-${activityName}`,
            documentId: docAId,
            sourcePageNumber: 1,
            activityName,
            durationText,
            startInfo,
            endInfo,
            dependenciesText: null,
            milestoneName: null,
            extractionStatus: "EXTRACTED",
          },
        ],
        DEFAULT_VALIDATION_TOLERANCE
      ).find((f) => f.ruleCode === "DET-SCH-001");

    // Jan 2026 to Dec 2026 = 12 inclusive calendar months -> PASS
    expect(checkSchedule("FullYear", "Jan 2026", "Dec 2026", "12 months")?.validationStatus).toBe(
      "PASS"
    );
    // Jan 2026 to Jan 2026 = 1 inclusive calendar month -> PASS
    expect(checkSchedule("SingleMonth", "Jan 2026", "Jan 2026", "1 month")?.validationStatus).toBe(
      "PASS"
    );
    // Jan 2026 to Feb 2026 = 2 inclusive calendar months -> PASS
    expect(checkSchedule("TwoMonths", "Jan 2026", "Feb 2026", "2 months")?.validationStatus).toBe(
      "PASS"
    );
    // Jan 2026 to Dec 2026 vs 6 months -> FAIL
    expect(checkSchedule("Mismatch", "Jan 2026", "Dec 2026", "6 months")?.validationStatus).toBe(
      "FAIL"
    );
    // Reversed Month YYYY range -> FAIL
    expect(checkSchedule("Reversed", "Dec 2026", "Jan 2026", "12 months")?.validationStatus).toBe(
      "FAIL"
    );
    // Invalid month name -> INVALID token -> FAIL
    expect(parseScheduleTimePoint("Jann 2026").status).toBe("INVALID");
    expect(checkSchedule("BadMonth", "Jann 2026", "Dec 2026", "12 months")?.validationStatus).toBe(
      "FAIL"
    );
    // Mixed Month YYYY and YYYY-MM-DD -> NEEDS_REVIEW (no silent convention mixing)
    expect(
      checkSchedule("MixedPrec", "Jan 2026", "2026-12-31", "12 months")?.validationStatus
    ).toBe("NEEDS_REVIEW");
    // Existing relative Month N and Week N behavior preserved
    expect(checkSchedule("RelMonth", "Month 1", "Month 12", "12 months")?.validationStatus).toBe(
      "PASS"
    );
    expect(checkSchedule("RelWeek", "Week 1", "Week 4", "4 weeks")?.validationStatus).toBe(
      "PASS"
    );
  });

  it("BUG-09: never emits subtotal PASS when section contains missing, null, negative, or invalid-numeric items", () => {
    const makeRow = (
      id: string,
      itemNumber: string | null,
      description: string,
      rawAmount: string | null,
      normalizedAmountInr: number | null
    ) => ({
      id,
      extractionResultId: `res-${id}`,
      documentId: docAId,
      sourcePageNumber: 1,
      itemNumber,
      morthSpecRef: null,
      description,
      unit: itemNumber ? "cum" : null,
      rawQuantity: itemNumber ? "10" : null,
      rawRate: itemNumber ? "100" : null,
      rawAmount,
      normalizedQuantity: itemNumber ? 10 : null,
      normalizedRateInr: itemNumber ? 100 : null,
      normalizedAmountInr,
      extractionStatus: "EXTRACTED" as const,
    });

    // 1. Missing/null item alongside valid item where subtotal equals valid subset -> NEEDS_REVIEW (never PASS)
    const missingFindings = validateBoqItems(
      [
        makeRow("m1", "1.1", "Earthwork", "1000", 1000),
        makeRow("m2", "1.2", "Missing Item", null, null),
        makeRow("m3", null, "Sub Total Section 1", "1000", 1000),
      ],
      [],
      DEFAULT_VALIDATION_TOLERANCE
    );
    const missingSub = missingFindings.find((f) => f.ruleCode === "DET-BOQ-005");
    expect(missingSub?.validationStatus).toBe("NEEDS_REVIEW");
    expect(missingSub?.explanation).toContain("1.2");

    // 2. Negative item alongside valid item -> FAIL (never PASS)
    const negFindings = validateBoqItems(
      [
        makeRow("n1", "2.1", "Subbase", "1000", 1000),
        makeRow("n2", "2.2", "Negative Item", "-500", -500),
        makeRow("n3", null, "Sub Total Section 2", "1000", 1000),
      ],
      [],
      DEFAULT_VALIDATION_TOLERANCE
    );
    const negSub = negFindings.find((f) => f.ruleCode === "DET-BOQ-005");
    expect(negSub?.validationStatus).toBe("FAIL");
    expect(negSub?.explanation).toContain("2.2");

    // 3. Invalid numeric string -> FAIL (never PASS)
    const badNumFindings = validateBoqItems(
      [
        makeRow("i1", "3.1", "Base", "1000", 1000),
        makeRow("i2", "3.2", "Corrupt Item", "abc-err", null),
        makeRow("i3", null, "Sub Total Section 3", "1000", 1000),
      ],
      [],
      DEFAULT_VALIDATION_TOLERANCE
    );
    const badNumSub = badNumFindings.find((f) => f.ruleCode === "DET-BOQ-005");
    expect(badNumSub?.validationStatus).toBe("FAIL");
    expect(badNumSub?.explanation).toContain("3.2");

    // 4. Fully valid section -> PASS when subtotal matches
    const validFindings = validateBoqItems(
      [
        makeRow("v1", "4.1", "Bitumen", "1000", 1000),
        makeRow("v2", "4.2", "Prime Coat", "500", 500),
        makeRow("v3", null, "Sub Total Section 4", "1500", 1500),
      ],
      [],
      DEFAULT_VALIDATION_TOLERANCE
    );
    const validSub = validFindings.find((f) => f.ruleCode === "DET-BOQ-005");
    expect(validSub?.validationStatus).toBe("PASS");
  });

  it("BUG-10: blocks placeholder references, valueless EQ/NEQ, inverted BETWEEN, and non-finite bounds at API, service, and registry boundaries", async () => {
    const baseValid = {
      ruleCode: "CUST-BUG10-VALID",
      standardBody: "IRC" as const,
      standardName: "IRC:SP:84",
      clauseRef: "Clause 2.1",
      title: "Valid Custom Rule",
      description: "Checks carriageway width bounds.",
      severity: "MEDIUM" as const,
      sourceReference: "IRC:SP:84-2019 Clause 2.1",
      verificationStatus: "VERIFIED" as const,
      expression: {
        targetScope: "BOQ_ITEM" as const,
        requiredFields: ["normalizedRateInr"],
        check: {
          leftField: "normalizedRateInr",
          operator: "BETWEEN" as const,
          rightValue: 10,
          maxValue: 5000,
          formulaLabel: "10 <= rate <= 5000",
        },
      },
      isActive: true,
    };

    // Negative cases at API and service boundaries
    const negativePayloads = [
      { ...baseValid, ruleCode: "CUST-TBD-1", sourceReference: "TBD - pending check" },
      { ...baseValid, ruleCode: "CUST-TBD-2", sourceReference: "to be determined later" },
      {
        ...baseValid,
        ruleCode: "CUST-EQ-EMPTY",
        expression: {
          ...baseValid.expression,
          check: { leftField: "unit", operator: "EQ" as const, formulaLabel: "eq missing" },
        },
      },
      {
        ...baseValid,
        ruleCode: "CUST-BETWEEN-INV",
        expression: {
          ...baseValid.expression,
          check: {
            leftField: "normalizedRateInr",
            operator: "BETWEEN" as const,
            rightValue: 500,
            maxValue: 100,
            formulaLabel: "500..100",
          },
        },
      },
      {
        ...baseValid,
        ruleCode: "CUST-NAN-1",
        expression: {
          ...baseValid.expression,
          check: {
            leftField: "normalizedRateInr",
            operator: "GT" as const,
            rightValue: Number.NaN,
            formulaLabel: "> NaN",
          },
        },
      },
    ];

    for (const payload of negativePayloads) {
      const apiRes = await postValidationRule(
        new NextRequest("http://localhost:3000/api/validation/rules", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        })
      );
      expect(apiRes.status).toBe(400);

      await expect(createCustomValidationRule(conn.db, payload)).rejects.toMatchObject({
        statusCode: 400,
      });
    }

    // Registry refuses to evaluate malformed rule expression as PASS/FAIL
    const malformedEval = evaluateRuleDefinition(
      {
        ruleCode: "MALFORMED-PERSISTED",
        title: "Malformed Persisted Rule",
        checkCategory: "RULE_CHECK",
        standardBody: "NHAI",
        standardName: "Custom",
        standardEdition: null,
        clauseRef: "1",
        description: "Inverted between",
        applicability: [],
        requiredFields: ["normalizedRateInr"],
        formulaDescription: "500..100",
        severity: "HIGH",
        verificationStatus: "VERIFIED",
        sourceReference: "Internal QA Manual",
        isActive: true,
        isBuiltin: false,
        declarativeExpression: {
          targetScope: "BOQ_ITEM",
          requiredFields: ["normalizedRateInr"],
          check: {
            leftField: "normalizedRateInr",
            operator: "BETWEEN",
            rightValue: 500,
            maxValue: 100,
            formulaLabel: "500..100",
          },
        },
      },
      {
        projectId: projectAId,
        projectLengthKm: 10,
        carriagewayWidthM: 7,
        boqItems: [],
        structures: [],
        schedules: [],
        facts: [],
      }
    );
    expect(malformedEval).toHaveLength(1);
    expect(malformedEval[0].validationStatus).toBe("NEEDS_REVIEW");

    // Positive: legitimate UNVERIFIED custom rule without a standard citation is accepted
    const unverifiedRes = await postValidationRule(
      new NextRequest("http://localhost:3000/api/validation/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...baseValid,
          ruleCode: "CUST-ENGINEERING-ONLY",
          standardBody: "NHAI",
          standardName: "Internal DPR Engineering Check",
          clauseRef: "DPR QA Item 4",
          sourceReference: "Project-specific earthwork sanity heuristic",
          verificationStatus: "UNVERIFIED",
        }),
      })
    );
    expect(unverifiedRes.status).toBe(201);

    // Positive: valid VERIFIED rule is accepted
    const verifiedRes = await postValidationRule(
      new NextRequest("http://localhost:3000/api/validation/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(baseValid),
      })
    );
    expect(verifiedRes.status).toBe(201);
  });

  it("BUG-11: creates custom rule and audit log atomically and rolls back both on failure", async () => {
    const ruleInput = {
      ruleCode: "CUST-ATOMIC-1",
      standardBody: "IRC" as const,
      standardName: "IRC:SP:84",
      clauseRef: "Clause 3.1",
      title: "Atomic Transaction Rule",
      description: "Verifies atomic rule + audit log persistence.",
      severity: "MEDIUM" as const,
      sourceReference: "IRC:SP:84-2019 Clause 3.1",
      verificationStatus: "VERIFIED" as const,
      expression: {
        targetScope: "BOQ_ITEM" as const,
        requiredFields: ["normalizedRateInr"],
        check: {
          leftField: "normalizedRateInr",
          operator: "GT" as const,
          rightValue: 0,
          formulaLabel: "rate > 0",
        },
      },
      isActive: true,
    };

    // 1. Simulate failure on audit_logs insert via SQLite TEMP TRIGGER
    await conn.client.execute(`
      CREATE TEMP TRIGGER fail_audit_insert_test
      BEFORE INSERT ON audit_logs
      BEGIN
        SELECT RAISE(ABORT, 'Simulated audit_logs failure');
      END;
    `);

    await expect(createCustomValidationRule(conn.db, ruleInput)).rejects.toThrow();

    const rolledBackRule = await conn.db
      .select()
      .from(standardRules)
      .where(eq(standardRules.ruleCode, "CUST-ATOMIC-1"));
    expect(rolledBackRule).toHaveLength(0);

    const rolledBackAudit = await conn.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, "RULE_CREATED"));
    expect(rolledBackAudit).toHaveLength(0);

    // 2. Drop trigger and verify successful creation produces exactly 1 rule + 1 audit entry
    await conn.client.execute("DROP TRIGGER fail_audit_insert_test;");
    const created = await createCustomValidationRule(conn.db, ruleInput);
    expect(created).not.toBeNull();
    expect(created?.ruleCode).toBe("CUST-ATOMIC-1");

    const persistedRule = await conn.db
      .select()
      .from(standardRules)
      .where(eq(standardRules.ruleCode, "CUST-ATOMIC-1"));
    expect(persistedRule).toHaveLength(1);

    const persistedAudit = await conn.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityId, persistedRule[0].id));
    expect(persistedAudit).toHaveLength(1);
    expect(persistedAudit[0].action).toBe("RULE_CREATED");
  });

  it("BOQ Grand Total: never emits PASS when any contributing item is null, missing, negative, malformed, or has invalid qty/rate; handles valid subtotals and tax/contingency rows without double-counting", () => {
    const makeRow = (
      id: string,
      itemNumber: string | null,
      description: string,
      opts: {
        unit?: string | null;
        rawQty?: string | null;
        rawRate?: string | null;
        rawAmt?: string | null;
        qty?: number | null;
        rate?: number | null;
        amt?: number | null;
      }
    ) => ({
      id,
      extractionResultId: `res-${id}`,
      documentId: docAId,
      sourcePageNumber: 1,
      itemNumber,
      morthSpecRef: null,
      description,
      unit: opts.unit === undefined ? (itemNumber ? "cum" : null) : opts.unit,
      rawQuantity: opts.rawQty === undefined ? (itemNumber ? "10" : null) : opts.rawQty,
      rawRate: opts.rawRate === undefined ? (itemNumber ? "100" : null) : opts.rawRate,
      rawAmount: opts.rawAmt === undefined ? null : opts.rawAmt,
      normalizedQuantity: opts.qty === undefined ? (itemNumber ? 10 : null) : opts.qty,
      normalizedRateInr: opts.rate === undefined ? (itemNumber ? 100 : null) : opts.rate,
      normalizedAmountInr: opts.amt === undefined ? null : opts.amt,
      extractionStatus: "EXTRACTED" as const,
    });

    const getGrandFinding = (rows: ReturnType<typeof makeRow>[]) =>
      validateBoqItems(rows, [], DEFAULT_VALIDATION_TOLERANCE).find((f) =>
        f.dedupKey.startsWith("boq:grand-total:")
      );

    // 1. Exact reproduced example: Item 1.1 = 1000 + Item 1.2 = null + Grand Total = 1000 -> NEEDS_REVIEW (never PASS)
    const nullGrand = getGrandFinding([
      makeRow("g1", "1.1", "Earthwork", { rawAmt: "1000", amt: 1000 }),
      makeRow("g2", "1.2", "Null Amount Item", { rawAmt: null, amt: null }),
      makeRow("g-tot", null, "Grand Total", { rawAmt: "1000", amt: 1000 }),
    ]);
    expect(nullGrand?.validationStatus).toBe("NEEDS_REVIEW");
    expect(nullGrand?.explanation).toContain("1.2");

    // 2. One valid item + one missing/empty amount item -> NEEDS_REVIEW (never PASS)
    const missingGrand = getGrandFinding([
      makeRow("m1", "1.1", "Earthwork", { rawAmt: "1000", amt: 1000 }),
      makeRow("m2", "1.2", "Empty Amount Item", { rawAmt: "", amt: null }),
      makeRow("m-tot", null, "Grand Total", { rawAmt: "1000", amt: 1000 }),
    ]);
    expect(missingGrand?.validationStatus).toBe("NEEDS_REVIEW");
    expect(missingGrand?.explanation).toContain("1.2");

    // 3. One valid item + one negative amount item -> FAIL (never PASS)
    const negGrand = getGrandFinding([
      makeRow("n1", "1.1", "Earthwork", { rawAmt: "1000", amt: 1000 }),
      makeRow("n2", "1.2", "Negative Item", { rawAmt: "-500", amt: -500 }),
      makeRow("n-tot", null, "Grand Total", { rawAmt: "1000", amt: 1000 }),
    ]);
    expect(negGrand?.validationStatus).toBe("FAIL");
    expect(negGrand?.explanation).toContain("1.2");

    // 4. One valid item + malformed / non-finite amount -> FAIL (never PASS)
    const malformedGrand = getGrandFinding([
      makeRow("f1", "1.1", "Earthwork", { rawAmt: "1000", amt: 1000 }),
      makeRow("f2", "1.2", "Malformed Amount", { rawAmt: "bad-num", amt: null }),
      makeRow("f-tot", null, "Grand Total", { rawAmt: "1000", amt: 1000 }),
    ]);
    expect(malformedGrand?.validationStatus).toBe("FAIL");
    expect(malformedGrand?.explanation).toContain("1.2");

    const nonFiniteGrand = getGrandFinding([
      makeRow("nf1", "1.1", "Earthwork", { rawAmt: "1000", amt: 1000 }),
      makeRow("nf2", "1.2", "NaN Amount", { rawAmt: "1000", amt: Number.NaN }),
      makeRow("nf-tot", null, "Grand Total", { rawAmt: "1000", amt: 1000 }),
    ]);
    expect(nonFiniteGrand?.validationStatus).toBe("FAIL");

    // 5. Invalid quantity/rate causing an incomplete/corrupt amount -> never PASS
    const incompleteRateGrand = getGrandFinding([
      makeRow("ir1", "1.1", "Earthwork", { rawAmt: "1000", amt: 1000 }),
      makeRow("ir2", "1.2", "Missing Rate Item", {
        rawQty: "10",
        qty: 10,
        rawRate: null,
        rate: null,
        rawAmt: "500",
        amt: 500,
      }),
      makeRow("ir-tot", null, "Grand Total", { rawAmt: "1500", amt: 1500 }),
    ]);
    expect(["NEEDS_REVIEW", "FAIL"]).toContain(incompleteRateGrand?.validationStatus);
    expect(incompleteRateGrand?.validationStatus).not.toBe("PASS");

    const badQtyGrand = getGrandFinding([
      makeRow("iq1", "1.1", "Earthwork", { rawAmt: "1000", amt: 1000 }),
      makeRow("iq2", "1.2", "Bad Qty Item", {
        rawQty: "bad-qty",
        qty: null,
        rawRate: "100",
        rate: 100,
        rawAmt: "1000",
        amt: 1000,
      }),
      makeRow("iq-tot", null, "Grand Total", { rawAmt: "2000", amt: 2000 }),
    ]);
    expect(badQtyGrand?.validationStatus).toBe("FAIL");

    // 6. Multiple sections with one invalid contributing item -> Grand Total never PASS
    const multiSectionInvalidFindings = validateBoqItems(
      [
        makeRow("ms1", "1.1", "Sec 1 Item", { rawAmt: "1000", amt: 1000 }),
        makeRow("ms-sub1", null, "Sub Total Section 1", { rawAmt: "1000", amt: 1000 }),
        makeRow("ms2", "2.1", "Sec 2 Valid", { rawAmt: "2000", amt: 2000 }),
        makeRow("ms3", "2.2", "Sec 2 Missing", { rawAmt: null, amt: null }),
        makeRow("ms-sub2", null, "Sub Total Section 2", { rawAmt: "2000", amt: 2000 }),
        makeRow("ms-gt", null, "Grand Total", { rawAmt: "3000", amt: 3000 }),
      ],
      [],
      DEFAULT_VALIDATION_TOLERANCE
    );
    expect(
      multiSectionInvalidFindings.find((f) => f.dedupKey === "boq:subtotal:ms-sub1")?.validationStatus
    ).toBe("PASS");
    expect(
      multiSectionInvalidFindings.find((f) => f.dedupKey === "boq:subtotal:ms-sub2")?.validationStatus
    ).toBe("NEEDS_REVIEW");
    expect(
      multiSectionInvalidFindings.find((f) => f.dedupKey === "boq:grand-total:ms-gt")?.validationStatus
    ).toBe("NEEDS_REVIEW");

    // 7 & 8. Fully valid multi-section BOQ -> valid Subtotals AND Grand Total PASS without double-counting
    const validMultiFindings = validateBoqItems(
      [
        makeRow("v1", "1.1", "Sec 1 A", { rawAmt: "1000", amt: 1000 }),
        makeRow("v2", "1.2", "Sec 1 B", { rawAmt: "500", amt: 500 }),
        makeRow("v-sub1", null, "Sub Total Section 1", { rawAmt: "1500", amt: 1500 }),
        makeRow("v3", "2.1", "Sec 2 A", { rawAmt: "2000", amt: 2000 }),
        makeRow("v-sub2", null, "Sub Total Section 2", { rawAmt: "2000", amt: 2000 }),
        makeRow("v-gt", null, "Grand Total", { rawAmt: "3500", amt: 3500 }),
      ],
      [],
      DEFAULT_VALIDATION_TOLERANCE
    );
    expect(
      validMultiFindings.find((f) => f.dedupKey === "boq:subtotal:v-sub1")?.validationStatus
    ).toBe("PASS");
    expect(
      validMultiFindings.find((f) => f.dedupKey === "boq:subtotal:v-sub2")?.validationStatus
    ).toBe("PASS");
    expect(
      validMultiFindings.find((f) => f.dedupKey === "boq:grand-total:v-gt")?.validationStatus
    ).toBe("PASS");

    // 9. Tax/contingency/summary rows with valid amounts and null qty/rate -> Grand Total PASS
    const taxGrand = getGrandFinding([
      makeRow("t1", "1.1", "Civil Works", { rawAmt: "1000", amt: 1000 }),
      makeRow("t2", null, "Contingency @ 3%", {
        unit: "%",
        rawQty: null,
        qty: null,
        rawRate: null,
        rate: null,
        rawAmt: "30",
        amt: 30,
      }),
      makeRow("t3", null, "GST @ 18%", {
        unit: "%",
        rawQty: null,
        qty: null,
        rawRate: null,
        rate: null,
        rawAmt: "180",
        amt: 180,
      }),
      makeRow("t-gt", null, "Grand Total", { rawAmt: "1210", amt: 1210 }),
    ]);
    expect(taxGrand?.validationStatus).toBe("PASS");
  });
});
