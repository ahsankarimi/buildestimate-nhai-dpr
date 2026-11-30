import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { datasetManifestFiles } from "./datasets";
import { documents } from "./documents";
import { projects } from "./projects";

export const XLSX_INGESTION_STATUSES = [
  "PENDING",
  "PROCESSING",
  "PARSED",
  "NEEDS_REVIEW",
  "FAILED",
] as const;

export const XLSX_SHEET_VISIBILITY_STATES = [
  "visible",
  "hidden",
  "veryHidden",
] as const;

export const XLSX_SHEET_EXTRACTION_STATUSES = [
  "PARSED",
  "EMPTY",
  "NEEDS_REVIEW",
  "FAILED",
] as const;

export type XlsxIngestionStatus = (typeof XLSX_INGESTION_STATUSES)[number];
export type XlsxSheetVisibilityState =
  (typeof XLSX_SHEET_VISIBILITY_STATES)[number];
export type XlsxSheetExtractionStatus =
  (typeof XLSX_SHEET_EXTRACTION_STATUSES)[number];

export const xlsxWorkbooks = sqliteTable(
  "xlsx_workbooks",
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
    sha256: text("sha256").notNull(),
    fileSizeBytes: integer("file_size_bytes").notNull(),
    zipEntryCount: integer("zip_entry_count").notNull().default(0),
    totalUncompressedBytes: integer("total_uncompressed_bytes")
      .notNull()
      .default(0),
    compressionRatio: real("compression_ratio").notNull().default(0),
    sharedStringsCount: integer("shared_strings_count").notNull().default(0),
    worksheetCount: integer("worksheet_count").notNull().default(0),
    hiddenSheetCount: integer("hidden_sheet_count").notNull().default(0),
    veryHiddenSheetCount: integer("very_hidden_sheet_count")
      .notNull()
      .default(0),
    totalFormulas: integer("total_formulas").notNull().default(0),
    totalErrorCells: integer("total_error_cells").notNull().default(0),
    totalMergedRanges: integer("total_merged_ranges").notNull().default(0),
    ingestionStatus: text("ingestion_status", {
      enum: XLSX_INGESTION_STATUSES,
    })
      .notNull()
      .default("PENDING"),
    ingestionError: text("ingestion_error"),
    ingestedAt: text("ingested_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_xlsx_workbooks_project").on(table.projectId),
    index("idx_xlsx_workbooks_status").on(table.ingestionStatus),
    uniqueIndex("uq_xlsx_workbooks_manifest_file").on(table.manifestFileId),
  ]
);

export const xlsxWorksheets = sqliteTable(
  "xlsx_worksheets",
  {
    id: text("id").primaryKey(),
    workbookId: text("workbook_id")
      .notNull()
      .references(() => xlsxWorkbooks.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    sheetIndex: integer("sheet_index").notNull(),
    sheetName: text("sheet_name").notNull(),
    visibilityState: text("visibility_state", {
      enum: XLSX_SHEET_VISIBILITY_STATES,
    })
      .notNull()
      .default("visible"),
    targetXmlPath: text("target_xml_path").notNull(),
    rowCount: integer("row_count").notNull().default(0),
    colCount: integer("col_count").notNull().default(0),
    formulaCount: integer("formula_count").notNull().default(0),
    formulasWithCachedValue: integer("formulas_with_cached_value")
      .notNull()
      .default(0),
    formulasWithEmptyCachedElement: integer(
      "formulas_with_empty_cached_element"
    )
      .notNull()
      .default(0),
    formulasWithoutCachedElement: integer("formulas_without_cached_element")
      .notNull()
      .default(0),
    formulaErrorCount: integer("formula_error_count").notNull().default(0),
    nonFormulaErrorCount: integer("non_formula_error_count")
      .notNull()
      .default(0),
    unknownErrorCount: integer("unknown_error_count").notNull().default(0),
    errorSummaryJson: text("error_summary_json"),
    mergedRangesJson: text("merged_ranges_json"),
    hiddenRowIndicesJson: text("hidden_row_indices_json"),
    hiddenColRangesJson: text("hidden_col_ranges_json"),
    hiddenRowCount: integer("hidden_row_count").notNull().default(0),
    hiddenColCount: integer("hidden_col_count").notNull().default(0),
    extractionStatus: text("extraction_status", {
      enum: XLSX_SHEET_EXTRACTION_STATUSES,
    })
      .notNull()
      .default("PARSED"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_xlsx_worksheets_project").on(table.projectId),
    uniqueIndex("uq_xlsx_worksheets_wb_idx").on(
      table.workbookId,
      table.sheetIndex
    ),
  ]
);

export const xlsxSheetRows = sqliteTable(
  "xlsx_sheet_rows",
  {
    id: text("id").primaryKey(),
    worksheetId: text("worksheet_id")
      .notNull()
      .references(() => xlsxWorksheets.id, { onDelete: "cascade" }),
    workbookId: text("workbook_id")
      .notNull()
      .references(() => xlsxWorkbooks.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    rowNumber: integer("row_number").notNull(),
    isHidden: integer("is_hidden", { mode: "boolean" })
      .notNull()
      .default(false),
    hasFormula: integer("has_formula", { mode: "boolean" })
      .notNull()
      .default(false),
    hasError: integer("has_error", { mode: "boolean" })
      .notNull()
      .default(false),
    hasEmptyCachedFormula: integer("has_empty_cached_formula", {
      mode: "boolean",
    })
      .notNull()
      .default(false),
    cellsJson: text("cells_json").notNull(),
  },
  (table) => [
    index("idx_xlsx_sheet_rows_ws_error").on(table.worksheetId, table.hasError),
    index("idx_xlsx_sheet_rows_wb_row").on(table.workbookId, table.rowNumber),
    uniqueIndex("uq_xlsx_sheet_rows_ws_row").on(
      table.worksheetId,
      table.rowNumber
    ),
  ]
);

export type XlsxWorkbookRecord = typeof xlsxWorkbooks.$inferSelect;
export type NewXlsxWorkbookRecord = typeof xlsxWorkbooks.$inferInsert;
export type XlsxWorksheetRecord = typeof xlsxWorksheets.$inferSelect;
export type NewXlsxWorksheetRecord = typeof xlsxWorksheets.$inferInsert;
export type XlsxSheetRowRecord = typeof xlsxSheetRows.$inferSelect;
export type NewXlsxSheetRowRecord = typeof xlsxSheetRows.$inferInsert;
