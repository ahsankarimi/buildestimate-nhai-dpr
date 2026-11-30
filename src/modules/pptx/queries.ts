import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb, type AppDatabase } from "@/db";
import {
  datasetManifestFiles,
  datasetManifests,
  pptxExtractedItems,
  pptxMediaReferences,
  pptxPresentations,
  pptxSlides,
  pptxSpeakerNotes,
  pptxTables,
  projects,
  type PptxExtractedItemRecord,
  type PptxMediaReferenceRecord,
  type PptxPresentationRecord,
  type PptxSlideRecord,
  type PptxSpeakerNoteRecord,
  type PptxTableRecord,
} from "@/db/schema";
import { PptxServiceError } from "./ingestion-service";
import type { PptxTableRow } from "./extraction-types";

export const PPTX_DEFAULT_SLIDE_PAGE_LIMIT = 25;
export const PPTX_MAX_SLIDE_PAGE_LIMIT = 50;

export interface RegisteredPptxManifestFileDto {
  manifestFileId: string;
  manifestId: string;
  datasetName: string;
  fileName: string;
  relativePath: string;
  fileSizeBytes: number;
  sha256: string;
  registrationStatus: string;
  ingestedPresentationId: string | null;
  extractionStatus: PptxPresentationRecord["extractionStatus"] | null;
  ingestedAt: string | null;
  lastVerifiedAt: string;
}

export interface ProjectPptxOverviewDto {
  presentations: PptxPresentationRecord[];
  registeredPptxFiles: RegisteredPptxManifestFileDto[];
}

export interface PptxParsedTableView extends Omit<PptxTableRecord, "rowsJson" | "warningsJson"> {
  rows: PptxTableRow[];
  warnings: string[];
}

export interface PptxSlideDetailView {
  slide: Omit<PptxSlideRecord, "warningsJson"> & { warnings: string[] };
  items: Array<Omit<PptxExtractedItemRecord, "warningsJson"> & { warnings: string[] }>;
  tables: PptxParsedTableView[];
  mediaReferences: PptxMediaReferenceRecord[];
  speakerNote: PptxSpeakerNoteRecord | null;
}

export interface PptxPresentationPaginatedDetailDto {
  presentation: Omit<PptxPresentationRecord, "extractionMetadataJson"> & {
    warnings: string[];
    metadata: Record<string, unknown> | null;
    preflight: Record<string, unknown> | null;
  };
  totalSlides: number;
  slideOffset: number;
  slideLimit: number;
  hasMoreSlides: boolean;
  slides: PptxSlideDetailView[];
}

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function listProjectPptxPresentations(
  projectId: string,
  deps?: { db?: AppDatabase }
): Promise<ProjectPptxOverviewDto> {
  const db = deps?.db ?? getDb();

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

  const presentationRows = await db
    .select()
    .from(pptxPresentations)
    .where(eq(pptxPresentations.projectId, projectId))
    .orderBy(asc(pptxPresentations.fileName));

  const presentationByManifestFileId = new Map<string, PptxPresentationRecord>(
    presentationRows.map((p) => [p.manifestFileId, p])
  );

  const manifestPptxRows = await db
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
        eq(datasetManifestFiles.extension, ".pptx"),
        eq(datasetManifestFiles.sourceRole, "SOURCE_DOCUMENT")
      )
    )
    .orderBy(asc(datasetManifestFiles.originalFilename));

  return {
    presentations: presentationRows,
    registeredPptxFiles: manifestPptxRows.map(({ file, manifestName }) => {
      const pres = presentationByManifestFileId.get(file.id);
      return {
        manifestFileId: file.id,
        manifestId: file.manifestId,
        datasetName: manifestName,
        fileName: file.originalFilename,
        relativePath: file.relativePath,
        fileSizeBytes: file.fileSizeBytes,
        sha256: file.sha256,
        registrationStatus: file.registrationStatus,
        ingestedPresentationId: pres?.id ?? null,
        extractionStatus: pres?.extractionStatus ?? null,
        ingestedAt: pres?.ingestedAt ?? null,
        lastVerifiedAt: file.lastVerifiedAt,
      };
    }),
  };
}

export async function getPptxPresentationOverview(
  projectId: string,
  presentationId: string,
  options?: { slideOffset?: number; slideLimit?: number },
  deps?: { db?: AppDatabase }
): Promise<PptxPresentationPaginatedDetailDto> {
  const db = deps?.db ?? getDb();
  const slideOffset = Math.max(0, options?.slideOffset ?? 0);
  const slideLimit = Math.min(
    PPTX_MAX_SLIDE_PAGE_LIMIT,
    Math.max(1, options?.slideLimit ?? PPTX_DEFAULT_SLIDE_PAGE_LIMIT)
  );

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

  const allSlideIds = await db
    .select({ id: pptxSlides.id })
    .from(pptxSlides)
    .where(
      and(
        eq(pptxSlides.presentationId, presentation.id),
        eq(pptxSlides.projectId, projectId)
      )
    )
    .orderBy(asc(pptxSlides.slideOrder));

  const totalSlides = allSlideIds.length;
  const pageSlides = await db
    .select()
    .from(pptxSlides)
    .where(
      and(
        eq(pptxSlides.presentationId, presentation.id),
        eq(pptxSlides.projectId, projectId)
      )
    )
    .orderBy(asc(pptxSlides.slideOrder))
    .limit(slideLimit)
    .offset(slideOffset);

  const pageSlideIds = pageSlides.map((s) => s.id);

  const [itemRows, tableRows, mediaRows, noteRows] =
    pageSlideIds.length === 0
      ? [[], [], [], []]
      : await Promise.all([
          db
            .select()
            .from(pptxExtractedItems)
            .where(
              and(
                eq(pptxExtractedItems.presentationId, presentation.id),
                eq(pptxExtractedItems.projectId, projectId),
                inArray(pptxExtractedItems.slideId, pageSlideIds)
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
                eq(pptxTables.projectId, projectId),
                inArray(pptxTables.slideId, pageSlideIds)
              )
            )
            .orderBy(asc(pptxTables.tableIndex)),
          db
            .select()
            .from(pptxMediaReferences)
            .where(
              and(
                eq(pptxMediaReferences.presentationId, presentation.id),
                eq(pptxMediaReferences.projectId, projectId),
                inArray(pptxMediaReferences.slideId, pageSlideIds)
              )
            )
            .orderBy(asc(pptxMediaReferences.relationshipId)),
          db
            .select()
            .from(pptxSpeakerNotes)
            .where(
              and(
                eq(pptxSpeakerNotes.presentationId, presentation.id),
                eq(pptxSpeakerNotes.projectId, projectId),
                inArray(pptxSpeakerNotes.slideId, pageSlideIds)
              )
            ),
        ]);

  const parsedMeta = safeParseJson<{
    metadata?: Record<string, unknown> | null;
    preflight?: Record<string, unknown> | null;
    warnings?: string[];
  }>(presentation.extractionMetadataJson, {});

  const { extractionMetadataJson: _omitted, ...presentationBase } = presentation;
  void _omitted;

  return {
    presentation: {
      ...presentationBase,
      warnings: Array.isArray(parsedMeta.warnings) ? parsedMeta.warnings : [],
      metadata: parsedMeta.metadata ?? null,
      preflight: parsedMeta.preflight ?? null,
    },
    totalSlides,
    slideOffset,
    slideLimit,
    hasMoreSlides: slideOffset + pageSlides.length < totalSlides,
    slides: pageSlides.map((slide) => {
      const { warningsJson: slideWarningsRaw, ...slideBase } = slide;
      return {
        slide: {
          ...slideBase,
          warnings: safeParseJson<string[]>(slideWarningsRaw, []),
        },
        items: itemRows
          .filter((item) => item.slideId === slide.id)
          .map(({ warningsJson, ...itemBase }) => ({
            ...itemBase,
            warnings: safeParseJson<string[]>(warningsJson, []),
          })),
        tables: tableRows
          .filter((table) => table.slideId === slide.id)
          .map(({ rowsJson, warningsJson, ...tableBase }) => ({
            ...tableBase,
            rows: safeParseJson<PptxTableRow[]>(rowsJson, []),
            warnings: safeParseJson<string[]>(warningsJson, []),
          })),
        mediaReferences: mediaRows.filter((m) => m.slideId === slide.id),
        speakerNote: noteRows.find((n) => n.slideId === slide.id) ?? null,
      };
    }),
  };
}
