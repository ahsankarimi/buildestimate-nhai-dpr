import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  datasetManifestFiles,
  datasetManifests,
  documents,
  extractedBoqItems,
  extractionJobs,
  extractionResults,
  pages,
  validationFindings,
  xlsxSheetRows,
  xlsxWorkbooks,
  xlsxWorksheets,
} from "@/db/schema";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import {
  isAbstractBoqSheetName,
  loadXlsxBoqValidationRows,
} from "@/modules/validation/adapters/xlsx-boq-adapter";
import {
  loadProjectValidationInputs,
  runProjectValidation,
} from "@/modules/validation/service";

interface CellSpec {
  colLetter: string;
  rowNumber: number;
  rawValue?: unknown;
  formattedText?: string | null;
  cachedValue?: unknown;
  formula?: string | null;
  isFormulaError?: boolean;
}

function makeCellsJson(cells: CellSpec[]): string {
  return JSON.stringify(
    cells.map((c) => ({
      address: `${c.colLetter}${c.rowNumber}`,
      rowNumber: c.rowNumber,
      colLetter: c.colLetter,
      rawValue: c.rawValue ?? null,
      formattedText: c.formattedText ?? null,
      cachedValue: c.cachedValue ?? null,
      formula: c.formula ?? null,
      isFormulaError: c.isFormulaError ?? false,
    }))
  );
}

describe("XLSX-to-BOQ Validation Adapter", () => {
  let conn: DatabaseConnection;
  let projectId: string;
  let manifestId: string;
  let manifestFileId: string;
  let workbookId: string;

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);

    const project = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-XLSX-BOQ-1",
        name: "NH-753B XLSX BOQ Test",
        highwayNumber: "NH-753B",
        state: "Maharashtra",
        corridorLengthKm: 56.2,
        projectType: "HAM",
      }),
      conn.db
    );
    projectId = project.id;

    const now = new Date().toISOString();
    manifestId = randomUUID();
    manifestFileId = randomUUID();
    workbookId = randomUUID();

    await conn.db.insert(datasetManifests).values({
      id: manifestId,
      projectId,
      datasetName: "Test DPR Dataset",
      datasetRoot: "/tmp/test-dpr",
      registrationStatus: "VERIFIED",
      totalFiles: 1,
      sourceFileCount: 1,
      inventoryFileCount: 0,
      totalBytes: 1024,
      registeredAt: now,
      lastScannedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(datasetManifestFiles).values({
      id: manifestFileId,
      manifestId,
      relativePath: "Cost Estimate - Road works.xlsx",
      originalFilename: "Cost Estimate - Road works.xlsx",
      extension: ".xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      fileSizeBytes: 1024,
      sha256: "abc123",
      sourceCategory: "COST_ESTIMATE",
      sourceRole: "SOURCE_DOCUMENT",
      registrationStatus: "VERIFIED",
      lastVerifiedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(xlsxWorkbooks).values({
      id: workbookId,
      projectId,
      manifestFileId,
      documentId: null,
      fileName: "Cost Estimate - Road works.xlsx",
      relativePath: "Cost Estimate - Road works.xlsx",
      sha256: "abc123",
      fileSizeBytes: 1024,
      ingestionStatus: "PARSED",
      createdAt: now,
      updatedAt: now,
    });
  });

  afterEach(() => {
    conn.client.close();
  });

  it("identifies abstract BOQ sheet names and excludes RECAP/other sheets", () => {
    expect(isAbstractBoqSheetName("Abs-MCW(RE)")).toBe(true);
    expect(isAbstractBoqSheetName("ABS Toe Wall")).toBe(true);
    expect(isAbstractBoqSheetName("ABS Retaining.")).toBe(true);
    expect(isAbstractBoqSheetName("RECAP (HAM)")).toBe(false);
    expect(isAbstractBoqSheetName("RECAP (EPC)")).toBe(false);
    expect(isAbstractBoqSheetName("HCR")).toBe(false);
  });

  it("maps genuine BOQ rows, excludes headings/subtotals/recap/hidden rows, and preserves traceability", async () => {
    const now = new Date().toISOString();
    const absMcwId = randomUUID();
    const recapId = randomUUID();
    const hiddenSheetId = randomUUID();

    await conn.db.insert(xlsxWorksheets).values([
      {
        id: absMcwId,
        workbookId,
        projectId,
        sheetIndex: 0,
        sheetName: "Abs-MCW(RE)",
        visibilityState: "visible",
        targetXmlPath: "xl/worksheets/sheet1.xml",
        rowCount: 11,
        colCount: 8,
        extractionStatus: "PARSED",
        createdAt: now,
      },
      {
        id: recapId,
        workbookId,
        projectId,
        sheetIndex: 1,
        sheetName: "RECAP (HAM)",
        visibilityState: "visible",
        targetXmlPath: "xl/worksheets/sheet2.xml",
        rowCount: 2,
        colCount: 4,
        extractionStatus: "PARSED",
        createdAt: now,
      },
      {
        id: hiddenSheetId,
        workbookId,
        projectId,
        sheetIndex: 2,
        sheetName: "Abs-Hidden",
        visibilityState: "hidden",
        targetXmlPath: "xl/worksheets/sheet3.xml",
        rowCount: 2,
        colCount: 8,
        extractionStatus: "PARSED",
        createdAt: now,
      },
    ]);

    await conn.db.insert(xlsxSheetRows).values([
      // Title & blank rows before header
      {
        id: randomUUID(),
        worksheetId: absMcwId,
        workbookId,
        projectId,
        rowNumber: 1,
        cellsJson: makeCellsJson([{ colLetter: "E", rowNumber: 1, rawValue: "ABSTRACT OF COST" }]),
      },
      {
        id: randomUUID(),
        worksheetId: absMcwId,
        workbookId,
        projectId,
        rowNumber: 2,
        cellsJson: makeCellsJson([]),
      },
      // Header row (Row 5)
      {
        id: randomUUID(),
        worksheetId: absMcwId,
        workbookId,
        projectId,
        rowNumber: 5,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 5, rawValue: "Sr. No." },
          { colLetter: "B", rowNumber: 5, rawValue: "Quantity" },
          { colLetter: "C", rowNumber: 5, rawValue: "Unit." },
          { colLetter: "D", rowNumber: 5, rawValue: "Reference" },
          { colLetter: "E", rowNumber: 5, rawValue: "Description of Items" },
          { colLetter: "F", rowNumber: 5, rawValue: "Rate" },
          { colLetter: "G", rowNumber: 5, rawValue: "Unit." },
          { colLetter: "H", rowNumber: 5, rawValue: "Amount" },
        ]),
      },
      // Section heading (no qty/rate/amount)
      {
        id: randomUUID(),
        worksheetId: absMcwId,
        workbookId,
        projectId,
        rowNumber: 6,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 6, rawValue: "I" },
          { colLetter: "E", rowNumber: 6, rawValue: "SITE CLEARANCE & EARTHWORK" },
        ]),
      },
      // Genuine BOQ row 7
      {
        id: randomUUID(),
        worksheetId: absMcwId,
        workbookId,
        projectId,
        rowNumber: 7,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 7, rawValue: 1, formattedText: "1" },
          { colLetter: "B", rowNumber: 7, rawValue: 69.32, formattedText: "69.32" },
          { colLetter: "C", rowNumber: 7, rawValue: "Hectare" },
          { colLetter: "D", rowNumber: 7, rawValue: "2.3 (ii) A" },
          { colLetter: "E", rowNumber: 7, rawValue: "Clearing and grubbing road land" },
          { colLetter: "F", rowNumber: 7, rawValue: 41599, formattedText: "41599" },
          { colLetter: "G", rowNumber: 7, rawValue: "Hectare" },
          { colLetter: "H", rowNumber: 7, cachedValue: 2883642.68, formula: "B7*F7" },
        ]),
      },
      // Genuine BOQ row 8 with unmapped unit "Sqmt"
      {
        id: randomUUID(),
        worksheetId: absMcwId,
        workbookId,
        projectId,
        rowNumber: 8,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 8, rawValue: 2, formattedText: "2" },
          { colLetter: "B", rowNumber: 8, rawValue: 1000 },
          { colLetter: "C", rowNumber: 8, rawValue: "Sqmt" },
          { colLetter: "D", rowNumber: 8, rawValue: "5.1" },
          { colLetter: "E", rowNumber: 8, rawValue: "Prime coat over WMM" },
          { colLetter: "F", rowNumber: 8, rawValue: 45 },
          { colLetter: "G", rowNumber: 8, rawValue: "Sqmt" },
          { colLetter: "H", rowNumber: 8, cachedValue: 45000, formula: "B8*F8" },
        ]),
      },
      // Formula-only summary row without description (excluded)
      {
        id: randomUUID(),
        worksheetId: absMcwId,
        workbookId,
        projectId,
        rowNumber: 9,
        hasFormula: true,
        cellsJson: makeCellsJson([
          { colLetter: "H", rowNumber: 9, cachedValue: 2928642.68, formula: "SUM(H7:H8)" },
        ]),
      },
      // Subtotal row (excluded)
      {
        id: randomUUID(),
        worksheetId: absMcwId,
        workbookId,
        projectId,
        rowNumber: 10,
        hasFormula: true,
        cellsJson: makeCellsJson([
          { colLetter: "E", rowNumber: 10, rawValue: "Sub Total of Earthwork" },
          { colLetter: "H", rowNumber: 10, cachedValue: 2928642.68, formula: "SUM(H7:H8)" },
        ]),
      },
      // Hidden row (excluded)
      {
        id: randomUUID(),
        worksheetId: absMcwId,
        workbookId,
        projectId,
        rowNumber: 11,
        isHidden: true,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 11, rawValue: 99 },
          { colLetter: "B", rowNumber: 11, rawValue: 10 },
          { colLetter: "C", rowNumber: 11, rawValue: "Cum" },
          { colLetter: "E", rowNumber: 11, rawValue: "Hidden work item" },
          { colLetter: "F", rowNumber: 11, rawValue: 100 },
          { colLetter: "H", rowNumber: 11, rawValue: 1000 },
        ]),
      },
      // RECAP (HAM) rows (excluded by sheet filter)
      {
        id: randomUUID(),
        worksheetId: recapId,
        workbookId,
        projectId,
        rowNumber: 1,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 1, rawValue: "Sr. No." },
          { colLetter: "B", rowNumber: 1, rawValue: "Description" },
          { colLetter: "C", rowNumber: 1, rawValue: "Amount" },
          { colLetter: "D", rowNumber: 1, rawValue: "Rate" },
        ]),
      },
      {
        id: randomUUID(),
        worksheetId: recapId,
        workbookId,
        projectId,
        rowNumber: 2,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 2, rawValue: "1" },
          { colLetter: "B", rowNumber: 2, rawValue: "Main Carriageway" },
          { colLetter: "C", rowNumber: 2, rawValue: 2928642.68 },
          { colLetter: "D", rowNumber: 2, rawValue: 1 },
        ]),
      },
    ]);

    const rows = await loadXlsxBoqValidationRows(conn.db, projectId);
    expect(rows).toHaveLength(2);

    expect(rows[0]).toMatchObject({
      id: `xlsx:${absMcwId}:7`,
      documentId: null,
      sourcePageNumber: null,
      itemNumber: "Abs-MCW(RE):1",
      morthSpecRef: "2.3 (ii) A",
      description: "Clearing and grubbing road land",
      unit: "Hectare",
      normalizedQuantity: 69.32,
      normalizedRateInr: 41599,
      normalizedAmountInr: 2883642.68,
      extractionStatus: "EXTRACTED",
      xlsxSource: {
        workbookId,
        fileName: "Cost Estimate - Road works.xlsx",
        worksheetId: absMcwId,
        sheetName: "Abs-MCW(RE)",
        rowNumber: 7,
      },
    });

    expect(rows[1]).toMatchObject({
      id: `xlsx:${absMcwId}:8`,
      itemNumber: "Abs-MCW(RE):2",
      unit: "Sqmt",
      normalizedQuantity: 1000,
      normalizedRateInr: 45,
      normalizedAmountInr: 45000,
      xlsxSource: {
        workbookId,
        fileName: "Cost Estimate - Road works.xlsx",
        worksheetId: absMcwId,
        sheetName: "Abs-MCW(RE)",
        rowNumber: 8,
      },
    });
  });

  it("preserves formula errors, missing values, and unmapped units conservatively during validation", async () => {
    const now = new Date().toISOString();
    const absMiscId = randomUUID();

    await conn.db.insert(xlsxWorksheets).values({
      id: absMiscId,
      workbookId,
      projectId,
      sheetIndex: 0,
      sheetName: "Abs-Misc",
      visibilityState: "visible",
      targetXmlPath: "xl/worksheets/sheet1.xml",
      rowCount: 4,
      colCount: 8,
      extractionStatus: "PARSED",
      createdAt: now,
    });

    await conn.db.insert(xlsxSheetRows).values([
      {
        id: randomUUID(),
        worksheetId: absMiscId,
        workbookId,
        projectId,
        rowNumber: 5,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 5, rawValue: "Sr. No." },
          { colLetter: "B", rowNumber: 5, rawValue: "Quantity" },
          { colLetter: "C", rowNumber: 5, rawValue: "Unit." },
          { colLetter: "E", rowNumber: 5, rawValue: "Description of Items" },
          { colLetter: "F", rowNumber: 5, rawValue: "Rate" },
          { colLetter: "H", rowNumber: 5, rawValue: "Amount" },
        ]),
      },
      // Formula error in Amount cell + unmapped unit Sqmt
      {
        id: randomUUID(),
        worksheetId: absMiscId,
        workbookId,
        projectId,
        rowNumber: 6,
        hasFormula: true,
        hasError: true,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 6, rawValue: "1" },
          { colLetter: "B", rowNumber: 6, rawValue: 250 },
          { colLetter: "C", rowNumber: 6, rawValue: "Sqmt" },
          { colLetter: "E", rowNumber: 6, rawValue: "Road marking paint" },
          { colLetter: "F", rowNumber: 6, rawValue: 120 },
          {
            colLetter: "H",
            rowNumber: 6,
            rawValue: "#REF!",
            formattedText: "#REF!",
            isFormulaError: true,
          },
        ]),
      },
      // Missing rate cell
      {
        id: randomUUID(),
        worksheetId: absMiscId,
        workbookId,
        projectId,
        rowNumber: 7,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 7, rawValue: "2" },
          { colLetter: "B", rowNumber: 7, rawValue: 50 },
          { colLetter: "C", rowNumber: 7, rawValue: "Cum" },
          { colLetter: "E", rowNumber: 7, rawValue: "Granular sub-base" },
          { colLetter: "H", rowNumber: 7, rawValue: 50000 },
        ]),
      },
    ]);

    // Run Module 4 validation without filtering ruleCodes to verify DET-QTY-003 and
    // STD-IRC-* / STD-MORTH-* are NOT evaluated from abstract BOQ sheets alone,
    // and verify DET-BOQ-* rules run cleanly with full workbook/sheet/row traceability.
    const result = await runProjectValidation(conn.db, projectId, {
      ruleCodes: [
        "DET-BOQ-001",
        "DET-BOQ-002",
        "DET-BOQ-003",
        "DET-BOQ-004",
        "DET-BOQ-005",
        "DET-BOQ-006",
      ],
      forceRevalidate: true,
      triggeredBy: "test-suite",
    });

    const unfilteredResult = await runProjectValidation(conn.db, projectId, {
      forceRevalidate: true,
      triggeredBy: "test-suite",
    });
    const unfilteredCodes = unfilteredResult.findings.map((f) => f.ruleCode);
    expect(unfilteredCodes).not.toContain("DET-QTY-003");
    expect(
      unfilteredResult.findings.some(
        (f) =>
          (f.ruleCode.startsWith("STD-IRC-") || f.ruleCode.startsWith("STD-MORTH-")) &&
          f.validationStatus !== "UNVERIFIED"
      )
    ).toBe(false);

    const ruleCodes = result.findings.map((f) => f.ruleCode);
    expect(ruleCodes).toContain("DET-BOQ-003"); // #REF! formula error
    expect(ruleCodes).toContain("DET-BOQ-002"); // missing amount (from #REF!) & missing rate
    expect(ruleCodes).toContain("DET-BOQ-004"); // unmapped unit "Sqmt"
    expect(ruleCodes.some((c) => c.startsWith("DET-QTY-"))).toBe(false);
    expect(ruleCodes.some((c) => c.startsWith("STD-IRC-") || c.startsWith("STD-MORTH-"))).toBe(
      false
    );

    const errFinding = result.findings.find((f) => f.ruleCode === "DET-BOQ-003");
    expect(errFinding?.documentId).toBeNull();
    expect(errFinding?.calculationEvidence?.inputs).toMatchObject({
      workbookId,
      fileName: "Cost Estimate - Road works.xlsx",
      worksheetId: absMiscId,
      sheetName: "Abs-Misc",
      rowNumber: 6,
      rawAmount: "#REF!",
      normalizedAmountInr: null,
    });

    const unitFinding = result.findings.find(
      (f) => f.ruleCode === "DET-BOQ-004" && f.actualValue === "Sqmt"
    );
    expect(unitFinding?.calculationEvidence?.inputs).toMatchObject({
      workbookId,
      fileName: "Cost Estimate - Road works.xlsx",
      worksheetId: absMiscId,
      sheetName: "Abs-Misc",
      rowNumber: 6,
      rawUnit: "Sqmt",
    });

    // Verify persisted DB rows retain nullable document_id and workbook/sheet/row evidence
    const dbFindings = await conn.db
      .select()
      .from(validationFindings)
      .where(eq(validationFindings.jobId, result.job.id));
    expect(dbFindings.length).toBe(result.findings.length);
    for (const row of dbFindings) {
      expect(row.documentId).toBeNull();
    }
  });

  it("gives precedence to existing extracted_boq_items and never mixes or duplicates BOQ sources", async () => {
    const now = new Date().toISOString();
    const absMcwId = randomUUID();
    await conn.db.insert(xlsxWorksheets).values({
      id: absMcwId,
      workbookId,
      projectId,
      sheetIndex: 0,
      sheetName: "Abs-MCW(RE)",
      visibilityState: "visible",
      targetXmlPath: "xl/worksheets/sheet1.xml",
      rowCount: 2,
      colCount: 8,
      extractionStatus: "PARSED",
      createdAt: now,
    });
    await conn.db.insert(xlsxSheetRows).values([
      {
        id: randomUUID(),
        worksheetId: absMcwId,
        workbookId,
        projectId,
        rowNumber: 5,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 5, rawValue: "Sr. No." },
          { colLetter: "B", rowNumber: 5, rawValue: "Quantity" },
          { colLetter: "C", rowNumber: 5, rawValue: "Unit." },
          { colLetter: "E", rowNumber: 5, rawValue: "Description of Items" },
          { colLetter: "F", rowNumber: 5, rawValue: "Rate" },
          { colLetter: "H", rowNumber: 5, rawValue: "Amount" },
        ]),
      },
      {
        id: randomUUID(),
        worksheetId: absMcwId,
        workbookId,
        projectId,
        rowNumber: 6,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 6, rawValue: "1" },
          { colLetter: "B", rowNumber: 6, rawValue: 10 },
          { colLetter: "C", rowNumber: 6, rawValue: "Cum" },
          { colLetter: "E", rowNumber: 6, rawValue: "XLSX Earthwork Item" },
          { colLetter: "F", rowNumber: 6, rawValue: 100 },
          { colLetter: "H", rowNumber: 6, rawValue: 1000 },
        ]),
      },
    ]);

    const docId = randomUUID();
    const pageId = randomUUID();
    const jobId = randomUUID();
    const resultId = randomUUID();

    await conn.db.insert(documents).values({
      id: docId,
      projectId,
      title: "BOQ Document",
      documentType: "BOQ",
      fileName: "boq.pdf",
      storageKey: "test/boq.pdf",
      fileSizeBytes: 100,
      mimeType: "application/pdf",
      sha256Checksum: "pdfhash",
      ingestionStatus: "PARSED",
      createdAt: now,
      updatedAt: now,
    });
    await conn.db.insert(pages).values({
      id: pageId,
      documentId: docId,
      pageNumber: 1,
      rawText: "BOQ",
      charCount: 3,
      textSource: "DIGITAL",
      extractionStatus: "EXTRACTED",
      createdAt: now,
      updatedAt: now,
    });
    await conn.db.insert(extractionJobs).values({
      id: jobId,
      projectId,
      documentId: docId,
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
      contentHash: "hash-xlsx-boq-precedence",
      createdAt: now,
      updatedAt: now,
    });
    await conn.db.insert(extractionResults).values({
      id: resultId,
      jobId,
      projectId,
      documentId: docId,
      category: "BOQ_INFORMATION",
      fieldKey: "boq_item_1",
      itemLabel: "Extracted PDF BOQ Item",
      extractedValueJson: "{}",
      sourcePageNumber: 1,
      confidence: 0.95,
      extractionStatus: "EXTRACTED",
      verificationStatus: "VERIFIED",
      modelName: "gemini-2.5-flash",
      promptVersion: "v1",
      schemaVersion: "v1",
      dedupKey: "res-pdf-boq-1",
      createdAt: now,
      updatedAt: now,
    });
    await conn.db.insert(extractedBoqItems).values({
      id: randomUUID(),
      jobId,
      extractionResultId: resultId,
      projectId,
      documentId: docId,
      sourcePageNumber: 1,
      itemNumber: "PDF-1",
      description: "Extracted PDF BOQ Item",
      unit: "cum",
      rawQuantity: "20",
      rawRate: "50",
      rawAmount: "1000",
      normalizedQuantity: 20,
      normalizedRateInr: 50,
      normalizedAmountInr: 1000,
      extractionStatus: "EXTRACTED",
      createdAt: now,
    });

    const inputs = await loadProjectValidationInputs(conn.db, projectId);
    expect(inputs.boqItems).toHaveLength(1);
    expect(inputs.boqItems[0].itemNumber).toBe("PDF-1");
    expect(inputs.boqItems[0].xlsxSource).toBeUndefined();
  });

  it("returns empty array when no parsed workbook data exists for a project", async () => {
    const emptyProject = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-EMPTY-WB",
        name: "Empty Workbook Project",
        highwayNumber: "NH-48",
        state: "Gujarat",
        corridorLengthKm: 10,
        projectType: "EPC",
      }),
      conn.db
    );

    const rows = await loadXlsxBoqValidationRows(conn.db, emptyProject.id);
    expect(rows).toEqual([]);
  });

  it("excludes column-numbering sub-header rows (1..7 / 1..5,7,8) while retaining genuine numeric BOQ rows", async () => {
    const now = new Date().toISOString();
    const retainingId = randomUUID();
    const furnitureId = randomUUID();

    await conn.db.insert(xlsxWorksheets).values([
      {
        id: retainingId,
        workbookId,
        projectId,
        sheetIndex: 0,
        sheetName: "ABS Retaining.",
        visibilityState: "visible",
        targetXmlPath: "xl/worksheets/sheet10.xml",
        rowCount: 3,
        colCount: 7,
        extractionStatus: "PARSED",
        createdAt: now,
      },
      {
        id: furnitureId,
        workbookId,
        projectId,
        sheetIndex: 1,
        sheetName: "Abs-Furniture",
        visibilityState: "visible",
        targetXmlPath: "xl/worksheets/sheet11.xml",
        rowCount: 3,
        colCount: 7,
        extractionStatus: "PARSED",
        createdAt: now,
      },
    ]);

    await conn.db.insert(xlsxSheetRows).values([
      // ABS Retaining. header row 5 + column-numbering row 6 + genuine row 7
      {
        id: randomUUID(),
        worksheetId: retainingId,
        workbookId,
        projectId,
        rowNumber: 5,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 5, rawValue: "Sr. No." },
          { colLetter: "B", rowNumber: 5, rawValue: "Quantity" },
          { colLetter: "C", rowNumber: 5, rawValue: "Unit." },
          { colLetter: "D", rowNumber: 5, rawValue: "Reference" },
          { colLetter: "E", rowNumber: 5, rawValue: "Description of Items" },
          { colLetter: "F", rowNumber: 5, rawValue: "Rate" },
          { colLetter: "G", rowNumber: 5, rawValue: "Amount" },
        ]),
      },
      {
        id: randomUUID(),
        worksheetId: retainingId,
        workbookId,
        projectId,
        rowNumber: 6,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 6, rawValue: 1 },
          { colLetter: "B", rowNumber: 6, rawValue: 2 },
          { colLetter: "C", rowNumber: 6, rawValue: 3 },
          { colLetter: "D", rowNumber: 6, rawValue: 4 },
          { colLetter: "E", rowNumber: 6, rawValue: 5 },
          { colLetter: "F", rowNumber: 6, rawValue: 6 },
          { colLetter: "G", rowNumber: 6, rawValue: 7 },
        ]),
      },
      {
        id: randomUUID(),
        worksheetId: retainingId,
        workbookId,
        projectId,
        rowNumber: 7,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 7, rawValue: 1 },
          { colLetter: "B", rowNumber: 7, rawValue: 2 },
          { colLetter: "C", rowNumber: 7, rawValue: "Cum" },
          { colLetter: "D", rowNumber: 7, rawValue: "12.1" },
          { colLetter: "E", rowNumber: 7, rawValue: "PCC M15 levelling course" },
          { colLetter: "F", rowNumber: 7, rawValue: 6 },
          { colLetter: "G", rowNumber: 7, cachedValue: 12, formula: "B7*F7" },
        ]),
      },
      // Abs-Furniture header row 4 + column-numbering row 5 + genuine row 6
      {
        id: randomUUID(),
        worksheetId: furnitureId,
        workbookId,
        projectId,
        rowNumber: 4,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 4, rawValue: "Sr. No." },
          { colLetter: "B", rowNumber: 4, rawValue: "Quantity" },
          { colLetter: "C", rowNumber: 4, rawValue: "Unit." },
          { colLetter: "D", rowNumber: 4, rawValue: "Description of Items" },
          { colLetter: "E", rowNumber: 4, rawValue: "Rate" },
          { colLetter: "F", rowNumber: 4, rawValue: "Per" },
          { colLetter: "G", rowNumber: 4, rawValue: "Amount" },
        ]),
      },
      {
        id: randomUUID(),
        worksheetId: furnitureId,
        workbookId,
        projectId,
        rowNumber: 5,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 5, rawValue: 1 },
          { colLetter: "B", rowNumber: 5, rawValue: 2 },
          { colLetter: "C", rowNumber: 5, rawValue: 3 },
          { colLetter: "D", rowNumber: 5, rawValue: 4 },
          { colLetter: "E", rowNumber: 5, rawValue: 5 },
          { colLetter: "F", rowNumber: 5, rawValue: 7 },
          { colLetter: "G", rowNumber: 5, rawValue: 8 },
        ]),
      },
      {
        id: randomUUID(),
        worksheetId: furnitureId,
        workbookId,
        projectId,
        rowNumber: 6,
        cellsJson: makeCellsJson([
          { colLetter: "A", rowNumber: 6, rawValue: 1 },
          { colLetter: "B", rowNumber: 6, rawValue: 23170 },
          { colLetter: "C", rowNumber: 6, rawValue: "Nos" },
          { colLetter: "D", rowNumber: 6, rawValue: "Reflective Pavement Markers (RRPM)" },
          { colLetter: "E", rowNumber: 6, rawValue: 150 },
          { colLetter: "F", rowNumber: 6, rawValue: "Nos" },
          { colLetter: "G", rowNumber: 6, cachedValue: 3475500, formula: "B6*E6" },
        ]),
      },
    ]);

    const rows = await loadXlsxBoqValidationRows(conn.db, projectId);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.id)).toEqual([
      `xlsx:${retainingId}:7`,
      `xlsx:${furnitureId}:6`,
    ]);

    const validation = await runProjectValidation(conn.db, projectId, {
      ruleCodes: ["DET-BOQ-001", "DET-BOQ-004"],
      forceRevalidate: true,
      triggeredBy: "test-suite",
    });

    // No false DET-BOQ-001 FAIL or DET-BOQ-004 WARNING from column-numbering rows
    const failsOrWarnings = validation.findings.filter(
      (f) => f.validationStatus === "FAIL" || f.validationStatus === "WARNING"
    );
    expect(failsOrWarnings).toHaveLength(0);
    expect(validation.findings.filter((f) => f.ruleCode === "DET-BOQ-001")).toHaveLength(2);
  });
});
