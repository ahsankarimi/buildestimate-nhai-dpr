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
  kmzCoordinateBlocks,
  kmzDocuments,
  kmzGeometries,
  kmzPlacemarks,
  projects,
  type KmzCoordinateBlockRecord,
  type KmzDocumentRecord,
  type KmzDocumentStatus,
  type KmzGeometryRecord,
  type KmzPlacemarkRecord,
  type KmzPlacemarkStatus,
  type KmzRingRole,
  type NewKmzCoordinateBlockRecord,
  type NewKmzDocumentRecord,
  type NewKmzGeometryRecord,
  type NewKmzPlacemarkRecord,
} from "@/db/schema";
import {
  computeFileSha256Streaming,
  resolveApprovedDatasetRoot,
} from "@/modules/datasets/scanner";
import { parseKmzOrKmlStreaming } from "./parser";
import { KmzParseError, type KmzSecurityLimits } from "./types";
import type {
  KmlCoordinateBlock,
  KmlGeometry,
  KmlPlacemark,
  KmzParsedResult,
} from "./extraction-types";

export const KMZ_INSERT_BATCH_SIZE = 250;

export type KmzServiceErrorCode =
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
  | "KMZ_DOCUMENT_NOT_FOUND";

export class KmzServiceError extends Error {
  readonly statusCode: number;
  readonly code: KmzServiceErrorCode;

  constructor(
    message: string,
    statusCode: number,
    code: KmzServiceErrorCode
  ) {
    super(message);
    this.name = "KmzServiceError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface KmzPersistenceBundle {
  document: NewKmzDocumentRecord;
  placemarks: NewKmzPlacemarkRecord[];
  geometries: NewKmzGeometryRecord[];
  coordinateBlocks: NewKmzCoordinateBlockRecord[];
}

export interface KmzIngestionServiceDeps {
  db?: AppDatabase;
  workspaceRoot?: string;
  approvedDataDir?: string;
  limits?: KmzSecurityLimits;
  /** Internal test hook to simulate mid-transaction batch failures. */
  onBeforeBatchInsert?: (context: {
    kmzDocumentId: string;
    table: "kmz_placemarks" | "kmz_geometries" | "kmz_coordinate_blocks";
    batchIndex: number;
    rowCountInBatch: number;
  }) => Promise<void> | void;
  /** Internal test hook to inspect or mutate bundle before ownership checks. */
  onBeforeValidateBundle?: (bundle: KmzPersistenceBundle) => void;
}

export interface IngestKmzOptions {
  force?: boolean;
  documentId?: string | null;
}

export interface KmzDocumentDetailDto {
  document: KmzDocumentRecord;
  placemarks: KmzPlacemarkRecord[];
  geometries: KmzGeometryRecord[];
  coordinateBlocks: KmzCoordinateBlockRecord[];
}

export interface IngestKmzResult {
  reprocessed: boolean;
  cached: boolean;
  detail: KmzDocumentDetailDto;
}

const kmzManifestLocks = new Map<string, Promise<void>>();

async function withKmzManifestLock<T>(
  lockKey: string,
  fn: () => Promise<T>
): Promise<T> {
  const previous = kmzManifestLocks.get(lockKey) ?? Promise.resolve();
  let releaseCurrent!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  const tail = previous.then(() => current, () => current);
  kmzManifestLocks.set(lockKey, tail);

  try {
    await previous;
    return await fn();
  } finally {
    releaseCurrent();
    if (kmzManifestLocks.get(lockKey) === tail) {
      kmzManifestLocks.delete(lockKey);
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
  deps?: KmzIngestionServiceDeps
): Promise<{ resolvedFilePath: string; fileSizeBytes: number }> {
  if (!relativePath || relativePath.includes("\0")) {
    throw new KmzServiceError(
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
    throw new KmzServiceError(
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
    throw new KmzServiceError(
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
      throw new KmzServiceError(
        `Symlink source file "${relativePath}" is not permitted.`,
        400,
        "SYMLINK_ESCAPE_REJECTED"
      );
    }
    if (!fileStat.isFile()) {
      throw new KmzServiceError(
        `Registered source "${relativePath}" is not a regular file.`,
        404,
        "SOURCE_FILE_MISSING"
      );
    }
    realFilePath = await realpath(candidatePath);
  } catch (error) {
    if (error instanceof KmzServiceError) {
      throw error;
    }
    throw new KmzServiceError(
      `Registered KMZ/KML source file "${relativePath}" is missing or inaccessible.`,
      404,
      "SOURCE_FILE_MISSING"
    );
  }

  if (!isWithinDirectory(resolvedDatasetRoot, realFilePath)) {
    throw new KmzServiceError(
      `Source file "${relativePath}" resolves outside the approved dataset root.`,
      400,
      "SYMLINK_ESCAPE_REJECTED"
    );
  }

  return { resolvedFilePath: realFilePath, fileSizeBytes: fileStat.size };
}

function deriveKmzDocumentStatus(parsed: KmzParsedResult): KmzDocumentStatus {
  if (parsed.totalPlacemarks === 0 || parsed.totalGeometries === 0) {
    return "EMPTY";
  }

  const hasPlacemarkReview = parsed.placemarks.some(
    (pm) =>
      pm.extractionStatus === "NEEDS_REVIEW" ||
      pm.extractionStatus === "UNSUPPORTED" ||
      pm.extractionStatus === "ERROR" ||
      pm.extractionStatus === "EMPTY"
  );

  if (
    parsed.warnings.length > 0 ||
    parsed.totalZeroOriginTuples > 0 ||
    parsed.totalInvalidTuples > 0 ||
    hasPlacemarkReview
  ) {
    return "NEEDS_REVIEW";
  }

  return "EXTRACTED";
}

function computeBlockBounds(block: KmlCoordinateBlock): {
  minLon: number | null;
  maxLon: number | null;
  minLat: number | null;
  maxLat: number | null;
  hasAltitude: boolean;
} {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let hasAnyValid = false;
  let hasAltitude = false;

  for (const t of block.tuples) {
    if (t.hasAltitude) hasAltitude = true;
    if (t.isValid && t.longitude !== null && t.latitude !== null) {
      hasAnyValid = true;
      if (t.longitude < minLon) minLon = t.longitude;
      if (t.longitude > maxLon) maxLon = t.longitude;
      if (t.latitude < minLat) minLat = t.latitude;
      if (t.latitude > maxLat) maxLat = t.latitude;
    }
  }

  return {
    minLon: hasAnyValid ? minLon : null,
    maxLon: hasAnyValid ? maxLon : null,
    minLat: hasAnyValid ? minLat : null,
    maxLat: hasAnyValid ? maxLat : null,
    hasAltitude,
  };
}

function buildCoordinateBlockRow(params: {
  block: KmlCoordinateBlock;
  geometryId: string;
  placemarkId: string;
  kmzDocumentId: string;
  projectId: string;
  ringRole: KmzRingRole;
  ringIndex: number;
  now: string;
}): NewKmzCoordinateBlockRecord {
  const bounds = computeBlockBounds(params.block);
  return {
    id: randomUUID(),
    geometryId: params.geometryId,
    placemarkId: params.placemarkId,
    kmzDocumentId: params.kmzDocumentId,
    projectId: params.projectId,
    blockIndex: params.block.coordinateBlockIndex,
    ringRole: params.ringRole,
    ringIndex: params.ringIndex,
    sourceEntryPath: params.block.sourceEntryPath,
    tupleCount: params.block.tuples.length,
    validCount: params.block.validCount,
    invalidCount: params.block.invalidCount,
    zeroOriginCount: params.block.zeroOriginCount,
    hasAltitude: bounds.hasAltitude,
    minLon: bounds.minLon,
    maxLon: bounds.maxLon,
    minLat: bounds.minLat,
    maxLat: bounds.maxLat,
    coordinateText: params.block.coordinateText,
    tuplesJson: JSON.stringify(params.block.tuples),
    createdAt: params.now,
  };
}

function appendGeometryTree(params: {
  geom: KmlGeometry;
  geometryIndex: number;
  parentGeometryId: string | null;
  placemarkId: string;
  kmzDocumentId: string;
  projectId: string;
  now: string;
  geometriesOut: NewKmzGeometryRecord[];
  blocksOut: NewKmzCoordinateBlockRecord[];
}): void {
  const geometryId = randomUUID();

  if (params.geom.kind === "MultiGeometry") {
    params.geometriesOut.push({
      id: geometryId,
      placemarkId: params.placemarkId,
      kmzDocumentId: params.kmzDocumentId,
      projectId: params.projectId,
      parentGeometryId: params.parentGeometryId,
      geometryIndex: params.geometryIndex,
      geometryType: "MultiGeometry",
      altitudeMode: null,
      unsupportedTagName: null,
      warningMessage: null,
      createdAt: params.now,
    });

    params.geom.geometries.forEach((child, childIdx) => {
      appendGeometryTree({
        geom: child,
        geometryIndex: childIdx,
        parentGeometryId: geometryId,
        placemarkId: params.placemarkId,
        kmzDocumentId: params.kmzDocumentId,
        projectId: params.projectId,
        now: params.now,
        geometriesOut: params.geometriesOut,
        blocksOut: params.blocksOut,
      });
    });
    return;
  }

  if (params.geom.kind === "Unsupported") {
    params.geometriesOut.push({
      id: geometryId,
      placemarkId: params.placemarkId,
      kmzDocumentId: params.kmzDocumentId,
      projectId: params.projectId,
      parentGeometryId: params.parentGeometryId,
      geometryIndex: params.geometryIndex,
      geometryType: "Unsupported",
      altitudeMode: null,
      unsupportedTagName: params.geom.tagName,
      warningMessage: params.geom.warning,
      createdAt: params.now,
    });
    return;
  }

  params.geometriesOut.push({
    id: geometryId,
    placemarkId: params.placemarkId,
    kmzDocumentId: params.kmzDocumentId,
    projectId: params.projectId,
    parentGeometryId: params.parentGeometryId,
    geometryIndex: params.geometryIndex,
    geometryType: params.geom.kind,
    altitudeMode: params.geom.altitudeMode,
    unsupportedTagName: null,
    warningMessage: null,
    createdAt: params.now,
  });

  if (params.geom.kind === "Point" || params.geom.kind === "LineString") {
    if (params.geom.coordinateBlock) {
      params.blocksOut.push(
        buildCoordinateBlockRow({
          block: params.geom.coordinateBlock,
          geometryId,
          placemarkId: params.placemarkId,
          kmzDocumentId: params.kmzDocumentId,
          projectId: params.projectId,
          ringRole: "NONE",
          ringIndex: 0,
          now: params.now,
        })
      );
    }
    return;
  }

  if (params.geom.kind === "Polygon") {
    if (params.geom.outerRing) {
      params.blocksOut.push(
        buildCoordinateBlockRow({
          block: params.geom.outerRing,
          geometryId,
          placemarkId: params.placemarkId,
          kmzDocumentId: params.kmzDocumentId,
          projectId: params.projectId,
          ringRole: "OUTER",
          ringIndex: 0,
          now: params.now,
        })
      );
    }
    for (const inner of params.geom.innerRings) {
      params.blocksOut.push(
        buildCoordinateBlockRow({
          block: inner.coordinateBlock,
          geometryId,
          placemarkId: params.placemarkId,
          kmzDocumentId: params.kmzDocumentId,
          projectId: params.projectId,
          ringRole: "INNER",
          ringIndex: inner.ringIndex,
          now: params.now,
        })
      );
    }
  }
}

function buildPersistenceBundle(params: {
  kmzDocumentId: string;
  projectId: string;
  manifestFileId: string;
  documentId: string | null;
  fileName: string;
  relativePath: string;
  sha256: string;
  parsed: KmzParsedResult;
  now: string;
}): KmzPersistenceBundle {
  const {
    kmzDocumentId,
    projectId,
    manifestFileId,
    documentId,
    fileName,
    relativePath,
    sha256,
    parsed,
    now,
  } = params;

  const placemarks: NewKmzPlacemarkRecord[] = [];
  const geometries: NewKmzGeometryRecord[] = [];
  const coordinateBlocks: NewKmzCoordinateBlockRecord[] = [];

  for (const pm of parsed.placemarks as KmlPlacemark[]) {
    const placemarkId = randomUUID();
    placemarks.push({
      id: placemarkId,
      kmzDocumentId,
      projectId,
      placemarkIndex: pm.placemarkIndex,
      sourceEntryPath: pm.sourceEntryPath,
      kmlDocumentName: pm.kmlDocumentName,
      placemarkIdAttr: pm.placemarkId,
      name: pm.name,
      description: pm.description,
      folderPathJson: JSON.stringify(pm.folderPath),
      styleUrl: pm.styleUrl,
      inlineStyleJson: pm.inlineStyle ? JSON.stringify(pm.inlineStyle) : null,
      extendedDataJson: pm.extendedData
        ? JSON.stringify(pm.extendedData)
        : null,
      geometryCount: pm.geometries.length,
      extractionStatus: pm.extractionStatus as KmzPlacemarkStatus,
      warningsJson: JSON.stringify(pm.warnings),
      createdAt: now,
    });

    pm.geometries.forEach((geom, idx) => {
      appendGeometryTree({
        geom,
        geometryIndex: idx,
        parentGeometryId: null,
        placemarkId,
        kmzDocumentId,
        projectId,
        now,
        geometriesOut: geometries,
        blocksOut: coordinateBlocks,
      });
    });
  }

  const errorCount = parsed.placemarks.filter(
    (pm) => pm.extractionStatus === "ERROR"
  ).length;

  const document: NewKmzDocumentRecord = {
    id: kmzDocumentId,
    projectId,
    manifestFileId,
    documentId,
    fileName,
    relativePath,
    fileSizeBytes: parsed.preflight.fileSizeBytes,
    sha256,
    sourceFormat: parsed.sourceFormat,
    parserVersion: "5.2C",
    extractionStatus: deriveKmzDocumentStatus(parsed),
    kmlFileCount: parsed.documents.length,
    placemarkCount: parsed.totalPlacemarks,
    geometryCount: parsed.totalGeometries,
    pointCount: parsed.totalPointGeometries,
    multiGeometryCount: parsed.totalMultiGeometryPlacemarks,
    lineStringCount: parsed.totalLineStrings,
    polygonCount: parsed.totalPolygons,
    coordinateBlockCount: parsed.totalCoordinateBlocks,
    coordinateTupleCount: parsed.totalCoordinateTuples,
    zeroOriginTupleCount: parsed.totalZeroOriginTuples,
    invalidTupleCount: parsed.totalInvalidTuples,
    warningCount: parsed.warnings.length,
    errorCount,
    documentsMetadataJson: JSON.stringify({
      preflight: {
        zipEntryCount: parsed.preflight.zipEntryCount,
        totalCompressedBytes: parsed.preflight.totalCompressedBytes,
        totalUncompressedBytes: parsed.preflight.totalUncompressedBytes,
        compressionRatio: parsed.preflight.compressionRatio,
        kmlEntryPaths: parsed.preflight.kmlEntryPaths,
        nonKmlEntryPaths: parsed.preflight.nonKmlEntryPaths,
      },
      documents: parsed.documents,
    }),
    warningsJson: JSON.stringify(parsed.warnings),
    ingestedAt: now,
    createdAt: now,
    updatedAt: now,
  };

  return {
    document,
    placemarks,
    geometries,
    coordinateBlocks,
  };
}

export function assertKmzOwnershipConsistency(
  bundle: KmzPersistenceBundle,
  expected: {
    manifestOwnerProjectId: string;
    documentOwnerProjectId: string | null;
  }
): void {
  const { document, placemarks, geometries, coordinateBlocks } = bundle;

  if (document.projectId !== expected.manifestOwnerProjectId) {
    throw new KmzServiceError(
      `KMZ document projectId "${document.projectId}" does not match manifest owner "${expected.manifestOwnerProjectId}".`,
      403,
      "OWNERSHIP_MISMATCH"
    );
  }

  if (
    expected.documentOwnerProjectId !== null &&
    document.projectId !== expected.documentOwnerProjectId
  ) {
    throw new KmzServiceError(
      `KMZ document projectId "${document.projectId}" does not match linked document owner "${expected.documentOwnerProjectId}".`,
      403,
      "OWNERSHIP_MISMATCH"
    );
  }

  const placemarkById = new Map<string, NewKmzPlacemarkRecord>();
  for (const pm of placemarks) {
    if (
      pm.kmzDocumentId !== document.id ||
      pm.projectId !== document.projectId
    ) {
      throw new KmzServiceError(
        `Placemark "${pm.id}" ownership mismatch.`,
        403,
        "OWNERSHIP_MISMATCH"
      );
    }
    placemarkById.set(pm.id, pm);
  }

  const geometryById = new Map<string, NewKmzGeometryRecord>();
  for (const geom of geometries) {
    const parentPm = placemarkById.get(geom.placemarkId);
    if (
      !parentPm ||
      geom.kmzDocumentId !== document.id ||
      geom.projectId !== document.projectId
    ) {
      throw new KmzServiceError(
        `Geometry "${geom.id}" ownership mismatch.`,
        403,
        "OWNERSHIP_MISMATCH"
      );
    }
    if (geom.parentGeometryId !== null && geom.parentGeometryId !== undefined) {
      const parentGeom = geometryById.get(geom.parentGeometryId);
      if (
        !parentGeom ||
        parentGeom.placemarkId !== geom.placemarkId ||
        parentGeom.kmzDocumentId !== document.id ||
        parentGeom.projectId !== document.projectId
      ) {
        throw new KmzServiceError(
          `Geometry "${geom.id}" parentGeometryId "${geom.parentGeometryId}" hierarchy/ownership mismatch.`,
          403,
          "OWNERSHIP_MISMATCH"
        );
      }
    }
    geometryById.set(geom.id, geom);
  }

  for (const block of coordinateBlocks) {
    const parentGeom = geometryById.get(block.geometryId);
    if (
      !parentGeom ||
      block.placemarkId !== parentGeom.placemarkId ||
      block.kmzDocumentId !== document.id ||
      block.projectId !== document.projectId
    ) {
      throw new KmzServiceError(
        `Coordinate block "${block.id}" ownership mismatch.`,
        403,
        "OWNERSHIP_MISMATCH"
      );
    }
  }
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
    await onBatch(rows.slice(start, start + batchSize), batchIndex);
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

    if (!project) return;

    const errorCode =
      params.error instanceof KmzServiceError ||
      params.error instanceof KmzParseError
        ? params.error.code
        : "UNEXPECTED_ERROR";
    const errorMessage =
      params.error instanceof Error
        ? params.error.message.slice(0, 500)
        : "Unknown KMZ ingestion error";

    await params.db.insert(auditLogs).values({
      id: randomUUID(),
      projectId: params.projectId,
      entityType: "kmz_document",
      entityId: params.entityId,
      action: "KMZ_INGESTION_FAILED",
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
    // Best-effort audit logging must never mask primary errors.
  }
}

export async function getKmzDocumentDetail(
  projectId: string,
  kmzDocumentId: string,
  deps?: KmzIngestionServiceDeps
): Promise<KmzDocumentDetailDto> {
  const db = deps?.db ?? getDb();

  const [doc] = await db
    .select()
    .from(kmzDocuments)
    .where(
      and(
        eq(kmzDocuments.id, kmzDocumentId),
        eq(kmzDocuments.projectId, projectId)
      )
    )
    .limit(1);

  if (!doc) {
    throw new KmzServiceError(
      `KMZ document "${kmzDocumentId}" was not found for project "${projectId}".`,
      404,
      "KMZ_DOCUMENT_NOT_FOUND"
    );
  }

  const [placemarks, geometries, coordinateBlocks] = await Promise.all([
    db
      .select()
      .from(kmzPlacemarks)
      .where(
        and(
          eq(kmzPlacemarks.kmzDocumentId, doc.id),
          eq(kmzPlacemarks.projectId, projectId)
        )
      )
      .orderBy(asc(kmzPlacemarks.placemarkIndex)),
    db
      .select()
      .from(kmzGeometries)
      .where(
        and(
          eq(kmzGeometries.kmzDocumentId, doc.id),
          eq(kmzGeometries.projectId, projectId)
        )
      )
      .orderBy(asc(kmzGeometries.placemarkId), asc(kmzGeometries.geometryIndex)),
    db
      .select()
      .from(kmzCoordinateBlocks)
      .where(
        and(
          eq(kmzCoordinateBlocks.kmzDocumentId, doc.id),
          eq(kmzCoordinateBlocks.projectId, projectId)
        )
      )
      .orderBy(asc(kmzCoordinateBlocks.blockIndex)),
  ]);

  return {
    document: doc,
    placemarks,
    geometries,
    coordinateBlocks,
  };
}

export async function ingestManifestKmzFile(
  projectId: string,
  manifestFileId: string,
  options?: IngestKmzOptions,
  deps?: KmzIngestionServiceDeps
): Promise<IngestKmzResult> {
  const lockKey = `${projectId}:${manifestFileId}`;
  return withKmzManifestLock(lockKey, async () => {
    const db = deps?.db ?? getDb();
    const force = options?.force === true;
    const requestedDocumentId = options?.documentId ?? null;

    const [project] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);

    if (!project) {
      throw new KmzServiceError(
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
      throw new KmzServiceError(
        `Registered manifest file "${manifestFileId}" was not found for project "${projectId}".`,
        404,
        "MANIFEST_FILE_NOT_FOUND"
      );
    }

    const { file: manifestFile, manifest } = joined;
    const ext = manifestFile.extension.toLowerCase();
    if (
      (ext !== ".kmz" && ext !== ".kml") ||
      manifestFile.sourceRole !== "SOURCE_DOCUMENT"
    ) {
      throw new KmzServiceError(
        `Manifest file "${manifestFile.relativePath}" is not a registered .kmz/.kml source document.`,
        400,
        "UNSUPPORTED_FILE_TYPE"
      );
    }

    if (manifestFile.registrationStatus === "MISSING") {
      throw new KmzServiceError(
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
        throw new KmzServiceError(
          `Document "${requestedDocumentId}" was not found.`,
          404,
          "DOCUMENT_NOT_FOUND"
        );
      }
      if (doc.projectId !== manifest.projectId) {
        throw new KmzServiceError(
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
      throw new KmzServiceError(
        `File size mismatch for "${manifestFile.relativePath}". Rescan dataset before ingesting.`,
        409,
        "SHA256_MISMATCH"
      );
    }

    const actualSha256 = await computeFileSha256Streaming(resolvedFilePath);
    if (actualSha256 !== manifestFile.sha256) {
      throw new KmzServiceError(
        `SHA-256 mismatch for "${manifestFile.relativePath}". Rescan dataset before ingesting.`,
        409,
        "SHA256_MISMATCH"
      );
    }

    const [existingDoc] = await db
      .select()
      .from(kmzDocuments)
      .where(eq(kmzDocuments.manifestFileId, manifestFile.id))
      .limit(1);

    if (existingDoc && existingDoc.projectId !== manifest.projectId) {
      throw new KmzServiceError(
        `Existing KMZ document "${existingDoc.id}" belongs to project "${existingDoc.projectId}".`,
        403,
        "OWNERSHIP_MISMATCH"
      );
    }

    if (existingDoc) {
      const isTerminalSuccess =
        existingDoc.extractionStatus === "EXTRACTED" ||
        existingDoc.extractionStatus === "NEEDS_REVIEW" ||
        existingDoc.extractionStatus === "EMPTY";

      if (existingDoc.sha256 === actualSha256 && isTerminalSuccess && !force) {
        const cachedDetail = await getKmzDocumentDetail(
          manifest.projectId,
          existingDoc.id,
          deps
        );
        return {
          reprocessed: false,
          cached: true,
          detail: cachedDetail,
        };
      }

      if (existingDoc.sha256 !== actualSha256 && isTerminalSuccess && !force) {
        throw new KmzServiceError(
          `Manifest file "${manifestFile.relativePath}" hash changed since prior ingestion. Pass force=true to reprocess.`,
          409,
          "HASH_CHANGED_REQUIRES_FORCE"
        );
      }
    }

    let parsed: KmzParsedResult;
    try {
      parsed = await parseKmzOrKmlStreaming(resolvedFilePath, {
        sourceManifestFileId: manifestFile.id,
        sourceDocumentId: requestedDocumentId ?? undefined,
        sourceFileHash: actualSha256,
        limits: deps?.limits,
      });
    } catch (error) {
      await recordFailureAuditLog({
        db,
        projectId: manifest.projectId,
        entityId: existingDoc?.id ?? manifestFile.id,
        manifestFileId: manifestFile.id,
        relativePath: manifestFile.relativePath,
        error,
      });
      throw error;
    }

    const now = new Date().toISOString();
    const kmzDocumentId = randomUUID();

    try {
      await db.transaction(async (tx) => {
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
          throw new KmzServiceError(
            "Manifest ownership changed or disappeared during transaction.",
            403,
            "OWNERSHIP_MISMATCH"
          );
        }

        let txDocumentOwnerProjectId = documentOwnerProjectId;
        if (requestedDocumentId !== null) {
          const [txDoc] = await tx
            .select({ id: documents.id, projectId: documents.projectId })
            .from(documents)
            .where(eq(documents.id, requestedDocumentId))
            .limit(1);

          if (!txDoc || txDoc.projectId !== txManifestJoin.manifestProjectId) {
            throw new KmzServiceError(
              `Document "${requestedDocumentId}" ownership check failed inside transaction.`,
              403,
              "OWNERSHIP_MISMATCH"
            );
          }
          txDocumentOwnerProjectId = txDoc.projectId;
        }

        const bundle = buildPersistenceBundle({
          kmzDocumentId,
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

        assertKmzOwnershipConsistency(bundle, {
          manifestOwnerProjectId: txManifestJoin.manifestProjectId,
          documentOwnerProjectId: txDocumentOwnerProjectId,
        });

        if (existingDoc) {
          await tx
            .delete(kmzDocuments)
            .where(
              and(
                eq(kmzDocuments.id, existingDoc.id),
                eq(kmzDocuments.projectId, txManifestJoin.manifestProjectId)
              )
            );
        }

        await tx.insert(kmzDocuments).values(bundle.document);

        await insertInBatches(
          bundle.placemarks,
          KMZ_INSERT_BATCH_SIZE,
          async (slice, batchIndex) => {
            await deps?.onBeforeBatchInsert?.({
              kmzDocumentId,
              table: "kmz_placemarks",
              batchIndex,
              rowCountInBatch: slice.length,
            });
            await tx.insert(kmzPlacemarks).values(slice);
          }
        );

        await insertInBatches(
          bundle.geometries,
          KMZ_INSERT_BATCH_SIZE,
          async (slice, batchIndex) => {
            await deps?.onBeforeBatchInsert?.({
              kmzDocumentId,
              table: "kmz_geometries",
              batchIndex,
              rowCountInBatch: slice.length,
            });
            await tx.insert(kmzGeometries).values(slice);
          }
        );

        await insertInBatches(
          bundle.coordinateBlocks,
          KMZ_INSERT_BATCH_SIZE,
          async (slice, batchIndex) => {
            await deps?.onBeforeBatchInsert?.({
              kmzDocumentId,
              table: "kmz_coordinate_blocks",
              batchIndex,
              rowCountInBatch: slice.length,
            });
            await tx.insert(kmzCoordinateBlocks).values(slice);
          }
        );

        await tx.insert(auditLogs).values({
          id: randomUUID(),
          projectId: txManifestJoin.manifestProjectId,
          entityType: "kmz_document",
          entityId: kmzDocumentId,
          action: "KMZ_INGESTED",
          actor: "engineer",
          metadataJson: JSON.stringify({
            manifestFileId: manifestFile.id,
            relativePath: manifestFile.relativePath,
            sha256: actualSha256,
            extractionStatus: bundle.document.extractionStatus,
            placemarkCount: bundle.document.placemarkCount,
            geometryCount: bundle.document.geometryCount,
            coordinateBlockCount: bundle.document.coordinateBlockCount,
            coordinateTupleCount: bundle.document.coordinateTupleCount,
            zeroOriginTupleCount: bundle.document.zeroOriginTupleCount,
            reprocessed: Boolean(existingDoc),
          }),
          createdAt: now,
        });
      });
    } catch (error) {
      await recordFailureAuditLog({
        db,
        projectId: manifest.projectId,
        entityId: existingDoc?.id ?? manifestFile.id,
        manifestFileId: manifestFile.id,
        relativePath: manifestFile.relativePath,
        error,
      });
      throw error;
    }

    const detail = await getKmzDocumentDetail(
      manifest.projectId,
      kmzDocumentId,
      deps
    );

    return {
      reprocessed: Boolean(existingDoc),
      cached: false,
      detail,
    };
  });
}
