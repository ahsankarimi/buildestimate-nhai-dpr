import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  auditLogs,
  extractedBoqItems,
  extractedFacts,
  extractedSchedules,
  extractedStructures,
  extractionReviewHistory,
} from "@/db/schema";
import { TesseractCliOcrAdapter } from "@/modules/documents/ocr/adapter";
import {
  processDocumentById,
  uploadDocumentsToProject,
} from "@/modules/documents/service";
import { LocalFileStorage } from "@/modules/documents/storage/local-storage";
import {
  GeminiExtractionClient,
  GeminiRateLimitError,
  type ExtractChunkParams,
  type ExtractionLlmClient,
} from "@/modules/extraction/gemini-client";
import { PROMPT_VERSION, SCHEMA_VERSION } from "@/modules/extraction/schemas";
import {
  ChunkSignatureMismatchError,
  ExtractionPreconditionError,
  getExtractionResultDetails,
  listProjectExtractions,
  reviewExtractionResult,
  startDocumentExtraction,
} from "@/modules/extraction/service";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import { createScannedImagePdf } from "../fixtures/pdf-fixtures";

async function createRichMultiPageDprPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const pageTexts = [
    [
      "PROJECT METADATA AND ALIGNMENT",
      "Project Name: 4-Laning of Panipat - Jalandhar Highway Corridor",
      "National Highway: NH-44 State: Haryana",
      "Start Location: Panipat End Location: Jalandhar",
      "Corridor Length: 48.5 km Design Speed: 100 km/h Lanes: 4-Lane",
      "Project Type: HAM Estimated Cost: Rs. 1240.50 Cr Package: PKG-I",
      "Chainage Start: Km 12+000 Chainage End: Km 60+500 ROW: 60 m",
    ],
    [
      "BOQ INFORMATION",
      "Item 1.01 MoRTH 301.1 Clearing and Grubbing Unit Ha Qty 125.50 Rate 45200 Amount 5672600",
    ],
    [
      "BRIDGES AND STRUCTURES",
      "Bridge BR-01 at Ch 24+300 Major Bridge 3 x 30m PSC Girder Length 90m Width 12.0m Pile Foundation",
    ],
    [
      "PAVEMENT DESIGN",
      "Layer: Bituminous Concrete Material: VG-40 Bitumen Thickness: 40 mm Subgrade CBR: 8% Traffic: 45 MSA",
    ],
    [
      "GEOTECHNICAL INVESTIGATION",
      "Borehole BH-01 Soil Type: Silty Clay SPT N=18 Groundwater Level: 4.5 m Lab CBR: 7.5%",
    ],
    [
      "TECHNICAL SCHEDULE",
      "Activity: Subgrade Earthwork Duration: 6 Months Start: Month 2 End: Month 8 Milestone: M1",
    ],
  ];

  for (const lines of pageTexts) {
    const page = doc.addPage([612, 792]);
    let y = 740;
    for (const line of lines) {
      page.drawText(line, { x: 40, y, size: 10, font });
      y -= 24;
    }
  }

  return Buffer.from(await doc.save());
}

describe("Module 3 Extraction Pipeline & Human Review (Integration)", () => {
  let conn: DatabaseConnection;
  let storageDir: string;
  let storage: LocalFileStorage;
  let projectId: string;

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);
    storageDir = mkdtempSync(path.join(os.tmpdir(), "nhai-ext-svc-"));
    storage = new LocalFileStorage(storageDir);

    const project = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-EXT-01",
        name: "Panipat Jalandhar Test Corridor",
        highwayNumber: "NH-44",
        state: "Haryana",
        corridorLengthKm: 48.5,
        projectType: "HAM",
      }),
      conn.db
    );
    projectId = project.id;
  });

  afterEach(() => {
    conn.client.close();
    rmSync(storageDir, { recursive: true, force: true });
  });

  const docDeps = () => ({
    db: conn.db,
    storage,
    ocrAdapter: new TesseractCliOcrAdapter({
      provider: "disabled",
      language: "eng",
    }),
  });

  function buildMockLlmClient(
    chunkCalls: ExtractChunkParams[],
    options?: { failOnSecondChunk?: boolean }
  ): ExtractionLlmClient {
    return {
      modelName: "gemini-2.5-flash-mock",
      async extractChunk(params: ExtractChunkParams) {
        chunkCalls.push(params);
        if (options?.failOnSecondChunk && params.chunk.chunkIndex === 1) {
          throw new Error("Simulated transient chunk failure");
        }

        const docId = params.documentId;
        const text = params.chunk.formattedPromptText;

        const parsed: Record<string, unknown> = {};

        if (text.includes("PROJECT METADATA")) {
          parsed.PROJECT_METADATA = {
            projectName: {
              extractedValue: "4-Laning of Panipat - Jalandhar Highway Corridor",
              sourceDocumentId: docId,
              sourcePageNumber: 1,
              evidenceSnippet: "Project Name: 4-Laning of Panipat - Jalandhar Highway Corridor",
              confidence: 0.96,
              extractionStatus: "EXTRACTED",
            },
            nationalHighwayNumber: {
              extractedValue: "NH-44",
              sourceDocumentId: docId,
              sourcePageNumber: 1,
              evidenceSnippet: "National Highway: NH-44",
              confidence: 0.98,
              extractionStatus: "EXTRACTED",
            },
            state: {
              extractedValue: "Haryana",
              sourceDocumentId: docId,
              sourcePageNumber: 1,
              evidenceSnippet: "State: Haryana",
              confidence: 0.95,
              extractionStatus: "EXTRACTED",
            },
            startingLocation: {
              extractedValue: "Panipat",
              sourceDocumentId: docId,
              sourcePageNumber: 1,
              evidenceSnippet: "Start Location: Panipat",
              confidence: 0.94,
              extractionStatus: "EXTRACTED",
            },
            endingLocation: {
              extractedValue: "Jalandhar",
              sourceDocumentId: docId,
              sourcePageNumber: 1,
              evidenceSnippet: "End Location: Jalandhar",
              confidence: 0.94,
              extractionStatus: "EXTRACTED",
            },
            projectCorridorLength: {
              extractedValue: "48.5 km",
              sourceDocumentId: docId,
              sourcePageNumber: 1,
              evidenceSnippet: "Corridor Length: 48.5 km",
              confidence: 0.97,
              extractionStatus: "EXTRACTED",
            },
            designSpeed: {
              extractedValue: "100 km/h",
              sourceDocumentId: docId,
              sourcePageNumber: 1,
              evidenceSnippet: "Design Speed: 100 km/h",
              confidence: 0.55,
              extractionStatus: "EXTRACTED",
            },
            numberOfLanes: {
              extractedValue: "4-Lane",
              sourceDocumentId: docId,
              sourcePageNumber: 1,
              evidenceSnippet: "Lanes: 4-Lane",
              confidence: 0.9,
              extractionStatus: "EXTRACTED",
            },
            projectType: {
              extractedValue: "HAM",
              sourceDocumentId: docId,
              sourcePageNumber: 1,
              evidenceSnippet: "Project Type: HAM",
              confidence: 0.95,
              extractionStatus: "EXTRACTED",
            },
            estimatedProjectCost: {
              extractedValue: "Rs. 1240.50 Cr",
              sourceDocumentId: docId,
              sourcePageNumber: 1,
              evidenceSnippet: "Estimated Cost: Rs. 1240.50 Cr",
              confidence: 0.92,
              extractionStatus: "EXTRACTED",
            },
            packageInformation: {
              extractedValue: "PKG-UNVERIFIED",
              sourceDocumentId: docId,
              sourcePageNumber: 1,
              evidenceSnippet: "Hallucinated snippet not in PDF",
              confidence: 0.89,
              extractionStatus: "EXTRACTED",
            },
          };

          parsed.HIGHWAY_ALIGNMENT = {
            chainageStart: {
              extractedValue: "Km 12+000",
              sourceDocumentId: docId,
              sourcePageNumber: 1,
              evidenceSnippet: "Chainage Start: Km 12+000",
              confidence: 0.91,
              extractionStatus: "EXTRACTED",
            },
            chainageEnd: {
              extractedValue: "Km 60+500",
              sourceDocumentId: docId,
              sourcePageNumber: 1,
              evidenceSnippet: "Chainage End: Km 60+500",
              confidence: 0.91,
              extractionStatus: "EXTRACTED",
            },
            existingRoadLength: {
              extractedValue: null,
              sourceDocumentId: docId,
              sourcePageNumber: null,
              evidenceSnippet: null,
              confidence: 0,
              extractionStatus: "NOT_FOUND",
            },
            proposedRoadLength: {
              extractedValue: null,
              sourceDocumentId: docId,
              sourcePageNumber: null,
              evidenceSnippet: null,
              confidence: 0,
              extractionStatus: "NOT_FOUND",
            },
            alignmentSections: {
              extractedValue: null,
              sourceDocumentId: docId,
              sourcePageNumber: null,
              evidenceSnippet: null,
              confidence: 0,
              extractionStatus: "NOT_FOUND",
            },
            majorJunctions: {
              extractedValue: null,
              sourceDocumentId: docId,
              sourcePageNumber: null,
              evidenceSnippet: null,
              confidence: 0,
              extractionStatus: "NOT_FOUND",
            },
            rightOfWay: {
              extractedValue: "60 m",
              sourceDocumentId: docId,
              sourcePageNumber: 1,
              evidenceSnippet: "ROW: 60 m",
              confidence: 0.88,
              extractionStatus: "EXTRACTED",
            },
          };
        }

        if (text.includes("BOQ INFORMATION")) {
          parsed.BOQ_INFORMATION = {
            items: [
              {
                extractedValue: {
                  itemNumber: "1.01",
                  morthSpecRef: "301.1",
                  description: "Clearing and Grubbing",
                  unit: "Ha",
                  quantity: 125.5,
                  rate: 45200,
                  amount: 5672600,
                },
                sourceDocumentId: docId,
                sourcePageNumber: 2,
                evidenceSnippet:
                  "Item 1.01 MoRTH 301.1 Clearing and Grubbing Unit Ha Qty 125.50 Rate 45200 Amount 5672600",
                confidence: 0.93,
                extractionStatus: "EXTRACTED",
              },
            ],
          };
        }

        if (text.includes("BRIDGES AND STRUCTURES")) {
          parsed.BRIDGES_STRUCTURES = {
            structures: [
              {
                extractedValue: {
                  bridgeIdentification: "BR-01",
                  chainage: "Ch 24+300",
                  structureType: "Major Bridge",
                  spanArrangement: "3 x 30m PSC Girder",
                  totalLength: "90m",
                  carriagewayWidth: "12.0m",
                  numberOfSpans: 3,
                  foundationType: "Pile Foundation",
                  otherDimensions: null,
                },
                sourceDocumentId: docId,
                sourcePageNumber: 3,
                evidenceSnippet:
                  "Bridge BR-01 at Ch 24+300 Major Bridge 3 x 30m PSC Girder Length 90m Width 12.0m Pile Foundation",
                confidence: 0.91,
                extractionStatus: "EXTRACTED",
              },
            ],
          };
        }

        if (text.includes("PAVEMENT DESIGN")) {
          parsed.PAVEMENT_DESIGN = {
            layers: [
              {
                extractedValue: {
                  pavementLayer: "Bituminous Concrete",
                  material: "VG-40 Bitumen",
                  layerThickness: "40 mm",
                  cbrValues: "8%",
                  designParameters: "Traffic: 45 MSA",
                },
                sourceDocumentId: docId,
                sourcePageNumber: 4,
                evidenceSnippet:
                  "Layer: Bituminous Concrete Material: VG-40 Bitumen Thickness: 40 mm Subgrade CBR: 8% Traffic: 45 MSA",
                confidence: 0.9,
                extractionStatus: "EXTRACTED",
              },
            ],
          };
        }

        if (text.includes("GEOTECHNICAL INVESTIGATION")) {
          parsed.GEOTECHNICAL_INFORMATION = {
            records: [
              {
                extractedValue: {
                  soilType: "Silty Clay",
                  boreholeInformation: "BH-01",
                  soilInvestigationResults: "SPT N=18",
                  groundwaterLevel: "4.5 m",
                  cbr: "7.5%",
                  laboratoryTestResults: null,
                },
                sourceDocumentId: docId,
                sourcePageNumber: 5,
                evidenceSnippet:
                  "Borehole BH-01 Soil Type: Silty Clay SPT N=18 Groundwater Level: 4.5 m Lab CBR: 7.5%",
                confidence: 0.89,
                extractionStatus: "EXTRACTED",
              },
            ],
          };
        }

        if (text.includes("TECHNICAL SCHEDULE")) {
          parsed.TECHNICAL_SCHEDULE = {
            activities: [
              {
                extractedValue: {
                  activity: "Subgrade Earthwork",
                  duration: "6 Months",
                  startInfo: "Month 2",
                  endInfo: "Month 8",
                  dependencies: null,
                  milestones: "M1",
                },
                sourceDocumentId: docId,
                sourcePageNumber: 6,
                evidenceSnippet:
                  "Activity: Subgrade Earthwork Duration: 6 Months Start: Month 2 End: Month 8 Milestone: M1",
                confidence: 0.88,
                extractionStatus: "EXTRACTED",
              },
            ],
          };
        }

        return {
          modelName: "gemini-2.5-flash-mock",
          promptVersion: PROMPT_VERSION,
          schemaVersion: SCHEMA_VERSION,
          rawText: JSON.stringify(parsed),
          parsed,
        };
      },
    };
  }

  it("extracts across chunked pages, verifies evidence, persists typed domain tables, prevents duplicates, and records human review history", async () => {
    const pdf = await createRichMultiPageDprPdf();
    const [doc] = await uploadDocumentsToProject(
      {
        projectId,
        documentType: "MAIN_REPORT",
        files: [{ name: "nh44-dpr.pdf", type: "application/pdf", buffer: pdf }],
      },
      docDeps()
    );

    // Unprocessed document must fail precondition.
    await expect(
      startDocumentExtraction(
        doc.id,
        { projectId },
        { db: conn.db, llmClient: buildMockLlmClient([]) }
      )
    ).rejects.toThrow(ExtractionPreconditionError);

    await processDocumentById(doc.id, { projectId }, docDeps());

    const chunkCalls: ExtractChunkParams[] = [];
    const outcome = await startDocumentExtraction(
      doc.id,
      {
        projectId,
        categories: [
          "PROJECT_METADATA",
          "HIGHWAY_ALIGNMENT",
          "BOQ_INFORMATION",
          "BRIDGES_STRUCTURES",
          "PAVEMENT_DESIGN",
          "GEOTECHNICAL_INFORMATION",
          "TECHNICAL_SCHEDULE",
        ],
      },
      {
        db: conn.db,
        llmClient: buildMockLlmClient(chunkCalls),
        chunkMaxPages: 2,
        chunkMaxChars: 10_000,
        lowConfidenceThreshold: 0.7,
      }
    );

    expect(outcome.duplicatePrevented).toBe(false);
    expect(outcome.job.status).toBe("COMPLETED");
    expect(outcome.job.totalPages).toBe(6);
    expect(outcome.job.totalChunks).toBe(3);
    expect(outcome.job.completedChunks).toBe(3);
    expect(chunkCalls).toHaveLength(3);

    // Verify typed domain tables populated accurately.
    const [factsRows, boqRows, structRows, schedRows] = await Promise.all([
      conn.db.select().from(extractedFacts),
      conn.db.select().from(extractedBoqItems),
      conn.db.select().from(extractedStructures),
      conn.db.select().from(extractedSchedules),
    ]);
    expect(factsRows.length).toBeGreaterThanOrEqual(10);
    expect(boqRows).toHaveLength(1);
    expect(boqRows[0].normalizedQuantity).toBe(125.5);
    expect(structRows).toHaveLength(1);
    expect(structRows[0].structureIdCode).toBe("BR-01");
    expect(schedRows).toHaveLength(1);
    expect(schedRows[0].activityName).toBe("Subgrade Earthwork");

    // Verify evidence mismatch -> NEEDS_REVIEW and low confidence -> LOW_CONFIDENCE.
    const listing = await listProjectExtractions(projectId, {}, { db: conn.db });
    const pkgItem = listing.results.find(
      (r) => r.fieldKey === "packageInformation"
    );
    expect(pkgItem?.extractionStatus).toBe("NEEDS_REVIEW");
    expect(pkgItem?.verificationStatus).toBe("SNIPPET_MISMATCH");

    const speedItem = listing.results.find((r) => r.fieldKey === "designSpeed");
    expect(speedItem?.extractionStatus).toBe("LOW_CONFIDENCE");
    expect(speedItem?.verificationStatus).toBe("VERIFIED");

    // Duplicate extraction without forceReextract returns existing completed job.
    const secondCalls: ExtractChunkParams[] = [];
    const duplicateCheck = await startDocumentExtraction(
      doc.id,
      {
        projectId,
        categories: [
          "PROJECT_METADATA",
          "HIGHWAY_ALIGNMENT",
          "BOQ_INFORMATION",
          "BRIDGES_STRUCTURES",
          "PAVEMENT_DESIGN",
          "GEOTECHNICAL_INFORMATION",
          "TECHNICAL_SCHEDULE",
        ],
      },
      {
        db: conn.db,
        llmClient: buildMockLlmClient(secondCalls),
        chunkMaxPages: 2,
      }
    );
    expect(duplicateCheck.duplicatePrevented).toBe(true);
    expect(duplicateCheck.job.id).toBe(outcome.job.id);
    expect(secondCalls).toHaveLength(0);

    // Human review: EDIT preserves original AI extraction and logs audit history.
    const costItem = listing.results.find(
      (r) => r.fieldKey === "estimatedProjectCost"
    )!;
    const edited = await reviewExtractionResult(
      costItem.id,
      {
        action: "EDITED",
        editedValue: "Rs. 1250.00 Cr",
        comment: "Updated per signed abstract sheet",
        reviewerIdentity: "senior-highway-engineer",
        projectId,
      },
      { db: conn.db }
    );
    expect(edited.result.reviewStatus).toBe("EDITED");
    expect(edited.result.extractedValue).toBe("Rs. 1240.50 Cr");
    expect(edited.result.reviewedValue).toBe("Rs. 1250.00 Cr");

    const approved = await reviewExtractionResult(
      pkgItem!.id,
      {
        action: "APPROVED",
        comment: "Verified manually against cover page",
        reviewerIdentity: "senior-highway-engineer",
        projectId,
      },
      { db: conn.db }
    );
    expect(approved.result.reviewStatus).toBe("APPROVED");

    const details = await getExtractionResultDetails(
      costItem.id,
      { projectId },
      { db: conn.db }
    );
    expect(details.evidenceReferences[0].verified).toBe(true);
    expect(details.reviewHistory).toHaveLength(1);
    expect(details.reviewHistory[0].action).toBe("EDITED");

    const historyRows = await conn.db.select().from(extractionReviewHistory);
    expect(historyRows).toHaveLength(2);

    const logs = await conn.db.select().from(auditLogs);
    expect(logs.some((l) => l.action === "EXTRACTION_EDITED")).toBe(true);
  });

  it("handles partial chunk failures gracefully and rejects documents with zero extractable text", async () => {
    const richPdf = await createRichMultiPageDprPdf();
    const [richDoc] = await uploadDocumentsToProject(
      {
        projectId,
        documentType: "MAIN_REPORT",
        files: [
          { name: "partial-fail.pdf", type: "application/pdf", buffer: richPdf },
        ],
      },
      docDeps()
    );
    await processDocumentById(richDoc.id, { projectId }, docDeps());

    const calls: ExtractChunkParams[] = [];
    const partial = await startDocumentExtraction(
      richDoc.id,
      { projectId, categories: ["PROJECT_METADATA", "BOQ_INFORMATION"] },
      {
        db: conn.db,
        llmClient: buildMockLlmClient(calls, { failOnSecondChunk: true }),
        chunkMaxPages: 2,
      }
    );

    expect(partial.job.status).toBe("COMPLETED_WITH_ERRORS");
    expect(partial.job.completedChunks).toBe(2);
    expect(partial.job.failedChunks).toBe(1);
    expect(partial.job.errorMessage).toContain("Simulated transient chunk failure");

    // Unsupported/unreadable scanned document with OCR disabled has zero extractable text.
    const scannedPdf = await createScannedImagePdf();
    const [scannedDoc] = await uploadDocumentsToProject(
      {
        projectId,
        documentType: "GAD",
        files: [
          { name: "scanned-gad.pdf", type: "application/pdf", buffer: scannedPdf },
        ],
      },
      docDeps()
    );
    await processDocumentById(scannedDoc.id, { projectId }, docDeps());

    await expect(
      startDocumentExtraction(
        scannedDoc.id,
        { projectId },
        { db: conn.db, llmClient: buildMockLlmClient([]) }
      )
    ).rejects.toThrow(ExtractionPreconditionError);
  });

  it("preserves partial COMPLETED_WITH_ERRORS results when retrying to a clean COMPLETED job and enforces idempotency thereafter", async () => {
    const richPdf = await createRichMultiPageDprPdf();
    const [richDoc] = await uploadDocumentsToProject(
      {
        projectId,
        documentType: "MAIN_REPORT",
        files: [
          { name: "retry-preserve.pdf", type: "application/pdf", buffer: richPdf },
        ],
      },
      docDeps()
    );
    await processDocumentById(richDoc.id, { projectId }, docDeps());

    const firstCalls: ExtractChunkParams[] = [];
    const partial = await startDocumentExtraction(
      richDoc.id,
      { projectId, categories: ["PROJECT_METADATA", "BOQ_INFORMATION"] },
      {
        db: conn.db,
        llmClient: buildMockLlmClient(firstCalls, { failOnSecondChunk: true }),
        chunkMaxPages: 2,
      }
    );
    expect(partial.job.status).toBe("COMPLETED_WITH_ERRORS");
    expect(partial.resultsCount).toBeGreaterThan(0);

    const retryCalls: ExtractChunkParams[] = [];
    const completed = await startDocumentExtraction(
      richDoc.id,
      { projectId, categories: ["PROJECT_METADATA", "BOQ_INFORMATION"] },
      {
        db: conn.db,
        llmClient: buildMockLlmClient(retryCalls),
        chunkMaxPages: 2,
      }
    );
    expect(completed.duplicatePrevented).toBe(false);
    expect(completed.job.status).toBe("COMPLETED");
    expect(completed.job.id).not.toBe(partial.job.id);

    // Prior partial job results remain intact in the database
    const priorDetails = await listProjectExtractions(
      projectId,
      { documentId: richDoc.id },
      { db: conn.db }
    );
    expect(
      priorDetails.results.some((r) => r.jobId === partial.job.id)
    ).toBe(true);
    expect(
      priorDetails.results.some((r) => r.jobId === completed.job.id)
    ).toBe(true);

    // Repeat call after COMPLETED returns duplicatePrevented: true with zero LLM calls
    const repeatCalls: ExtractChunkParams[] = [];
    const repeat = await startDocumentExtraction(
      richDoc.id,
      { projectId, categories: ["PROJECT_METADATA", "BOQ_INFORMATION"] },
      {
        db: conn.db,
        llmClient: buildMockLlmClient(repeatCalls),
        chunkMaxPages: 2,
      }
    );
    expect(repeat.duplicatePrevented).toBe(true);
    expect(repeat.job.id).toBe(completed.job.id);
    expect(repeatCalls).toHaveLength(0);
  });

  it("enforces sequential request pacing across chunks via GeminiExtractionClient maxRpm", async () => {
    const richPdf = await createRichMultiPageDprPdf();
    const [richDoc] = await uploadDocumentsToProject(
      {
        projectId,
        documentType: "MAIN_REPORT",
        files: [
          { name: "paced-extraction.pdf", type: "application/pdf", buffer: richPdf },
        ],
      },
      docDeps()
    );
    await processDocumentById(richDoc.id, { projectId }, docDeps());

    const callTimestamps: number[] = [];
    const pacedClient = new GeminiExtractionClient({
      apiKey: "test-key",
      maxRetries: 0,
      baseRetryDelayMs: 0,
      maxRpm: 1200, // 50ms minimum interval between sequential requests
      generateFn: async () => {
        callTimestamps.push(Date.now());
        return JSON.stringify({
          BOQ_INFORMATION: {
            items: [
              {
                extractedValue: {
                  itemNumber: "1.01",
                  morthSpecRef: "301.1",
                  description: "Clearing and Grubbing",
                  unit: "Ha",
                  quantity: 125.5,
                  rate: 45200,
                  amount: 5672600,
                },
                sourceDocumentId: richDoc.id,
                sourcePageNumber: 2,
                evidenceSnippet:
                  "Item 1.01 MoRTH 301.1 Clearing and Grubbing Unit Ha Qty 125.50 Rate 45200 Amount 5672600",
                confidence: 0.95,
                extractionStatus: "EXTRACTED",
              },
            ],
          },
        });
      },
    });

    const res = await startDocumentExtraction(
      richDoc.id,
      { projectId, categories: ["BOQ_INFORMATION"] },
      { db: conn.db, llmClient: pacedClient, chunkMaxPages: 2 }
    );

    expect(res.job.status).toBe("COMPLETED");
    expect(callTimestamps).toHaveLength(3);
    expect(callTimestamps[1] - callTimestamps[0]).toBeGreaterThanOrEqual(40);
    expect(callTimestamps[2] - callTimestamps[1]).toBeGreaterThanOrEqual(40);
  });

  it("circuit breaker aborts remaining chunks on confirmed quota exhaustion and consecutive 429 threshold", async () => {
    const richPdf = await createRichMultiPageDprPdf();
    const [richDoc] = await uploadDocumentsToProject(
      {
        projectId,
        documentType: "MAIN_REPORT",
        files: [
          { name: "circuit-breaker.pdf", type: "application/pdf", buffer: richPdf },
        ],
      },
      docDeps()
    );
    await processDocumentById(richDoc.id, { projectId }, docDeps());

    let quotaCalls = 0;
    const quotaClient: ExtractionLlmClient = {
      modelName: "gemini-2.5-flash",
      async extractChunk() {
        quotaCalls += 1;
        throw new GeminiRateLimitError("Daily quota exhausted", {
          isQuotaExhausted: true,
          quotaMetric: "generate_requests_per_model_per_day",
        });
      },
    };

    await expect(
      startDocumentExtraction(
        richDoc.id,
        { projectId, categories: ["PROJECT_METADATA"] },
        { db: conn.db, llmClient: quotaClient, chunkMaxPages: 2 }
      )
    ).rejects.toBeInstanceOf(GeminiRateLimitError);
    expect(quotaCalls).toBe(1);

    let consecutiveCalls = 0;
    const thresholdClient: ExtractionLlmClient = {
      modelName: "gemini-2.5-flash",
      async extractChunk() {
        consecutiveCalls += 1;
        throw new GeminiRateLimitError("Transient 429", {
          isQuotaExhausted: false,
        });
      },
    };

    await expect(
      startDocumentExtraction(
        richDoc.id,
        { projectId, categories: ["PROJECT_METADATA"] },
        {
          db: conn.db,
          llmClient: thresholdClient,
          chunkMaxPages: 2,
          consecutive429AbortThreshold: 2,
        }
      )
    ).rejects.toBeInstanceOf(GeminiRateLimitError);
    expect(consecutiveCalls).toBe(2);

    const logs = await conn.db.select().from(auditLogs);
    const abortLog = logs.find((l) => l.action === "EXTRACTION_JOB_FAILED");
    expect(abortLog).toBeDefined();
    expect(abortLog?.metadataJson).toContain('"abortedEarly":true');
  });

  it("preserves partial successful extraction results when circuit breaker aborts later chunks", async () => {
    const richPdf = await createRichMultiPageDprPdf();
    const [richDoc] = await uploadDocumentsToProject(
      {
        projectId,
        documentType: "MAIN_REPORT",
        files: [
          { name: "partial-429-abort.pdf", type: "application/pdf", buffer: richPdf },
        ],
      },
      docDeps()
    );
    await processDocumentById(richDoc.id, { projectId }, docDeps());

    let calls = 0;
    const partialClient: ExtractionLlmClient = {
      modelName: "gemini-2.5-flash",
      async extractChunk(params) {
        calls += 1;
        if (params.chunk.chunkIndex === 0) {
          return {
            modelName: "gemini-2.5-flash",
            promptVersion: PROMPT_VERSION,
            schemaVersion: SCHEMA_VERSION,
            rawText: "{}",
            parsed: {
              BOQ_INFORMATION: {
                items: [
                  {
                    extractedValue: {
                      itemNumber: "1.01",
                      morthSpecRef: "301.1",
                      description: "Clearing and Grubbing",
                      unit: "Ha",
                      quantity: 125.5,
                      rate: 45200,
                      amount: 5672600,
                    },
                    sourceDocumentId: richDoc.id,
                    sourcePageNumber: 2,
                    evidenceSnippet:
                      "Item 1.01 MoRTH 301.1 Clearing and Grubbing Unit Ha Qty 125.50 Rate 45200 Amount 5672600",
                    confidence: 0.95,
                    extractionStatus: "EXTRACTED",
                  },
                ],
              },
            },
          };
        }
        throw new GeminiRateLimitError("Rate limited on later chunk", {
          isQuotaExhausted: false,
        });
      },
    };

    const res = await startDocumentExtraction(
      richDoc.id,
      { projectId, categories: ["BOQ_INFORMATION"] },
      {
        db: conn.db,
        llmClient: partialClient,
        chunkMaxPages: 2,
        consecutive429AbortThreshold: 1,
      }
    );

    expect(calls).toBe(2);
    expect(res.job.status).toBe("COMPLETED_WITH_ERRORS");
    expect(res.job.completedChunks).toBe(1);
    expect(res.job.failedChunks).toBe(2);
    expect(res.resultsCount).toBeGreaterThan(0);

    const listed = await listProjectExtractions(
      projectId,
      { documentId: richDoc.id },
      { db: conn.db }
    );
    expect(listed.results.some((r) => r.jobId === res.job.id)).toBe(true);
  });

  it("supports chunk selection, request budget hard-stop, empty-result chunk tracking, multi-day resume, and signature mismatch rejection", async () => {
    const richPdf = await createRichMultiPageDprPdf();
    const [richDoc] = await uploadDocumentsToProject(
      {
        projectId,
        documentType: "MAIN_REPORT",
        files: [
          { name: "resume-multi-day.pdf", type: "application/pdf", buffer: richPdf },
        ],
      },
      docDeps()
    );
    await processDocumentById(richDoc.id, { projectId }, docDeps());

    // 1. Chunk selection: process only chunk 0
    const selectedCalls: number[] = [];
    const subsetClient: ExtractionLlmClient = {
      modelName: "gemini-2.5-flash",
      async extractChunk(params) {
        selectedCalls.push(params.chunk.chunkIndex);
        return {
          modelName: "gemini-2.5-flash",
          promptVersion: PROMPT_VERSION,
          schemaVersion: SCHEMA_VERSION,
          rawText: "{}",
          parsed: { BOQ_INFORMATION: { items: [] } },
        };
      },
    };
    const subsetRes = await startDocumentExtraction(
      richDoc.id,
      {
        projectId,
        categories: ["BOQ_INFORMATION"],
        chunkRange: { startIndex: 0, endIndex: 0 },
      },
      { db: conn.db, llmClient: subsetClient, chunkMaxPages: 2 }
    );
    expect(selectedCalls).toEqual([0]);
    expect(subsetRes.job.status).toBe("COMPLETED_WITH_ERRORS");

    // 2. Budget hard-stop: maxRequestsPerRun=2 on 3-chunk PDF
    // Chunk 0 returns 1 BOQ item, Chunk 1 returns 0 items (empty), Chunk 2 hits budget
    const run1Calls: number[] = [];
    const budgetClient = new GeminiExtractionClient({
      apiKey: "test-key",
      maxRetries: 0,
      baseRetryDelayMs: 0,
      maxRpm: 0,
      maxRequests: 2,
      generateFn: async (prompt) => {
        if (prompt.includes("BOQ INFORMATION")) {
          run1Calls.push(0);
          return JSON.stringify({
            BOQ_INFORMATION: {
              items: [
                {
                  extractedValue: {
                    itemNumber: "1.01",
                    morthSpecRef: "301.1",
                    description: "Clearing and Grubbing",
                    unit: "Ha",
                    quantity: 125.5,
                    rate: 45200,
                    amount: 5672600,
                  },
                  sourceDocumentId: richDoc.id,
                  sourcePageNumber: 2,
                  evidenceSnippet:
                    "Item 1.01 MoRTH 301.1 Clearing and Grubbing Unit Ha Qty 125.50 Rate 45200 Amount 5672600",
                  confidence: 0.95,
                  extractionStatus: "EXTRACTED",
                },
              ],
            },
          });
        }
        run1Calls.push(1);
        return JSON.stringify({ BOQ_INFORMATION: { items: [] } });
      },
    });

    const run1 = await startDocumentExtraction(
      richDoc.id,
      {
        projectId,
        categories: ["BOQ_INFORMATION"],
        maxRequestsPerRun: 2,
      },
      { db: conn.db, llmClient: budgetClient, chunkMaxPages: 2 }
    );
    expect(run1Calls).toHaveLength(2);
    expect(run1.job.status).toBe("COMPLETED_WITH_ERRORS");
    expect(run1.job.completedChunks).toBe(2);
    expect(run1.job.failedChunks).toBe(1);
    expect(run1.resultsCount).toBe(1);

    // 3. Resume from run1: skips both chunk 0 (non-empty) and chunk 1 (empty), processes only chunk 2
    const run2Calls: number[] = [];
    const resumeClient: ExtractionLlmClient = {
      modelName: "gemini-2.5-flash",
      async extractChunk(params) {
        run2Calls.push(params.chunk.chunkIndex);
        return {
          modelName: "gemini-2.5-flash",
          promptVersion: PROMPT_VERSION,
          schemaVersion: SCHEMA_VERSION,
          rawText: "{}",
          parsed: { BOQ_INFORMATION: { items: [] } },
        };
      },
    };
    const run2 = await startDocumentExtraction(
      richDoc.id,
      {
        projectId,
        categories: ["BOQ_INFORMATION"],
        resumeFromJobIds: [run1.job.id],
      },
      { db: conn.db, llmClient: resumeClient, chunkMaxPages: 2 }
    );
    expect(run2Calls).toEqual([2]);
    expect(run2.job.status).toBe("COMPLETED");

    // 4. Chunk-signature mismatch rejection (different chunkMaxPages)
    await expect(
      startDocumentExtraction(
        richDoc.id,
        {
          projectId,
          categories: ["BOQ_INFORMATION"],
          resumeFromJobIds: [run1.job.id],
        },
        { db: conn.db, llmClient: resumeClient, chunkMaxPages: 1 }
      )
    ).rejects.toBeInstanceOf(ChunkSignatureMismatchError);

    // 5. Rejects zero/negative/invalid maxRequestsPerRun safely
    for (const invalidBudget of [0, -2, Number.NaN]) {
      await expect(
        startDocumentExtraction(
          richDoc.id,
          {
            projectId,
            categories: ["BOQ_INFORMATION"],
            maxRequestsPerRun: invalidBudget,
          },
          { db: conn.db, llmClient: resumeClient, chunkMaxPages: 2 }
        )
      ).rejects.toBeInstanceOf(ExtractionPreconditionError);
    }
  });
});
