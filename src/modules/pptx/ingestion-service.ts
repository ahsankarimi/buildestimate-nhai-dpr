import { randomUUID } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { and, asc, eq } from "drizzle-orm";
import { getDb, type AppDatabase } from "@/db";
import {
  auditLogs,
  datasetManifestFiles,
  datasetManifests,
  documents,
  pptxExtractedItems,
  pptxMediaReferences,
  pptxPresentations,
  pptxSlides,
  pptxSpeakerNotes,
  pptxTables,
  projects,
  type NewPptxExtractedItemRecord,
  type NewPptxMediaReferenceRecord,
  type NewPptxPresentationRecord,
  type NewPptxSlideRecord,
  type NewPptxSpeakerNoteRecord,
  type NewPptxTableRecord,
  type PptxItemExtractionStatus,
  type PptxPresentationRecord,
  type PptxPresentationStatus,
  type PptxSlideRecord,
  type PptxTableRecord,
} from "@/db/schema";
import {
  computeFileSha256Streaming,
  resolveApprovedDatasetRoot,
} from "@/modules/datasets/scanner";
import { parsePptxPresentationStreaming } from "./parser";
import {
  PptxParseError,
  type PptxSecurityLimits,
} from "./types";
import type {
  PptxExtractedItem,
  PptxExtractedTable,
  PptxMediaReference,
  PptxParsedPresentation,
  PptxPresentationMetadata,
  PptxSlideExtractionResult,
  PptxTableRow,
} from "./extraction-types";

export const PPTX_INSERT_BATCH_SIZE = 100;

export type PptxServiceErrorCode =
  | "PROJECT_NOT_FOUND"
  | "MANIFEST_FILE_NOT_FOUND"
  | "DOCUMENT_NOT_FOUND"
  | "OWNERSHIP_MISMATCH"
  | "UNSUPPORTED_FILE_TYPE"
  | "PATH_TRAVERSAL_REJECTED"
  | "SYMLINK_ESCAPE_REJECTED"
  | "SOURCE_FILE_MISSING"
  | "SHA256_MISMATCH"
  | "HASH_CHANGED_REQUIRES_FORCE"
  | "INVALID_PERSISTENCE_PAYLOAD"
  | "PRESENTATION_NOT_FOUND"
  | "PPTX_PARSE_FAILED";

export class PptxServiceError extends Error {
  readonly statusCode: number;
  readonly code: PptxServiceErrorCode;

  constructor(
    message: string,
    statusCode: number,
    code: PptxServiceErrorCode
  ) {
    super(message);
    this.name = "PptxServiceError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface PptxPersistenceBundle {
  presentation: NewPptxPresentationRecord;
  slides: NewPptxSlideRecord[];
  items: NewPptxExtractedItemRecord[];
  tables: NewPptxTableRecord[];
  mediaReferences: NewPptxMediaReferenceRecord[];
  speakerNotes: NewPptxSpeakerNoteRecord[];
}

export interface PptxIngestionServiceDeps {
  db?: AppDatabase;
  workspaceRoot?: string;
  approvedDataDir?: string;
  limits?: PptxSecurityLimits;
  /** Internal test hook to simulate a mid-ingestion failure inside the DB transaction. */
  onBeforeBatchInsert?: (context: {
    presentationId: string;
    table:
      | "pptx_slides"
      | "pptx_extracted_items"
      | "pptx_tables"
      | "pptx_media_references"
      | "pptx_speaker_notes";
    batchIndex: number;
    rowCountInBatch: number;
  }) => Promise<void> | void;
  /** Internal test hook to mutate or inspect the persistence bundle before ownership validation. */
  onBeforeValidateBundle?: (bundle: PptxPersistenceBundle) => void;
}

export interface IngestPptxOptions {
  force?: boolean;
  documentId?: string | null;
}

export interface PptxPresentationDetailDto {
  presentation: PptxPresentationRecord;
  slides: PptxSlideRecord[];
  items: Array<typeof pptxExtractedItems.$inferSelect>;
  tables: PptxTableRecord[];
  mediaReferences: Array<typeof pptxMediaReferences.$inferSelect>;
  speakerNotes: Array<typeof pptxSpeakerNotes.$inferSelect>;
}

export interface IngestPptxResult {
  reprocessed: boolean;
  cached: boolean;
  detail: PptxPresentationDetailDto;
}

// Per-manifest-file in-process mutex to serialize concurrent ingestion requests
const manifestFileLocks = new Map<string, Promise<void>>();

async function withManifestFileLock<T>(
  lockKey: string,
  fn: () => Promise<T>
): Promise<T> {
  const previous = manifestFileLocks.get(lockKey) ?? Promise.resolve();
  let releaseCurrent!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });

  const tail = previous.then(() => current, () => current);
  manifestFileLocks.set(lockKey, tail);

  try {
    await previous;
    return await fn();
  } finally {
    releaseCurrent();
    if (manifestFileLocks.get(lockKey) === tail) {
      manifestFileLocks.delete(lockKey);
    }
  }
}

function isWithinDirectory(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function resolveContainedManifestFilePath(
  datasetRoot: string,
  relativePath: string,
  deps?: PptxIngestionServiceDeps
): Promise<{ resolvedFilePath: string; fileSizeBytes: number }> {
  if (!relativePath || relativePath.includes("\0")) {
    throw new PptxServiceError(
      "Manifest relativePath is empty or contains null bytes.",
      400,
      "PATH_TRAVERSAL_REJECTED"
    );
  }

  const normalizedRel = relativePath.trim().replaceAll("\\", "/");
  if (
    normalizedRel.startsWith("/") ||
    /^[a-zA-Z]:/.test(normalizedRel) ||
    normalizedRel
      .split("/")
      .some((seg) => seg === ".." || seg === "." || seg === "")
  ) {
    throw new PptxServiceError(
      `Invalid manifest relativePath "${relativePath}".`,
      400,
      "PATH_TRAVERSAL_REJECTED"
    );
  }

  const { resolvedDatasetRoot } = await resolveApprovedDatasetRoot(datasetRoot, {
    workspaceRoot: deps?.workspaceRoot,
    approvedDataDir: deps?.approvedDataDir,
  });

  const candidatePath = path.resolve(resolvedDatasetRoot, normalizedRel);
  if (
    !isWithinDirectory(resolvedDatasetRoot, candidatePath) ||
    candidatePath === resolvedDatasetRoot
  ) {
    throw new PptxServiceError(
      `Manifest file "${relativePath}" escapes the approved dataset root.`,
      400,
      "PATH_TRAVERSAL_REJECTED"
    );
  }

  let fileStat: Awaited<ReturnType<typeof lstat>>;
  let realFilePath: string;
  try {
    fileStat = await lstat(candidatePath);
    if (fileStat.isSymbolicLink()) {
      throw new PptxServiceError(
        `Symlink source file "${relativePath}" is not permitted.`,
        400,
        "SYMLINK_ESCAPE_REJECTED"
      );
    }
    if (!fileStat.isFile()) {
      throw new PptxServiceError(
        `Registered source "${relativePath}" is not a regular file.`,
        404,
        "SOURCE_FILE_MISSING"
      );
    }
    realFilePath = await realpath(candidatePath);
  } catch (error) {
    if (error instanceof PptxServiceError) {
      throw error;
    }
    throw new PptxServiceError(
      `Registered PPTX source file "${relativePath}" is missing or inaccessible.`,
      404,
      "SOURCE_FILE_MISSING"
    );
  }

  if (!isWithinDirectory(resolvedDatasetRoot, realFilePath)) {
    throw new PptxServiceError(
      `Source file "${relativePath}" resolves outside the approved dataset root.`,
      400,
      "SYMLINK_ESCAPE_REJECTED"
    );
  }

  return { resolvedFilePath: realFilePath, fileSizeBytes: fileStat.size };
}

function validateWarningsArray(warnings: unknown, contextLabel: string): string {
  if (!Array.isArray(warnings) || warnings.some((w) => typeof w !== "string")) {
    throw new PptxServiceError(
      `Invalid warnings payload for ${contextLabel}.`,
      500,
      "INVALID_PERSISTENCE_PAYLOAD"
    );
  }
  return JSON.stringify(warnings);
}

function validateTableRowsJson(rows: unknown, contextLabel: string): string {
  if (!Array.isArray(rows)) {
    throw new PptxServiceError(
      `Invalid table rows payload for ${contextLabel}.`,
      500,
      "INVALID_PERSISTENCE_PAYLOAD"
    );
  }

  for (const row of rows as PptxTableRow[]) {
    if (
      !row ||
      typeof row !== "object" ||
      typeof row.rowIndex !== "number" ||
      !Array.isArray(row.cells)
    ) {
      throw new PptxServiceError(
        `Malformed table row structure in ${contextLabel}.`,
        500,
        "INVALID_PERSISTENCE_PAYLOAD"
      );
    }
    for (const cell of row.cells) {
      if (
        !cell ||
        typeof cell !== "object" ||
        typeof cell.rowIndex !== "number" ||
        typeof cell.colIndex !== "number" ||
        typeof cell.cellText !== "string" ||
        typeof cell.isEmpty !== "boolean" ||
        typeof cell.gridSpan !== "number" ||
        typeof cell.rowSpan !== "number" ||
        typeof cell.hMerge !== "boolean" ||
        typeof cell.vMerge !== "boolean"
      ) {
        throw new PptxServiceError(
          `Malformed table cell structure in ${contextLabel}.`,
          500,
          "INVALID_PERSISTENCE_PAYLOAD"
        );
      }
    }
  }

  return JSON.stringify(rows);
}

function validateMetadataJson(
  metadata: PptxPresentationMetadata,
  parsed: PptxParsedPresentation
): string {
  if (!metadata || typeof metadata !== "object") {
    throw new PptxServiceError(
      "Invalid presentation metadata payload.",
      500,
      "INVALID_PERSISTENCE_PAYLOAD"
    );
  }

  return JSON.stringify({
    metadata,
    preflight: {
      zipEntryCount: parsed.preflight.zipEntryCount,
      totalCompressedBytes: parsed.preflight.totalCompressedBytes,
      totalUncompressedBytes: parsed.preflight.totalUncompressedBytes,
      compressionRatio: parsed.preflight.compressionRatio,
      slideMasterCount: parsed.preflight.slideMasterCount,
      slideLayoutCount: parsed.preflight.slideLayoutCount,
      mediaCount: parsed.preflight.mediaCount,
      chartCount: parsed.preflight.chartCount,
      diagramCount: parsed.preflight.diagramCount,
      oleObjectCount: parsed.preflight.oleObjectCount,
      hasVbaMacros: parsed.preflight.hasVbaMacros,
      unsupportedParts: parsed.preflight.unsupportedParts,
    },
    warnings: parsed.warnings,
  });
}

function derivePresentationStatus(
  parsed: PptxParsedPresentation
): PptxPresentationStatus {
  const hasSlideNeedsReview = parsed.slides.some(
    (s) =>
      s.extractionStatus === "NEEDS_REVIEW" ||
      s.extractionStatus === "UNSUPPORTED" ||
      s.extractionStatus === "ERROR" ||
      s.tables.some((t) => t.hasMergedCells || t.extractionStatus === "NEEDS_REVIEW")
  );

  if (
    parsed.warnings.length > 0 ||
    parsed.preflight.hasVbaMacros ||
    parsed.preflight.oleObjectCount > 0 ||
    parsed.preflight.diagramCount > 0 ||
    parsed.preflight.unsupportedParts.length > 0 ||
    hasSlideNeedsReview
  ) {
    return "NEEDS_REVIEW";
  }

  return "EXTRACTED";
}

function resolveChartRelationshipId(
  slide: PptxSlideExtractionResult,
  item: PptxExtractedItem
): string | null {
  if (item.contentType !== "CHART_REFERENCE") {
    return null;
  }
  const matched = slide.chartReferences.find(
    (c) =>
      c.chartPartPath === item.sourcePartPath &&
      c.shapeId === item.shapeId &&
      c.shapeName === item.shapeName
  );
  return matched?.relationshipId ?? null;
}

function buildPersistenceBundle(params: {
  presentationId: string;
  projectId: string;
  manifestFileId: string;
  documentId: string | null;
  fileName: string;
  relativePath: string;
  sha256: string;
  parsed: PptxParsedPresentation;
  now: string;
}): PptxPersistenceBundle {
  const {
    presentationId,
    projectId,
    manifestFileId,
    documentId,
    fileName,
    relativePath,
    sha256,
    parsed,
    now,
  } = params;

  const slides: NewPptxSlideRecord[] = [];
  const items: NewPptxExtractedItemRecord[] = [];
  const tables: NewPptxTableRecord[] = [];
  const mediaReferences: NewPptxMediaReferenceRecord[] = [];
  const speakerNotes: NewPptxSpeakerNoteRecord[] = [];

  let chartCount = 0;
  let errorCount = 0;

  for (const slide of parsed.slides) {
    const slideId = randomUUID();
    const notesTextTrimmed = slide.notesText?.trim() ?? "";
    const hasNotes = notesTextTrimmed.length > 0;
    chartCount += slide.chartReferences.length;

    slides.push({
      id: slideId,
      presentationId,
      projectId,
      slideNumber: slide.slideNumber,
      slideOrder: slide.slideOrder,
      slideIdAttr: slide.slideId,
      sourcePartPath: slide.sourcePartPath,
      isHidden: slide.isHidden,
      extractionStatus: slide.extractionStatus as PptxItemExtractionStatus,
      title: slide.slideTitle,
      itemCount: slide.items.length,
      tableCount: slide.tables.length,
      mediaReferenceCount: slide.mediaReferences.length,
      notesPresent: hasNotes,
      warningsJson: validateWarningsArray(
        slide.warnings,
        `slide ${slide.slideNumber}`
      ),
      createdAt: now,
    });

    slide.items.forEach((item: PptxExtractedItem, itemIndex: number) => {
      if (item.extractionStatus === "ERROR") {
        errorCount += 1;
      }
      items.push({
        id: randomUUID(),
        slideId,
        presentationId,
        projectId,
        itemIndex,
        slideNumber: item.slideNumber,
        slideOrder: item.slideOrder,
        contentType: item.contentType,
        text: item.text,
        sourcePartPath: item.sourcePartPath,
        shapeId: item.shapeId,
        shapeName: item.shapeName,
        relationshipId: resolveChartRelationshipId(slide, item),
        extractionStatus: item.extractionStatus as PptxItemExtractionStatus,
        warningsJson: validateWarningsArray(
          item.warnings,
          `slide ${slide.slideNumber} item ${itemIndex}`
        ),
        createdAt: now,
      });
    });

    for (const table of slide.tables as PptxExtractedTable[]) {
      if (table.extractionStatus === "ERROR") {
        errorCount += 1;
      }
      tables.push({
        id: randomUUID(),
        slideId,
        presentationId,
        projectId,
        tableIndex: table.tableIndex,
        sourcePartPath: table.sourcePartPath,
        shapeId: table.shapeId,
        shapeName: table.shapeName,
        relationshipId: null,
        rowCount: table.rowCount,
        colCount: table.colCount,
        hasMergedCells: table.hasMergedCells,
        reviewRequired:
          table.hasMergedCells || table.extractionStatus === "NEEDS_REVIEW",
        extractionStatus: table.extractionStatus as PptxItemExtractionStatus,
        rowsJson: validateTableRowsJson(
          table.rows,
          `slide ${slide.slideNumber} table ${table.tableIndex}`
        ),
        warningsJson: validateWarningsArray(
          table.warnings,
          `slide ${slide.slideNumber} table ${table.tableIndex}`
        ),
        createdAt: now,
      });
    }

    for (const media of slide.mediaReferences as PptxMediaReference[]) {
      const ext = path.posix.extname(media.targetPartPath).toLowerCase();
      mediaReferences.push({
        id: randomUUID(),
        slideId,
        presentationId,
        projectId,
        relationshipId: media.relationshipId,
        targetPartPath: media.targetPartPath,
        sourcePartPath: media.sourcePartPath,
        shapeId: media.shapeId,
        shapeName: media.shapeName,
        mediaType: media.mediaType,
        extension: ext,
        extractionStatus: "EXTRACTED",
        createdAt: now,
      });
    }

    if (hasNotes) {
      speakerNotes.push({
        id: randomUUID(),
        slideId,
        presentationId,
        projectId,
        sourcePartPath: slide.notesPartPath ?? slide.sourcePartPath,
        notesText: slide.notesText!,
        extractionStatus: "EXTRACTED",
        createdAt: now,
      });
    }
  }

  const presentation: NewPptxPresentationRecord = {
    id: presentationId,
    projectId,
    manifestFileId,
    documentId,
    fileName,
    relativePath,
    fileSizeBytes: parsed.preflight.fileSizeBytes,
    sha256,
    parserVersion: "5.2A",
    extractionStatus: derivePresentationStatus(parsed),
    slideCount: slides.length,
    hiddenSlideCount: slides.filter((s) => s.isHidden).length,
    extractedItemCount: items.length,
    tableCount: tables.length,
    mediaReferenceCount: mediaReferences.length,
    notesCount: speakerNotes.length,
    chartCount,
    warningCount: parsed.warnings.length,
    errorCount,
    extractionMetadataJson: validateMetadataJson(parsed.metadata, parsed),
    ingestedAt: now,
    createdAt: now,
    updatedAt: now,
  };

  return {
    presentation,
    slides,
    items,
    tables,
    mediaReferences,
    speakerNotes,
  };
}

/**
 * Enforces Module 5.2B-1 Section 3 parent-child & project ownership consistency
 * across the entire persistence bundle before any records are written.
 */
export function assertPptxOwnershipConsistency(
  bundle: PptxPersistenceBundle,
  expected: {
    manifestOwnerProjectId: string;
    documentOwnerProjectId: string | null;
  }
): void {
  const { presentation, slides, items, tables, mediaReferences, speakerNotes } =
    bundle;

  if (presentation.projectId !== expected.manifestOwnerProjectId) {
    throw new PptxServiceError(
      `Presentation projectId "${presentation.projectId}" does not match manifest owner "${expected.manifestOwnerProjectId}".`,
      403,
      "OWNERSHIP_MISMATCH"
    );
  }

  if (
    expected.documentOwnerProjectId !== null &&
    presentation.projectId !== expected.documentOwnerProjectId
  ) {
    throw new PptxServiceError(
      `Presentation projectId "${presentation.projectId}" does not match document owner "${expected.documentOwnerProjectId}".`,
      403,
      "OWNERSHIP_MISMATCH"
    );
  }

  const slideById = new Map<string, NewPptxSlideRecord>();
  for (const slide of slides) {
    if (
      slide.presentationId !== presentation.id ||
      slide.projectId !== presentation.projectId
    ) {
      throw new PptxServiceError(
        `Slide "${slide.id}" ownership mismatch (presentationId=${slide.presentationId}, projectId=${slide.projectId}).`,
        403,
        "OWNERSHIP_MISMATCH"
      );
    }
    slideById.set(slide.id, slide);
  }

  const checkChild = (
    kind: string,
    record: { id?: string; slideId: string; presentationId: string; projectId: string }
  ) => {
    const parentSlide = slideById.get(record.slideId);
    if (!parentSlide) {
      throw new PptxServiceError(
        `${kind} "${record.id ?? "unknown"}" references missing slide "${record.slideId}".`,
        403,
        "OWNERSHIP_MISMATCH"
      );
    }
    if (
      record.presentationId !== parentSlide.presentationId ||
      record.projectId !== parentSlide.projectId ||
      record.presentationId !== presentation.id ||
      record.projectId !== presentation.projectId
    ) {
      throw new PptxServiceError(
        `${kind} "${record.id ?? "unknown"}" ownership mismatch against slide "${parentSlide.id}" and presentation "${presentation.id}".`,
        403,
        "OWNERSHIP_MISMATCH"
      );
    }
  };

  for (const item of items) checkChild("pptx_extracted_items", item);
  for (const table of tables) checkChild("pptx_tables", table);
  for (const media of mediaReferences) checkChild("pptx_media_references", media);
  for (const note of speakerNotes) checkChild("pptx_speaker_notes", note);
}

async function insertInBatches<T>(
  rows: T[],
  batchSize: number,
  onBatch: (slice: T[], batchIndex: number) => Promise<void>
): Promise<void> {
  for (
    let start = 0, batchIndex = 0;
    start < rows.length;
    start += batchSize, batchIndex += 1
  ) {
    const slice = rows.slice(start, start + batchSize);
    await onBatch(slice, batchIndex);
  }
}

async function recordFailureAuditLog(params: {
  db: AppDatabase;
  projectId: string;
  entityId: string;
  manifestFileId: string;
  relativePath: string;
  error: unknown;
}): Promise<void> {
  try {
    const [project] = await params.db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, params.projectId))
      .limit(1);

    if (!project) {
      return;
    }

    const errorCode =
      params.error instanceof PptxServiceError ||
      params.error instanceof PptxParseError
        ? params.error.code
        : "UNEXPECTED_ERROR";
    const errorMessage =
      params.error instanceof Error
        ? params.error.message.slice(0, 500)
        : "Unknown PPTX ingestion error";

    await params.db.insert(auditLogs).values({
      id: randomUUID(),
      projectId: params.projectId,
      entityType: "pptx_presentation",
      entityId: params.entityId,
      action: "PPTX_INGESTION_FAILED",
      actor: "engineer",
      metadataJson: JSON.stringify({
        manifestFileId: params.manifestFileId,
        relativePath: params.relativePath,
        errorCode,
        errorMessage,
      }),
      createdAt: new Date().toISOString(),
    });
  } catch {
    // Best-effort audit logging must never mask the primary ingestion error.
  }
}

export async function getPptxPresentationDetail(
  projectId: string,
  presentationId: string,
  deps?: PptxIngestionServiceDeps
): Promise<PptxPresentationDetailDto> {
  const db = deps?.db ?? getDb();

  const [presentation] = await db
    .select()
    .from(pptxPresentations)
    .where(
      and(
        eq(pptxPresentations.id, presentationId),
        eq(pptxPresentations.projectId, projectId)
      )
    )
    .limit(1);

  if (!presentation) {
    throw new PptxServiceError(
      `PPTX presentation "${presentationId}" was not found for project "${projectId}".`,
      404,
      "PRESENTATION_NOT_FOUND"
    );
  }

  const [slides, items, tables, mediaReferences, speakerNotes] =
    await Promise.all([
      db
        .select()
        .from(pptxSlides)
        .where(
          and(
            eq(pptxSlides.presentationId, presentation.id),
            eq(pptxSlides.projectId, projectId)
          )
        )
        .orderBy(asc(pptxSlides.slideOrder)),
      db
        .select()
        .from(pptxExtractedItems)
        .where(
          and(
            eq(pptxExtractedItems.presentationId, presentation.id),
            eq(pptxExtractedItems.projectId, projectId)
          )
        )
        .orderBy(
          asc(pptxExtractedItems.slideOrder),
          asc(pptxExtractedItems.itemIndex)
        ),
      db
        .select()
        .from(pptxTables)
        .where(
          and(
            eq(pptxTables.presentationId, presentation.id),
            eq(pptxTables.projectId, projectId)
          )
        )
        .orderBy(asc(pptxTables.slideId), asc(pptxTables.tableIndex)),
      db
        .select()
        .from(pptxMediaReferences)
        .where(
          and(
            eq(pptxMediaReferences.presentationId, presentation.id),
            eq(pptxMediaReferences.projectId, projectId)
          )
        )
        .orderBy(
          asc(pptxMediaReferences.slideId),
          asc(pptxMediaReferences.relationshipId)
        ),
      db
        .select()
        .from(pptxSpeakerNotes)
        .where(
          and(
            eq(pptxSpeakerNotes.presentationId, presentation.id),
            eq(pptxSpeakerNotes.projectId, projectId)
          )
        )
        .orderBy(asc(pptxSpeakerNotes.slideId)),
    ]);

  return {
    presentation,
    slides,
    items,
    tables,
    mediaReferences,
    speakerNotes,
  };
}

/**
 * Ingests a registered `.pptx` dataset manifest file into SQLite atomically,
 * enforcing Module 5.2A security preflight and Module 5.2B-1 ownership checks.
 */
export async function ingestManifestPptxFile(
  projectId: string,
  manifestFileId: string,
  options?: IngestPptxOptions,
  deps?: PptxIngestionServiceDeps
): Promise<IngestPptxResult> {
  const lockKey = `${projectId}:${manifestFileId}`;
  return withManifestFileLock(lockKey, async () => {
    const db = deps?.db ?? getDb();
    const force = options?.force === true;
    const requestedDocumentId = options?.documentId ?? null;

    const [project] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);

    if (!project) {
      throw new PptxServiceError(
        `DPR project "${projectId}" was not found.`,
        404,
        "PROJECT_NOT_FOUND"
      );
    }

    const [joined] = await db
      .select({
        file: datasetManifestFiles,
        manifest: datasetManifests,
      })
      .from(datasetManifestFiles)
      .innerJoin(
        datasetManifests,
        eq(datasetManifestFiles.manifestId, datasetManifests.id)
      )
      .where(
        and(
          eq(datasetManifestFiles.id, manifestFileId),
          eq(datasetManifests.projectId, projectId)
        )
      )
      .limit(1);

    if (!joined) {
      throw new PptxServiceError(
        `Registered manifest file "${manifestFileId}" was not found for project "${projectId}".`,
        404,
        "MANIFEST_FILE_NOT_FOUND"
      );
    }

    const { file: manifestFile, manifest } = joined;

    if (
      manifestFile.extension.toLowerCase() !== ".pptx" ||
      manifestFile.sourceRole !== "SOURCE_DOCUMENT"
    ) {
      throw new PptxServiceError(
        `Manifest file "${manifestFile.relativePath}" is not a registered .pptx source document.`,
        400,
        "UNSUPPORTED_FILE_TYPE"
      );
    }

    if (manifestFile.registrationStatus === "MISSING") {
      throw new PptxServiceError(
        `Manifest file "${manifestFile.relativePath}" is marked MISSING in the dataset manifest.`,
        404,
        "SOURCE_FILE_MISSING"
      );
    }

    let documentOwnerProjectId: string | null = null;
    if (requestedDocumentId !== null) {
      const [doc] = await db
        .select({ id: documents.id, projectId: documents.projectId })
        .from(documents)
        .where(eq(documents.id, requestedDocumentId))
        .limit(1);

      if (!doc) {
        throw new PptxServiceError(
          `Document "${requestedDocumentId}" was not found.`,
          404,
          "DOCUMENT_NOT_FOUND"
        );
      }

      if (doc.projectId !== manifest.projectId) {
        throw new PptxServiceError(
          `Document "${requestedDocumentId}" belongs to project "${doc.projectId}", not "${manifest.projectId}".`,
          403,
          "OWNERSHIP_MISMATCH"
        );
      }
      documentOwnerProjectId = doc.projectId;
    }

    const { resolvedFilePath, fileSizeBytes } =
      await resolveContainedManifestFilePath(
        manifest.datasetRoot,
        manifestFile.relativePath,
        deps
      );

    if (fileSizeBytes !== manifestFile.fileSizeBytes) {
      throw new PptxServiceError(
        `File size mismatch for "${manifestFile.relativePath}": expected ${manifestFile.fileSizeBytes} bytes, found ${fileSizeBytes} bytes. Rescan dataset before ingesting.`,
        409,
        "SHA256_MISMATCH"
      );
    }

    const actualSha256 = await computeFileSha256Streaming(resolvedFilePath);
    if (actualSha256 !== manifestFile.sha256) {
      throw new PptxServiceError(
        `SHA-256 mismatch for "${manifestFile.relativePath}": file on disk differs from registered manifest hash. Rescan dataset before ingesting.`,
        409,
        "SHA256_MISMATCH"
      );
    }

    const [existingPresentation] = await db
      .select()
      .from(pptxPresentations)
      .where(eq(pptxPresentations.manifestFileId, manifestFile.id))
      .limit(1);

    if (
      existingPresentation &&
      existingPresentation.projectId !== manifest.projectId
    ) {
      throw new PptxServiceError(
        `Existing presentation "${existingPresentation.id}" belongs to project "${existingPresentation.projectId}".`,
        403,
        "OWNERSHIP_MISMATCH"
      );
    }

    if (existingPresentation) {
      const isTerminalSuccess =
        existingPresentation.extractionStatus === "EXTRACTED" ||
        existingPresentation.extractionStatus === "NEEDS_REVIEW";

      if (existingPresentation.sha256 === actualSha256 && isTerminalSuccess && !force) {
        const cachedDetail = await getPptxPresentationDetail(
          manifest.projectId,
          existingPresentation.id,
          deps
        );
        return {
          reprocessed: false,
          cached: true,
          detail: cachedDetail,
        };
      }

      if (existingPresentation.sha256 !== actualSha256 && isTerminalSuccess && !force) {
        throw new PptxServiceError(
          `Manifest file "${manifestFile.relativePath}" hash changed since prior ingestion. Pass force=true to reprocess.`,
          409,
          "HASH_CHANGED_REQUIRES_FORCE"
        );
      }
    }

    let parsed: PptxParsedPresentation;
    try {
      parsed = await parsePptxPresentationStreaming(resolvedFilePath, {
        sourceDocumentId: requestedDocumentId ?? undefined,
        sourceFileHash: actualSha256,
        limits: deps?.limits,
        collectSlidesInMemory: true,
      });
    } catch (error) {
      await recordFailureAuditLog({
        db,
        projectId: manifest.projectId,
        entityId: existingPresentation?.id ?? manifestFile.id,
        manifestFileId: manifestFile.id,
        relativePath: manifestFile.relativePath,
        error,
      });
      throw error;
    }

    const now = new Date().toISOString();
    const presentationId = randomUUID();

    try {
      await db.transaction(async (tx) => {
        // Re-verify authoritative ownership inside the transaction boundary
        const [txManifestJoin] = await tx
          .select({
            fileId: datasetManifestFiles.id,
            manifestProjectId: datasetManifests.projectId,
          })
          .from(datasetManifestFiles)
          .innerJoin(
            datasetManifests,
            eq(datasetManifestFiles.manifestId, datasetManifests.id)
          )
          .where(eq(datasetManifestFiles.id, manifestFile.id))
          .limit(1);

        if (
          !txManifestJoin ||
          txManifestJoin.manifestProjectId !== manifest.projectId
        ) {
          throw new PptxServiceError(
            "Manifest ownership changed or disappeared during transaction.",
            403,
            "OWNERSHIP_MISMATCH"
          );
        }

        let txDocumentOwnerProjectId: string | null = documentOwnerProjectId;
        if (requestedDocumentId !== null) {
          const [txDoc] = await tx
            .select({ id: documents.id, projectId: documents.projectId })
            .from(documents)
            .where(eq(documents.id, requestedDocumentId))
            .limit(1);

          if (!txDoc || txDoc.projectId !== txManifestJoin.manifestProjectId) {
            throw new PptxServiceError(
              `Document "${requestedDocumentId}" ownership check failed inside transaction.`,
              403,
              "OWNERSHIP_MISMATCH"
            );
          }
          txDocumentOwnerProjectId = txDoc.projectId;
        }

        const bundle = buildPersistenceBundle({
          presentationId,
          projectId: txManifestJoin.manifestProjectId,
          manifestFileId: manifestFile.id,
          documentId: requestedDocumentId,
          fileName: manifestFile.originalFilename,
          relativePath: manifestFile.relativePath,
          sha256: actualSha256,
          parsed,
          now,
        });

        deps?.onBeforeValidateBundle?.(bundle);

        assertPptxOwnershipConsistency(bundle, {
          manifestOwnerProjectId: txManifestJoin.manifestProjectId,
          documentOwnerProjectId: txDocumentOwnerProjectId,
        });

        if (existingPresentation) {
          await tx
            .delete(pptxPresentations)
            .where(
              and(
                eq(pptxPresentations.id, existingPresentation.id),
                eq(pptxPresentations.projectId, txManifestJoin.manifestProjectId)
              )
            );
        }

        await tx.insert(pptxPresentations).values(bundle.presentation);

        await insertInBatches(
          bundle.slides,
          PPTX_INSERT_BATCH_SIZE,
          async (slice, batchIndex) => {
            await deps?.onBeforeBatchInsert?.({
              presentationId,
              table: "pptx_slides",
              batchIndex,
              rowCountInBatch: slice.length,
            });
            await tx.insert(pptxSlides).values(slice);
          }
        );

        await insertInBatches(
          bundle.items,
          PPTX_INSERT_BATCH_SIZE,
          async (slice, batchIndex) => {
            await deps?.onBeforeBatchInsert?.({
              presentationId,
              table: "pptx_extracted_items",
              batchIndex,
              rowCountInBatch: slice.length,
            });
            await tx.insert(pptxExtractedItems).values(slice);
          }
        );

        await insertInBatches(
          bundle.tables,
          PPTX_INSERT_BATCH_SIZE,
          async (slice, batchIndex) => {
            await deps?.onBeforeBatchInsert?.({
              presentationId,
              table: "pptx_tables",
              batchIndex,
              rowCountInBatch: slice.length,
            });
            await tx.insert(pptxTables).values(slice);
          }
        );

        await insertInBatches(
          bundle.mediaReferences,
          PPTX_INSERT_BATCH_SIZE,
          async (slice, batchIndex) => {
            await deps?.onBeforeBatchInsert?.({
              presentationId,
              table: "pptx_media_references",
              batchIndex,
              rowCountInBatch: slice.length,
            });
            await tx.insert(pptxMediaReferences).values(slice);
          }
        );

        await insertInBatches(
          bundle.speakerNotes,
          PPTX_INSERT_BATCH_SIZE,
          async (slice, batchIndex) => {
            await deps?.onBeforeBatchInsert?.({
              presentationId,
              table: "pptx_speaker_notes",
              batchIndex,
              rowCountInBatch: slice.length,
            });
            await tx.insert(pptxSpeakerNotes).values(slice);
          }
        );

        await tx.insert(auditLogs).values({
          id: randomUUID(),
          projectId: txManifestJoin.manifestProjectId,
          entityType: "pptx_presentation",
          entityId: presentationId,
          action: "PPTX_INGESTED",
          actor: "engineer",
          metadataJson: JSON.stringify({
            manifestFileId: manifestFile.id,
            relativePath: manifestFile.relativePath,
            sha256: actualSha256,
            extractionStatus: bundle.presentation.extractionStatus,
            slideCount: bundle.presentation.slideCount,
            extractedItemCount: bundle.presentation.extractedItemCount,
            tableCount: bundle.presentation.tableCount,
            mediaReferenceCount: bundle.presentation.mediaReferenceCount,
            notesCount: bundle.presentation.notesCount,
            chartCount: bundle.presentation.chartCount,
            warningCount: bundle.presentation.warningCount,
            errorCount: bundle.presentation.errorCount,
            reprocessed: Boolean(existingPresentation),
          }),
          createdAt: now,
        });
      });
    } catch (error) {
      await recordFailureAuditLog({
        db,
        projectId: manifest.projectId,
        entityId: existingPresentation?.id ?? manifestFile.id,
        manifestFileId: manifestFile.id,
        relativePath: manifestFile.relativePath,
        error,
      });
      throw error;
    }

    const detail = await getPptxPresentationDetail(
      manifest.projectId,
      presentationId,
      deps
    );

    return {
      reprocessed: Boolean(existingPresentation),
      cached: false,
      detail,
    };
  });
}
