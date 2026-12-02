import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  datasetManifests,
  documents,
  extractedBoqItems,
  extractedFacts,
  extractedSchedules,
  extractedStructures,
  extractionJobs,
  extractionResults,
  pages,
  projects,
} from "@/db/schema";
import {
  collectPdfEvidence,
  parseCostToCrores,
  parseDurationToDays,
  parseLengthToMeters,
} from "@/modules/cross-doc/adapters/pdf-adapter";
import { resolveCrossDocIdentity } from "@/modules/cross-doc/identity-guard";
import { evaluateCrossDocRules } from "@/modules/cross-doc/rules";
import {
  computeCrossDocSnapshotHash,
  listProjectCrossDocOverview,
  runCrossDocumentAudit,
} from "@/modules/cross-doc/service";

describe("cross-doc PDF evidence integration", () => {
  let conn: DatabaseConnection;
  const nowStr = "2026-12-03T01:00:00.000Z";
  const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const manifestId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const docId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const jobId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const resultId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: "file::memory:" });
    await runMigrations(conn);

    await conn.db.insert(projects).values({
      id: projectId,
      projectCode: "NHAI-NH753B-2026-V01",
      name: "Four Laning of NH-753B",
      highwayNumber: "NH-753B",
      state: "Maharashtra",
      corridorLengthKm: 56.23,
      projectType: "HAM",
      dprStage: "IN_REVIEW",
      estimatedCostCr: 991.62,
      status: "ACTIVE",
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await conn.db.insert(datasetManifests).values({
      id: manifestId,
      projectId,
      datasetName: "NH-753B DPR Dataset",
      datasetRoot: "data/nhai-nh753b",
      registrationStatus: "VERIFIED",
      totalFiles: 1,
      sourceFileCount: 1,
      inventoryFileCount: 0,
      totalBytes: 102400,
      registeredAt: nowStr,
      lastScannedAt: nowStr,
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await conn.db.insert(documents).values({
      id: docId,
      projectId,
      title: "Main DPR Report",
      documentType: "MAIN_REPORT",
      fileName: "Main_DPR_Report.pdf",
      storageKey: "projects/nh753b/Main_DPR_Report.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: 102400,
      sha256Checksum: "abc123",
      pageCount: 5,
      tableCount: 2,
      ingestionStatus: "PARSED",
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await conn.db.insert(extractionJobs).values({
      id: jobId,
      projectId,
      documentId: docId,
      documentClassification: "MAIN_REPORT",
      targetCategoriesJson: '["PROJECT_METADATA","HIGHWAY_ALIGNMENT","BOQ_INFORMATION"]',
      status: "COMPLETED",
      modelName: "gemini-2.5-pro",
      promptVersion: "v1",
      schemaVersion: "v1",
      totalPages: 5,
      totalChunks: 1,
      completedChunks: 1,
      failedChunks: 0,
      chunkMaxPages: 10,
      chunkMaxChars: 30000,
      contentHash: "hash-job-1",
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await conn.db.insert(extractionResults).values({
      id: resultId,
      jobId,
      projectId,
      documentId: docId,
      category: "PROJECT_METADATA",
      fieldKey: "corridor_summary",
      itemLabel: "Corridor Summary",
      extractedValueJson: JSON.stringify({ lengthKm: 56.23 }),
      sourcePageNumber: 2,
      evidenceSnippet: "Total length of NH-753B corridor in Maharashtra is 56230 m.",
      confidence: 0.95,
      extractionStatus: "EXTRACTED",
      verificationStatus: "VERIFIED",
      reviewStatus: "APPROVED",
      modelName: "gemini-2.5-pro",
      promptVersion: "v1",
      schemaVersion: "v1",
      dedupKey: "corridor_summary:1",
      createdAt: nowStr,
      updatedAt: nowStr,
    });
  });

  afterEach(() => {
    conn.client.close();
  });

  it("normalizes length, cost, and schedule duration units deterministically", () => {
    expect(parseLengthToMeters("56230 m")).toBeCloseTo(56230, 3);
    expect(parseLengthToMeters("56.23 km")).toBeCloseTo(56230, 3);
    expect(parseLengthToMeters("500 mm")).toBeCloseTo(0.5, 4);
    expect(parseLengthToMeters("250 cm")).toBeCloseTo(2.5, 4);

    expect(parseCostToCrores(99161.69, "Lakhs")).toBeCloseTo(991.6169, 4);
    expect(parseCostToCrores(991.62, "Cr.")).toBeCloseTo(991.62, 4);
    expect(parseCostToCrores(9916200000, "INR")).toBeCloseTo(991.62, 4);

    expect(parseDurationToDays("12 weeks")).toBe(84);
    expect(parseDurationToDays("18 months")).toBe(540);
    expect(parseDurationToDays("365 days")).toBe(365);
  });

  it("matches consistent PDF facts, BOQ, structures, and schedules with unit conversion and emits zero XDOC-PDF-* discrepancies", async () => {
    await conn.db.insert(pages).values({
      id: "p-1",
      documentId: docId,
      pageNumber: 1,
      rawText: "Detailed Project Report for Four Laning of NH-753B in the State of Maharashtra.",
      charCount: 80,
      textSource: "DIGITAL",
      extractionStatus: "EXTRACTED",
      createdAt: nowStr,
    });

    await conn.db.insert(extractedFacts).values([
      {
        id: "f-len",
        projectId,
        documentId: docId,
        jobId,
        extractionResultId: resultId,
        factCategory: "ALIGNMENT",
        factKey: "corridor_length",
        factValue: "56230",
        numericValue: 56230,
        unit: "m",
        chainageFromKm: 0,
        chainageToKm: 56.23,
        sourcePageNumber: 2,
        extractionStatus: "EXTRACTED",
        reviewStatus: "APPROVED",
        confidence: 0.96,
        sourceQuote: "Corridor length is 56230 m (Km 0.000 to Km 56.230).",
        createdAt: nowStr,
      },
      {
        id: "f-cost",
        projectId,
        documentId: docId,
        jobId,
        extractionResultId: resultId,
        factCategory: "COST",
        factKey: "total_project_cost",
        factValue: "99161.69",
        numericValue: 99161.69,
        unit: "Lakhs",
        sourcePageNumber: 4,
        extractionStatus: "EXTRACTED",
        reviewStatus: "APPROVED",
        confidence: 0.94,
        sourceQuote: "Total Project Cost is Rs. 99161.69 Lakhs.",
        createdAt: nowStr,
      },
    ]);

    await conn.db.insert(extractedBoqItems).values({
      id: "boq-1",
      jobId,
      extractionResultId: resultId,
      projectId,
      documentId: docId,
      sourcePageNumber: 5,
      itemNumber: "1.1",
      description: "Earthwork & Subgrade Construction",
      unit: "cum",
      rawQuantity: "100000",
      rawAmount: "1200000000",
      normalizedQuantity: 100000,
      normalizedAmountInr: 1200000000,
      confidence: 0.93,
      extractionStatus: "EXTRACTED",
      createdAt: nowStr,
    });

    await conn.db.insert(extractedStructures).values({
      id: "str-1",
      jobId,
      extractionResultId: resultId,
      projectId,
      documentId: docId,
      sourcePageNumber: 5,
      structureIdCode: "MJB-01",
      structureType: "Major Bridge",
      spanArrangement: "3 x 30 m",
      totalLength: "90 m",
      confidence: 0.92,
      extractionStatus: "EXTRACTED",
      createdAt: nowStr,
    });

    await conn.db.insert(extractedSchedules).values([
      {
        id: "sch-1",
        jobId,
        extractionResultId: resultId,
        projectId,
        documentId: docId,
        sourcePageNumber: 5,
        activityName: "Clearing & Grubbing",
        milestoneName: "Milestone I",
        durationText: "12 weeks",
        confidence: 0.91,
        extractionStatus: "EXTRACTED",
        createdAt: nowStr,
      },
      {
        id: "sch-2",
        jobId,
        extractionResultId: resultId,
        projectId,
        documentId: docId,
        sourcePageNumber: 5,
        activityName: "Clearing & Grubbing",
        milestoneName: "Milestone I",
        durationText: "84 days",
        confidence: 0.91,
        extractionStatus: "EXTRACTED",
        createdAt: nowStr,
      },
    ]);

    const pdfEvidence = await collectPdfEvidence(conn.db, projectId);
    expect(pdfEvidence.summary.parsedPdfCount).toBe(1);
    expect(pdfEvidence.summary.totalPageCount).toBe(1);
    expect(
      pdfEvidence.evidence.some(
        (e) => e.sourceKind === "PDF" && e.sourceLocation.pageNumber === 2
      )
    ).toBe(true);

    const jobResult = await runCrossDocumentAudit(conn.db, projectId, { force: true });
    expect(jobResult.status).toBe("COMPLETED");
    const overview = await listProjectCrossDocOverview(conn.db, projectId, { limit: 50 });
    const pdfFindings = overview.findings.filter((f) => f.ruleCode.startsWith("XDOC-PDF-"));
    expect(pdfFindings).toHaveLength(0);
  });

  it("detects XDOC-PDF-001..004 mismatches with exact PDF document and page citations", async () => {
    await conn.db.insert(pages).values({
      id: "p-mismatch",
      documentId: docId,
      pageNumber: 3,
      rawText: "Alignment of NH-44 in Haryana corridor section.",
      charCount: 47,
      textSource: "DIGITAL",
      extractionStatus: "EXTRACTED",
      createdAt: nowStr,
    });

    await conn.db.insert(extractedFacts).values([
      {
        id: "f-len-bad",
        projectId,
        documentId: docId,
        jobId,
        extractionResultId: resultId,
        factCategory: "ALIGNMENT",
        factKey: "corridor_length",
        factValue: "48.0",
        numericValue: 48.0,
        unit: "km",
        chainageFromKm: 0,
        chainageToKm: 48.0,
        sourcePageNumber: 3,
        extractionStatus: "EXTRACTED",
        reviewStatus: "APPROVED",
        confidence: 0.95,
        sourceQuote: "Corridor length is 48.0 km.",
        createdAt: nowStr,
      },
      {
        id: "f-cost-bad",
        projectId,
        documentId: docId,
        jobId,
        extractionResultId: resultId,
        factCategory: "COST",
        factKey: "total_project_cost",
        factValue: "1250.00",
        numericValue: 1250.0,
        unit: "Cr.",
        sourcePageNumber: 4,
        extractionStatus: "EXTRACTED",
        reviewStatus: "APPROVED",
        confidence: 0.94,
        sourceQuote: "Total Project Cost is Rs. 1250.00 Cr.",
        createdAt: nowStr,
      },
    ]);

    await conn.db.insert(extractedStructures).values({
      id: "str-bad",
      jobId,
      extractionResultId: resultId,
      projectId,
      documentId: docId,
      sourcePageNumber: 6,
      structureIdCode: "MJB-02",
      structureType: "Major Bridge",
      spanArrangement: "3 x 30 m",
      totalLength: "120 m",
      confidence: 0.91,
      extractionStatus: "EXTRACTED",
      createdAt: nowStr,
    });

    await conn.db.insert(extractedSchedules).values([
      {
        id: "sch-a",
        jobId,
        extractionResultId: resultId,
        projectId,
        documentId: docId,
        sourcePageNumber: 7,
        activityName: "Pavement Works",
        milestoneName: "Milestone II",
        durationText: "10 weeks",
        confidence: 0.9,
        extractionStatus: "EXTRACTED",
        createdAt: nowStr,
      },
      {
        id: "sch-b",
        jobId,
        extractionResultId: resultId,
        projectId,
        documentId: docId,
        sourcePageNumber: 8,
        activityName: "Pavement Works",
        milestoneName: "Milestone II",
        durationText: "120 days",
        confidence: 0.9,
        extractionStatus: "EXTRACTED",
        createdAt: nowStr,
      },
    ]);

    await runCrossDocumentAudit(conn.db, projectId, { force: true });
    const overview = await listProjectCrossDocOverview(conn.db, projectId, { limit: 50 });
    const ruleCodes = new Set(overview.findings.map((f) => f.ruleCode));
    expect(ruleCodes.has("XDOC-PDF-001")).toBe(true);
    expect(ruleCodes.has("XDOC-PDF-002")).toBe(true);
    expect(ruleCodes.has("XDOC-PDF-003")).toBe(true);
    expect(ruleCodes.has("XDOC-PDF-004")).toBe(true);

    const pdf001Highway = overview.findings.find(
      (f) => f.ruleCode === "XDOC-PDF-001" && f.dedupKey.includes("highway")
    );
    expect(pdf001Highway?.title).toContain("Main_DPR_Report.pdf (p.3)");
    expect(pdf001Highway?.classification).toBe("CONFIRMED_DISCREPANCY");

    const pdf003 = overview.findings.find((f) => f.ruleCode === "XDOC-PDF-003");
    expect(pdf003?.title).toContain("Main_DPR_Report.pdf (p.4)");
    expect(pdf003?.classification).toBe("CONFIRMED_DISCREPANCY");

    // Also verify PDF BOQ item comparison against RECAP (HAM) rows
    const pdfEvidence = await collectPdfEvidence(conn.db, projectId);
    pdfEvidence.boqItems.push({
      candidateKey: "pdf:boq:test-mismatch",
      documentId: docId,
      fileName: "Main_DPR_Report.pdf",
      pageNumber: 5,
      itemNumber: "1.1",
      description: "Earthwork & Subgrade Construction",
      unit: "cum",
      quantity: 100000,
      rateInr: 20000,
      amountInr: 2000000000,
      reliable: true,
      uncertaintyReason: null,
    });
    const identityResolution = resolveCrossDocIdentity(
      {
        id: projectId,
        projectCode: "NHAI-NH753B-2026-V01",
        name: "Four Laning of NH-753B",
        highwayNumber: "NH-753B",
        state: "Maharashtra",
      },
      []
    );
    const ruleFindings = evaluateCrossDocRules({
      identityResolution,
      manifest: {
        project: {
          id: projectId,
          projectCode: "NHAI-NH753B-2026-V01",
          name: "Four Laning of NH-753B",
          highwayNumber: "NH-753B",
          state: "Maharashtra",
          corridorLengthKm: 56.23,
          projectType: "HAM",
          dprStage: "IN_REVIEW",
          consultantName: null,
          estimatedCostCr: 991.62,
          status: "ACTIVE",
          createdAt: nowStr,
          updatedAt: nowStr,
        },
        evidence: [],
        identitySignals: [],
        pdfStats: { totalPdfManifestEntries: 1, parsedPdfCount: 1, missingPdfCount: 0 },
      },
      xlsx: {
        evidence: [],
        identitySignals: [],
        sheetCoverages: [],
        totalFormulaErrorCells: 0,
        hiddenSheetCount: 0,
        recapHamRows: [
          {
            rowNumber: 10,
            description: "Earthwork & Subgrade Construction",
            amountRs: 1200000000,
            amountCr: 120.0,
            candidateKey: "xlsx:recap:10",
          },
        ],
        hcrChainage: {
          startStationRaw: null,
          startStationMeters: null,
          endStationObservedRaw: null,
          endStationObservedMeters: null,
          observedLastGeometryRow: null,
          coverageStatus: null,
          laneCount: null,
        },
      },
      pptx: {
        evidence: [],
        identitySignals: [],
        corridorLengthsKm: [],
        slideChainageRange: {
          rawText: null,
          startMeters: null,
          endMeters: null,
          candidateKey: null,
        },
        boqTableRows: [],
        structureRowCount: 0,
      },
      kmz: {
        evidence: [],
        identitySignals: [],
        totalZeroOriginTuples: 0,
        hasRawRangeInf: false,
        boundingBox: {
          minLon: null,
          maxLon: null,
          minLat: null,
          maxLat: null,
        },
      },
      pdf: pdfEvidence,
    });
    const boqMismatch = ruleFindings.find((f) => f.dedupKey.includes("pdf:boq:test-mismatch"));
    expect(boqMismatch).toBeDefined();
    expect(boqMismatch?.ruleCode).toBe("XDOC-PDF-003");
    expect(boqMismatch?.classification).toBe("CONFIRMED_DISCREPANCY");
  });

  it("emits NEEDS_REVIEW / EXTRACTION_UNCERTAINTY instead of false CONFIRMED_DISCREPANCY for low-confidence, REJECTED, NEEDS_REVIEW, and ambiguous units", async () => {
    await conn.db.insert(extractedFacts).values([
      {
        id: "f-low-conf",
        projectId,
        documentId: docId,
        jobId,
        extractionResultId: resultId,
        factCategory: "ALIGNMENT",
        factKey: "corridor_length",
        factValue: "12.0",
        numericValue: 12.0,
        unit: "km",
        sourcePageNumber: 2,
        extractionStatus: "EXTRACTED",
        reviewStatus: "PENDING_REVIEW",
        confidence: 0.45,
        sourceQuote: "Corridor length 12.0 km?",
        createdAt: nowStr,
      },
      {
        id: "f-rejected",
        projectId,
        documentId: docId,
        jobId,
        extractionResultId: resultId,
        factCategory: "COST",
        factKey: "total_project_cost",
        factValue: "500",
        numericValue: 500,
        unit: "Cr.",
        sourcePageNumber: 3,
        extractionStatus: "EXTRACTED",
        reviewStatus: "REJECTED",
        confidence: 0.95,
        sourceQuote: "Rejected cost row",
        createdAt: nowStr,
      },
      {
        id: "f-ambiguous-unit",
        projectId,
        documentId: docId,
        jobId,
        extractionResultId: resultId,
        factCategory: "COST",
        factKey: "total_project_cost",
        factValue: "999",
        numericValue: 999,
        unit: "units",
        sourcePageNumber: 4,
        extractionStatus: "NEEDS_REVIEW",
        reviewStatus: "PENDING_REVIEW",
        confidence: 0.85,
        sourceQuote: "Ambiguous cost 999",
        createdAt: nowStr,
      },
    ]);

    await runCrossDocumentAudit(conn.db, projectId, { force: true });
    const overview = await listProjectCrossDocOverview(conn.db, projectId, { limit: 50 });
    const pdfFindings = overview.findings.filter((f) => f.ruleCode.startsWith("XDOC-PDF-"));
    expect(pdfFindings.length).toBeGreaterThanOrEqual(2);
    expect(pdfFindings.every((f) => f.classification === "EXTRACTION_UNCERTAINTY")).toBe(true);
    expect(pdfFindings.every((f) => f.verificationStatus === "NEEDS_REVIEW")).toBe(true);
    expect(pdfFindings.some((f) => f.classification === "CONFIRMED_DISCREPANCY")).toBe(false);
  });

  it("invalidates computeCrossDocSnapshotHash when PDF extraction records change", async () => {
    const hashBefore = await computeCrossDocSnapshotHash(conn.db, projectId);

    await conn.db.insert(extractedFacts).values({
      id: "f-hash-change",
      projectId,
      documentId: docId,
      jobId,
      extractionResultId: resultId,
      factCategory: "ALIGNMENT",
      factKey: "corridor_length",
      factValue: "56.23",
      numericValue: 56.23,
      unit: "km",
      sourcePageNumber: 2,
      extractionStatus: "EXTRACTED",
      reviewStatus: "APPROVED",
      confidence: 0.95,
      sourceQuote: "Corridor length is 56.23 km",
      createdAt: nowStr,
    });

    const hashAfter = await computeCrossDocSnapshotHash(conn.db, projectId);
    expect(hashAfter).not.toBe(hashBefore);
  });
});
