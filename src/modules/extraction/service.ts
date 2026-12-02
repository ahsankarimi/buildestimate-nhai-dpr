import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { getDb, type AppDatabase } from "@/db";
import {
  auditLogs,
  documents,
  evidenceReferences,
  extractedBoqItems,
  extractedFacts,
  extractedSchedules,
  extractedStructures,
  extractionJobs,
  extractionResults,
  extractionReviewHistory,
  pages,
  projects,
  type DocumentRecord,
  type ExtractionCategory,
  type ExtractionJobRecord,
  type ExtractionResultRecord,
  type ExtractionReviewHistoryRecord,
  type FactCategory,
  type PageRecord,
} from "@/db/schema";
import { getEnv } from "@/lib/env";
import { buildExtractionChunks } from "./chunker";
import { classifyDocumentForExtraction } from "./classifier";
import {
  GeminiConfigurationError,
  GeminiExtractionClient,
  GeminiRateLimitError,
  GeminiRequestBudgetExceededError,
  type ExtractionLlmClient,
} from "./gemini-client";
import { flattenChunkExtraction } from "./mapper";
import {
  parseNumericFromString,
  PROMPT_VERSION,
  SCHEMA_VERSION,
  type BoqItemPayload,
  type BridgeStructurePayload,
  type GeotechnicalPayload,
  type PavementDesignPayload,
  type TechnicalSchedulePayload,
} from "./schemas";
import {
  verifyExtractionCandidate,
  type VerifiedExtractionItem,
} from "./verifier";

export class ExtractionDocumentNotFoundError extends Error {
  constructor(documentId: string) {
    super(`DPR document "${documentId}" was not found.`);
    this.name = "ExtractionDocumentNotFoundError";
  }
}

export class ExtractionProjectNotFoundError extends Error {
  constructor(projectId: string) {
    super(`DPR project "${projectId}" was not found.`);
    this.name = "ExtractionProjectNotFoundError";
  }
}

export class ExtractionJobNotFoundError extends Error {
  constructor(jobId: string) {
    super(`Extraction job "${jobId}" was not found.`);
    this.name = "ExtractionJobNotFoundError";
  }
}

export class ExtractionResultNotFoundError extends Error {
  constructor(resultId: string) {
    super(`Extraction result "${resultId}" was not found.`);
    this.name = "ExtractionResultNotFoundError";
  }
}

export class ExtractionPreconditionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExtractionPreconditionError";
  }
}

export class ChunkSignatureMismatchError extends ExtractionPreconditionError {
  constructor(message: string) {
    super(message);
    this.name = "ChunkSignatureMismatchError";
  }
}

export class ExtractionInProgressError extends Error {
  readonly existingJobId: string;

  constructor(existingJobId: string) {
    super(
      `An extraction job ("${existingJobId}") is already running for this document.`
    );
    this.name = "ExtractionInProgressError";
    this.existingJobId = existingJobId;
  }
}

export interface ExtractionServiceDeps {
  db?: AppDatabase;
  llmClient?: ExtractionLlmClient;
  chunkMaxPages?: number;
  chunkMaxChars?: number;
  lowConfidenceThreshold?: number;
  consecutive429AbortThreshold?: number;
}

export interface ExtractionJobDto {
  id: string;
  projectId: string;
  documentId: string;
  documentClassification: string;
  targetCategories: ExtractionCategory[];
  status: ExtractionJobRecord["status"];
  modelName: string;
  promptVersion: string;
  schemaVersion: string;
  totalPages: number;
  totalChunks: number;
  completedChunks: number;
  failedChunks: number;
  chunkMaxPages: number;
  chunkMaxChars: number;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExtractionResultDto {
  id: string;
  jobId: string;
  projectId: string;
  documentId: string;
  category: ExtractionCategory;
  fieldKey: string;
  itemLabel: string;
  extractedValue: unknown;
  normalizedValue: Record<string, unknown> | null;
  reviewedValue: unknown;
  sourcePageNumber: number | null;
  evidenceSnippet: string | null;
  confidence: number;
  extractionStatus: ExtractionResultRecord["extractionStatus"];
  verificationStatus: ExtractionResultRecord["verificationStatus"];
  verificationNote: string | null;
  reviewStatus: ExtractionResultRecord["reviewStatus"];
  reviewerComment: string | null;
  reviewerIdentity: string | null;
  reviewedAt: string | null;
  modelName: string;
  promptVersion: string;
  schemaVersion: string;
  createdAt: string;
  updatedAt: string;
}

function parseJsonSafe<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function toExtractionJobDto(record: ExtractionJobRecord): ExtractionJobDto {
  return {
    id: record.id,
    projectId: record.projectId,
    documentId: record.documentId,
    documentClassification: record.documentClassification,
    targetCategories:
      parseJsonSafe<ExtractionCategory[]>(record.targetCategoriesJson) ?? [],
    status: record.status,
    modelName: record.modelName,
    promptVersion: record.promptVersion,
    schemaVersion: record.schemaVersion,
    totalPages: record.totalPages,
    totalChunks: record.totalChunks,
    completedChunks: record.completedChunks,
    failedChunks: record.failedChunks,
    chunkMaxPages: record.chunkMaxPages,
    chunkMaxChars: record.chunkMaxChars,
    errorMessage: record.errorMessage,
    startedAt: record.startedAt,
    completedAt: record.completedAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function toExtractionResultDto(
  record: ExtractionResultRecord
): ExtractionResultDto {
  return {
    id: record.id,
    jobId: record.jobId,
    projectId: record.projectId,
    documentId: record.documentId,
    category: record.category,
    fieldKey: record.fieldKey,
    itemLabel: record.itemLabel,
    extractedValue: parseJsonSafe<unknown>(record.extractedValueJson),
    normalizedValue: parseJsonSafe<Record<string, unknown>>(
      record.normalizedValueJson
    ),
    reviewedValue: parseJsonSafe<unknown>(record.reviewedValueJson),
    sourcePageNumber: record.sourcePageNumber,
    evidenceSnippet: record.evidenceSnippet,
    confidence: record.confidence,
    extractionStatus: record.extractionStatus,
    verificationStatus: record.verificationStatus,
    verificationNote: record.verificationNote,
    reviewStatus: record.reviewStatus,
    reviewerComment: record.reviewerComment,
    reviewerIdentity: record.reviewerIdentity,
    reviewedAt: record.reviewedAt,
    modelName: record.modelName,
    promptVersion: record.promptVersion,
    schemaVersion: record.schemaVersion,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function chooseBetterVerifiedItem(
  existing: VerifiedExtractionItem,
  incoming: VerifiedExtractionItem
): VerifiedExtractionItem {
  const rank = (item: VerifiedExtractionItem): number => {
    if (item.extractionStatus === "NOT_FOUND") return 0;
    if (item.verificationStatus === "VERIFIED" && item.extractionStatus === "EXTRACTED") {
      return 4;
    }
    if (item.verificationStatus === "VERIFIED") return 3;
    return 2;
  };

  const existingRank = rank(existing);
  const incomingRank = rank(incoming);
  if (incomingRank > existingRank) return incoming;
  if (incomingRank === existingRank && incoming.confidence > existing.confidence) {
    return incoming;
  }
  return existing;
}

function mapCategoryToFactCategory(category: ExtractionCategory): FactCategory {
  switch (category) {
    case "HIGHWAY_ALIGNMENT":
      return "ALIGNMENT";
    case "PAVEMENT_DESIGN":
      return "PAVEMENT";
    case "GEOTECHNICAL_INFORMATION":
      return "OTHER";
    case "PROJECT_METADATA":
      return "OTHER";
    default:
      return "OTHER";
  }
}

function formatFactValueString(value: unknown): string {
  if (value === null || value === undefined) return "NOT_FOUND";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

async function getDocumentForExtraction(
  documentId: string,
  db: AppDatabase,
  projectId?: string
): Promise<DocumentRecord> {
  const condition = projectId
    ? and(eq(documents.id, documentId), eq(documents.projectId, projectId))
    : eq(documents.id, documentId);

  const rows = await db.select().from(documents).where(condition).limit(1);
  if (rows.length === 0) {
    throw new ExtractionDocumentNotFoundError(documentId);
  }
  return rows[0];
}

export interface ExtractionChunkRange {
  startIndex: number;
  endIndex: number;
}

interface ExtractionChunkSignature {
  totalChunks: number;
  chunkMaxPages: number;
  chunkMaxChars: number;
  contentHash: string;
  modelName: string;
  schemaVersion: string;
}

export async function startDocumentExtraction(
  documentId: string,
  options: {
    projectId?: string;
    categories?: ExtractionCategory[];
    forceReextract?: boolean;
    chunkRange?: ExtractionChunkRange;
    chunkIndices?: number[];
    resumeFromJobIds?: string[];
    maxRequestsPerRun?: number;
  } = {},
  deps: ExtractionServiceDeps = {}
): Promise<{
  job: ExtractionJobDto;
  duplicatePrevented: boolean;
  skippedPageNumbers: number[];
  resultsCount: number;
}> {
  const db = deps.db ?? getDb();
  const env = getEnv();
  const maxRequestsPerRun =
    options.maxRequestsPerRun ?? env.EXTRACTION_MAX_REQUESTS_PER_RUN;
  if (
    !Number.isInteger(maxRequestsPerRun) ||
    maxRequestsPerRun < 1 ||
    maxRequestsPerRun > 500
  ) {
    throw new ExtractionPreconditionError(
      `Invalid maxRequestsPerRun budget (${String(maxRequestsPerRun)}). Must be an integer between 1 and 500.`
    );
  }
  const llmClient =
    deps.llmClient ??
    new GeminiExtractionClient({
      maxRequests: maxRequestsPerRun,
    });
  const chunkMaxPages = deps.chunkMaxPages ?? env.EXTRACTION_CHUNK_MAX_PAGES;
  const chunkMaxChars = deps.chunkMaxChars ?? env.EXTRACTION_CHUNK_MAX_CHARS;
  const lowConfidenceThreshold =
    deps.lowConfidenceThreshold ?? env.EXTRACTION_LOW_CONFIDENCE_THRESHOLD;
  const consecutive429AbortThreshold =
    deps.consecutive429AbortThreshold ??
    env.EXTRACTION_CONSECUTIVE_429_ABORT_THRESHOLD;

  const doc = await getDocumentForExtraction(
    documentId,
    db,
    options.projectId
  );

  if (doc.ingestionStatus !== "PARSED") {
    throw new ExtractionPreconditionError(
      `Document "${doc.fileName}" has status "${doc.ingestionStatus}". Run Module 2 PDF processing before AI extraction.`
    );
  }

  const docPages = await db
    .select()
    .from(pages)
    .where(eq(pages.documentId, doc.id))
    .orderBy(asc(pages.pageNumber));

  if (docPages.length === 0) {
    throw new ExtractionPreconditionError(
      `Document "${doc.fileName}" has no processed pages available for extraction.`
    );
  }

  const classification = classifyDocumentForExtraction(
    doc.documentType,
    docPages
  );
  const targetCategories =
    options.categories && options.categories.length > 0
      ? options.categories
      : classification.recommendedCategories;

  const { chunks, skippedPageNumbers } = buildExtractionChunks(docPages, {
    maxPages: chunkMaxPages,
    maxChars: chunkMaxChars,
  });

  if (chunks.length === 0) {
    throw new ExtractionPreconditionError(
      `Document "${doc.fileName}" contains no extractable digital or OCR text across its ${docPages.length} page(s).`
    );
  }

  const categoriesSignature = [...targetCategories].sort().join(",");
  const contentHash = createHash("sha256")
    .update(`${doc.sha256Checksum}:${categoriesSignature}`)
    .digest("hex");

  const chunkSignature: ExtractionChunkSignature = {
    totalChunks: chunks.length,
    chunkMaxPages,
    chunkMaxChars,
    contentHash,
    modelName: llmClient.modelName,
    schemaVersion: SCHEMA_VERSION,
  };

  // Validate chunk selection options if provided.
  let selectedChunkIndicesSet: Set<number> | null = null;
  if (options.chunkRange) {
    const { startIndex, endIndex } = options.chunkRange;
    if (
      !Number.isInteger(startIndex) ||
      !Number.isInteger(endIndex) ||
      startIndex < 0 ||
      endIndex < startIndex ||
      endIndex >= chunks.length
    ) {
      throw new ExtractionPreconditionError(
        `Invalid chunkRange [${startIndex}, ${endIndex}] for document with ${chunks.length} chunk(s).`
      );
    }
    selectedChunkIndicesSet = new Set<number>();
    for (let idx = startIndex; idx <= endIndex; idx++) {
      selectedChunkIndicesSet.add(idx);
    }
  }
  if (options.chunkIndices && options.chunkIndices.length > 0) {
    const idxSet = selectedChunkIndicesSet ?? new Set<number>();
    for (const idx of options.chunkIndices) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= chunks.length) {
        throw new ExtractionPreconditionError(
          `Invalid chunkIndex ${idx} for document with ${chunks.length} chunk(s).`
        );
      }
      idxSet.add(idx);
    }
    selectedChunkIndicesSet = idxSet;
  }

  // Validate and load completed chunk indices from prior jobs when resuming.
  const priorCompletedSet = new Set<number>();
  if (options.resumeFromJobIds && options.resumeFromJobIds.length > 0) {
    const priorLogs = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.projectId, doc.projectId),
          eq(auditLogs.entityType, "extraction_job"),
          inArray(auditLogs.entityId, options.resumeFromJobIds)
        )
      );

    const logByJobId = new Map(priorLogs.map((l) => [l.entityId, l]));
    for (const priorJobId of options.resumeFromJobIds) {
      const log = logByJobId.get(priorJobId);
      if (!log) {
        throw new ChunkSignatureMismatchError(
          `Cannot resume from job "${priorJobId}": audit log metadata not found.`
        );
      }
      const meta = parseJsonSafe<Record<string, unknown>>(log.metadataJson);
      const sig =
        meta && meta.chunkSignature && typeof meta.chunkSignature === "object"
          ? (meta.chunkSignature as Record<string, unknown>)
          : null;
      if (
        !meta ||
        meta.documentId !== doc.id ||
        !sig ||
        sig.totalChunks !== chunkSignature.totalChunks ||
        sig.chunkMaxPages !== chunkSignature.chunkMaxPages ||
        sig.chunkMaxChars !== chunkSignature.chunkMaxChars ||
        sig.contentHash !== chunkSignature.contentHash ||
        sig.modelName !== chunkSignature.modelName ||
        sig.schemaVersion !== chunkSignature.schemaVersion
      ) {
        throw new ChunkSignatureMismatchError(
          `Cannot resume from job "${priorJobId}": chunk signature mismatch (document content, chunk settings, model, or schema version changed).`
        );
      }
      if (Array.isArray(meta.completedChunkIndices)) {
        for (const idx of meta.completedChunkIndices) {
          if (typeof idx === "number" && Number.isInteger(idx)) {
            priorCompletedSet.add(idx);
          }
        }
      }
    }
  }

  const isPartialSelection =
    selectedChunkIndicesSet !== null || priorCompletedSet.size > 0;

  // Prevent concurrent extraction jobs on the same document.
  const runningJobs = await db
    .select()
    .from(extractionJobs)
    .where(
      and(
        eq(extractionJobs.documentId, doc.id),
        inArray(extractionJobs.status, ["QUEUED", "RUNNING"])
      )
    )
    .limit(1);

  if (runningJobs.length > 0) {
    throw new ExtractionInProgressError(runningJobs[0].id);
  }

  // Prevent duplicate extraction for identical document content + model + schema + categories.
  if (!options.forceReextract && !isPartialSelection) {
    const existingCompleted = await db
      .select()
      .from(extractionJobs)
      .where(
        and(
          eq(extractionJobs.documentId, doc.id),
          eq(extractionJobs.contentHash, contentHash),
          eq(extractionJobs.modelName, llmClient.modelName),
          eq(extractionJobs.schemaVersion, SCHEMA_VERSION),
          eq(extractionJobs.status, "COMPLETED")
        )
      )
      .orderBy(desc(extractionJobs.createdAt))
      .limit(1);

    if (existingCompleted.length > 0) {
      const countRow = await db
        .select({ count: sql<number>`count(*)` })
        .from(extractionResults)
        .where(eq(extractionResults.jobId, existingCompleted[0].id));

      return {
        job: toExtractionJobDto(existingCompleted[0]),
        duplicatePrevented: true,
        skippedPageNumbers,
        resultsCount: Number(countRow[0]?.count ?? 0),
      };
    }
  }

  const jobId = randomUUID();
  const startedAt = new Date().toISOString();

  await db.insert(extractionJobs).values({
    id: jobId,
    projectId: doc.projectId,
    documentId: doc.id,
    documentClassification: classification.classificationLabel,
    targetCategoriesJson: JSON.stringify(targetCategories),
    status: "RUNNING",
    modelName: llmClient.modelName,
    promptVersion: PROMPT_VERSION,
    schemaVersion: SCHEMA_VERSION,
    totalPages: docPages.length,
    totalChunks: chunks.length,
    completedChunks: 0,
    failedChunks: 0,
    chunkMaxPages,
    chunkMaxChars,
    contentHash,
    startedAt,
    createdAt: startedAt,
    updatedAt: startedAt,
  });

  const pagesByNumber = new Map<number, PageRecord>(
    docPages.map((page) => [page.pageNumber, page])
  );

  const selectedChunks = selectedChunkIndicesSet
    ? chunks.filter((c) => selectedChunkIndicesSet!.has(c.chunkIndex))
    : chunks;
  const skippedByResumeIndices: number[] = [];
  const pendingChunks = selectedChunks.filter((c) => {
    if (priorCompletedSet.has(c.chunkIndex)) {
      skippedByResumeIndices.push(c.chunkIndex);
      return false;
    }
    return true;
  });

  const aggregatedByDedupKey = new Map<string, VerifiedExtractionItem>();
  const chunkErrors: string[] = [];
  const chunkErrorObjects: Error[] = [];
  const completedChunkIndices: number[] = [];
  const failedChunkIndices: number[] = [];
  let completedChunks = 0;
  let failedChunks = 0;
  let serviceRequestsAttempted = 0;
  let consecutive429s = 0;
  let abortedEarly = false;
  let abortReason: string | null = null;
  let lastQuotaMetric: string | null = null;

  for (let pendingIdx = 0; pendingIdx < pendingChunks.length; pendingIdx++) {
    const chunk = pendingChunks[pendingIdx];
    let shouldAbortLoop = false;

    try {
      const usedSoFar =
        llmClient.getRequestsUsed?.() ?? serviceRequestsAttempted;
      if (usedSoFar >= maxRequestsPerRun) {
        throw new GeminiRequestBudgetExceededError(
          usedSoFar,
          maxRequestsPerRun
        );
      }
      serviceRequestsAttempted += 1;

      const output = await llmClient.extractChunk({
        documentId: doc.id,
        fileName: doc.fileName,
        documentClassification: classification.classificationLabel,
        categories: targetCategories,
        chunk,
      });

      const candidates = flattenChunkExtraction(
        output.parsed,
        targetCategories
      );

      for (const candidate of candidates) {
        const verified = verifyExtractionCandidate(candidate, {
          actualDocumentId: doc.id,
          pagesByNumber,
          lowConfidenceThreshold,
        });

        const existing = aggregatedByDedupKey.get(verified.dedupKey);
        if (existing) {
          aggregatedByDedupKey.set(
            verified.dedupKey,
            chooseBetterVerifiedItem(existing, verified)
          );
        } else {
          aggregatedByDedupKey.set(verified.dedupKey, verified);
        }
      }

      completedChunks += 1;
      completedChunkIndices.push(chunk.chunkIndex);
      consecutive429s = 0;
    } catch (error) {
      if (error instanceof GeminiRequestBudgetExceededError) {
        abortedEarly = true;
        abortReason = "REQUEST_BUDGET_REACHED";
        const remainingChunks = pendingChunks.slice(pendingIdx);
        for (const rem of remainingChunks) {
          failedChunkIndices.push(rem.chunkIndex);
        }
        failedChunks += remainingChunks.length;
        chunkErrors.push(
          `Stopped before chunk ${chunk.chunkIndex + 1} (pages ${chunk.pageStart}-${chunk.pageEnd}): ${error.message}`
        );
        chunkErrorObjects.push(error);
        shouldAbortLoop = true;
      } else {
        failedChunks += 1;
        failedChunkIndices.push(chunk.chunkIndex);
        const errObj =
          error instanceof Error ? error : new Error("Unknown chunk failure.");
        chunkErrorObjects.push(errObj);
        chunkErrors.push(
          `Chunk ${chunk.chunkIndex + 1} (pages ${chunk.pageStart}-${chunk.pageEnd}): ${errObj.message}`
        );

        if (error instanceof GeminiConfigurationError) {
          await db
            .update(extractionJobs)
            .set({
              status: "FAILED",
              completedChunks,
              failedChunks,
              errorMessage: errObj.message,
              completedAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            })
            .where(eq(extractionJobs.id, jobId));
          throw error;
        }

        if (error instanceof GeminiRateLimitError) {
          consecutive429s += 1;
          if (error.quotaMetric) {
            lastQuotaMetric = error.quotaMetric;
          }
          if (
            error.isQuotaExhausted ||
            consecutive429s >= consecutive429AbortThreshold
          ) {
            abortedEarly = true;
            abortReason = error.isQuotaExhausted
              ? "QUOTA_EXHAUSTED"
              : "CONSECUTIVE_429_THRESHOLD";
            const remainingChunks = pendingChunks.slice(pendingIdx + 1);
            if (remainingChunks.length > 0) {
              for (const rem of remainingChunks) {
                failedChunkIndices.push(rem.chunkIndex);
              }
              failedChunks += remainingChunks.length;
              chunkErrors.push(
                `Aborted remaining ${remainingChunks.length} chunk(s) due to ${abortReason}.`
              );
            }
            shouldAbortLoop = true;
          }
        } else {
          consecutive429s = 0;
        }
      }
    }

    await db
      .update(extractionJobs)
      .set({
        completedChunks,
        failedChunks,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(extractionJobs.id, jobId));

    if (shouldAbortLoop) {
      break;
    }
  }

  const completedAt = new Date().toISOString();
  const verifiedItems = Array.from(aggregatedByDedupKey.values());
  const totalCoveredChunks = new Set([
    ...priorCompletedSet,
    ...completedChunkIndices,
  ]).size;

  const finalStatus: ExtractionJobRecord["status"] =
    completedChunks === 0 && failedChunks > 0
      ? "FAILED"
      : failedChunks > 0 || totalCoveredChunks < chunks.length
        ? "COMPLETED_WITH_ERRORS"
        : "COMPLETED";

  const errorMessage =
    chunkErrors.length > 0 ? chunkErrors.join(" | ").slice(0, 2000) : null;

  const updatedJob = await db.transaction(async (tx) => {
    for (const item of verifiedItems) {
      const resultId = randomUUID();
      await tx.insert(extractionResults).values({
        id: resultId,
        jobId,
        projectId: doc.projectId,
        documentId: doc.id,
        category: item.category,
        fieldKey: item.fieldKey,
        itemLabel: item.itemLabel,
        extractedValueJson: JSON.stringify(item.extractedValue),
        normalizedValueJson: item.normalizedValue
          ? JSON.stringify(item.normalizedValue)
          : null,
        rawModelOutputJson: JSON.stringify(item.rawModelOutput),
        sourcePageNumber: item.sourcePageNumber,
        evidenceSnippet: item.evidenceSnippet,
        confidence: item.confidence,
        extractionStatus: item.extractionStatus,
        verificationStatus: item.verificationStatus,
        verificationNote: item.verificationNote,
        reviewStatus: "PENDING_REVIEW",
        modelName: llmClient.modelName,
        promptVersion: PROMPT_VERSION,
        schemaVersion: SCHEMA_VERSION,
        dedupKey: item.dedupKey,
        createdAt: completedAt,
        updatedAt: completedAt,
      });

      await tx.insert(evidenceReferences).values({
        id: randomUUID(),
        extractionResultId: resultId,
        documentId: doc.id,
        pageId: item.pageId,
        pageNumber: item.sourcePageNumber,
        evidenceSnippet: item.evidenceSnippet,
        verified: item.verified,
        verificationMethod: item.verificationMethod,
        matchOffset: item.matchOffset,
        createdAt: completedAt,
      });

      if (item.extractionStatus === "NOT_FOUND" || item.extractedValue === null) {
        continue;
      }

      if (
        item.category === "PROJECT_METADATA" ||
        item.category === "HIGHWAY_ALIGNMENT" ||
        item.category === "PAVEMENT_DESIGN" ||
        item.category === "GEOTECHNICAL_INFORMATION"
      ) {
        let factValue = formatFactValueString(item.extractedValue);
        let unit: string | null = null;
        let numericValue: number | null = null;

        if (item.category === "PAVEMENT_DESIGN") {
          const p = item.extractedValue as PavementDesignPayload;
          factValue = [
            p.pavementLayer,
            p.material,
            p.layerThickness,
            p.cbrValues ? `CBR: ${p.cbrValues}` : null,
            p.designParameters,
          ]
            .filter(Boolean)
            .join(" | ");
        } else if (item.category === "GEOTECHNICAL_INFORMATION") {
          const g = item.extractedValue as GeotechnicalPayload;
          factValue = [
            g.boreholeInformation,
            g.soilType,
            g.groundwaterLevel ? `GWL: ${g.groundwaterLevel}` : null,
            g.cbr ? `CBR: ${g.cbr}` : null,
            g.soilInvestigationResults,
            g.laboratoryTestResults,
          ]
            .filter(Boolean)
            .join(" | ");
        } else if (
          item.normalizedValue &&
          typeof item.normalizedValue.numericValue === "number"
        ) {
          numericValue = item.normalizedValue.numericValue;
          unit =
            typeof item.normalizedValue.unit === "string"
              ? item.normalizedValue.unit
              : null;
        }

        await tx.insert(extractedFacts).values({
          id: randomUUID(),
          projectId: doc.projectId,
          documentId: doc.id,
          pageId: item.pageId,
          jobId,
          extractionResultId: resultId,
          factCategory: mapCategoryToFactCategory(item.category),
          factKey: item.fieldKey,
          factValue,
          numericValue,
          unit,
          sourcePageNumber: item.sourcePageNumber,
          extractionStatus: item.extractionStatus,
          reviewStatus: "PENDING_REVIEW",
          confidence: item.confidence,
          sourceQuote: item.evidenceSnippet,
          createdAt: completedAt,
        });
      } else if (item.category === "BOQ_INFORMATION") {
        const b = item.extractedValue as BoqItemPayload;
        await tx.insert(extractedBoqItems).values({
          id: randomUUID(),
          jobId,
          extractionResultId: resultId,
          projectId: doc.projectId,
          documentId: doc.id,
          pageId: item.pageId,
          sourcePageNumber: item.sourcePageNumber,
          itemNumber: b.itemNumber,
          morthSpecRef: b.morthSpecRef,
          description: b.description,
          unit: b.unit,
          rawQuantity: b.quantity !== null ? String(b.quantity) : null,
          rawRate: b.rate !== null ? String(b.rate) : null,
          rawAmount: b.amount !== null ? String(b.amount) : null,
          normalizedQuantity: parseNumericFromString(b.quantity),
          normalizedRateInr: parseNumericFromString(b.rate),
          normalizedAmountInr: parseNumericFromString(b.amount),
          confidence: item.confidence,
          extractionStatus: item.extractionStatus,
          createdAt: completedAt,
        });
      } else if (item.category === "BRIDGES_STRUCTURES") {
        const s = item.extractedValue as BridgeStructurePayload;
        const otherDims = s.otherDimensions
          ? JSON.stringify({ otherDimensions: s.otherDimensions })
          : null;
        await tx.insert(extractedStructures).values({
          id: randomUUID(),
          jobId,
          extractionResultId: resultId,
          projectId: doc.projectId,
          documentId: doc.id,
          pageId: item.pageId,
          sourcePageNumber: item.sourcePageNumber,
          structureIdCode: s.bridgeIdentification,
          chainage: s.chainage,
          structureType: s.structureType,
          spanArrangement: s.spanArrangement,
          totalLength: s.totalLength,
          carriagewayWidth: s.carriagewayWidth,
          numberOfSpans: s.numberOfSpans,
          foundationType: s.foundationType,
          otherDimensionsJson: otherDims,
          confidence: item.confidence,
          extractionStatus: item.extractionStatus,
          createdAt: completedAt,
        });
      } else if (item.category === "TECHNICAL_SCHEDULE") {
        const t = item.extractedValue as TechnicalSchedulePayload;
        await tx.insert(extractedSchedules).values({
          id: randomUUID(),
          jobId,
          extractionResultId: resultId,
          projectId: doc.projectId,
          documentId: doc.id,
          pageId: item.pageId,
          sourcePageNumber: item.sourcePageNumber,
          activityName: t.activity,
          durationText: t.duration,
          startInfo: t.startInfo,
          endInfo: t.endInfo,
          dependenciesText: t.dependencies,
          milestoneName: t.milestones,
          confidence: item.confidence,
          extractionStatus: item.extractionStatus,
          createdAt: completedAt,
        });
      }
    }

    const [jobRow] = await tx
      .update(extractionJobs)
      .set({
        status: finalStatus,
        completedChunks,
        failedChunks,
        errorMessage,
        completedAt,
        updatedAt: completedAt,
      })
      .where(eq(extractionJobs.id, jobId))
      .returning();

    await tx.insert(auditLogs).values({
      id: randomUUID(),
      projectId: doc.projectId,
      entityType: "extraction_job",
      entityId: jobId,
      action:
        finalStatus === "FAILED"
          ? "EXTRACTION_JOB_FAILED"
          : "EXTRACTION_JOB_COMPLETED",
      actor: "system",
      metadataJson: JSON.stringify({
        documentId: doc.id,
        modelName: llmClient.modelName,
        totalChunks: chunks.length,
        completedChunks,
        failedChunks,
        resultsCount: verifiedItems.length,
        requestsUsed: llmClient.getRequestsUsed?.() ?? serviceRequestsAttempted,
        completedChunkIndices,
        failedChunkIndices,
        skippedByResumeIndices,
        chunkSignature,
        ...(abortedEarly
          ? {
              abortedEarly: true,
              abortReason,
              ...(lastQuotaMetric ? { lastQuotaMetric } : {}),
            }
          : {}),
      }),
      createdAt: completedAt,
    });

    return jobRow;
  });

  if (finalStatus === "FAILED" && chunkErrorObjects.length > 0) {
    throw chunkErrorObjects[0];
  }

  return {
    job: toExtractionJobDto(updatedJob),
    duplicatePrevented: false,
    skippedPageNumbers,
    resultsCount: verifiedItems.length,
  };
}

export async function listDocumentExtractions(
  documentId: string,
  options: { projectId?: string } = {},
  deps: ExtractionServiceDeps = {}
): Promise<{
  jobs: ExtractionJobDto[];
  results: ExtractionResultDto[];
}> {
  const db = deps.db ?? getDb();
  const doc = await getDocumentForExtraction(documentId, db, options.projectId);

  const [jobRows, resultRows] = await Promise.all([
    db
      .select()
      .from(extractionJobs)
      .where(eq(extractionJobs.documentId, doc.id))
      .orderBy(desc(extractionJobs.createdAt)),
    db
      .select()
      .from(extractionResults)
      .where(eq(extractionResults.documentId, doc.id))
      .orderBy(
        asc(extractionResults.category),
        asc(extractionResults.sourcePageNumber)
      ),
  ]);

  return {
    jobs: jobRows.map(toExtractionJobDto),
    results: resultRows.map(toExtractionResultDto),
  };
}

export async function getExtractionJobById(
  jobId: string,
  options: { projectId?: string } = {},
  deps: ExtractionServiceDeps = {}
): Promise<ExtractionJobDto> {
  const db = deps.db ?? getDb();
  const condition = options.projectId
    ? and(
        eq(extractionJobs.id, jobId),
        eq(extractionJobs.projectId, options.projectId)
      )
    : eq(extractionJobs.id, jobId);

  const rows = await db.select().from(extractionJobs).where(condition).limit(1);
  if (rows.length === 0) {
    throw new ExtractionJobNotFoundError(jobId);
  }
  return toExtractionJobDto(rows[0]);
}

export async function listProjectExtractions(
  projectId: string,
  query: {
    documentId?: string;
    category?: ExtractionCategory;
    extractionStatus?: ExtractionResultRecord["extractionStatus"];
    reviewStatus?: ExtractionResultRecord["reviewStatus"];
    limit?: number;
    offset?: number;
  } = {},
  deps: ExtractionServiceDeps = {}
): Promise<{
  jobs: ExtractionJobDto[];
  results: ExtractionResultDto[];
  total: number;
  summary: {
    totalResults: number;
    extractedCount: number;
    needsReviewCount: number;
    lowConfidenceCount: number;
    notFoundCount: number;
    pendingReviewCount: number;
    approvedCount: number;
    rejectedCount: number;
    editedCount: number;
  };
}> {
  const db = deps.db ?? getDb();
  const projRows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (projRows.length === 0) {
    throw new ExtractionProjectNotFoundError(projectId);
  }

  const conditions: SQL[] = [eq(extractionResults.projectId, projectId)];
  if (query.documentId) {
    conditions.push(eq(extractionResults.documentId, query.documentId));
  }
  if (query.category) {
    conditions.push(eq(extractionResults.category, query.category));
  }
  if (query.extractionStatus) {
    conditions.push(
      eq(extractionResults.extractionStatus, query.extractionStatus)
    );
  }
  if (query.reviewStatus) {
    conditions.push(eq(extractionResults.reviewStatus, query.reviewStatus));
  }

  const whereClause = and(...conditions);
  const limit = query.limit ?? 100;
  const offset = query.offset ?? 0;

  const [jobRows, resultRows, countRows, summaryRows] = await Promise.all([
    db
      .select()
      .from(extractionJobs)
      .where(eq(extractionJobs.projectId, projectId))
      .orderBy(desc(extractionJobs.createdAt)),
    db
      .select()
      .from(extractionResults)
      .where(whereClause)
      .orderBy(desc(extractionResults.createdAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)` })
      .from(extractionResults)
      .where(whereClause),
    db
      .select({
        totalResults: sql<number>`count(*)`,
        extractedCount: sql<number>`coalesce(sum(case when ${extractionResults.extractionStatus} = 'EXTRACTED' then 1 else 0 end), 0)`,
        needsReviewCount: sql<number>`coalesce(sum(case when ${extractionResults.extractionStatus} = 'NEEDS_REVIEW' then 1 else 0 end), 0)`,
        lowConfidenceCount: sql<number>`coalesce(sum(case when ${extractionResults.extractionStatus} = 'LOW_CONFIDENCE' then 1 else 0 end), 0)`,
        notFoundCount: sql<number>`coalesce(sum(case when ${extractionResults.extractionStatus} = 'NOT_FOUND' then 1 else 0 end), 0)`,
        pendingReviewCount: sql<number>`coalesce(sum(case when ${extractionResults.reviewStatus} = 'PENDING_REVIEW' then 1 else 0 end), 0)`,
        approvedCount: sql<number>`coalesce(sum(case when ${extractionResults.reviewStatus} = 'APPROVED' then 1 else 0 end), 0)`,
        rejectedCount: sql<number>`coalesce(sum(case when ${extractionResults.reviewStatus} = 'REJECTED' then 1 else 0 end), 0)`,
        editedCount: sql<number>`coalesce(sum(case when ${extractionResults.reviewStatus} = 'EDITED' then 1 else 0 end), 0)`,
      })
      .from(extractionResults)
      .where(eq(extractionResults.projectId, projectId)),
  ]);

  const s = summaryRows[0];

  return {
    jobs: jobRows.map(toExtractionJobDto),
    results: resultRows.map(toExtractionResultDto),
    total: Number(countRows[0]?.count ?? 0),
    summary: {
      totalResults: Number(s?.totalResults ?? 0),
      extractedCount: Number(s?.extractedCount ?? 0),
      needsReviewCount: Number(s?.needsReviewCount ?? 0),
      lowConfidenceCount: Number(s?.lowConfidenceCount ?? 0),
      notFoundCount: Number(s?.notFoundCount ?? 0),
      pendingReviewCount: Number(s?.pendingReviewCount ?? 0),
      approvedCount: Number(s?.approvedCount ?? 0),
      rejectedCount: Number(s?.rejectedCount ?? 0),
      editedCount: Number(s?.editedCount ?? 0),
    },
  };
}

export async function getExtractionResultDetails(
  resultId: string,
  options: { projectId?: string } = {},
  deps: ExtractionServiceDeps = {}
): Promise<{
  result: ExtractionResultDto;
  evidenceReferences: Array<{
    id: string;
    pageNumber: number | null;
    evidenceSnippet: string | null;
    verified: boolean;
    verificationMethod: string;
    matchOffset: number | null;
  }>;
  reviewHistory: ExtractionReviewHistoryRecord[];
}> {
  const db = deps.db ?? getDb();
  const condition = options.projectId
    ? and(
        eq(extractionResults.id, resultId),
        eq(extractionResults.projectId, options.projectId)
      )
    : eq(extractionResults.id, resultId);

  const rows = await db
    .select()
    .from(extractionResults)
    .where(condition)
    .limit(1);

  if (rows.length === 0) {
    throw new ExtractionResultNotFoundError(resultId);
  }

  const [evidenceRows, historyRows] = await Promise.all([
    db
      .select()
      .from(evidenceReferences)
      .where(eq(evidenceReferences.extractionResultId, resultId)),
    db
      .select()
      .from(extractionReviewHistory)
      .where(eq(extractionReviewHistory.extractionResultId, resultId))
      .orderBy(desc(extractionReviewHistory.createdAt)),
  ]);

  return {
    result: toExtractionResultDto(rows[0]),
    evidenceReferences: evidenceRows.map((e) => ({
      id: e.id,
      pageNumber: e.pageNumber,
      evidenceSnippet: e.evidenceSnippet,
      verified: e.verified,
      verificationMethod: e.verificationMethod,
      matchOffset: e.matchOffset,
    })),
    reviewHistory: historyRows,
  };
}

export async function reviewExtractionResult(
  resultId: string,
  input: {
    action: "APPROVED" | "REJECTED" | "EDITED";
    editedValue?: unknown;
    comment?: string;
    reviewerIdentity?: string;
    projectId?: string;
  },
  deps: ExtractionServiceDeps = {}
): Promise<{
  result: ExtractionResultDto;
  historyEntry: ExtractionReviewHistoryRecord;
}> {
  const db = deps.db ?? getDb();
  const condition = input.projectId
    ? and(
        eq(extractionResults.id, resultId),
        eq(extractionResults.projectId, input.projectId)
      )
    : eq(extractionResults.id, resultId);

  const existingRows = await db
    .select()
    .from(extractionResults)
    .where(condition)
    .limit(1);

  if (existingRows.length === 0) {
    throw new ExtractionResultNotFoundError(resultId);
  }

  const existing = existingRows[0];
  const now = new Date().toISOString();
  const reviewerIdentity = input.reviewerIdentity?.trim() || "prototype-reviewer";

  // Always preserve original AI extraction in extractedValueJson; store edits in reviewedValueJson.
  const nextReviewedValueJson =
    input.action === "EDITED"
      ? JSON.stringify(input.editedValue)
      : existing.reviewedValueJson;

  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(extractionResults)
      .set({
        reviewStatus: input.action,
        reviewedValueJson: nextReviewedValueJson,
        reviewerComment: input.comment ?? existing.reviewerComment,
        reviewerIdentity,
        reviewedAt: now,
        updatedAt: now,
      })
      .where(eq(extractionResults.id, existing.id))
      .returning();

    const [historyEntry] = await tx
      .insert(extractionReviewHistory)
      .values({
        id: randomUUID(),
        extractionResultId: existing.id,
        projectId: existing.projectId,
        action: input.action,
        previousReviewStatus: existing.reviewStatus,
        newReviewStatus: input.action,
        previousValueJson:
          existing.reviewedValueJson ?? existing.extractedValueJson,
        newValueJson: nextReviewedValueJson ?? existing.extractedValueJson,
        comment: input.comment ?? null,
        reviewerIdentity,
        createdAt: now,
      })
      .returning();

    await tx
      .update(extractedFacts)
      .set({ reviewStatus: input.action })
      .where(eq(extractedFacts.extractionResultId, existing.id));

    await tx.insert(auditLogs).values({
      id: randomUUID(),
      projectId: existing.projectId,
      entityType: "extraction_result",
      entityId: existing.id,
      action: `EXTRACTION_${input.action}`,
      actor: reviewerIdentity,
      metadataJson: JSON.stringify({
        category: existing.category,
        fieldKey: existing.fieldKey,
        previousReviewStatus: existing.reviewStatus,
        newReviewStatus: input.action,
      }),
      createdAt: now,
    });

    return {
      result: toExtractionResultDto(updated),
      historyEntry,
    };
  });
}
