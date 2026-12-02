import { and, eq, isNull } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { auditLogs } from "@/db/schema/audit";
import {
  crossDocFindings,
  crossDocJobs,
} from "@/db/schema/cross-doc";
import { datasetManifestFiles, datasetManifests } from "@/db/schema/datasets";
import { documents, pages } from "@/db/schema/documents";
import {
  evidenceReferences,
  extractedBoqItems,
  extractedFacts,
  extractedSchedules,
  extractedStructures,
  extractionJobs,
  extractionResults,
  extractionReviewHistory,
} from "@/db/schema/extraction";
import {
  pptxExtractedItems,
  pptxPresentations,
  pptxSlides,
  pptxTables,
} from "@/db/schema/pptx";
import { projects } from "@/db/schema/projects";
import {
  observations,
  validationFindingReviews,
  validationFindings,
  validationJobs,
} from "@/db/schema/validation";
import {
  xlsxSheetRows,
  xlsxWorkbooks,
  xlsxWorksheets,
} from "@/db/schema/xlsx";
import { getEnv } from "@/lib/env";
import { runCrossDocumentAudit } from "@/modules/cross-doc/service";
import { runProjectValidation } from "@/modules/validation/service";

const SANDBOX_IDS = {
  docId: "d0000000-0000-4000-8000-000000000101",
  page1Id: "d0000000-0000-4000-8000-000000000102",
  page2Id: "d0000000-0000-4000-8000-000000000103",
  extJobId: "d0000000-0000-4000-8000-000000000201",
  extRes1Id: "d0000000-0000-4000-8000-000000000202",
  extRes2Id: "d0000000-0000-4000-8000-000000000203",
  evRef1Id: "d0000000-0000-4000-8000-000000000204",
  evRef2Id: "d0000000-0000-4000-8000-000000000205",
  fact1Id: "d0000000-0000-4000-8000-000000000301",
  boq1Id: "d0000000-0000-4000-8000-000000000401",
  boq2Id: "d0000000-0000-4000-8000-000000000402",
  boq3Id: "d0000000-0000-4000-8000-000000000403",
  struct1Id: "d0000000-0000-4000-8000-000000000501",
  sch1Id: "d0000000-0000-4000-8000-000000000601",
  sch2Id: "d0000000-0000-4000-8000-000000000602",
  manifestId: "d0000000-0000-4000-8000-000000000701",
  mfXlsxId: "d0000000-0000-4000-8000-000000000702",
  mfPptxId: "d0000000-0000-4000-8000-000000000703",
  workbookId: "d0000000-0000-4000-8000-000000000801",
  wsRecapId: "d0000000-0000-4000-8000-000000000802",
  wsHcrId: "d0000000-0000-4000-8000-000000000803",
  rowRecap1Id: "d0000000-0000-4000-8000-000000000804",
  rowRecap31Id: "d0000000-0000-4000-8000-000000000805",
  rowHcr1Id: "d0000000-0000-4000-8000-000000000806",
  rowHcr5Id: "d0000000-0000-4000-8000-000000000807",
  rowHcr10Id: "d0000000-0000-4000-8000-000000000808",
  pptxId: "d0000000-0000-4000-8000-000000000901",
  slide1Id: "d0000000-0000-4000-8000-000000000902",
  slide26Id: "d0000000-0000-4000-8000-000000000903",
  pptxItem1Id: "d0000000-0000-4000-8000-000000000904",
  pptxTable1Id: "d0000000-0000-4000-8000-000000000905",
  obs1Id: "d0000000-0000-4000-8000-000000001001",
} as const;

function assertSandboxDistinct(sandboxId: string, canonicalId: string): void {
  if (!sandboxId || sandboxId === canonicalId) {
    throw new Error(
      "Sandbox project ID must be distinct from the canonical NH-753B project ID."
    );
  }
}

async function seedSandboxBaselineRecords(
  db: AppDatabase,
  sandboxProjectId: string
): Promise<void> {
  const now = "2026-12-01T00:00:00.000Z";

  await db
    .insert(projects)
    .values({
      id: sandboxProjectId,
      projectCode: "NHAI-DEMO-SANDBOX-01",
      name: "NH-753B Interactive Sandbox (Shared Temporary Workspace)",
      highwayNumber: "NH-753B",
      state: "Gujarat",
      corridorLengthKm: 56.23,
      projectType: "HAM",
      dprStage: "DRAFT",
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();

  await db
    .insert(documents)
    .values({
      id: SANDBOX_IDS.docId,
      projectId: sandboxProjectId,
      title: "Sandbox DPR Sample Report (NH-753B)",
      documentType: "MAIN_REPORT",
      fileName: "sandbox-nh753b-sample-dpr.pdf",
      storageKey: "sandbox/sandbox-nh753b-sample-dpr.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: 124500,
      sha256Checksum:
        "0000000000000000000000000000000000000000000000000000000000000001",
      pageCount: 2,
      tableCount: 1,
      ingestionStatus: "PARSED",
      processingStartedAt: now,
      processingCompletedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();

  await db
    .insert(pages)
    .values({
      id: SANDBOX_IDS.page1Id,
      documentId: SANDBOX_IDS.docId,
      pageNumber: 1,
      sectionHeading: "Executive Summary",
      rawText:
        "Four-Laning of NH-753B Netrang-Sagbara section in Gujarat from Km 116+670 to Km 172+900 (Total Length 56.23 km). Major Bridge MJB-1 span arrangement 3 x 25m = 75m.",
      charCount: 173,
      textSource: "DIGITAL",
      ocrStatus: "NOT_NEEDED",
      extractionStatus: "EXTRACTED",
      createdAt: now,
    })
    .onConflictDoNothing();

  await db
    .insert(pages)
    .values({
      id: SANDBOX_IDS.page2Id,
      documentId: SANDBOX_IDS.docId,
      pageNumber: 2,
      sectionHeading: "Abstract Cost & Schedule",
      rawText:
        "Item 1.01 Clearing and Grubbing: 45 Ha @ Rs. 55000 = Rs. 2475000. Item 2.01 Embankment Construction: -1250 Cum @ Rs. 150 = Rs. -187500.",
      charCount: 136,
      textSource: "DIGITAL",
      ocrStatus: "NOT_NEEDED",
      extractionStatus: "EXTRACTED",
      createdAt: now,
    })
    .onConflictDoNothing();

  await db
    .insert(extractionJobs)
    .values({
      id: SANDBOX_IDS.extJobId,
      projectId: sandboxProjectId,
      documentId: SANDBOX_IDS.docId,
      documentClassification: "MAIN_REPORT",
      targetCategoriesJson: JSON.stringify([
        "PROJECT_METADATA",
        "BOQ_INFORMATION",
        "BRIDGES_STRUCTURES",
        "TECHNICAL_SCHEDULE",
      ]),
      status: "COMPLETED",
      modelName: "sandbox-seed",
      promptVersion: "v1",
      schemaVersion: "v1",
      totalPages: 2,
      totalChunks: 1,
      completedChunks: 1,
      failedChunks: 0,
      chunkMaxPages: 2,
      chunkMaxChars: 10000,
      contentHash: "sandbox-seed-hash-1",
      startedAt: now,
      completedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();

  await db
    .insert(extractionResults)
    .values([
      {
        id: SANDBOX_IDS.extRes1Id,
        jobId: SANDBOX_IDS.extJobId,
        projectId: sandboxProjectId,
        documentId: SANDBOX_IDS.docId,
        category: "PROJECT_METADATA",
        fieldKey: "corridor_chainage_span",
        itemLabel: "NH-753B Corridor Length",
        extractedValueJson: JSON.stringify({
          chainageFromKm: 116.67,
          chainageToKm: 172.9,
          corridorLengthKm: 56.23,
        }),
        normalizedValueJson: JSON.stringify({ value: 56.23, unit: "km" }),
        sourcePageNumber: 1,
        evidenceSnippet: "from Km 116+670 to Km 172+900 (Total Length 56.23 km)",
        confidence: 0.96,
        extractionStatus: "EXTRACTED",
        verificationStatus: "VERIFIED",
        reviewStatus: "PENDING_REVIEW",
        modelName: "sandbox-seed",
        promptVersion: "v1",
        schemaVersion: "v1",
        dedupKey: "sandbox:corridor_chainage_span",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: SANDBOX_IDS.extRes2Id,
        jobId: SANDBOX_IDS.extJobId,
        projectId: sandboxProjectId,
        documentId: SANDBOX_IDS.docId,
        category: "BOQ_INFORMATION",
        fieldKey: "boq_item_2_01",
        itemLabel: "Item 2.01 Embankment Construction",
        extractedValueJson: JSON.stringify({
          itemNumber: "2.01",
          quantity: -1250,
          rate: 150,
          amount: -187500,
        }),
        normalizedValueJson: JSON.stringify({
          quantity: -1250,
          rate: 150,
          amount: -187500,
        }),
        sourcePageNumber: 2,
        evidenceSnippet:
          "Item 2.01 Embankment Construction: -1250 Cum @ Rs. 150 = Rs. -187500",
        confidence: 0.91,
        extractionStatus: "NEEDS_REVIEW",
        verificationStatus: "VERIFIED",
        reviewStatus: "PENDING_REVIEW",
        modelName: "sandbox-seed",
        promptVersion: "v1",
        schemaVersion: "v1",
        dedupKey: "sandbox:boq_item_2_01",
        createdAt: now,
        updatedAt: now,
      },
    ])
    .onConflictDoNothing();

  await db
    .insert(evidenceReferences)
    .values([
      {
        id: SANDBOX_IDS.evRef1Id,
        extractionResultId: SANDBOX_IDS.extRes1Id,
        documentId: SANDBOX_IDS.docId,
        pageId: SANDBOX_IDS.page1Id,
        pageNumber: 1,
        evidenceSnippet: "from Km 116+670 to Km 172+900 (Total Length 56.23 km)",
        verified: true,
        verificationMethod: "EXACT",
        matchOffset: 55,
        createdAt: now,
      },
      {
        id: SANDBOX_IDS.evRef2Id,
        extractionResultId: SANDBOX_IDS.extRes2Id,
        documentId: SANDBOX_IDS.docId,
        pageId: SANDBOX_IDS.page2Id,
        pageNumber: 2,
        evidenceSnippet:
          "Item 2.01 Embankment Construction: -1250 Cum @ Rs. 150 = Rs. -187500",
        verified: true,
        verificationMethod: "EXACT",
        matchOffset: 65,
        createdAt: now,
      },
    ])
    .onConflictDoNothing();

  await db
    .insert(extractedFacts)
    .values({
      id: SANDBOX_IDS.fact1Id,
      projectId: sandboxProjectId,
      documentId: SANDBOX_IDS.docId,
      pageId: SANDBOX_IDS.page1Id,
      jobId: SANDBOX_IDS.extJobId,
      extractionResultId: SANDBOX_IDS.extRes1Id,
      factCategory: "ALIGNMENT",
      factKey: "corridor_length_km",
      factValue: "56.23",
      numericValue: 56.23,
      unit: "km",
      chainageFromKm: 116.67,
      chainageToKm: 172.9,
      sourcePageNumber: 1,
      extractionStatus: "EXTRACTED",
      reviewStatus: "PENDING_REVIEW",
      confidence: 0.96,
      sourceQuote: "from Km 116+670 to Km 172+900 (Total Length 56.23 km)",
      createdAt: now,
    })
    .onConflictDoNothing();

  await db
    .insert(extractedBoqItems)
    .values([
      {
        id: SANDBOX_IDS.boq1Id,
        jobId: SANDBOX_IDS.extJobId,
        extractionResultId: SANDBOX_IDS.extRes1Id,
        projectId: sandboxProjectId,
        documentId: SANDBOX_IDS.docId,
        pageId: SANDBOX_IDS.page2Id,
        sourcePageNumber: 2,
        itemNumber: "1.01",
        morthSpecRef: "Clause 201",
        description: "Clearing and Grubbing Road Land",
        unit: "ha",
        rawQuantity: "45",
        rawRate: "55000",
        rawAmount: "2475000",
        normalizedQuantity: 45,
        normalizedRateInr: 55000,
        normalizedAmountInr: 2475000,
        confidence: 0.98,
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
      {
        id: SANDBOX_IDS.boq2Id,
        jobId: SANDBOX_IDS.extJobId,
        extractionResultId: SANDBOX_IDS.extRes2Id,
        projectId: sandboxProjectId,
        documentId: SANDBOX_IDS.docId,
        pageId: SANDBOX_IDS.page2Id,
        sourcePageNumber: 2,
        itemNumber: "2.01",
        morthSpecRef: "Clause 305",
        description: "Embankment Construction with Borrow Material (Sample Anomaly)",
        unit: "cum",
        rawQuantity: "-1250",
        rawRate: "150",
        rawAmount: "-187500",
        normalizedQuantity: -1250,
        normalizedRateInr: 150,
        normalizedAmountInr: -187500,
        confidence: 0.91,
        extractionStatus: "NEEDS_REVIEW",
        createdAt: now,
      },
      {
        id: SANDBOX_IDS.boq3Id,
        jobId: SANDBOX_IDS.extJobId,
        extractionResultId: SANDBOX_IDS.extRes1Id,
        projectId: sandboxProjectId,
        documentId: SANDBOX_IDS.docId,
        pageId: SANDBOX_IDS.page2Id,
        sourcePageNumber: 2,
        itemNumber: "3.01",
        morthSpecRef: "Clause 401",
        description: "Granular Sub-Base (Arithmetic Mismatch Sample)",
        unit: "cum",
        rawQuantity: "100",
        rawRate: "1200",
        rawAmount: "150000",
        normalizedQuantity: 100,
        normalizedRateInr: 1200,
        normalizedAmountInr: 150000,
        confidence: 0.95,
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
    ])
    .onConflictDoNothing();

  await db
    .insert(extractedStructures)
    .values({
      id: SANDBOX_IDS.struct1Id,
      jobId: SANDBOX_IDS.extJobId,
      extractionResultId: SANDBOX_IDS.extRes1Id,
      projectId: sandboxProjectId,
      documentId: SANDBOX_IDS.docId,
      pageId: SANDBOX_IDS.page1Id,
      sourcePageNumber: 1,
      structureIdCode: "MJB-1",
      structureType: "MAJOR_BRIDGE",
      chainage: "Km 124+500",
      spanArrangement: "3 x 25m",
      numberOfSpans: 3,
      totalLength: "75m",
      carriagewayWidth: "12.0m",
      confidence: 0.95,
      extractionStatus: "EXTRACTED",
      createdAt: now,
    })
    .onConflictDoNothing();

  await db
    .insert(extractedSchedules)
    .values([
      {
        id: SANDBOX_IDS.sch1Id,
        jobId: SANDBOX_IDS.extJobId,
        extractionResultId: SANDBOX_IDS.extRes1Id,
        projectId: sandboxProjectId,
        documentId: SANDBOX_IDS.docId,
        pageId: SANDBOX_IDS.page1Id,
        sourcePageNumber: 1,
        activityName: "Topographic & Geotechnical Survey",
        milestoneName: "M1 Survey Complete",
        startInfo: "2026-01-01",
        endInfo: "2026-01-31",
        durationText: "30 days",
        confidence: 0.95,
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
      {
        id: SANDBOX_IDS.sch2Id,
        jobId: SANDBOX_IDS.extJobId,
        extractionResultId: SANDBOX_IDS.extRes1Id,
        projectId: sandboxProjectId,
        documentId: SANDBOX_IDS.docId,
        pageId: SANDBOX_IDS.page1Id,
        sourcePageNumber: 1,
        activityName: "Subgrade & Pavement Works",
        milestoneName: "M2 Earthwork Start",
        startInfo: "2026-02-01",
        endInfo: "2026-04-30",
        durationText: "88 days",
        dependenciesText: "Topographic & Geotechnical Survey",
        confidence: 0.95,
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
    ])
    .onConflictDoNothing();

  await db
    .insert(datasetManifests)
    .values({
      id: SANDBOX_IDS.manifestId,
      projectId: sandboxProjectId,
      datasetName: "NH-753B Sandbox Sample Dataset",
      datasetRoot: "sandbox://nh753b-sample",
      registrationStatus: "VERIFIED",
      totalFiles: 2,
      sourceFileCount: 2,
      inventoryFileCount: 0,
      totalBytes: 204800,
      registeredAt: now,
      lastScannedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();

  await db
    .insert(datasetManifestFiles)
    .values([
      {
        id: SANDBOX_IDS.mfXlsxId,
        manifestId: SANDBOX_IDS.manifestId,
        relativePath: "Cost Estimate - Sandbox (NH-753B).xlsx",
        originalFilename: "Cost Estimate - Sandbox (NH-753B).xlsx",
        extension: ".xlsx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        fileSizeBytes: 102400,
        sha256:
          "0000000000000000000000000000000000000000000000000000000000000002",
        sourceCategory: "XLSX",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "VERIFIED",
        lastVerifiedAt: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: SANDBOX_IDS.mfPptxId,
        manifestId: SANDBOX_IDS.manifestId,
        relativePath: "PATSC PPT - Sandbox (NH-753B).pptx",
        originalFilename: "PATSC PPT - Sandbox (NH-753B).pptx",
        extension: ".pptx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        fileSizeBytes: 102400,
        sha256:
          "0000000000000000000000000000000000000000000000000000000000000003",
        sourceCategory: "PPTX",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "VERIFIED",
        lastVerifiedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ])
    .onConflictDoNothing();

  await db
    .insert(xlsxWorkbooks)
    .values({
      id: SANDBOX_IDS.workbookId,
      projectId: sandboxProjectId,
      manifestFileId: SANDBOX_IDS.mfXlsxId,
      fileName: "Cost Estimate - Sandbox (NH-753B).xlsx",
      relativePath: "Cost Estimate - Sandbox (NH-753B).xlsx",
      sha256:
        "0000000000000000000000000000000000000000000000000000000000000002",
      fileSizeBytes: 102400,
      worksheetCount: 2,
      ingestionStatus: "PARSED",
      ingestedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();

  await db
    .insert(xlsxWorksheets)
    .values({
      id: SANDBOX_IDS.wsRecapId,
      workbookId: SANDBOX_IDS.workbookId,
      projectId: sandboxProjectId,
      sheetIndex: 0,
      sheetName: "RECAP (HAM)",
      visibilityState: "visible",
      targetXmlPath: "xl/worksheets/sheet1.xml",
      rowCount: 31,
      colCount: 4,
      extractionStatus: "PARSED",
      createdAt: now,
    })
    .onConflictDoNothing();

  await db
    .insert(xlsxWorksheets)
    .values({
      id: SANDBOX_IDS.wsHcrId,
      workbookId: SANDBOX_IDS.workbookId,
      projectId: sandboxProjectId,
      sheetIndex: 1,
      sheetName: "HCR ",
      visibilityState: "visible",
      targetXmlPath: "xl/worksheets/sheet2.xml",
      rowCount: 10,
      colCount: 11,
      extractionStatus: "PARSED",
      createdAt: now,
    })
    .onConflictDoNothing();

  for (const sheetRow of [
    {
      id: SANDBOX_IDS.rowRecap1Id,
      worksheetId: SANDBOX_IDS.wsRecapId,
      workbookId: SANDBOX_IDS.workbookId,
      projectId: sandboxProjectId,
      rowNumber: 1,
      cellsJson: JSON.stringify({
        A: "Four-Laning of NH-753B Netrang-Sagbara Section in Gujarat",
      }),
    },
    {
      id: SANDBOX_IDS.rowRecap31Id,
      worksheetId: SANDBOX_IDS.wsRecapId,
      workbookId: SANDBOX_IDS.workbookId,
      projectId: sandboxProjectId,
      rowNumber: 31,
      cellsJson: JSON.stringify({
        B: "(B)",
        C: "Total Estimated Civil Construction Cost with GST (A+i):",
        D: 991.6169,
      }),
    },
    {
      id: SANDBOX_IDS.rowHcr1Id,
      worksheetId: SANDBOX_IDS.wsHcrId,
      workbookId: SANDBOX_IDS.workbookId,
      projectId: sandboxProjectId,
      rowNumber: 1,
      cellsJson: JSON.stringify({
        B: "NH-753B (Gujarat) Horizontal Curve Report",
      }),
    },
    {
      id: SANDBOX_IDS.rowHcr5Id,
      worksheetId: SANDBOX_IDS.wsHcrId,
      workbookId: SANDBOX_IDS.workbookId,
      projectId: sandboxProjectId,
      rowNumber: 5,
      cellsJson: JSON.stringify({ J: "116+670.00m", K: "140+000.00m" }),
    },
    {
      id: SANDBOX_IDS.rowHcr10Id,
      worksheetId: SANDBOX_IDS.wsHcrId,
      workbookId: SANDBOX_IDS.workbookId,
      projectId: sandboxProjectId,
      rowNumber: 10,
      cellsJson: JSON.stringify({ J: "140+000.00m", K: "172+900.00m" }),
    },
  ]) {
    await db.insert(xlsxSheetRows).values(sheetRow).onConflictDoNothing();
  }

  await db
    .insert(pptxPresentations)
    .values({
      id: SANDBOX_IDS.pptxId,
      projectId: sandboxProjectId,
      manifestFileId: SANDBOX_IDS.mfPptxId,
      fileName: "PATSC PPT - Sandbox (NH-753B).pptx",
      relativePath: "PATSC PPT - Sandbox (NH-753B).pptx",
      fileSizeBytes: 102400,
      sha256:
        "0000000000000000000000000000000000000000000000000000000000000003",
      extractionStatus: "EXTRACTED",
      slideCount: 2,
      extractedItemCount: 1,
      tableCount: 1,
      ingestedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();

  await db
    .insert(pptxSlides)
    .values([
      {
        id: SANDBOX_IDS.slide1Id,
        presentationId: SANDBOX_IDS.pptxId,
        projectId: sandboxProjectId,
        slideNumber: 1,
        slideOrder: 1,
        sourcePartPath: "ppt/slides/slide1.xml",
        title: "NH-753B Netrang-Sagbara (Gujarat)",
        itemCount: 1,
        createdAt: now,
      },
      {
        id: SANDBOX_IDS.slide26Id,
        presentationId: SANDBOX_IDS.pptxId,
        projectId: sandboxProjectId,
        slideNumber: 26,
        slideOrder: 2,
        sourcePartPath: "ppt/slides/slide26.xml",
        title: "Abstract Cost Summary",
        tableCount: 1,
        createdAt: now,
      },
    ])
    .onConflictDoNothing();

  await db
    .insert(pptxExtractedItems)
    .values({
      id: SANDBOX_IDS.pptxItem1Id,
      slideId: SANDBOX_IDS.slide1Id,
      presentationId: SANDBOX_IDS.pptxId,
      projectId: sandboxProjectId,
      itemIndex: 1,
      slideNumber: 1,
      slideOrder: 1,
      contentType: "SLIDE_TITLE",
      text: "4-Laning of NH-753B Netrang-Sagbara Section in Gujarat (Ch. 116+670 to 172+900)",
      sourcePartPath: "ppt/slides/slide1.xml",
      shapeName: "Title 1",
      extractionStatus: "EXTRACTED",
      createdAt: now,
    })
    .onConflictDoNothing();

  await db
    .insert(pptxTables)
    .values({
      id: SANDBOX_IDS.pptxTable1Id,
      slideId: SANDBOX_IDS.slide26Id,
      presentationId: SANDBOX_IDS.pptxId,
      projectId: sandboxProjectId,
      tableIndex: 0,
      sourcePartPath: "ppt/slides/slide26.xml",
      shapeName: "Table 1",
      rowCount: 1,
      colCount: 3,
      extractionStatus: "EXTRACTED",
      rowsJson: JSON.stringify([
        ["(B)", "Total Estimated Civil Construction Cost with GST (A+i):", "991.62"],
      ]),
      createdAt: now,
    })
    .onConflictDoNothing();

  await db
    .insert(observations)
    .values({
      id: SANDBOX_IDS.obs1Id,
      projectId: sandboxProjectId,
      documentId: SANDBOX_IDS.docId,
      pageId: SANDBOX_IDS.page2Id,
      authorName: "sandbox-seed",
      authorRole: "engineer",
      observationType: "TECHNICAL_QUERY",
      status: "OPEN",
      comment:
        "Sample Sandbox Observation: Review whether Item 2.01 (-1250 Cum) represents a deduction entry or an extraction sign error.",
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
}

export async function ensureSandboxInitialized(
  db: AppDatabase
): Promise<{ projectId: string; initialized: boolean }> {
  const env = getEnv();
  const sandboxProjectId = env.PUBLIC_SANDBOX_PROJECT_ID;
  assertSandboxDistinct(sandboxProjectId, env.PUBLIC_CANONICAL_PROJECT_ID);

  const [existing] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, sandboxProjectId))
    .limit(1);

  if (existing) {
    return { projectId: sandboxProjectId, initialized: false };
  }

  await seedSandboxBaselineRecords(db, sandboxProjectId);
  await runProjectValidation(db, sandboxProjectId, {
    forceRevalidate: true,
    triggeredBy: "sandbox-seed",
  });
  await runCrossDocumentAudit(db, sandboxProjectId, { force: true });

  return { projectId: sandboxProjectId, initialized: true };
}

export async function resetSandboxWorkspace(
  db: AppDatabase,
  actor: string = "authenticated-admin"
): Promise<{
  projectId: string;
  validationJobId: string;
  crossDocJobId: string;
}> {
  const env = getEnv();
  const sandboxProjectId = env.PUBLIC_SANDBOX_PROJECT_ID;
  assertSandboxDistinct(sandboxProjectId, env.PUBLIC_CANONICAL_PROJECT_ID);

  const now = new Date().toISOString();

  // Ensure baseline immutable artifacts exist first
  await seedSandboxBaselineRecords(db, sandboxProjectId);

  // Archive active cross_doc_jobs rather than deleting from cross_doc_finding_reviews
  // (cross_doc_finding_reviews enforces append-only triggers).
  await db
    .update(crossDocFindings)
    .set({
      reviewerAction: "PENDING_REVIEW",
      reviewerComment: null,
      reviewedAt: null,
      updatedAt: now,
    })
    .where(eq(crossDocFindings.projectId, sandboxProjectId));

  await db
    .update(crossDocJobs)
    .set({ archivedAt: now, updatedAt: now })
    .where(
      and(
        eq(crossDocJobs.projectId, sandboxProjectId),
        isNull(crossDocJobs.archivedAt)
      )
    );

  // Delete mutable sandbox-scoped records in FK-safe order
  await db
    .delete(observations)
    .where(eq(observations.projectId, sandboxProjectId));
  await db
    .delete(validationFindingReviews)
    .where(eq(validationFindingReviews.projectId, sandboxProjectId));
  await db
    .delete(validationFindings)
    .where(eq(validationFindings.projectId, sandboxProjectId));
  await db
    .delete(validationJobs)
    .where(eq(validationJobs.projectId, sandboxProjectId));
  await db
    .delete(extractionReviewHistory)
    .where(eq(extractionReviewHistory.projectId, sandboxProjectId));
  await db
    .delete(auditLogs)
    .where(eq(auditLogs.projectId, sandboxProjectId));

  await db
    .update(extractionResults)
    .set({
      reviewStatus: "PENDING_REVIEW",
      reviewedValueJson: null,
      reviewerComment: null,
      reviewerIdentity: null,
      reviewedAt: null,
      updatedAt: now,
    })
    .where(eq(extractionResults.projectId, sandboxProjectId));

  await db
    .update(extractedFacts)
    .set({ reviewStatus: "PENDING_REVIEW" })
    .where(eq(extractedFacts.projectId, sandboxProjectId));

  // Restore baseline observation
  await db
    .insert(observations)
    .values({
      id: SANDBOX_IDS.obs1Id,
      projectId: sandboxProjectId,
      documentId: SANDBOX_IDS.docId,
      pageId: SANDBOX_IDS.page2Id,
      authorName: "sandbox-seed",
      authorRole: "engineer",
      observationType: "TECHNICAL_QUERY",
      status: "OPEN",
      comment:
        "Sample Sandbox Observation: Review whether Item 2.01 (-1250 Cum) represents a deduction entry or an extraction sign error.",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: now,
    })
    .onConflictDoNothing();

  const valResult = await runProjectValidation(db, sandboxProjectId, {
    forceRevalidate: true,
    triggeredBy: actor,
  });
  const xdocResult = await runCrossDocumentAudit(db, sandboxProjectId, {
    force: true,
  });

  await db.insert(auditLogs).values({
    id: crypto.randomUUID(),
    projectId: sandboxProjectId,
    entityType: "demo_sandbox",
    entityId: sandboxProjectId,
    action: "SANDBOX_RESET",
    actor,
    metadataJson: JSON.stringify({
      validationJobId: valResult.job.id,
      crossDocJobId: xdocResult.jobId,
      resetAt: now,
    }),
    createdAt: now,
  });

  return {
    projectId: sandboxProjectId,
    validationJobId: valResult.job.id,
    crossDocJobId: xdocResult.jobId,
  };
}
