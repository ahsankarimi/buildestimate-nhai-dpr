import { and, asc, eq, sql } from "drizzle-orm";
import { getDb, type AppDatabase } from "@/db";
import {
  datasetManifestFiles,
  datasetManifests,
  kmzCoordinateBlocks,
  kmzDocuments,
  kmzGeometries,
  kmzPlacemarks,
  projects,
  type KmzCoordinateBlockRecord,
  type KmzDocumentRecord,
  type KmzGeometryRecord,
  type KmzPlacemarkRecord,
} from "@/db/schema";
import { KmzServiceError } from "./kmz-ingestion-service";
import type { KmlCoordinateTuple } from "./extraction-types";

export const KMZ_DEFAULT_PLACEMARK_PAGE_LIMIT = 25;
export const KMZ_MAX_PLACEMARK_PAGE_LIMIT = 50;
export const KMZ_DEFAULT_BLOCK_PAGE_LIMIT = 50;
export const KMZ_MAX_BLOCK_PAGE_LIMIT = 100;

export interface RegisteredKmzManifestFileDto {
  manifestFileId: string;
  manifestId: string;
  datasetName: string;
  fileName: string;
  relativePath: string;
  fileSizeBytes: number;
  sha256: string;
  registrationStatus: string;
  ingestedKmzDocumentId: string | null;
  extractionStatus: KmzDocumentRecord["extractionStatus"] | null;
  ingestedAt: string | null;
  lastVerifiedAt: string;
}

export interface ProjectKmzOverviewDto {
  documents: KmzDocumentRecord[];
  registeredKmzFiles: RegisteredKmzManifestFileDto[];
}

export interface KmzPlacemarkSummaryView
  extends Omit<
    KmzPlacemarkRecord,
    "folderPathJson" | "inlineStyleJson" | "extendedDataJson" | "warningsJson"
  > {
  folderPath: string[];
  inlineStyle: Record<string, unknown> | null;
  extendedData: Record<string, unknown> | null;
  warnings: Array<{ code: string; message: string; line?: number }>;
}

export interface KmzDocumentPaginatedOverviewDto {
  document: Omit<
    KmzDocumentRecord,
    "documentsMetadataJson" | "warningsJson"
  > & {
    warnings: Array<{ code: string; message: string; line?: number }>;
    preflight: Record<string, unknown> | null;
    kmlDocuments: Array<Record<string, unknown>>;
  };
  totalPlacemarks: number;
  placemarkOffset: number;
  placemarkLimit: number;
  hasMorePlacemarks: boolean;
  placemarks: KmzPlacemarkSummaryView[];
}

export interface KmzCoordinateBlockDetailView {
  block: Omit<KmzCoordinateBlockRecord, "tuplesJson"> & {
    tuples: KmlCoordinateTuple[];
  };
  geometry: KmzGeometryRecord | null;
}

export interface KmzPlacemarkBlocksPageDto {
  placemark: KmzPlacemarkSummaryView;
  totalBlocks: number;
  blockOffset: number;
  blockLimit: number;
  hasMoreBlocks: boolean;
  blocks: KmzCoordinateBlockDetailView[];
  unsupportedOrContainerGeometries: KmzGeometryRecord[];
}

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toPlacemarkSummary(pm: KmzPlacemarkRecord): KmzPlacemarkSummaryView {
  const {
    folderPathJson,
    inlineStyleJson,
    extendedDataJson,
    warningsJson,
    ...base
  } = pm;
  return {
    ...base,
    folderPath: safeParseJson<string[]>(folderPathJson, []),
    inlineStyle: safeParseJson<Record<string, unknown> | null>(
      inlineStyleJson,
      null
    ),
    extendedData: safeParseJson<Record<string, unknown> | null>(
      extendedDataJson,
      null
    ),
    warnings: safeParseJson<
      Array<{ code: string; message: string; line?: number }>
    >(warningsJson, []),
  };
}

export async function listProjectKmzDocuments(
  projectId: string,
  deps?: { db?: AppDatabase }
): Promise<ProjectKmzOverviewDto> {
  const db = deps?.db ?? getDb();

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

  const docRows = await db
    .select()
    .from(kmzDocuments)
    .where(eq(kmzDocuments.projectId, projectId))
    .orderBy(asc(kmzDocuments.fileName));

  const docByManifestFileId = new Map<string, KmzDocumentRecord>(
    docRows.map((d) => [d.manifestFileId, d])
  );

  const manifestKmzRows = await db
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
        eq(datasetManifestFiles.sourceRole, "SOURCE_DOCUMENT"),
        sql`lower(${datasetManifestFiles.extension}) IN ('.kmz', '.kml')`
      )
    )
    .orderBy(asc(datasetManifestFiles.originalFilename));

  return {
    documents: docRows,
    registeredKmzFiles: manifestKmzRows.map(({ file, manifestName }) => {
      const doc = docByManifestFileId.get(file.id);
      return {
        manifestFileId: file.id,
        manifestId: file.manifestId,
        datasetName: manifestName,
        fileName: file.originalFilename,
        relativePath: file.relativePath,
        fileSizeBytes: file.fileSizeBytes,
        sha256: file.sha256,
        registrationStatus: file.registrationStatus,
        ingestedKmzDocumentId: doc?.id ?? null,
        extractionStatus: doc?.extractionStatus ?? null,
        ingestedAt: doc?.ingestedAt ?? null,
        lastVerifiedAt: file.lastVerifiedAt,
      };
    }),
  };
}

export async function getKmzDocumentPaginatedOverview(
  projectId: string,
  kmzDocumentId: string,
  options?: { placemarkOffset?: number; placemarkLimit?: number },
  deps?: { db?: AppDatabase }
): Promise<KmzDocumentPaginatedOverviewDto> {
  const db = deps?.db ?? getDb();
  const placemarkOffset = Math.max(0, options?.placemarkOffset ?? 0);
  const placemarkLimit = Math.min(
    KMZ_MAX_PLACEMARK_PAGE_LIMIT,
    Math.max(1, options?.placemarkLimit ?? KMZ_DEFAULT_PLACEMARK_PAGE_LIMIT)
  );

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

  const [countRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(kmzPlacemarks)
    .where(
      and(
        eq(kmzPlacemarks.kmzDocumentId, doc.id),
        eq(kmzPlacemarks.projectId, projectId)
      )
    );

  const totalPlacemarks = Number(countRow?.count ?? 0);

  const pagePlacemarks = await db
    .select()
    .from(kmzPlacemarks)
    .where(
      and(
        eq(kmzPlacemarks.kmzDocumentId, doc.id),
        eq(kmzPlacemarks.projectId, projectId)
      )
    )
    .orderBy(asc(kmzPlacemarks.placemarkIndex))
    .limit(placemarkLimit)
    .offset(placemarkOffset);

  const parsedMeta = safeParseJson<{
    preflight?: Record<string, unknown> | null;
    documents?: Array<Record<string, unknown>>;
  }>(doc.documentsMetadataJson, {});

  const { documentsMetadataJson: _omittedMeta, warningsJson, ...docBase } = doc;
  void _omittedMeta;

  return {
    document: {
      ...docBase,
      warnings: safeParseJson<
        Array<{ code: string; message: string; line?: number }>
      >(warningsJson, []),
      preflight: parsedMeta.preflight ?? null,
      kmlDocuments: Array.isArray(parsedMeta.documents)
        ? parsedMeta.documents
        : [],
    },
    totalPlacemarks,
    placemarkOffset,
    placemarkLimit,
    hasMorePlacemarks: placemarkOffset + pagePlacemarks.length < totalPlacemarks,
    placemarks: pagePlacemarks.map(toPlacemarkSummary),
  };
}

export async function getKmzPlacemarkCoordinateBlocks(
  projectId: string,
  kmzDocumentId: string,
  placemarkId: string,
  options?: { blockOffset?: number; blockLimit?: number },
  deps?: { db?: AppDatabase }
): Promise<KmzPlacemarkBlocksPageDto> {
  const db = deps?.db ?? getDb();
  const blockOffset = Math.max(0, options?.blockOffset ?? 0);
  const blockLimit = Math.min(
    KMZ_MAX_BLOCK_PAGE_LIMIT,
    Math.max(1, options?.blockLimit ?? KMZ_DEFAULT_BLOCK_PAGE_LIMIT)
  );

  const [pm] = await db
    .select()
    .from(kmzPlacemarks)
    .where(
      and(
        eq(kmzPlacemarks.id, placemarkId),
        eq(kmzPlacemarks.kmzDocumentId, kmzDocumentId),
        eq(kmzPlacemarks.projectId, projectId)
      )
    )
    .limit(1);

  if (!pm) {
    throw new KmzServiceError(
      `Placemark "${placemarkId}" was not found for KMZ document "${kmzDocumentId}".`,
      404,
      "KMZ_DOCUMENT_NOT_FOUND"
    );
  }

  const [countRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(kmzCoordinateBlocks)
    .where(
      and(
        eq(kmzCoordinateBlocks.placemarkId, pm.id),
        eq(kmzCoordinateBlocks.kmzDocumentId, kmzDocumentId),
        eq(kmzCoordinateBlocks.projectId, projectId)
      )
    );
  const totalBlocks = Number(countRow?.count ?? 0);

  const pageBlocks = await db
    .select()
    .from(kmzCoordinateBlocks)
    .where(
      and(
        eq(kmzCoordinateBlocks.placemarkId, pm.id),
        eq(kmzCoordinateBlocks.kmzDocumentId, kmzDocumentId),
        eq(kmzCoordinateBlocks.projectId, projectId)
      )
    )
    .orderBy(asc(kmzCoordinateBlocks.blockIndex), asc(kmzCoordinateBlocks.ringIndex))
    .limit(blockLimit)
    .offset(blockOffset);

  const allGeoms = await db
    .select()
    .from(kmzGeometries)
    .where(
      and(
        eq(kmzGeometries.placemarkId, pm.id),
        eq(kmzGeometries.kmzDocumentId, kmzDocumentId),
        eq(kmzGeometries.projectId, projectId)
      )
    )
    .orderBy(asc(kmzGeometries.geometryIndex))
    .limit(KMZ_MAX_BLOCK_PAGE_LIMIT * 2);

  const geomById = new Map<string, KmzGeometryRecord>(
    allGeoms.map((g) => [g.id, g])
  );

  return {
    placemark: toPlacemarkSummary(pm),
    totalBlocks,
    blockOffset,
    blockLimit,
    hasMoreBlocks: blockOffset + pageBlocks.length < totalBlocks,
    blocks: pageBlocks.map(({ tuplesJson, ...blockBase }) => ({
      block: {
        ...blockBase,
        tuples: safeParseJson<KmlCoordinateTuple[]>(tuplesJson, []),
      },
      geometry: geomById.get(blockBase.geometryId) ?? null,
    })),
    unsupportedOrContainerGeometries: allGeoms.filter(
      (g) =>
        g.geometryType === "MultiGeometry" || g.geometryType === "Unsupported"
    ),
  };
}
