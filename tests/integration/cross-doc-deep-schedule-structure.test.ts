import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  datasetManifestFiles,
  datasetManifests,
  documents,
  extractedBoqItems,
  extractedFacts,
  extractedSchedules,
  extractedStructures,
  extractionJobs,
  extractionResults,
  kmzDocuments,
  kmzPlacemarks,
  pptxPresentations,
  pptxSlides,
  pptxTables,
  projects,
  xlsxSheetRows,
  xlsxWorkbooks,
  xlsxWorksheets,
} from "@/db/schema";
import { collectKmzEvidence } from "@/modules/cross-doc/adapters/kmz-adapter";
import { collectManifestEvidence } from "@/modules/cross-doc/adapters/manifest-adapter";
import { collectPdfEvidence } from "@/modules/cross-doc/adapters/pdf-adapter";
import { collectPptxEvidence } from "@/modules/cross-doc/adapters/pptx-adapter";
import { collectXlsxEvidence } from "@/modules/cross-doc/adapters/xlsx-adapter";
import { resolveCrossDocIdentity } from "@/modules/cross-doc/identity-guard";
import { evaluateCrossDocRules } from "@/modules/cross-doc/rules";
import {
  listProjectCrossDocOverview,
  runCrossDocumentAudit,
} from "@/modules/cross-doc/service";

describe("deep technical schedule, structure-dimension & parameter cross-doc validation", () => {
  let conn: DatabaseConnection;
  const nowStr = "2026-12-03T02:00:00.000Z";
  const projectId = "11111111-aaaa-4111-8111-111111111111";
  const manifestId = "22222222-aaaa-4222-8222-222222222222";
  const mfXlsxId = "33333333-aaaa-4333-8333-333333333331";
  const mfPptxId = "33333333-aaaa-4333-8333-333333333332";
  const mfKmzId = "33333333-aaaa-4333-8333-333333333333";
  const docId = "44444444-aaaa-4444-8444-444444444444";
  const jobId = "55555555-aaaa-4555-8555-555555555555";
  const resultId = "66666666-aaaa-4666-8666-666666666666";
  const wbId = "77777777-aaaa-4777-8777-777777777777";
  const wsStructId = "88888888-aaaa-4888-8888-888888888881";
  const wsLaneId = "88888888-aaaa-4888-8888-888888888882";
  const presId = "99999999-aaaa-4999-8999-999999999999";
  const slide15Id = "aaaaaaaa-0001-4aaa-8aaa-aaaaaaaaaaaa";
  const slide18Id = "aaaaaaaa-0002-4aaa-8aaa-aaaaaaaaaaaa";
  const slide38Id = "aaaaaaaa-0003-4aaa-8aaa-aaaaaaaaaaaa";
  const kmzId = "bbbbbbbb-0001-4bbb-8bbb-bbbbbbbbbbbb";

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: "file::memory:" });
    await runMigrations(conn);

    await conn.db.insert(projects).values({
      id: projectId,
      projectCode: "NHAI-NH753B-2026-V01",
      name: "Four Laning of NH-753B",
      highwayNumber: "NH-753B",
      state: "Gujarat",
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
      datasetName: "NH-753B Test Dataset",
      datasetRoot: "data/nh753b",
      registrationStatus: "VERIFIED",
      totalFiles: 3,
      sourceFileCount: 3,
      inventoryFileCount: 0,
      totalBytes: 300000,
      registeredAt: nowStr,
      lastScannedAt: nowStr,
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await conn.db.insert(datasetManifestFiles).values([
      {
        id: mfXlsxId,
        manifestId,
        relativePath: "Cost_Estimate.xlsx",
        originalFilename: "Cost_Estimate.xlsx",
        extension: ".xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        fileSizeBytes: 100000,
        sha256: "xlsx-sha",
        sourceCategory: "XLSX",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "VERIFIED",
        lastVerifiedAt: nowStr,
        createdAt: nowStr,
        updatedAt: nowStr,
      },
      {
        id: mfPptxId,
        manifestId,
        relativePath: "PATSC_Presentation.pptx",
        originalFilename: "PATSC_Presentation.pptx",
        extension: ".pptx",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        fileSizeBytes: 100000,
        sha256: "pptx-sha",
        sourceCategory: "PPTX",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "VERIFIED",
        lastVerifiedAt: nowStr,
        createdAt: nowStr,
        updatedAt: nowStr,
      },
      {
        id: mfKmzId,
        manifestId,
        relativePath: "Alignment.kmz",
        originalFilename: "Alignment.kmz",
        extension: ".kmz",
        mimeType: "application/vnd.google-earth.kmz",
        fileSizeBytes: 100000,
        sha256: "kmz-sha",
        sourceCategory: "KMZ",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "VERIFIED",
        lastVerifiedAt: nowStr,
        createdAt: nowStr,
        updatedAt: nowStr,
      },
    ]);

    await conn.db.insert(documents).values({
      id: docId,
      projectId,
      title: "Main DPR Report",
      documentType: "MAIN_REPORT",
      fileName: "NH753B_Main_DPR.pdf",
      storageKey: "projects/nh753b/NH753B_Main_DPR.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: 102400,
      sha256Checksum: "pdf-sha",
      pageCount: 50,
      tableCount: 10,
      ingestionStatus: "PARSED",
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await conn.db.insert(extractionJobs).values({
      id: jobId,
      projectId,
      documentId: docId,
      documentClassification: "MAIN_REPORT",
      targetCategoriesJson: '["PROJECT_METADATA","BRIDGES_STRUCTURES","TECHNICAL_SCHEDULE"]',
      status: "COMPLETED",
      modelName: "gemini-2.5-pro",
      promptVersion: "v1",
      schemaVersion: "v1",
      totalPages: 50,
      totalChunks: 1,
      completedChunks: 1,
      failedChunks: 0,
      chunkMaxPages: 10,
      chunkMaxChars: 30000,
      contentHash: "hash-job-deep-1",
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await conn.db.insert(extractionResults).values({
      id: resultId,
      jobId,
      projectId,
      documentId: docId,
      category: "BRIDGES_STRUCTURES",
      fieldKey: "structures_summary",
      itemLabel: "Structures Summary",
      extractedValueJson: "{}",
      sourcePageNumber: 40,
      evidenceSnippet: "Verified bridge & schedule summary",
      confidence: 0.95,
      extractionStatus: "EXTRACTED",
      verificationStatus: "VERIFIED",
      reviewStatus: "APPROVED",
      modelName: "gemini-2.5-pro",
      promptVersion: "v1",
      schemaVersion: "v1",
      dedupKey: "structures_summary:1",
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await conn.db.insert(xlsxWorkbooks).values({
      id: wbId,
      projectId,
      manifestFileId: mfXlsxId,
      fileName: "Cost_Estimate.xlsx",
      relativePath: "Cost_Estimate.xlsx",
      sha256: "xlsx-sha",
      fileSizeBytes: 100000,
      worksheetCount: 2,
      ingestionStatus: "PARSED",
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await conn.db.insert(xlsxWorksheets).values([
      {
        id: wsStructId,
        workbookId: wbId,
        projectId,
        sheetName: "Major Bridge",
        sheetIndex: 0,
        visibilityState: "visible",
        targetXmlPath: "xl/worksheets/sheet1.xml",
        rowCount: 2,
        formulaErrorCount: 0,
        extractionStatus: "PARSED",
        createdAt: nowStr,
      },
      {
        id: wsLaneId,
        workbookId: wbId,
        projectId,
        sheetName: "Lane Configuration",
        sheetIndex: 1,
        visibilityState: "visible",
        targetXmlPath: "xl/worksheets/sheet2.xml",
        rowCount: 1,
        formulaErrorCount: 0,
        extractionStatus: "PARSED",
        createdAt: nowStr,
      },
    ]);

    await conn.db.insert(pptxPresentations).values({
      id: presId,
      projectId,
      manifestFileId: mfPptxId,
      fileName: "PATSC_Presentation.pptx",
      relativePath: "PATSC_Presentation.pptx",
      sha256: "pptx-sha",
      fileSizeBytes: 100000,
      slideCount: 39,
      extractionStatus: "EXTRACTED",
      ingestedAt: nowStr,
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await conn.db.insert(pptxSlides).values([
      {
        id: slide15Id,
        presentationId: presId,
        projectId,
        slideNumber: 15,
        slideOrder: 15,
        sourcePartPath: "ppt/slides/slide15.xml",
        title: "Salient Features",
        createdAt: nowStr,
      },
      {
        id: slide18Id,
        presentationId: presId,
        projectId,
        slideNumber: 18,
        slideOrder: 18,
        sourcePartPath: "ppt/slides/slide18.xml",
        title: "Major Bridges",
        createdAt: nowStr,
      },
      {
        id: slide38Id,
        presentationId: presId,
        projectId,
        slideNumber: 38,
        slideOrder: 38,
        sourcePartPath: "ppt/slides/slide38.xml",
        title: "Existing Features",
        createdAt: nowStr,
      },
    ]);

    await conn.db.insert(kmzDocuments).values({
      id: kmzId,
      projectId,
      manifestFileId: mfKmzId,
      fileName: "Alignment.kmz",
      relativePath: "Alignment.kmz",
      sha256: "kmz-sha",
      fileSizeBytes: 100000,
      sourceFormat: "KMZ",
      extractionStatus: "EXTRACTED",
      ingestedAt: nowStr,
      createdAt: nowStr,
      updatedAt: nowStr,
    });
  });

  afterEach(() => {
    conn.client.close();
  });

  it("passes cleanly when schedule quantities, structure dimensions, and technical parameters match across PDF, XLSX, PPTX, and KMZ (with unit conversions & tolerances)", async () => {
    await conn.db.insert(extractedFacts).values([
      {
        id: "f-ch-start",
        projectId,
        documentId: docId,
        jobId,
        extractionResultId: resultId,
        factCategory: "ALIGNMENT",
        factKey: "chainageStart",
        factValue: "km 116+670",
        sourcePageNumber: 14,
        extractionStatus: "EXTRACTED",
        reviewStatus: "APPROVED",
        confidence: 0.95,
        createdAt: nowStr,
      },
      {
        id: "f-ch-end",
        projectId,
        documentId: docId,
        jobId,
        extractionResultId: resultId,
        factCategory: "ALIGNMENT",
        factKey: "chainageEnd",
        factValue: "km 172+900",
        sourcePageNumber: 14,
        extractionStatus: "EXTRACTED",
        reviewStatus: "APPROVED",
        confidence: 0.95,
        createdAt: nowStr,
      },
      {
        id: "f-cw",
        projectId,
        documentId: docId,
        jobId,
        extractionResultId: resultId,
        factCategory: "PAVEMENT",
        factKey: "proposedCarriagewayWidth",
        factValue: "10000",
        numericValue: 10000,
        unit: "mm",
        sourcePageNumber: 18,
        extractionStatus: "EXTRACTED",
        reviewStatus: "APPROVED",
        confidence: 0.95,
        createdAt: nowStr,
      },
      {
        id: "f-speed",
        projectId,
        documentId: docId,
        jobId,
        extractionResultId: resultId,
        factCategory: "ALIGNMENT",
        factKey: "proposedDesignSpeed",
        factValue: "100",
        numericValue: 100,
        unit: "km/h",
        sourcePageNumber: 18,
        extractionStatus: "EXTRACTED",
        reviewStatus: "APPROVED",
        confidence: 0.95,
        createdAt: nowStr,
      },
    ]);

    await conn.db.insert(extractedBoqItems).values({
      id: "boq-rswall",
      jobId,
      extractionResultId: resultId,
      projectId,
      documentId: docId,
      sourcePageNumber: 22,
      description: "Length of RS Wall",
      unit: "m",
      rawQuantity: "25680",
      normalizedQuantity: 25680,
      confidence: 0.94,
      extractionStatus: "EXTRACTED",
      createdAt: nowStr,
    });

    await conn.db.insert(extractedStructures).values({
      id: "st-mjb-1",
      jobId,
      extractionResultId: resultId,
      projectId,
      documentId: docId,
      sourcePageNumber: 40,
      structureIdCode: "MJB-01",
      chainage: "km 160+670",
      structureType: "Major Bridge",
      spanArrangement: "3 x 30.00 m",
      totalLength: "90 m",
      carriagewayWidth: "12.10 m",
      numberOfSpans: 3,
      confidence: 0.95,
      extractionStatus: "EXTRACTED",
      createdAt: nowStr,
    });

    await conn.db.insert(xlsxSheetRows).values([
      {
        id: "xr-h",
        worksheetId: wsStructId,
        workbookId: wbId,
        projectId,
        rowNumber: 1,
        cellsJson: JSON.stringify([
          { colIndex: 0, formattedText: "Sr. No." },
          { colIndex: 1, formattedText: "Design Chainage" },
          { colIndex: 2, formattedText: "Type of structure" },
          { colIndex: 3, formattedText: "Span" },
          { colIndex: 4, formattedText: "Total Length" },
          { colIndex: 5, formattedText: "Width" },
        ]),
      },
      {
        id: "xr-1",
        worksheetId: wsStructId,
        workbookId: wbId,
        projectId,
        rowNumber: 2,
        cellsJson: JSON.stringify([
          { colIndex: 0, formattedText: "MJB-01" },
          { colIndex: 1, formattedText: "160+670" },
          { colIndex: 2, formattedText: "Major Bridge" },
          { colIndex: 3, formattedText: "3 x 30" },
          { colIndex: 4, formattedText: "90" },
          { colIndex: 5, formattedText: "12.00" },
        ]),
      },
      {
        id: "xr-lane",
        worksheetId: wsLaneId,
        workbookId: wbId,
        projectId,
        rowNumber: 1,
        cellsJson: JSON.stringify([
          { colIndex: 0, formattedText: "Proposed MCW" },
          { colIndex: 1, formattedText: "10.0" },
        ]),
      },
    ]);

    await conn.db.insert(pptxTables).values([
      {
        id: "pt-15",
        slideId: slide15Id,
        presentationId: presId,
        projectId,
        tableIndex: 0,
        sourcePartPath: "ppt/slides/slide15.xml",
        rowCount: 2,
        colCount: 3,
        hasMergedCells: false,
        rowsJson: JSON.stringify([
          ["Sr. No.", "Description", "Features"],
          ["9", "Length of RS Wall", "25.68 km (BHS)"],
        ]),
        extractionStatus: "EXTRACTED",
        createdAt: nowStr,
      },
      {
        id: "pt-18",
        slideId: slide18Id,
        presentationId: presId,
        projectId,
        tableIndex: 0,
        sourcePartPath: "ppt/slides/slide18.xml",
        rowCount: 2,
        colCount: 5,
        hasMergedCells: false,
        rowsJson: JSON.stringify([
          ["Sr. No.", "Design Chainage (Km)", "Proposed Span Arrangement", "Total Proposed Length (m)", "Remarks"],
          ["1", "160+670", "3 x 30.00", "90.00", "New Construction"],
        ]),
        extractionStatus: "EXTRACTED",
        createdAt: nowStr,
      },
      {
        id: "pt-38",
        slideId: slide38Id,
        presentationId: presId,
        projectId,
        tableIndex: 0,
        sourcePartPath: "ppt/slides/slide38.xml",
        rowCount: 2,
        colCount: 2,
        hasMergedCells: false,
        rowsJson: JSON.stringify([
          ["Attributes", "Features"],
          ["Proposed Design Speed", "100 km/h"],
        ]),
        extractionStatus: "EXTRACTED",
        createdAt: nowStr,
      },
    ]);

    await conn.db.insert(kmzPlacemarks).values([
      { id: "kp-1", kmzDocumentId: kmzId, projectId, placemarkIndex: 0, sourceEntryPath: "doc.kml", folderPathJson: "[]", extractionStatus: "EXTRACTED", name: "116+670", createdAt: nowStr },
      { id: "kp-2", kmzDocumentId: kmzId, projectId, placemarkIndex: 1, sourceEntryPath: "doc.kml", folderPathJson: "[]", extractionStatus: "EXTRACTED", name: "MJB-01 160+670", createdAt: nowStr },
      { id: "kp-3", kmzDocumentId: kmzId, projectId, placemarkIndex: 2, sourceEntryPath: "doc.kml", folderPathJson: "[]", extractionStatus: "EXTRACTED", name: "172+900", createdAt: nowStr },
    ]);

    await runCrossDocumentAudit(conn.db, projectId, { force: true });
    const overview = await listProjectCrossDocOverview(conn.db, projectId, { limit: 50 });
    const deepFindings = overview.findings.filter((f) =>
      ["XDOC-SCH-001", "XDOC-STR-002", "XDOC-PARAM-001"].includes(f.ruleCode)
    );
    expect(deepFindings).toHaveLength(0);
  });

  it("detects structure dimension, chainage, schedule quantity/unit, date span, and parameter mismatches with full citations", async () => {
    await conn.db.insert(extractedFacts).values([
      {
        id: "f-lane",
        projectId,
        documentId: docId,
        jobId,
        extractionResultId: resultId,
        factCategory: "OTHER",
        factKey: "numberOfLanes",
        factValue: "2-Lane to 4-Lane",
        sourcePageNumber: 37,
        extractionStatus: "EXTRACTED",
        reviewStatus: "APPROVED",
        confidence: 0.95,
        createdAt: nowStr,
      },
      {
        id: "f-speed-bad",
        projectId,
        documentId: docId,
        jobId,
        extractionResultId: resultId,
        factCategory: "ALIGNMENT",
        factKey: "proposedDesignSpeed",
        factValue: "80",
        numericValue: 80,
        unit: "km/h",
        sourcePageNumber: 18,
        extractionStatus: "EXTRACTED",
        reviewStatus: "APPROVED",
        confidence: 0.95,
        createdAt: nowStr,
      },
    ]);

    await conn.db.insert(extractedBoqItems).values([
      {
        id: "boq-rswall-bad",
        jobId,
        extractionResultId: resultId,
        projectId,
        documentId: docId,
        sourcePageNumber: 22,
        description: "Length of RS Wall",
        unit: "m",
        rawQuantity: "20000",
        normalizedQuantity: 20000,
        confidence: 0.94,
        extractionStatus: "EXTRACTED",
        createdAt: nowStr,
      },
      {
        id: "boq-unit-bad",
        jobId,
        extractionResultId: resultId,
        projectId,
        documentId: docId,
        sourcePageNumber: 23,
        description: "Length of Toe Wall",
        unit: "cum",
        rawQuantity: "500",
        normalizedQuantity: 500,
        confidence: 0.94,
        extractionStatus: "EXTRACTED",
        createdAt: nowStr,
      },
    ]);

    await conn.db.insert(extractedSchedules).values({
      id: "sch-date-bad",
      jobId,
      extractionResultId: resultId,
      projectId,
      documentId: docId,
      sourcePageNumber: 25,
      activityName: "Substructure Works",
      startInfo: "2026-01-01",
      endInfo: "2026-04-01",
      durationText: "30 days",
      confidence: 0.92,
      extractionStatus: "EXTRACTED",
      createdAt: nowStr,
    });

    await conn.db.insert(extractedStructures).values({
      id: "st-mjb-bad",
      jobId,
      extractionResultId: resultId,
      projectId,
      documentId: docId,
      sourcePageNumber: 40,
      structureIdCode: "MJB-01",
      chainage: "km 160+670",
      structureType: "Major Bridge",
      spanArrangement: "3 x 30.00 m",
      totalLength: "90 m",
      carriagewayWidth: "12.50 m",
      numberOfSpans: 3,
      confidence: 0.95,
      extractionStatus: "EXTRACTED",
      createdAt: nowStr,
    });

    await conn.db.insert(xlsxSheetRows).values([
      {
        id: "xr-h2",
        worksheetId: wsStructId,
        workbookId: wbId,
        projectId,
        rowNumber: 1,
        cellsJson: JSON.stringify([
          { colIndex: 0, formattedText: "Sr. No." },
          { colIndex: 1, formattedText: "Design Chainage" },
          { colIndex: 2, formattedText: "Type of structure" },
          { colIndex: 3, formattedText: "Span" },
          { colIndex: 4, formattedText: "Total Length" },
          { colIndex: 5, formattedText: "Width" },
        ]),
      },
      {
        id: "xr-2",
        worksheetId: wsStructId,
        workbookId: wbId,
        projectId,
        rowNumber: 2,
        cellsJson: JSON.stringify([
          { colIndex: 0, formattedText: "MJB-01" },
          { colIndex: 1, formattedText: "160+950" },
          { colIndex: 2, formattedText: "Minor Bridge" },
          { colIndex: 3, formattedText: "4 x 30" },
          { colIndex: 4, formattedText: "120" },
          { colIndex: 5, formattedText: "8.5" },
        ]),
      },
    ]);

    await conn.db.insert(pptxTables).values([
      {
        id: "pt-15b",
        slideId: slide15Id,
        presentationId: presId,
        projectId,
        tableIndex: 0,
        sourcePartPath: "ppt/slides/slide15.xml",
        rowCount: 3,
        colCount: 3,
        hasMergedCells: false,
        rowsJson: JSON.stringify([
          ["Sr. No.", "Description", "Features"],
          ["9", "Length of RS Wall", "25.68 km (BHS)"],
          ["10", "Length of Toe Wall", "13.43 km (BHS)"],
        ]),
        extractionStatus: "EXTRACTED",
        createdAt: nowStr,
      },
      {
        id: "pt-38b",
        slideId: slide38Id,
        presentationId: presId,
        projectId,
        tableIndex: 0,
        sourcePartPath: "ppt/slides/slide38.xml",
        rowCount: 3,
        colCount: 2,
        hasMergedCells: false,
        rowsJson: JSON.stringify([
          ["Attributes", "Features"],
          ["Proposed Design Speed", "100 km/h"],
          ["Existing Carriageway", "03 Lane"],
        ]),
        extractionStatus: "EXTRACTED",
        createdAt: nowStr,
      },
    ]);

    await conn.db.insert(kmzPlacemarks).values({
      id: "kp-bad",
      kmzDocumentId: kmzId,
      projectId,
      placemarkIndex: 0,
      sourceEntryPath: "doc.kml",
      folderPathJson: "[]",
      extractionStatus: "EXTRACTED",
      name: "MJB-01 161+200",
      createdAt: nowStr,
    });

    await runCrossDocumentAudit(conn.db, projectId, { force: true });
    const overview = await listProjectCrossDocOverview(conn.db, projectId, { limit: 50 });

    const schFindings = overview.findings.filter((f) => f.ruleCode === "XDOC-SCH-001");
    const strFindings = overview.findings.filter((f) => f.ruleCode === "XDOC-STR-002");
    const paramFindings = overview.findings.filter((f) => f.ruleCode === "XDOC-PARAM-001");

    expect(schFindings.some((f) => f.dedupKey.includes("qty:"))).toBe(true);
    expect(schFindings.some((f) => f.dedupKey.includes("unit:"))).toBe(true);
    expect(schFindings.some((f) => f.dedupKey.includes("date_span:"))).toBe(true);

    expect(strFindings.some((f) => f.dedupKey.includes(":type:"))).toBe(true);
    expect(strFindings.some((f) => f.dedupKey.includes(":chainage:"))).toBe(true);
    expect(strFindings.some((f) => f.dedupKey.includes(":spans:"))).toBe(true);
    expect(strFindings.some((f) => f.dedupKey.includes(":length:"))).toBe(true);
    expect(strFindings.some((f) => f.dedupKey.includes(":width:"))).toBe(true);
    expect(strFindings.some((f) => f.dedupKey.includes(":kmz:"))).toBe(true);

    expect(paramFindings.some((f) => f.dedupKey.includes(":design_speed:"))).toBe(true);
    expect(paramFindings.some((f) => f.dedupKey.includes(":lane_count:"))).toBe(true);

    // Ensure deduplicated on repeat audit
    const countBefore = overview.findings.length;
    await runCrossDocumentAudit(conn.db, projectId, { force: true });
    const overviewAfter = await listProjectCrossDocOverview(conn.db, projectId, { limit: 50 });
    expect(overviewAfter.findings.length).toBe(countBefore);
  });

  it("handles ambiguous multi-structure chainage matches and low-confidence parameters as NEEDS_REVIEW / EXTRACTION_UNCERTAINTY", async () => {
    await conn.db.insert(extractedStructures).values({
      id: "st-ambig",
      jobId,
      extractionResultId: resultId,
      projectId,
      documentId: docId,
      sourcePageNumber: 41,
      chainage: "km 133+100",
      structureType: "Viaduct",
      spanArrangement: "3 x 30 m",
      totalLength: "90 m",
      confidence: 0.95,
      extractionStatus: "EXTRACTED",
      createdAt: nowStr,
    });

    await conn.db.insert(extractedFacts).values({
      id: "f-low-cw",
      projectId,
      documentId: docId,
      jobId,
      extractionResultId: resultId,
      factCategory: "PAVEMENT",
      factKey: "carriagewayWidth",
      factValue: "7.0",
      numericValue: 7.0,
      unit: "m",
      sourcePageNumber: 19,
      extractionStatus: "LOW_CONFIDENCE",
      reviewStatus: "PENDING_REVIEW",
      confidence: 0.42,
      createdAt: nowStr,
    });

    await conn.db.insert(xlsxSheetRows).values([
      {
        id: "xr-ah",
        worksheetId: wsStructId,
        workbookId: wbId,
        projectId,
        rowNumber: 1,
        cellsJson: JSON.stringify([
          { colIndex: 0, formattedText: "Sr. No." },
          { colIndex: 1, formattedText: "Design Chainage" },
          { colIndex: 2, formattedText: "Type of structure" },
        ]),
      },
      {
        id: "xr-a1",
        worksheetId: wsStructId,
        workbookId: wbId,
        projectId,
        rowNumber: 2,
        cellsJson: JSON.stringify([
          { colIndex: 0, formattedText: "1" },
          { colIndex: 1, formattedText: "133+080" },
          { colIndex: 2, formattedText: "Pipe Culvert" },
        ]),
      },
      {
        id: "xr-a2",
        worksheetId: wsStructId,
        workbookId: wbId,
        projectId,
        rowNumber: 3,
        cellsJson: JSON.stringify([
          { colIndex: 0, formattedText: "2" },
          { colIndex: 1, formattedText: "133+120" },
          { colIndex: 2, formattedText: "Box Culvert" },
        ]),
      },
    ]);

    await runCrossDocumentAudit(conn.db, projectId, { force: true });
    const overview = await listProjectCrossDocOverview(conn.db, projectId, { limit: 50 });

    const ambigFinding = overview.findings.find(
      (f) => f.ruleCode === "XDOC-STR-002" && f.dedupKey.includes(":ambiguous:")
    );
    expect(ambigFinding).toBeDefined();
    expect(ambigFinding?.classification).toBe("EXTRACTION_UNCERTAINTY");
    expect(ambigFinding?.verificationStatus).toBe("NEEDS_REVIEW");

    const paramUncertain = overview.findings.find(
      (f) => f.ruleCode === "XDOC-PARAM-001" && f.dedupKey.includes(":uncertain:")
    );
    expect(paramUncertain).toBeDefined();
    expect(paramUncertain?.classification).toBe("EXTRACTION_UNCERTAINTY");
    expect(paramUncertain?.verificationStatus).toBe("NEEDS_REVIEW");
  });

  it("runs read-only against the canonical NH-753B database across all adapters and rules without mutating it", async () => {
    const nh753bId = "81cac681-a30f-440d-8330-443059aa49e8";
    const curatedConn = createDatabaseConnection({
      url: "file:data/demo/nhai-dpr-demo-curated.db",
    });
    try {
      const [manifest, xlsx, pptx, kmz, pdf] = await Promise.all([
        collectManifestEvidence(curatedConn.db, nh753bId),
        collectXlsxEvidence(curatedConn.db, nh753bId),
        collectPptxEvidence(curatedConn.db, nh753bId),
        collectKmzEvidence(curatedConn.db, nh753bId),
        collectPdfEvidence(curatedConn.db, nh753bId),
      ]);

      expect(manifest.project?.projectCode).toBe("NHAI-NH753B-2026-V01");
      expect((xlsx.structureRows?.length ?? 0)).toBeGreaterThan(100);
      expect((pptx.structureRows?.length ?? 0)).toBeGreaterThanOrEqual(5);
      expect((pptx.featureCounts?.length ?? 0)).toBeGreaterThan(5);
      expect(kmz.kmzChainageRange?.placemarkCount).toBe(569);
      expect(pdf.summary.parsedPdfCount).toBe(11);

      const identityResolution = resolveCrossDocIdentity(
        {
          id: manifest.project!.id,
          projectCode: manifest.project!.projectCode,
          name: manifest.project!.name,
          highwayNumber: manifest.project!.highwayNumber,
          state: manifest.project!.state,
        },
        [
          ...manifest.identitySignals,
          ...xlsx.identitySignals,
          ...pptx.identitySignals,
          ...kmz.identitySignals,
          ...pdf.identitySignals,
        ]
      );

      const findings = evaluateCrossDocRules({
        identityResolution,
        manifest,
        xlsx,
        pptx,
        kmz,
        pdf,
      });
      expect(Array.isArray(findings)).toBe(true);
      expect(findings.length).toBeGreaterThan(0);
    } finally {
      curatedConn.client.close();
    }
  });
});
