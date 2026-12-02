import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  datasetManifestFiles,
  datasetManifests,
  documents,
  kmzCoordinateBlocks,
  kmzDocuments,
  kmzGeometries,
  kmzPlacemarks,
  pptxExtractedItems,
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
import { collectPptxEvidence } from "@/modules/cross-doc/adapters/pptx-adapter";
import { collectXlsxEvidence } from "@/modules/cross-doc/adapters/xlsx-adapter";

describe("cross-doc read-only evidence adapters", () => {
  let conn: DatabaseConnection;
  const now = "2026-11-30T10:00:00.000Z";
  const projectId = "proj-adapter-1";
  const manifestId = "man-adapter-1";

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: "file::memory:" });
    await runMigrations(conn);

    await conn.db.insert(projects).values({
      id: projectId,
      projectCode: "NHAI-NH44-2026-V01",
      name: "Four Laning of NH-44",
      highwayNumber: "NH-44",
      state: "Haryana",
      corridorLengthKm: 42.5,
      projectType: "HAM",
      dprStage: "IN_REVIEW",
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(datasetManifests).values({
      id: manifestId,
      projectId,
      datasetName: "NH-753B DPR Dataset",
      datasetRoot: "data/nhai-nh753b",
      registrationStatus: "VERIFIED",
      totalFiles: 4,
      sourceFileCount: 4,
      inventoryFileCount: 0,
      totalBytes: 1000,
      registeredAt: now,
      lastScannedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  });

  afterEach(() => {
    conn.client.close();
  });

  it("collectManifestEvidence checks each PDF independently and handles duplicate checksums", async () => {
    const sharedSha = "a".repeat(64);
    const pendingSha = "b".repeat(64);
    const largeSha = "c".repeat(64);

    await conn.db.insert(datasetManifestFiles).values([
      {
        id: "mf-pdf-1",
        manifestId,
        relativePath: "02-Technical-Schedules/Schedule-A.pdf",
        originalFilename: "Schedule-A.pdf",
        extension: ".pdf",
        mimeType: "application/pdf",
        fileSizeBytes: 1024,
        sha256: sharedSha,
        sourceCategory: "SCHEDULE",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "VERIFIED",
        lastVerifiedAt: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "mf-pdf-2",
        manifestId,
        relativePath: "02-Technical-Schedules/Schedule-A-copy.pdf",
        originalFilename: "Schedule-A-copy.pdf",
        extension: ".pdf",
        mimeType: "application/pdf",
        fileSizeBytes: 1024,
        sha256: sharedSha,
        sourceCategory: "SCHEDULE",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "DUPLICATE_HASH",
        lastVerifiedAt: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "mf-pdf-3",
        manifestId,
        relativePath: "03-Reports/Main-Report.pdf",
        originalFilename: "Main-Report.pdf",
        extension: ".pdf",
        mimeType: "application/pdf",
        fileSizeBytes: 2048,
        sha256: pendingSha,
        sourceCategory: "MAIN_REPORT",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "VERIFIED",
        lastVerifiedAt: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "mf-pdf-4",
        manifestId,
        relativePath: "05-Plan-Profile-Alignment/Plan-Profile.pdf",
        originalFilename: "Plan-Profile.pdf",
        extension: ".pdf",
        mimeType: "application/pdf",
        fileSizeBytes: 373_000_000,
        sha256: largeSha,
        sourceCategory: "ALIGNMENT_PLAN",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "VERIFIED",
        lastVerifiedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    await conn.db.insert(documents).values([
      {
        id: "doc-parsed-shared",
        projectId,
        title: "Schedule A",
        documentType: "SCHEDULE",
        fileName: "Schedule-A.pdf",
        storageKey: "k1",
        mimeType: "application/pdf",
        fileSizeBytes: 1024,
        sha256Checksum: sharedSha,
        ingestionStatus: "PARSED",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "doc-pending",
        projectId,
        title: "Main Report",
        documentType: "MAIN_REPORT",
        fileName: "Main-Report.pdf",
        storageKey: "k2",
        mimeType: "application/pdf",
        fileSizeBytes: 2048,
        sha256Checksum: pendingSha,
        ingestionStatus: "PENDING",
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const res = await collectManifestEvidence(conn.db, projectId);
    expect(res.project?.highwayNumber).toBe("NH-44");
    expect(res.pdfStats).toEqual({
      totalPdfManifestEntries: 4,
      parsedPdfCount: 2,
      missingPdfCount: 2,
    });

    const missingPdfIds = res.evidence
      .filter((e) => e.sourceKind === "PDF_MISSING")
      .map((e) => e.sourceRecordId);
    expect(missingPdfIds).toEqual(["mf-pdf-3", "mf-pdf-4"]);

    const dupNotes = res.evidence.filter(
      (e) => e.scopeKey === "manifest_duplicate_hash"
    );
    expect(dupNotes).toHaveLength(1);
    expect(dupNotes[0].sourceRecordId).toBe("mf-pdf-2");
    expect(res.identitySignals[0]?.highwayCodes).toContain("NH-753B");
  });

  it("collectXlsxEvidence uses bounded keyset pagination, marks HCR PARTIAL, and excludes RECAP (EPC)", async () => {
    await conn.db.insert(datasetManifestFiles).values([
      {
        id: "mf-xlsx-1",
        manifestId,
        relativePath: "Curve.xlsx",
        originalFilename: "Curve.xlsx",
        extension: ".xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        fileSizeBytes: 500,
        sha256: "d".repeat(64),
        sourceCategory: "XLSX",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "VERIFIED",
        lastVerifiedAt: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "mf-xlsx-2",
        manifestId,
        relativePath: "Cost.xlsx",
        originalFilename: "Cost.xlsx",
        extension: ".xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        fileSizeBytes: 500,
        sha256: "e".repeat(64),
        sourceCategory: "XLSX",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "VERIFIED",
        lastVerifiedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    await conn.db.insert(xlsxWorkbooks).values([
      {
        id: "wb-curve",
        projectId,
        manifestFileId: "mf-xlsx-1",
        fileName: "Curve Reports NH-753B.xlsx",
        relativePath: "Curve.xlsx",
        sha256: "d".repeat(64),
        fileSizeBytes: 500,
        worksheetCount: 1,
        hiddenSheetCount: 0,
        totalErrorCells: 0,
        ingestionStatus: "PARSED",
        ingestedAt: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "wb-cost",
        projectId,
        manifestFileId: "mf-xlsx-2",
        fileName: "Cost Estimate - Road works (R4).xlsx",
        relativePath: "Cost.xlsx",
        sha256: "e".repeat(64),
        fileSizeBytes: 500,
        worksheetCount: 2,
        hiddenSheetCount: 1,
        totalErrorCells: 1321,
        ingestionStatus: "PARSED",
        ingestedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    await conn.db.insert(xlsxWorksheets).values([
      {
        id: "ws-hcr",
        workbookId: "wb-curve",
        projectId,
        sheetIndex: 0,
        sheetName: "HCR ",
        visibilityState: "visible",
        targetXmlPath: "xl/worksheets/sheet1.xml",
        rowCount: 10,
        formulaErrorCount: 0,
        extractionStatus: "PARSED",
        createdAt: now,
      },
      {
        id: "ws-ham",
        workbookId: "wb-cost",
        projectId,
        sheetIndex: 0,
        sheetName: "RECAP (HAM)",
        visibilityState: "visible",
        targetXmlPath: "xl/worksheets/sheet1.xml",
        rowCount: 45,
        formulaErrorCount: 0,
        extractionStatus: "PARSED",
        createdAt: now,
      },
      {
        id: "ws-epc",
        workbookId: "wb-cost",
        projectId,
        sheetIndex: 1,
        sheetName: "RECAP (EPC)",
        visibilityState: "hidden",
        targetXmlPath: "xl/worksheets/sheet2.xml",
        rowCount: 53,
        formulaErrorCount: 5,
        extractionStatus: "PARSED",
        createdAt: now,
      },
    ]);

    await conn.db.insert(xlsxSheetRows).values([
      {
        id: "r-hcr-1",
        worksheetId: "ws-hcr",
        workbookId: "wb-curve",
        projectId,
        rowNumber: 1,
        cellsJson: JSON.stringify([
          { address: "B1", colLetter: "B", formattedText: "Four Laning of NH-753B in Gujarat" },
        ]),
      },
      {
        id: "r-hcr-2",
        worksheetId: "ws-hcr",
        workbookId: "wb-curve",
        projectId,
        rowNumber: 2,
        cellsJson: JSON.stringify([
          { address: "U2", colLetter: "U", rawValue: 4 },
        ]),
      },
      {
        id: "r-hcr-5",
        worksheetId: "ws-hcr",
        workbookId: "wb-curve",
        projectId,
        rowNumber: 5,
        cellsJson: JSON.stringify([
          { address: "J5", colLetter: "J", formattedText: "116+670.00m" },
          { address: "K5", colLetter: "K", formattedText: "116+720.00m" },
        ]),
      },
      {
        id: "r-hcr-6",
        worksheetId: "ws-hcr",
        workbookId: "wb-curve",
        projectId,
        rowNumber: 6,
        cellsJson: JSON.stringify([
          { address: "K6", colLetter: "K", formattedText: "116+800.00m" },
        ]),
      },
      {
        id: "r-hcr-7",
        worksheetId: "ws-hcr",
        workbookId: "wb-curve",
        projectId,
        rowNumber: 7,
        cellsJson: JSON.stringify([
          { address: "K7", colLetter: "K", formattedText: "199+999.00m" },
        ]),
      },
      {
        id: "r-ham-4",
        worksheetId: "ws-ham",
        workbookId: "wb-cost",
        projectId,
        rowNumber: 4,
        cellsJson: JSON.stringify([
          { colLetter: "B", formattedText: "Sub Estimate No. 1 : Road Work - Main Carriageway (Reconstruction)" },
          { colLetter: "C", cachedValue: 2356525539 },
          { colLetter: "D", cachedValue: 235.6525539 },
        ]),
      },
      {
        id: "r-epc-4",
        worksheetId: "ws-epc",
        workbookId: "wb-cost",
        projectId,
        rowNumber: 4,
        cellsJson: JSON.stringify([
          { colLetter: "B", formattedText: "EPC Should Be Excluded" },
          { colLetter: "D", cachedValue: 9999999999 },
        ]),
      },
    ]);

    const res = await collectXlsxEvidence(conn.db, projectId, {
      maxRowsPerSheet: 4,
      batchSize: 2,
    });

    const hcrCov = res.sheetCoverages.find((c) => c.worksheetId === "ws-hcr");
    expect(hcrCov).toMatchObject({
      totalRows: 10,
      scannedRows: 4,
      omittedRows: 6,
      coverageStatus: "PARTIAL",
    });
    expect(res.hcrChainage).toMatchObject({
      startStationRaw: "116+670.00m",
      startStationMeters: 116670,
      endStationObservedRaw: "116+800.00m",
      observedLastGeometryRow: 6,
      coverageStatus: "PARTIAL",
      laneCount: 4,
    });
    // Row 7 was outside maxRowsPerSheet=4, so it was never loaded
    expect(res.recapHamRows).toHaveLength(1);
    expect(res.recapHamRows[0].amountCr).toBeCloseTo(235.6525539, 6);
    expect(res.totalFormulaErrorCells).toBe(1321);
    expect(res.hiddenSheetCount).toBe(1);
  });

  it("collectPptxEvidence and collectKmzEvidence preserve locations, template flags, and CORROBORATING_GEOGRAPHY", async () => {
    await conn.db.insert(datasetManifestFiles).values([
      {
        id: "mf-pptx-1",
        manifestId,
        relativePath: "PATSC.pptx",
        originalFilename: "PATSC.pptx",
        extension: ".pptx",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        fileSizeBytes: 100,
        sha256: "f".repeat(64),
        sourceCategory: "PPTX",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "VERIFIED",
        lastVerifiedAt: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "mf-kmz-1",
        manifestId,
        relativePath: "NH-753B Alignment R11.kmz",
        originalFilename: "NH-753B Alignment R11.kmz",
        extension: ".kmz",
        mimeType: "application/vnd.google-earth.kmz",
        fileSizeBytes: 100,
        sha256: "1".repeat(64),
        sourceCategory: "KMZ",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "VERIFIED",
        lastVerifiedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    await conn.db.insert(pptxPresentations).values({
      id: "pres-1",
      projectId,
      manifestFileId: "mf-pptx-1",
      fileName: "PATSC PPT.pptx",
      relativePath: "PATSC.pptx",
      fileSizeBytes: 100,
      sha256: "f".repeat(64),
      extractionStatus: "EXTRACTED",
      slideCount: 27,
      ingestedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(pptxSlides).values([
      {
        id: "s1",
        presentationId: "pres-1",
        projectId,
        slideNumber: 1,
        slideOrder: 1,
        sourcePartPath: "ppt/slides/slide1.xml",
        createdAt: now,
      },
      {
        id: "s3",
        presentationId: "pres-1",
        projectId,
        slideNumber: 3,
        slideOrder: 3,
        sourcePartPath: "ppt/slides/slide3.xml",
        createdAt: now,
      },
      {
        id: "s25",
        presentationId: "pres-1",
        projectId,
        slideNumber: 25,
        slideOrder: 25,
        sourcePartPath: "ppt/slides/slide25.xml",
        createdAt: now,
      },
    ]);

    await conn.db.insert(pptxExtractedItems).values([
      {
        id: "item-title6",
        slideId: "s1",
        presentationId: "pres-1",
        projectId,
        itemIndex: 0,
        slideNumber: 1,
        slideOrder: 1,
        contentType: "SLIDE_TITLE",
        text: "NH-753B Ch. 116+670 to 172+900 Gujarat HAM",
        sourcePartPath: "ppt/slides/slide1.xml",
        shapeName: "Title 6",
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
      {
        id: "item-rect3",
        slideId: "s1",
        presentationId: "pres-1",
        projectId,
        itemIndex: 1,
        slideNumber: 1,
        slideOrder: 1,
        contentType: "SLIDE_TEXT",
        text: "NH-20 / NH-154",
        sourcePartPath: "ppt/slides/slide1.xml",
        shapeName: "Rectangle 3",
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
    ]);

    await conn.db.insert(pptxTables).values([
      {
        id: "tbl-s3",
        slideId: "s3",
        presentationId: "pres-1",
        projectId,
        tableIndex: 0,
        sourcePartPath: "ppt/slides/slide3.xml",
        shapeName: "Table 25",
        rowCount: 2,
        colCount: 2,
        hasMergedCells: false,
        extractionStatus: "EXTRACTED",
        rowsJson: JSON.stringify([
          ["Section", "Length"],
          ["GJ/MH Border to Netrang", "56.23 km"],
        ]),
        createdAt: now,
      },
      {
        id: "tbl-s25",
        slideId: "s25",
        presentationId: "pres-1",
        projectId,
        tableIndex: 0,
        sourcePartPath: "ppt/slides/slide25.xml",
        rowCount: 2,
        colCount: 3,
        hasMergedCells: false,
        extractionStatus: "EXTRACTED",
        rowsJson: JSON.stringify([
          ["Sub Estimate", "Description", "Amount (Cr.)"],
          ["1", "Road Work - Main Carriageway", "235.65"],
        ]),
        createdAt: now,
      },
    ]);

    await conn.db.insert(kmzDocuments).values({
      id: "kmz-1",
      projectId,
      manifestFileId: "mf-kmz-1",
      fileName: "NH-753B Alignment R11.kmz",
      relativePath: "NH-753B Alignment R11.kmz",
      fileSizeBytes: 100,
      sha256: "1".repeat(64),
      sourceFormat: "KMZ",
      extractionStatus: "EXTRACTED",
      zeroOriginTupleCount: 564,
      warningCount: 2,
      documentsMetadataJson: JSON.stringify({
        LookAt: { longitude: 73.3755, latitude: 21.6377, rawRange: "inf" },
      }),
      ingestedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(kmzPlacemarks).values({
      id: "pm-1",
      kmzDocumentId: "kmz-1",
      projectId,
      placemarkIndex: 0,
      sourceEntryPath: "doc.kml",
      folderPathJson: "[]",
      extractionStatus: "EXTRACTED",
      createdAt: now,
    });

    await conn.db.insert(kmzGeometries).values({
      id: "geom-1",
      placemarkId: "pm-1",
      kmzDocumentId: "kmz-1",
      projectId,
      geometryIndex: 0,
      geometryType: "LineString",
      createdAt: now,
    });

    await conn.db.insert(kmzCoordinateBlocks).values([
      {
        id: "cb-zero",
        geometryId: "geom-1",
        placemarkId: "pm-1",
        kmzDocumentId: "kmz-1",
        projectId,
        blockIndex: 0,
        sourceEntryPath: "doc.kml",
        minLon: 0,
        maxLon: 0,
        minLat: 0,
        maxLat: 0,
        coordinateText: "0,0",
        tuplesJson: "[[0,0]]",
        createdAt: now,
      },
      {
        id: "cb-valid",
        geometryId: "geom-1",
        placemarkId: "pm-1",
        kmzDocumentId: "kmz-1",
        projectId,
        blockIndex: 1,
        ringIndex: 1,
        sourceEntryPath: "doc.kml",
        minLon: 73.1,
        maxLon: 73.7,
        minLat: 21.4,
        maxLat: 21.8,
        coordinateText: "73.1,21.4",
        tuplesJson: "[[73.1,21.4]]",
        createdAt: now,
      },
    ]);

    const pptxRes = await collectPptxEvidence(conn.db, projectId);
    expect(pptxRes.identitySignals).toHaveLength(2);
    expect(pptxRes.identitySignals[0].isTemplateArtifactSuspect).toBe(false);
    expect(pptxRes.identitySignals[1].isTemplateArtifactSuspect).toBe(true);
    expect(pptxRes.corridorLengthsKm[0].lengthKm).toBeCloseTo(56.23, 2);
    expect(pptxRes.boqTableRows).toHaveLength(1);
    expect(pptxRes.boqTableRows[0].rowIndex).toBe(1);

    const kmzRes = await collectKmzEvidence(conn.db, projectId);
    expect(kmzRes.totalZeroOriginTuples).toBe(564);
    expect(kmzRes.hasRawRangeInf).toBe(true);
    expect(kmzRes.boundingBox).toEqual({
      minLon: 73.1,
      maxLon: 73.7,
      minLat: 21.4,
      maxLat: 21.8,
    });
    expect(
      kmzRes.evidence.every((e) => e.scopeKey === "CORROBORATING_GEOGRAPHY")
    ).toBe(true);
    expect(
      kmzRes.identitySignals.every((s) => s.isCorroboratingGeographyOnly)
    ).toBe(true);
  });

  it("parses structured PPTX object rows, preserves cell ordering/empty cells, handles malformed JSON, and keeps RECAP (HAM) Crores accurate", async () => {
    await conn.db.insert(datasetManifestFiles).values([
      {
        id: "mf-pptx-struct",
        manifestId,
        relativePath: "PATSC-Struct.pptx",
        originalFilename: "PATSC-Struct.pptx",
        extension: ".pptx",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        fileSizeBytes: 100,
        sha256: "2".repeat(64),
        sourceCategory: "PPTX",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "VERIFIED",
        lastVerifiedAt: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "mf-xlsx-crore",
        manifestId,
        relativePath: "Cost-Crore.xlsx",
        originalFilename: "Cost-Crore.xlsx",
        extension: ".xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        fileSizeBytes: 100,
        sha256: "3".repeat(64),
        sourceCategory: "XLSX",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "VERIFIED",
        lastVerifiedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    await conn.db.insert(pptxPresentations).values({
      id: "pres-2",
      projectId,
      manifestFileId: "mf-pptx-struct",
      fileName: "PATSC-Struct.pptx",
      relativePath: "PATSC-Struct.pptx",
      fileSizeBytes: 100,
      sha256: "2".repeat(64),
      extractionStatus: "EXTRACTED",
      slideCount: 27,
      ingestedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(pptxSlides).values([
      {
        id: "sl-2-18",
        presentationId: "pres-2",
        projectId,
        slideNumber: 18,
        slideOrder: 18,
        sourcePartPath: "ppt/slides/slide18.xml",
        createdAt: now,
      },
      {
        id: "sl-2-26",
        presentationId: "pres-2",
        projectId,
        slideNumber: 26,
        slideOrder: 26,
        sourcePartPath: "ppt/slides/slide26.xml",
        createdAt: now,
      },
      {
        id: "sl-2-27",
        presentationId: "pres-2",
        projectId,
        slideNumber: 27,
        slideOrder: 27,
        sourcePartPath: "ppt/slides/slide27.xml",
        createdAt: now,
      },
    ]);

    await conn.db.insert(pptxTables).values([
      {
        id: "tbl-2-18",
        slideId: "sl-2-18",
        presentationId: "pres-2",
        projectId,
        tableIndex: 0,
        sourcePartPath: "ppt/slides/slide18.xml",
        rowCount: 2,
        colCount: 3,
        hasMergedCells: false,
        extractionStatus: "EXTRACTED",
        rowsJson: JSON.stringify([
          {
            rowIndex: 1,
            cells: [
              { colIndex: 2, cellText: "3 x 30m" },
              { colIndex: 0, cellText: "1" },
            ],
          },
          {
            rowIndex: 0,
            cells: [
              { colIndex: 0, cellText: "Sr. No." },
              { colIndex: 1, cellText: "Chainage" },
              { colIndex: 2, cellText: "Span" },
            ],
          },
        ]),
        createdAt: now,
      },
      {
        id: "tbl-2-26",
        slideId: "sl-2-26",
        presentationId: "pres-2",
        projectId,
        tableIndex: 0,
        sourcePartPath: "ppt/slides/slide26.xml",
        rowCount: 2,
        colCount: 3,
        hasMergedCells: false,
        extractionStatus: "EXTRACTED",
        rowsJson: JSON.stringify([
          {
            rowIndex: 0,
            cells: [
              { colIndex: 0, cellText: "Sr. No." },
              { colIndex: 1, cellText: "Description" },
              { colIndex: 2, cellText: "Amount (Cr.)" },
            ],
          },
          {
            rowIndex: 2,
            cells: [
              { colIndex: 0, cellText: "" },
              { colIndex: 1, cellText: "Total Civil Cost:" },
              { colIndex: 2, cellText: "790.08" },
            ],
          },
        ]),
        createdAt: now,
      },
      {
        id: "tbl-2-27",
        slideId: "sl-2-27",
        presentationId: "pres-2",
        projectId,
        tableIndex: 0,
        sourcePartPath: "ppt/slides/slide27.xml",
        rowCount: 1,
        colCount: 1,
        hasMergedCells: false,
        extractionStatus: "EXTRACTED",
        rowsJson: "{not-valid-json",
        createdAt: now,
      },
    ]);

    const pptxRes = await collectPptxEvidence(conn.db, projectId);
    expect(pptxRes.structureRowCount).toBe(1);
    expect(pptxRes.boqTableRows).toHaveLength(1);
    expect(pptxRes.boqTableRows[0].cells).toEqual(["", "Total Civil Cost:", "790.08"]);

    await conn.db.insert(xlsxWorkbooks).values({
      id: "wb-crore",
      projectId,
      manifestFileId: "mf-xlsx-crore",
      fileName: "Cost-Crore.xlsx",
      relativePath: "Cost-Crore.xlsx",
      sha256: "3".repeat(64),
      fileSizeBytes: 100,
      zipEntryCount: 10,
      totalUncompressedBytes: 1000,
      compressionRatio: 1,
      sharedStringsCount: 10,
      worksheetCount: 1,
      hiddenSheetCount: 0,
      veryHiddenSheetCount: 0,
      totalFormulas: 0,
      totalErrorCells: 0,
      totalMergedRanges: 0,
      ingestionStatus: "PARSED",
      ingestedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await conn.db.insert(xlsxWorksheets).values({
      id: "ws-ham-2",
      workbookId: "wb-crore",
      projectId,
      sheetIndex: 0,
      sheetName: "RECAP (HAM)",
      visibilityState: "visible",
      targetXmlPath: "xl/worksheets/sheet1.xml",
      rowCount: 25,
      formulaErrorCount: 0,
      extractionStatus: "PARSED",
      createdAt: now,
    });
    await conn.db.insert(xlsxSheetRows).values([
      {
        id: "r-ham-21",
        worksheetId: "ws-ham-2",
        workbookId: "wb-crore",
        projectId,
        rowNumber: 21,
        cellsJson: JSON.stringify([
          { colLetter: "B", formattedText: "Total Civil Cost:" },
          { colLetter: "C", cachedValue: 7900795909.508741 },
          { colLetter: "D", cachedValue: 790.0795909508741 },
        ]),
      },
      {
        id: "r-ham-22",
        worksheetId: "ws-ham-2",
        workbookId: "wb-crore",
        projectId,
        rowNumber: 22,
        cellsJson: JSON.stringify([
          { colLetter: "B", formattedText: "Rupee Fallback Item" },
          { colLetter: "C", cachedValue: 150000000 },
        ]),
      },
    ]);

    const xlsxRes = await collectXlsxEvidence(conn.db, projectId);
    const totalRow = xlsxRes.recapHamRows.find((r) => r.rowNumber === 21);
    const fallbackRow = xlsxRes.recapHamRows.find((r) => r.rowNumber === 22);
    expect(totalRow?.amountCr).toBeCloseTo(790.07959095, 6);
    expect(totalRow?.amountRs).toBeCloseTo(7900795909.51, 2);
    expect(fallbackRow?.amountCr).toBeCloseTo(15, 6);
  });
});
