import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { datasetManifestFiles } from "./datasets";
import { documents } from "./documents";
import { projects } from "./projects";

export const PPTX_PRESENTATION_STATUSES = [
  "PENDING",
  "PROCESSING",
  "EXTRACTED",
  "NEEDS_REVIEW",
  "FAILED",
] as const;

export const PPTX_ITEM_EXTRACTION_STATUSES = [
  "EXTRACTED",
  "EMPTY",
  "NEEDS_REVIEW",
  "UNSUPPORTED",
  "ERROR",
] as const;

export const PPTX_CONTENT_TYPES = [
  "SLIDE_TITLE",
  "SLIDE_TEXT",
  "SPEAKER_NOTE",
  "TABLE",
  "CHART_REFERENCE",
  "MEDIA_REFERENCE",
  "UNSUPPORTED_OBJECT",
] as const;

export const PPTX_MEDIA_TYPES = ["IMAGE", "VIDEO", "AUDIO", "UNKNOWN"] as const;

export type PptxPresentationStatus =
  (typeof PPTX_PRESENTATION_STATUSES)[number];
export type PptxItemExtractionStatus =
  (typeof PPTX_ITEM_EXTRACTION_STATUSES)[number];
export type PptxContentType = (typeof PPTX_CONTENT_TYPES)[number];
export type PptxMediaType = (typeof PPTX_MEDIA_TYPES)[number];

export const pptxPresentations = sqliteTable(
  "pptx_presentations",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    manifestFileId: text("manifest_file_id")
      .notNull()
      .references(() => datasetManifestFiles.id, { onDelete: "cascade" }),
    documentId: text("document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    fileName: text("file_name").notNull(),
    relativePath: text("relative_path").notNull(),
    fileSizeBytes: integer("file_size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    parserVersion: text("parser_version").notNull().default("5.2A"),
    extractionStatus: text("extraction_status", {
      enum: PPTX_PRESENTATION_STATUSES,
    })
      .notNull()
      .default("PENDING"),
    slideCount: integer("slide_count").notNull().default(0),
    hiddenSlideCount: integer("hidden_slide_count").notNull().default(0),
    extractedItemCount: integer("extracted_item_count").notNull().default(0),
    tableCount: integer("table_count").notNull().default(0),
    mediaReferenceCount: integer("media_reference_count").notNull().default(0),
    notesCount: integer("notes_count").notNull().default(0),
    chartCount: integer("chart_count").notNull().default(0),
    warningCount: integer("warning_count").notNull().default(0),
    errorCount: integer("error_count").notNull().default(0),
    extractionMetadataJson: text("extraction_metadata_json"),
    ingestedAt: text("ingested_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("uq_pptx_presentations_manifest_file").on(table.manifestFileId),
    index("idx_pptx_presentations_project").on(table.projectId),
    index("idx_pptx_presentations_status").on(table.extractionStatus),
  ]
);

export const pptxSlides = sqliteTable(
  "pptx_slides",
  {
    id: text("id").primaryKey(),
    presentationId: text("presentation_id")
      .notNull()
      .references(() => pptxPresentations.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    slideNumber: integer("slide_number").notNull(),
    slideOrder: integer("slide_order").notNull(),
    slideIdAttr: text("slide_id_attr"),
    sourcePartPath: text("source_part_path").notNull(),
    isHidden: integer("is_hidden", { mode: "boolean" })
      .notNull()
      .default(false),
    extractionStatus: text("extraction_status", {
      enum: PPTX_ITEM_EXTRACTION_STATUSES,
    })
      .notNull()
      .default("EXTRACTED"),
    title: text("title"),
    itemCount: integer("item_count").notNull().default(0),
    tableCount: integer("table_count").notNull().default(0),
    mediaReferenceCount: integer("media_reference_count").notNull().default(0),
    notesPresent: integer("notes_present", { mode: "boolean" })
      .notNull()
      .default(false),
    warningsJson: text("warnings_json"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("uq_pptx_slides_pres_number").on(
      table.presentationId,
      table.slideNumber
    ),
    uniqueIndex("uq_pptx_slides_pres_order").on(
      table.presentationId,
      table.slideOrder
    ),
    index("idx_pptx_slides_project").on(table.projectId),
  ]
);

export const pptxExtractedItems = sqliteTable(
  "pptx_extracted_items",
  {
    id: text("id").primaryKey(),
    slideId: text("slide_id")
      .notNull()
      .references(() => pptxSlides.id, { onDelete: "cascade" }),
    presentationId: text("presentation_id")
      .notNull()
      .references(() => pptxPresentations.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    itemIndex: integer("item_index").notNull(),
    slideNumber: integer("slide_number").notNull(),
    slideOrder: integer("slide_order").notNull(),
    contentType: text("content_type", {
      enum: PPTX_CONTENT_TYPES,
    }).notNull(),
    text: text("text").notNull(),
    sourcePartPath: text("source_part_path").notNull(),
    shapeId: text("shape_id"),
    shapeName: text("shape_name"),
    relationshipId: text("relationship_id"),
    extractionStatus: text("extraction_status", {
      enum: PPTX_ITEM_EXTRACTION_STATUSES,
    }).notNull(),
    warningsJson: text("warnings_json"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_pptx_items_slide").on(table.slideId, table.itemIndex),
    index("idx_pptx_items_pres_type").on(
      table.presentationId,
      table.contentType
    ),
    index("idx_pptx_items_project").on(table.projectId),
  ]
);

export const pptxTables = sqliteTable(
  "pptx_tables",
  {
    id: text("id").primaryKey(),
    slideId: text("slide_id")
      .notNull()
      .references(() => pptxSlides.id, { onDelete: "cascade" }),
    presentationId: text("presentation_id")
      .notNull()
      .references(() => pptxPresentations.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    tableIndex: integer("table_index").notNull(),
    sourcePartPath: text("source_part_path").notNull(),
    shapeId: text("shape_id"),
    shapeName: text("shape_name"),
    relationshipId: text("relationship_id"),
    rowCount: integer("row_count").notNull().default(0),
    colCount: integer("col_count").notNull().default(0),
    hasMergedCells: integer("has_merged_cells", { mode: "boolean" })
      .notNull()
      .default(false),
    reviewRequired: integer("review_required", { mode: "boolean" })
      .notNull()
      .default(false),
    extractionStatus: text("extraction_status", {
      enum: PPTX_ITEM_EXTRACTION_STATUSES,
    }).notNull(),
    rowsJson: text("rows_json").notNull(),
    warningsJson: text("warnings_json"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("uq_pptx_tables_slide_idx").on(table.slideId, table.tableIndex),
    index("idx_pptx_tables_project").on(table.projectId),
    index("idx_pptx_tables_pres").on(table.presentationId),
  ]
);

export const pptxMediaReferences = sqliteTable(
  "pptx_media_references",
  {
    id: text("id").primaryKey(),
    slideId: text("slide_id")
      .notNull()
      .references(() => pptxSlides.id, { onDelete: "cascade" }),
    presentationId: text("presentation_id")
      .notNull()
      .references(() => pptxPresentations.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    relationshipId: text("relationship_id").notNull(),
    targetPartPath: text("target_part_path").notNull(),
    sourcePartPath: text("source_part_path").notNull(),
    shapeId: text("shape_id"),
    shapeName: text("shape_name"),
    mediaType: text("media_type", {
      enum: PPTX_MEDIA_TYPES,
    }).notNull(),
    extension: text("extension").notNull(),
    extractionStatus: text("extraction_status", {
      enum: PPTX_ITEM_EXTRACTION_STATUSES,
    })
      .notNull()
      .default("EXTRACTED"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_pptx_media_slide").on(table.slideId),
    index("idx_pptx_media_pres").on(table.presentationId),
    index("idx_pptx_media_project").on(table.projectId),
  ]
);

export const pptxSpeakerNotes = sqliteTable(
  "pptx_speaker_notes",
  {
    id: text("id").primaryKey(),
    slideId: text("slide_id")
      .notNull()
      .references(() => pptxSlides.id, { onDelete: "cascade" }),
    presentationId: text("presentation_id")
      .notNull()
      .references(() => pptxPresentations.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    sourcePartPath: text("source_part_path").notNull(),
    notesText: text("notes_text").notNull(),
    extractionStatus: text("extraction_status", {
      enum: PPTX_ITEM_EXTRACTION_STATUSES,
    })
      .notNull()
      .default("EXTRACTED"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("uq_pptx_notes_slide").on(table.slideId),
    index("idx_pptx_notes_pres").on(table.presentationId),
    index("idx_pptx_notes_project").on(table.projectId),
  ]
);

export type PptxPresentationRecord = typeof pptxPresentations.$inferSelect;
export type NewPptxPresentationRecord = typeof pptxPresentations.$inferInsert;
export type PptxSlideRecord = typeof pptxSlides.$inferSelect;
export type NewPptxSlideRecord = typeof pptxSlides.$inferInsert;
export type PptxExtractedItemRecord = typeof pptxExtractedItems.$inferSelect;
export type NewPptxExtractedItemRecord =
  typeof pptxExtractedItems.$inferInsert;
export type PptxTableRecord = typeof pptxTables.$inferSelect;
export type NewPptxTableRecord = typeof pptxTables.$inferInsert;
export type PptxMediaReferenceRecord = typeof pptxMediaReferences.$inferSelect;
export type NewPptxMediaReferenceRecord =
  typeof pptxMediaReferences.$inferInsert;
export type PptxSpeakerNoteRecord = typeof pptxSpeakerNotes.$inferSelect;
export type NewPptxSpeakerNoteRecord = typeof pptxSpeakerNotes.$inferInsert;
