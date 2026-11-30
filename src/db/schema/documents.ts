import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { projects } from "./projects";

export const DOCUMENT_TYPES = [
  "MAIN_REPORT",
  "BOQ",
  "GAD",
  "SCHEDULE",
  "ALIGNMENT_PLAN",
  "STRUCTURES",
  "GEOTECH",
  "PAVEMENT_DESIGN",
  "COST_ESTIMATE",
  "TRAFFIC_STUDY",
  "DRAWINGS",
  "ANNEXURE",
  "OTHER",
] as const;

export const MODULE2_DOCUMENT_CATEGORIES = [
  "MAIN_REPORT",
  "BOQ",
  "GAD",
  "SCHEDULE",
  "ALIGNMENT_PLAN",
  "STRUCTURES",
  "GEOTECH",
  "PAVEMENT_DESIGN",
  "OTHER",
] as const;

export const DOCUMENT_TYPE_LABELS: Record<(typeof DOCUMENT_TYPES)[number], string> =
  {
    MAIN_REPORT: "Main DPR Report",
    BOQ: "BOQ",
    GAD: "General Arrangement Drawing (GAD)",
    SCHEDULE: "Technical Schedule",
    ALIGNMENT_PLAN: "Alignment Plan",
    STRUCTURES: "Bridge and Structure Drawings",
    GEOTECH: "Geotechnical Investigation Report",
    PAVEMENT_DESIGN: "Pavement Design Report",
    COST_ESTIMATE: "Cost Estimate",
    TRAFFIC_STUDY: "Traffic Study",
    DRAWINGS: "Drawings",
    ANNEXURE: "Annexure",
    OTHER: "Other Supporting Documents",
  };

export const INGESTION_STATUSES = [
  "PENDING",
  "PROCESSING",
  "PARSED",
  "FAILED",
] as const;

export const PAGE_EXTRACTION_STATUSES = [
  "PENDING",
  "EXTRACTED",
  "NEEDS_REVIEW",
  "FAILED",
] as const;

export const PAGE_TEXT_SOURCES = ["DIGITAL", "OCR", "NONE"] as const;

export const OCR_STATUSES = [
  "NOT_NEEDED",
  "OCR_REQUIRED",
  "OCR_COMPLETED",
  "OCR_UNAVAILABLE",
  "OCR_FAILED",
] as const;

export type DocumentType = (typeof DOCUMENT_TYPES)[number];
export type IngestionStatus = (typeof INGESTION_STATUSES)[number];
export type PageExtractionStatus = (typeof PAGE_EXTRACTION_STATUSES)[number];
export type PageTextSource = (typeof PAGE_TEXT_SOURCES)[number];
export type OcrStatus = (typeof OCR_STATUSES)[number];

export const documents = sqliteTable(
  "documents",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    documentType: text("document_type", { enum: DOCUMENT_TYPES }).notNull(),
    fileName: text("file_name").notNull(),
    storageKey: text("storage_key").notNull(),
    mimeType: text("mime_type").notNull(),
    fileSizeBytes: integer("file_size_bytes").notNull(),
    sha256Checksum: text("sha256_checksum").notNull(),
    pageCount: integer("page_count"),
    tableCount: integer("table_count"),
    ingestionStatus: text("ingestion_status", { enum: INGESTION_STATUSES })
      .notNull()
      .default("PENDING"),
    processingStartedAt: text("processing_started_at"),
    processingCompletedAt: text("processing_completed_at"),
    processingError: text("processing_error"),
    pdfMetadataJson: text("pdf_metadata_json"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_documents_project").on(table.projectId),
    index("idx_documents_status").on(table.ingestionStatus),
    uniqueIndex("uq_documents_project_checksum").on(
      table.projectId,
      table.sha256Checksum
    ),
  ]
);

export const pages = sqliteTable(
  "pages",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    pageNumber: integer("page_number").notNull(),
    sectionHeading: text("section_heading"),
    rawText: text("raw_text"),
    widthPoints: real("width_points"),
    heightPoints: real("height_points"),
    rotation: integer("rotation"),
    charCount: integer("char_count").notNull().default(0),
    textSource: text("text_source", { enum: PAGE_TEXT_SOURCES })
      .notNull()
      .default("NONE"),
    ocrRequired: integer("ocr_required", { mode: "boolean" })
      .notNull()
      .default(false),
    ocrStatus: text("ocr_status", { enum: OCR_STATUSES })
      .notNull()
      .default("NOT_NEEDED"),
    ocrLanguage: text("ocr_language"),
    ocrText: text("ocr_text"),
    ocrConfidence: real("ocr_confidence"),
    ocrError: text("ocr_error"),
    tablesJson: text("tables_json"),
    extractionMetaJson: text("extraction_meta_json"),
    extractionStatus: text("extraction_status", {
      enum: PAGE_EXTRACTION_STATUSES,
    })
      .notNull()
      .default("PENDING"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at"),
  },
  (table) => [
    uniqueIndex("uq_pages_document_page_number").on(
      table.documentId,
      table.pageNumber
    ),
    index("idx_pages_document_ocr").on(table.documentId, table.ocrStatus),
  ]
);

export type DocumentRecord = typeof documents.$inferSelect;
export type NewDocumentRecord = typeof documents.$inferInsert;
export type PageRecord = typeof pages.$inferSelect;
export type NewPageRecord = typeof pages.$inferInsert;
