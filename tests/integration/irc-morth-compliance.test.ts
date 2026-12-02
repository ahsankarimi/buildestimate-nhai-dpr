import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  documents,
  extractedFacts,
  extractionJobs,
  extractionResults,
  pages,
  projects,
} from "@/db/schema";
import {
  listValidationRules,
  loadProjectValidationInputs,
  runProjectValidation,
} from "@/modules/validation/service";
import { IRC_MORTH_COMPLIANCE_REGISTER } from "@/modules/validation/standards/irc-morth-registry";
import {
  DEFAULT_VALIDATION_TOLERANCE,
  type ProjectValidationInputs,
} from "@/modules/validation/types";
import { validateStandardsCompliance } from "@/modules/validation/validators/standards-validator";

function makeBaseInputs(
  overrides: Partial<ProjectValidationInputs> = {}
): ProjectValidationInputs {
  return {
    projectId: "proj-std-1",
    projectLengthKm: 56.23,
    carriagewayWidthM: 14.0,
    boqItems: [],
    structures: [],
    schedules: [],
    facts: [],
    standardsContext: {
      projectName: "Four Laning of NH-753B",
      highwayNumber: "NH-753B",
      projectType: "HAM",
      roadCategory: "4-LANE",
      terrain: "PLAIN_ROLLING",
      governedStandard: "IRC:SP:84-2019",
      scheduleDDeviations: [],
    },
    ...overrides,
  };
}

describe("IRC / MoRTH technical compliance validation", () => {
  it("passes verified IRC:SP:84-2019 checks with unit conversions and boundary tolerances", () => {
    const inputs = makeBaseInputs({
      facts: [
        {
          id: "f-spd",
          extractionResultId: "res-1",
          documentId: "doc-1",
          sourcePageNumber: 12,
          factCategory: "ALIGNMENT",
          factKey: "designSpeed",
          factValue: "62.14",
          numericValue: null,
          unit: "mph", // ~100.00 km/h
          chainageFromKm: null,
          chainageToKm: null,
          sourceQuote: "Design speed 62.14 mph",
          extractionStatus: "EXTRACTED",
        },
        {
          id: "f-row",
          extractionResultId: "res-1",
          documentId: "doc-1",
          sourcePageNumber: 14,
          factCategory: "LAND_ACQUISITION",
          factKey: "proposedRowWidth",
          factValue: "60",
          numericValue: 60,
          unit: "m",
          chainageFromKm: null,
          chainageToKm: null,
          sourceQuote: "Proposed ROW 60 m",
          extractionStatus: "EXTRACTED",
        },
        {
          id: "f-lane",
          extractionResultId: "res-1",
          documentId: "doc-1",
          sourcePageNumber: 15,
          factCategory: "PAVEMENT",
          factKey: "laneWidth",
          factValue: "3460", // 3.46 m within +/- 0.05 m tolerance of 3.50 m
          numericValue: 3460,
          unit: "mm",
          chainageFromKm: null,
          chainageToKm: null,
          sourceQuote: "Lane width 3460 mm",
          extractionStatus: "EXTRACTED",
        },
        {
          id: "f-med",
          extractionResultId: "res-1",
          documentId: "doc-1",
          sourcePageNumber: 16,
          factCategory: "PAVEMENT",
          factKey: "medianWidth",
          factValue: "5.0",
          numericValue: 5.0,
          unit: "m",
          chainageFromKm: null,
          chainageToKm: null,
          sourceQuote: "Raised median 5.0 m",
          extractionStatus: "EXTRACTED",
        },
        {
          id: "f-sh",
          extractionResultId: "res-1",
          documentId: "doc-1",
          sourcePageNumber: 16,
          factCategory: "PAVEMENT",
          factKey: "pavedShoulderWidth",
          factValue: "250",
          numericValue: 250,
          unit: "cm",
          chainageFromKm: null,
          chainageToKm: null,
          sourceQuote: "Paved shoulder 250 cm",
          extractionStatus: "EXTRACTED",
        },
      ],
      structures: [
        {
          id: "st-1",
          extractionResultId: "res-1",
          documentId: "doc-1",
          sourcePageNumber: 40,
          structureIdCode: "MJB-01",
          chainage: "160+670",
          structureType: "Major Bridge",
          spanArrangement: "3 x 30 m",
          totalLength: "90 m",
          carriagewayWidth: "14.0 m",
          numberOfSpans: 3,
          foundationType: null,
          otherDimensionsJson: null,
          extractionStatus: "EXTRACTED",
        },
      ],
    });

    const findings = validateStandardsCompliance(inputs, DEFAULT_VALIDATION_TOLERANCE);
    const verified = findings.filter((f) => !f.ruleCode.endsWith("UNVERIFIED"));
    expect(verified).toHaveLength(6);
    expect(verified.every((f) => f.validationStatus === "PASS")).toBe(true);

    // Unverified rules must still emit UNVERIFIED
    const unverified = findings.filter((f) => f.ruleCode.endsWith("UNVERIFIED"));
    expect(unverified.length).toBeGreaterThanOrEqual(2);
    expect(unverified.every((f) => f.validationStatus === "UNVERIFIED")).toBe(true);
  });

  it("flags violations (FAIL / WARNING) with exact standard clauses and deviations", () => {
    const inputs = makeBaseInputs({
      facts: [
        {
          id: "f-spd-min",
          extractionResultId: null,
          documentId: "doc-1",
          sourcePageNumber: 12,
          factCategory: "ALIGNMENT",
          factKey: "designSpeed",
          factValue: "85",
          numericValue: 85,
          unit: "km/h", // Between Min 80 and Ruling 100 -> WARNING
          chainageFromKm: null,
          chainageToKm: null,
          sourceQuote: null,
          extractionStatus: "EXTRACTED",
        },
        {
          id: "f-row-fail",
          extractionResultId: null,
          documentId: "doc-1",
          sourcePageNumber: 14,
          factCategory: "LAND_ACQUISITION",
          factKey: "proposedRowWidth",
          factValue: "45",
          numericValue: 45,
          unit: "m",
          chainageFromKm: null,
          chainageToKm: null,
          sourceQuote: null,
          extractionStatus: "EXTRACTED",
        },
        {
          id: "f-lane-fail",
          extractionResultId: null,
          documentId: "doc-1",
          sourcePageNumber: 15,
          factCategory: "PAVEMENT",
          factKey: "laneWidth",
          factValue: "3.44", // Below 3.50 - 0.05 tolerance -> FAIL
          numericValue: 3.44,
          unit: "m",
          chainageFromKm: null,
          chainageToKm: null,
          sourceQuote: null,
          extractionStatus: "EXTRACTED",
        },
        {
          id: "f-sh-fail",
          extractionResultId: null,
          documentId: "doc-1",
          sourcePageNumber: 16,
          factCategory: "PAVEMENT",
          factKey: "pavedShoulderWidth",
          factValue: "1.5",
          numericValue: 1.5,
          unit: "m",
          chainageFromKm: null,
          chainageToKm: null,
          sourceQuote: null,
          extractionStatus: "EXTRACTED",
        },
      ],
      structures: [
        {
          id: "st-narrow",
          extractionResultId: null,
          documentId: "doc-1",
          sourcePageNumber: 40,
          structureIdCode: "MJB-02",
          chainage: "161+000",
          structureType: "Major Bridge",
          spanArrangement: "2 x 30 m",
          totalLength: "60 m",
          carriagewayWidth: "6.5 m", // < 7.0 m unidirectional / 14.0 m approach
          numberOfSpans: 2,
          foundationType: null,
          otherDimensionsJson: null,
          extractionStatus: "EXTRACTED",
        },
      ],
    });

    const findings = validateStandardsCompliance(inputs, DEFAULT_VALIDATION_TOLERANCE);
    expect(findings.find((f) => f.ruleCode === "IRC-SP84-2019-2.2")?.validationStatus).toBe("WARNING");
    expect(findings.find((f) => f.ruleCode === "IRC-SP84-2019-2.3-ROW")?.validationStatus).toBe("FAIL");
    expect(findings.find((f) => f.ruleCode === "IRC-SP84-2019-2.4")?.validationStatus).toBe("FAIL");
    expect(findings.find((f) => f.ruleCode === "IRC-SP84-2019-2.6")?.validationStatus).toBe("FAIL");
    expect(findings.find((f) => f.ruleCode === "IRC-SP84-2019-7.3")?.validationStatus).toBe("FAIL");
  });

  it("withholds PASS/FAIL for inapplicable 2-lane roads, conflicting standard editions, low-confidence values, and existing-only ROW", () => {
    const twoLane = validateStandardsCompliance(
      makeBaseInputs({
        standardsContext: {
          projectName: "2-Lane Highway",
          highwayNumber: "NH-99",
          projectType: "EPC",
          roadCategory: "2-LANE",
          terrain: "PLAIN_ROLLING",
          governedStandard: null,
          scheduleDDeviations: [],
        },
      }),
      DEFAULT_VALIDATION_TOLERANCE
    );
    expect(twoLane.filter((f) => !f.ruleCode.endsWith("UNVERIFIED")).every((f) => f.validationStatus === "NEEDS_REVIEW")).toBe(true);

    const editionConflict = validateStandardsCompliance(
      makeBaseInputs({
        standardsContext: {
          projectName: "Old Edition Project",
          highwayNumber: "NH-753B",
          projectType: "HAM",
          roadCategory: "4-LANE",
          terrain: "PLAIN_ROLLING",
          governedStandard: "IRC:SP:84-2014",
          scheduleDDeviations: [],
        },
      }),
      DEFAULT_VALIDATION_TOLERANCE
    );
    expect(editionConflict.filter((f) => !f.ruleCode.endsWith("UNVERIFIED")).every((f) => f.validationStatus === "NEEDS_REVIEW")).toBe(true);

    const lowConfAndErow = validateStandardsCompliance(
      makeBaseInputs({
        carriagewayWidthM: null,
        facts: [
          {
            id: "f-low",
            extractionResultId: null,
            documentId: "doc-1",
            sourcePageNumber: 12,
            factCategory: "ALIGNMENT",
            factKey: "designSpeed",
            factValue: "100",
            numericValue: 100,
            unit: "km/h",
            chainageFromKm: null,
            chainageToKm: null,
            sourceQuote: null,
            extractionStatus: "LOW_CONFIDENCE",
          },
          {
            id: "f-erow",
            extractionResultId: null,
            documentId: "doc-1",
            sourcePageNumber: 46,
            factCategory: "ALIGNMENT",
            factKey: "rightOfWay",
            factValue: "The existing right of way varies between 16 to 40 m.",
            numericValue: null,
            unit: null,
            chainageFromKm: null,
            chainageToKm: null,
            sourceQuote: null,
            extractionStatus: "EXTRACTED",
          },
        ],
      }),
      DEFAULT_VALIDATION_TOLERANCE
    );
    expect(lowConfAndErow.find((f) => f.ruleCode === "IRC-SP84-2019-2.2")?.validationStatus).toBe("NEEDS_REVIEW");
    expect(lowConfAndErow.find((f) => f.ruleCode === "IRC-SP84-2019-2.3-ROW")?.validationStatus).toBe("NEEDS_REVIEW");
    expect(lowConfAndErow.some((f) => f.validationStatus === "PASS" || f.validationStatus === "FAIL")).toBe(false);
  });

  it("ensures all UNVERIFIED entries in IRC_MORTH_COMPLIANCE_REGISTER never emit PASS or FAIL", () => {
    const unverifiedEntries = IRC_MORTH_COMPLIANCE_REGISTER.filter(
      (r) => r.verificationStatus === "UNVERIFIED"
    );
    expect(unverifiedEntries.length).toBeGreaterThanOrEqual(2);
    const findings = validateStandardsCompliance(makeBaseInputs(), DEFAULT_VALIDATION_TOLERANCE);
    for (const entry of unverifiedEntries) {
      const f = findings.find((x) => x.ruleCode === entry.ruleCode);
      expect(f?.validationStatus).toBe("UNVERIFIED");
    }
  });
});

describe("IRC / MoRTH compliance integration with validation service & NH-753B DB", () => {
  let conn: DatabaseConnection;
  const nowStr = "2026-12-03T02:20:00.000Z";
  const projectId = "99999999-1111-4111-8111-999999999999";
  const docId = "88888888-1111-4111-8111-888888888888";
  const jobId = "77777777-1111-4111-8111-777777777777";
  const resId = "66666666-1111-4111-8111-666666666666";

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: "file::memory:" });
    await runMigrations(conn);

    await conn.db.insert(projects).values({
      id: projectId,
      projectCode: "NHAI-STD-TEST-01",
      name: "Four Laning of NH-753B",
      highwayNumber: "NH-753B",
      state: "Gujarat",
      corridorLengthKm: 56.23,
      projectType: "HAM",
      dprStage: "IN_REVIEW",
      status: "ACTIVE",
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await conn.db.insert(documents).values({
      id: docId,
      projectId,
      title: "Schedule D (NH-753B)",
      documentType: "SCHEDULE",
      fileName: "Schedule D (NH-753B).pdf",
      storageKey: "projects/nh753b/Schedule_D.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: 50000,
      sha256Checksum: "sched-d-sha",
      pageCount: 2,
      tableCount: 0,
      ingestionStatus: "PARSED",
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await conn.db.insert(pages).values({
      id: "page-sd-2",
      documentId: docId,
      pageNumber: 2,
      rawText:
        "Four laning of the Project Highway shall conform to IRC:SP:84-2019 with all amendments till date.",
      charCount: 95,
      textSource: "DIGITAL",
      extractionStatus: "EXTRACTED",
      createdAt: nowStr,
    });

    await conn.db.insert(extractionJobs).values({
      id: jobId,
      projectId,
      documentId: docId,
      documentClassification: "SCHEDULE",
      targetCategoriesJson: '["PROJECT_METADATA"]',
      status: "COMPLETED",
      modelName: "gemini-2.5-pro",
      promptVersion: "v1",
      schemaVersion: "v1",
      totalPages: 2,
      totalChunks: 1,
      completedChunks: 1,
      failedChunks: 0,
      chunkMaxPages: 10,
      chunkMaxChars: 30000,
      contentHash: "hash-std-1",
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await conn.db.insert(extractionResults).values({
      id: resId,
      jobId,
      projectId,
      documentId: docId,
      category: "PROJECT_METADATA",
      fieldKey: "designSpeed",
      itemLabel: "Design Speed",
      extractedValueJson: JSON.stringify({ value: 100 }),
      sourcePageNumber: 2,
      evidenceSnippet: "Design speed 100 km/h",
      confidence: 0.95,
      extractionStatus: "EXTRACTED",
      verificationStatus: "VERIFIED",
      reviewStatus: "APPROVED",
      modelName: "gemini-2.5-pro",
      promptVersion: "v1",
      schemaVersion: "v1",
      dedupKey: "designSpeed:1",
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await conn.db.insert(extractedFacts).values([
      {
        id: "f-terr",
        projectId,
        documentId: docId,
        jobId,
        extractionResultId: resId,
        factCategory: "ALIGNMENT",
        factKey: "terrain",
        factValue: "Plain and Rolling",
        sourcePageNumber: 2,
        extractionStatus: "EXTRACTED",
        reviewStatus: "APPROVED",
        confidence: 0.95,
        createdAt: nowStr,
      },
      {
        id: "f-spd-db",
        projectId,
        documentId: docId,
        jobId,
        extractionResultId: resId,
        factCategory: "ALIGNMENT",
        factKey: "designSpeed",
        factValue: "100",
        numericValue: 100,
        unit: "km/h",
        sourcePageNumber: 2,
        extractionStatus: "EXTRACTED",
        reviewStatus: "APPROVED",
        confidence: 0.95,
        createdAt: nowStr,
      },
    ]);
  });

  afterEach(() => {
    conn.client.close();
  });

  it("seeds IRC:SP:84-2019 rules and executes validateStandardsCompliance via runProjectValidation", async () => {
    const rules = await listValidationRules(conn.db);
    expect(rules.some((r) => r.ruleCode === "IRC-SP84-2019-2.2" && r.verificationStatus === "VERIFIED")).toBe(true);
    expect(rules.some((r) => r.ruleCode === "STD-IRC-SP84-HORIZ-UNVERIFIED" && r.verificationStatus === "UNVERIFIED")).toBe(true);

    const runResult = await runProjectValidation(conn.db, projectId, {
      forceRevalidate: true,
      triggeredBy: "test-runner",
    });
    expect(runResult.job.status).toBe("COMPLETED");

    const speedFinding = runResult.findings.find((f) => f.ruleCode === "IRC-SP84-2019-2.2");
    expect(speedFinding?.validationStatus).toBe("PASS");
    expect(speedFinding?.sourcePageNumber).toBe(2);
  });

  it("evaluates the canonical NH-753B database read-only with Schedule-D context and zero mutations", async () => {
    const curatedConn = createDatabaseConnection({
      url: "file:data/demo/nhai-dpr-demo-curated.db",
    });
    try {
      const nh753bId = "81cac681-a30f-440d-8330-443059aa49e8";
      const inputs = await loadProjectValidationInputs(curatedConn.db, nh753bId);
      expect(inputs.standardsContext?.governedStandard).toBe("IRC:SP:84-2019");
      expect(inputs.standardsContext?.roadCategory).toBe("4-LANE");
      expect(inputs.standardsContext?.scheduleDDeviations).toContain("Median");
      expect(inputs.standardsContext?.scheduleDDeviations).toContain("Width of Structure (Cl. 7.3)");

      const findings = validateStandardsCompliance(inputs, DEFAULT_VALIDATION_TOLERANCE);
      expect(findings.length).toBeGreaterThanOrEqual(8);
      // EROW-only ROW fact in NH-753B should produce NEEDS_REVIEW, never false FAIL
      expect(findings.find((f) => f.ruleCode === "IRC-SP84-2019-2.3-ROW")?.validationStatus).toBe("NEEDS_REVIEW");
      // Schedule-D deviations for Median & Width of Structure should produce WARNING (not false FAIL)
      expect(findings.find((f) => f.ruleCode === "IRC-SP84-2019-2.5")?.validationStatus).toBe("WARNING");
      expect(findings.find((f) => f.ruleCode === "IRC-SP84-2019-7.3")?.validationStatus).toBe("WARNING");
    } finally {
      curatedConn.client.close();
    }
  });
});
