import { randomUUID } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { and, asc, eq, sql } from "drizzle-orm";
import { getDb, type AppDatabase } from "@/db";
import {
  auditLogs,
  datasetManifestFiles,
  datasetManifests,
  projects,
  xlsxSheetRows,
  xlsxWorkbooks,
  xlsxWorksheets,
  type XlsxSheetExtractionStatus,
  type XlsxSheetVisibilityState,
  type XlsxWorkbookRecord,
  type XlsxWorksheetRecord,
} from "@/db/schema";
import {
  computeFileSha256Streaming,
  resolveApprovedDatasetRoot,
} from "@/modules/datasets/scanner";
import { parseXlsxWorkbookStreaming } from "./parser";
import type {
  ParsedXlsxCell,
  ParsedXlsxHiddenColRange,
  ParsedXlsxWorkbook,
  ParsedXlsxWorksheet,
} from "./types";

export const XLSX_ROW_INSERT_BATCH_SIZE = 250;
export const XLSX_MAX_ROW_PAGE_LIMIT = 500;

export type XlsxServiceErrorCode =
  | "PROJECT_NOT_FOUND"
  | "MANIFEST_FILE_NOT_FOUND"
  | "UNSUPPORTED_FILE_TYPE"
  | "PATH_TRAVERSAL_REJECTED"
  | "SYMLINK_ESCAPE_REJECTED"
  | "SOURCE_FILE_MISSING"
  | "SHA256_MISMATCH"
  | "WORKBOOK_NOT_FOUND"
  | "WORKSHEET_NOT_FOUND";

export class XlsxServiceError extends Error {
  readonly statusCode: number;
  readonly code: XlsxServiceErrorCode;

  constructor(
    message: string,
    statusCode: number,
    code: XlsxServiceErrorCode
  ) {
    super(message);
    this.name = "XlsxServiceError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface XlsxIngestionServiceDeps {
  db?: AppDatabase;
  workspaceRoot?: string;
  approvedDataDir?: string;
  /** Internal test hook to simulate a mid-ingestion failure inside the DB transaction. */
  onBeforeRowBatchInsert?: (context: {
    workbookId: string;
    worksheetId: string;
    sheetIndex: number;
    batchIndex: number;
    rowCountInBatch: number;
  }) => Promise<void> | void;
}

export interface PublicXlsxWorkbookDto {
  id: string;
  projectId: string;
  manifestFileId: string;
  documentId: string | null;
  fileName: string;
  relativePath: string;
  sha256: string;
  fileSizeBytes: number;
  zipEntryCount: number;
  totalUncompressedBytes: number;
  compressionRatio: number;
  sharedStringsCount: number;
  worksheetCount: number;
  hiddenSheetCount: number;
  veryHiddenSheetCount: number;
  totalFormulas: number;
  totalErrorCells: number;
  totalMergedRanges: number;
  ingestionStatus: XlsxWorkbookRecord["ingestionStatus"];
  ingestionError: string | null;
  ingestedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublicXlsxWorksheetDto {
  id: string;
  workbookId: string;
  projectId: string;
  sheetIndex: number;
  sheetName: string;
  visibilityState: XlsxSheetVisibilityState;
  targetXmlPath: string;
  rowCount: number;
  colCount: number;
  formulaCount: number;
  formulasWithCachedValue: number;
  formulasWithEmptyCachedElement: number;
  formulasWithoutCachedElement: number;
  formulaErrorCount: number;
  nonFormulaErrorCount: number;
  unknownErrorCount: number;
  errorSummary: Record<string, number>;
  mergedRanges: string[];
  hiddenRowIndices: number[];
  hiddenColRanges: ParsedXlsxHiddenColRange[];
  hiddenRowCount: number;
  hiddenColCount: number;
  extractionStatus: XlsxSheetExtractionStatus;
  createdAt: string;
}

export interface PublicXlsxWorkbookListItemDto extends PublicXlsxWorkbookDto {
  totalRowCount: number;
}

export interface RegisteredXlsxManifestFileDto {
  manifestFileId: string;
  manifestId: string;
  datasetName: string;
  fileName: string;
  relativePath: string;
  fileSizeBytes: number;
  sha256: string;
  registrationStatus: string;
  ingestedWorkbookId: string | null;
  ingestionStatus: XlsxWorkbookRecord["ingestionStatus"] | null;
  ingestedAt: string | null;
  lastVerifiedAt: string;
}

export interface ProjectXlsxOverviewDto {
  workbooks: PublicXlsxWorkbookListItemDto[];
  registeredXlsxFiles: RegisteredXlsxManifestFileDto[];
}

export interface XlsxWorkbookDetailDto {
  workbook: PublicXlsxWorkbookDto;
  worksheets: PublicXlsxWorksheetDto[];
}

export interface IngestXlsxResult {
  reprocessed: boolean;
  cached: boolean;
  detail: XlsxWorkbookDetailDto;
}

export interface PublicXlsxRowDto {
  id: string;
  worksheetId: string;
  workbookId: string;
  projectId: string;
  rowNumber: number;
  isHidden: boolean;
  hasFormula: boolean;
  hasError: boolean;
  hasEmptyCachedFormula: boolean;
  cells: ParsedXlsxCell[];
}

export interface XlsxWorksheetRowsPageDto {
  worksheet: PublicXlsxWorksheetDto;
  totalRows: number;
  offset: number;
  limit: number;
  rows: PublicXlsxRowDto[];
}

function isWithinDirectory(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function toWorkbookDto(row: XlsxWorkbookRecord): PublicXlsxWorkbookDto {
  return {
    id: row.id,
    projectId: row.projectId,
    manifestFileId: row.manifestFileId,
    documentId: row.documentId,
    fileName: row.fileName,
    relativePath: row.relativePath,
    sha256: row.sha256,
    fileSizeBytes: row.fileSizeBytes,
    zipEntryCount: row.zipEntryCount,
    totalUncompressedBytes: row.totalUncompressedBytes,
    compressionRatio: row.compressionRatio,
    sharedStringsCount: row.sharedStringsCount,
    worksheetCount: row.worksheetCount,
    hiddenSheetCount: row.hiddenSheetCount,
    veryHiddenSheetCount: row.veryHiddenSheetCount,
    totalFormulas: row.totalFormulas,
    totalErrorCells: row.totalErrorCells,
    totalMergedRanges: row.totalMergedRanges,
    ingestionStatus: row.ingestionStatus,
    ingestionError: row.ingestionError,
    ingestedAt: row.ingestedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toWorksheetDto(row: XlsxWorksheetRecord): PublicXlsxWorksheetDto {
  return {
    id: row.id,
    workbookId: row.workbookId,
    projectId: row.projectId,
    sheetIndex: row.sheetIndex,
    sheetName: row.sheetName,
    visibilityState: row.visibilityState,
    targetXmlPath: row.targetXmlPath,
    rowCount: row.rowCount,
    colCount: row.colCount,
    formulaCount: row.formulaCount,
    formulasWithCachedValue: row.formulasWithCachedValue,
    formulasWithEmptyCachedElement: row.formulasWithEmptyCachedElement,
    formulasWithoutCachedElement: row.formulasWithoutCachedElement,
    formulaErrorCount: row.formulaErrorCount,
    nonFormulaErrorCount: row.nonFormulaErrorCount,
    unknownErrorCount: row.unknownErrorCount,
    errorSummary: safeParseJson<Record<string, number>>(
      row.errorSummaryJson,
      {}
    ),
    mergedRanges: safeParseJson<string[]>(row.mergedRangesJson, []),
    hiddenRowIndices: safeParseJson<number[]>(row.hiddenRowIndicesJson, []),
    hiddenColRanges: safeParseJson<ParsedXlsxHiddenColRange[]>(
      row.hiddenColRangesJson,
      []
    ),
    hiddenRowCount: row.hiddenRowCount,
    hiddenColCount: row.hiddenColCount,
    extractionStatus: row.extractionStatus,
    createdAt: row.createdAt,
  };
}

async function resolveContainedManifestFilePath(
  datasetRoot: string,
  relativePath: string,
  deps?: XlsxIngestionServiceDeps
): Promise<string> {
  if (!relativePath || relativePath.includes("\0")) {
    throw new XlsxServiceError(
      "Manifest relativePath is empty or contains null bytes.",
      400,
      "PATH_TRAVERSAL_REJECTED"
    );
  }

  const normalizedRel = relativePath.trim().replaceAll("\\", "/");
  if (
    normalizedRel.startsWith("/") ||
    /^[a-zA-Z]:/.test(normalizedRel) ||
    normalizedRel.split("/").some((seg) => seg === ".." || seg === "." || seg === "")
  ) {
    throw new XlsxServiceError(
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
    throw new XlsxServiceError(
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
      throw new XlsxServiceError(
        `Symlink source file "${relativePath}" is not permitted.`,
        400,
        "SYMLINK_ESCAPE_REJECTED"
      );
    }
    if (!fileStat.isFile()) {
      throw new XlsxServiceError(
        `Registered source "${relativePath}" is not a regular file.`,
        404,
        "SOURCE_FILE_MISSING"
      );
    }
    realFilePath = await realpath(candidatePath);
  } catch (error) {
    if (error instanceof XlsxServiceError) {
      throw error;
    }
    throw new XlsxServiceError(
      `Registered XLSX source file "${relativePath}" is missing or inaccessible.`,
      404,
      "SOURCE_FILE_MISSING"
    );
  }

  if (!isWithinDirectory(resolvedDatasetRoot, realFilePath)) {
    throw new XlsxServiceError(
      `Source file "${relativePath}" resolves outside the approved dataset root.`,
      400,
      "SYMLINK_ESCAPE_REJECTED"
    );
  }

  return realFilePath;
}

/**
 * Ingests a registered `.xlsx` dataset manifest file into SQLite using
 * streaming XML parsing (`collectRowsInMemory: false`) and bounded 250-row batches.
 */
export async function ingestManifestXlsxFile(
  projectId: string,
  manifestFileId: string,
  options?: { force?: boolean },
  deps?: XlsxIngestionServiceDeps
): Promise<IngestXlsxResult> {
  const db = deps?.db ?? getDb();
  const force = options?.force === true;

  const [project] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) {
    throw new XlsxServiceError(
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
    throw new XlsxServiceError(
      `Registered manifest file "${manifestFileId}" was not found for project "${projectId}".`,
      404,
      "MANIFEST_FILE_NOT_FOUND"
    );
  }

  const { file: manifestFile, manifest } = joined;

  if (
    manifestFile.extension.toLowerCase() !== ".xlsx" ||
    manifestFile.sourceRole !== "SOURCE_DOCUMENT"
  ) {
    throw new XlsxServiceError(
      `Manifest file "${manifestFile.relativePath}" is not a registered .xlsx source document.`,
      400,
      "UNSUPPORTED_FILE_TYPE"
    );
  }

  if (manifestFile.registrationStatus === "MISSING") {
    throw new XlsxServiceError(
      `Manifest file "${manifestFile.relativePath}" is marked MISSING in the dataset manifest.`,
      404,
      "SOURCE_FILE_MISSING"
    );
  }

  const resolvedFilePath = await resolveContainedManifestFilePath(
    manifest.datasetRoot,
    manifestFile.relativePath,
    deps
  );

  const actualSha256 = await computeFileSha256Streaming(resolvedFilePath);
  if (actualSha256 !== manifestFile.sha256) {
    throw new XlsxServiceError(
      `SHA-256 mismatch for "${manifestFile.relativePath}": file on disk differs from registered manifest hash. Rescan dataset before ingesting.`,
      409,
      "SHA256_MISMATCH"
    );
  }

  const [existingWorkbook] = await db
    .select()
    .from(xlsxWorkbooks)
    .where(
      and(
        eq(xlsxWorkbooks.manifestFileId, manifestFile.id),
        eq(xlsxWorkbooks.projectId, projectId)
      )
    )
    .limit(1);

  if (
    existingWorkbook &&
    existingWorkbook.sha256 === actualSha256 &&
    existingWorkbook.ingestionStatus === "PARSED" &&
    !force
  ) {
    const cachedDetail = await getWorkbookDetail(
      projectId,
      existingWorkbook.id,
      deps
    );
    return {
      reprocessed: false,
      cached: true,
      detail: cachedDetail,
    };
  }

  // Pass 1 (read-only validation outside DB transaction):
  // Ensure the replacement workbook parses cleanly before deleting any prior ingestion.
  const validatedSummary: ParsedXlsxWorkbook = await parseXlsxWorkbookStreaming(
    resolvedFilePath,
    { collectRowsInMemory: false }
  );

  const now = new Date().toISOString();
  const workbookId = randomUUID();

  // Pass 2 (atomic DB replacement + streaming worksheet/row persistence in 250-row batches):
  await db.transaction(async (tx) => {
    if (existingWorkbook) {
      await tx
        .delete(xlsxWorkbooks)
        .where(
          and(
            eq(xlsxWorkbooks.id, existingWorkbook.id),
            eq(xlsxWorkbooks.projectId, projectId)
          )
        );
    }

    await tx.insert(xlsxWorkbooks).values({
      id: workbookId,
      projectId,
      manifestFileId: manifestFile.id,
      documentId: null,
      fileName: manifestFile.originalFilename,
      relativePath: manifestFile.relativePath,
      sha256: actualSha256,
      fileSizeBytes: validatedSummary.preflight.fileSizeBytes,
      zipEntryCount: validatedSummary.preflight.zipEntryCount,
      totalUncompressedBytes: validatedSummary.preflight.totalUncompressedBytes,
      compressionRatio: validatedSummary.preflight.compressionRatio,
      sharedStringsCount: validatedSummary.sharedStringsCount,
      worksheetCount: validatedSummary.worksheets.length,
      hiddenSheetCount: validatedSummary.preflight.hiddenSheetCount,
      veryHiddenSheetCount: validatedSummary.preflight.veryHiddenSheetCount,
      totalFormulas: validatedSummary.totalFormulas,
      totalErrorCells: validatedSummary.totalErrorCells,
      totalMergedRanges: validatedSummary.totalMergedRanges,
      ingestionStatus: "PARSED",
      ingestionError: null,
      ingestedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await parseXlsxWorkbookStreaming(resolvedFilePath, {
      collectRowsInMemory: false,
      onWorksheet: async (ws: ParsedXlsxWorksheet) => {
        const worksheetId = randomUUID();

        await tx.insert(xlsxWorksheets).values({
          id: worksheetId,
          workbookId,
          projectId,
          sheetIndex: ws.sheetIndex,
          sheetName: ws.sheetName,
          visibilityState: ws.visibilityState,
          targetXmlPath: ws.targetXmlPath,
          rowCount: ws.rowCount,
          colCount: ws.colCount,
          formulaCount: ws.formulaCount,
          formulasWithCachedValue: ws.formulasWithCachedValue,
          formulasWithEmptyCachedElement: ws.formulasWithEmptyCachedElement,
          formulasWithoutCachedElement: ws.formulasWithoutCachedElement,
          formulaErrorCount: ws.formulaErrorCount,
          nonFormulaErrorCount: ws.nonFormulaErrorCount,
          unknownErrorCount: ws.unknownErrorCount,
          errorSummaryJson: JSON.stringify(ws.errorSummary),
          mergedRangesJson: JSON.stringify(ws.mergedRanges),
          hiddenRowIndicesJson: JSON.stringify(ws.hiddenRowIndices),
          hiddenColRangesJson: JSON.stringify(ws.hiddenColRanges),
          hiddenRowCount: ws.hiddenRowCount,
          hiddenColCount: ws.hiddenColCount,
          extractionStatus: ws.extractionStatus,
          createdAt: now,
        });

        for (
          let start = 0, batchIndex = 0;
          start < ws.rows.length;
          start += XLSX_ROW_INSERT_BATCH_SIZE, batchIndex++
        ) {
          const slice = ws.rows.slice(start, start + XLSX_ROW_INSERT_BATCH_SIZE);
          if (deps?.onBeforeRowBatchInsert) {
            await deps.onBeforeRowBatchInsert({
              workbookId,
              worksheetId,
              sheetIndex: ws.sheetIndex,
              batchIndex,
              rowCountInBatch: slice.length,
            });
          }

          await tx.insert(xlsxSheetRows).values(
            slice.map((row) => ({
              id: randomUUID(),
              worksheetId,
              workbookId,
              projectId,
              rowNumber: row.rowNumber,
              isHidden: row.isHidden,
              hasFormula: row.hasFormula,
              hasError: row.hasError,
              hasEmptyCachedFormula: row.hasEmptyCachedFormula,
              cellsJson: JSON.stringify(row.cells),
            }))
          );
        }
      },
    });

    await tx.insert(auditLogs).values({
      id: randomUUID(),
      projectId,
      entityType: "xlsx_workbook",
      entityId: workbookId,
      action: "XLSX_INGESTED",
      actor: "engineer",
      metadataJson: JSON.stringify({
        manifestFileId: manifestFile.id,
        relativePath: manifestFile.relativePath,
        sha256: actualSha256,
        worksheetCount: validatedSummary.worksheets.length,
        totalFormulas: validatedSummary.totalFormulas,
        totalErrorCells: validatedSummary.totalErrorCells,
        totalMergedRanges: validatedSummary.totalMergedRanges,
        reprocessed: Boolean(existingWorkbook),
      }),
      createdAt: now,
    });
  });

  const detail = await getWorkbookDetail(projectId, workbookId, deps);
  return {
    reprocessed: Boolean(existingWorkbook),
    cached: false,
    detail,
  };
}

export async function listProjectXlsxWorkbooks(
  projectId: string,
  deps?: XlsxIngestionServiceDeps
): Promise<ProjectXlsxOverviewDto> {
  const db = deps?.db ?? getDb();

  const [project] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) {
    throw new XlsxServiceError(
      `DPR project "${projectId}" was not found.`,
      404,
      "PROJECT_NOT_FOUND"
    );
  }

  const workbookRows = await db
    .select()
    .from(xlsxWorkbooks)
    .where(eq(xlsxWorkbooks.projectId, projectId))
    .orderBy(asc(xlsxWorkbooks.fileName));

  const rowCountRows = await db
    .select({
      workbookId: xlsxSheetRows.workbookId,
      rowCount: sql<number>`count(*)`,
    })
    .from(xlsxSheetRows)
    .where(eq(xlsxSheetRows.projectId, projectId))
    .groupBy(xlsxSheetRows.workbookId);

  const rowCountByWorkbookId = new Map<string, number>(
    rowCountRows.map((r) => [r.workbookId, Number(r.rowCount ?? 0)])
  );

  const workbookByManifestFileId = new Map<string, XlsxWorkbookRecord>(
    workbookRows.map((wb) => [wb.manifestFileId, wb])
  );

  const manifestXlsxRows = await db
    .select({
      file: datasetManifestFiles,
      manifestName: datasetManifests.datasetName,
    })
    .from(datasetManifestFiles)
    .innerJoin(
      datasetManifests,
      eq(datasetManifestFiles.manifestId, datasetManifests.id)
    )
    .where(
      and(
        eq(datasetManifests.projectId, projectId),
        eq(datasetManifestFiles.extension, ".xlsx"),
        eq(datasetManifestFiles.sourceRole, "SOURCE_DOCUMENT")
      )
    )
    .orderBy(asc(datasetManifestFiles.originalFilename));

  return {
    workbooks: workbookRows.map((wb) => ({
      ...toWorkbookDto(wb),
      totalRowCount: rowCountByWorkbookId.get(wb.id) ?? 0,
    })),
    registeredXlsxFiles: manifestXlsxRows.map(({ file, manifestName }) => {
      const wb = workbookByManifestFileId.get(file.id);
      return {
        manifestFileId: file.id,
        manifestId: file.manifestId,
        datasetName: manifestName,
        fileName: file.originalFilename,
        relativePath: file.relativePath,
        fileSizeBytes: file.fileSizeBytes,
        sha256: file.sha256,
        registrationStatus: file.registrationStatus,
        ingestedWorkbookId: wb?.id ?? null,
        ingestionStatus: wb?.ingestionStatus ?? null,
        ingestedAt: wb?.ingestedAt ?? null,
        lastVerifiedAt: file.lastVerifiedAt,
      };
    }),
  };
}

export async function getWorkbookDetail(
  projectId: string,
  workbookId: string,
  deps?: XlsxIngestionServiceDeps
): Promise<XlsxWorkbookDetailDto> {
  const db = deps?.db ?? getDb();

  const [workbook] = await db
    .select()
    .from(xlsxWorkbooks)
    .where(
      and(
        eq(xlsxWorkbooks.id, workbookId),
        eq(xlsxWorkbooks.projectId, projectId)
      )
    )
    .limit(1);

  if (!workbook) {
    throw new XlsxServiceError(
      `XLSX workbook "${workbookId}" was not found for project "${projectId}".`,
      404,
      "WORKBOOK_NOT_FOUND"
    );
  }

  const worksheetRows = await db
    .select()
    .from(xlsxWorksheets)
    .where(
      and(
        eq(xlsxWorksheets.workbookId, workbook.id),
        eq(xlsxWorksheets.projectId, projectId)
      )
    )
    .orderBy(asc(xlsxWorksheets.sheetIndex));

  return {
    workbook: toWorkbookDto(workbook),
    worksheets: worksheetRows.map(toWorksheetDto),
  };
}

export async function getWorksheetRows(
  projectId: string,
  worksheetId: string,
  options?: {
    workbookId?: string;
    offset?: number;
    limit?: number;
    onlyErrors?: boolean;
  },
  deps?: XlsxIngestionServiceDeps
): Promise<XlsxWorksheetRowsPageDto> {
  const db = deps?.db ?? getDb();

  const worksheetFilter = options?.workbookId
    ? and(
        eq(xlsxWorksheets.id, worksheetId),
        eq(xlsxWorksheets.workbookId, options.workbookId),
        eq(xlsxWorksheets.projectId, projectId)
      )
    : and(
        eq(xlsxWorksheets.id, worksheetId),
        eq(xlsxWorksheets.projectId, projectId)
      );

  const [worksheet] = await db
    .select()
    .from(xlsxWorksheets)
    .where(worksheetFilter)
    .limit(1);

  if (!worksheet) {
    throw new XlsxServiceError(
      `XLSX worksheet "${worksheetId}" was not found for project "${projectId}".`,
      404,
      "WORKSHEET_NOT_FOUND"
    );
  }

  const offset = Math.max(0, Math.floor(options?.offset ?? 0));
  const limit = Math.min(
    XLSX_MAX_ROW_PAGE_LIMIT,
    Math.max(1, Math.floor(options?.limit ?? 100))
  );
  const onlyErrors = options?.onlyErrors === true;

  const whereClause = onlyErrors
    ? and(
        eq(xlsxSheetRows.worksheetId, worksheet.id),
        eq(xlsxSheetRows.workbookId, worksheet.workbookId),
        eq(xlsxSheetRows.projectId, projectId),
        eq(xlsxSheetRows.hasError, true)
      )
    : and(
        eq(xlsxSheetRows.worksheetId, worksheet.id),
        eq(xlsxSheetRows.workbookId, worksheet.workbookId),
        eq(xlsxSheetRows.projectId, projectId)
      );

  const [countRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(xlsxSheetRows)
    .where(whereClause);

  const rowRecords = await db
    .select()
    .from(xlsxSheetRows)
    .where(whereClause)
    .orderBy(asc(xlsxSheetRows.rowNumber))
    .limit(limit)
    .offset(offset);

  return {
    worksheet: toWorksheetDto(worksheet),
    totalRows: Number(countRow?.count ?? 0),
    offset,
    limit,
    rows: rowRecords.map((row) => ({
      id: row.id,
      worksheetId: row.worksheetId,
      workbookId: row.workbookId,
      projectId: row.projectId,
      rowNumber: row.rowNumber,
      isHidden: row.isHidden,
      hasFormula: row.hasFormula,
      hasError: row.hasError,
      hasEmptyCachedFormula: row.hasEmptyCachedFormula,
      cells: safeParseJson<ParsedXlsxCell[]>(row.cellsJson, []),
    })),
  };
}
