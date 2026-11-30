CREATE TABLE `xlsx_sheet_rows` (
	`id` text PRIMARY KEY NOT NULL,
	`worksheet_id` text NOT NULL,
	`workbook_id` text NOT NULL,
	`project_id` text NOT NULL,
	`row_number` integer NOT NULL,
	`is_hidden` integer DEFAULT false NOT NULL,
	`has_formula` integer DEFAULT false NOT NULL,
	`has_error` integer DEFAULT false NOT NULL,
	`has_empty_cached_formula` integer DEFAULT false NOT NULL,
	`cells_json` text NOT NULL,
	FOREIGN KEY (`worksheet_id`) REFERENCES `xlsx_worksheets`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workbook_id`) REFERENCES `xlsx_workbooks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_xlsx_sheet_rows_ws_error` ON `xlsx_sheet_rows` (`worksheet_id`,`has_error`);--> statement-breakpoint
CREATE INDEX `idx_xlsx_sheet_rows_wb_row` ON `xlsx_sheet_rows` (`workbook_id`,`row_number`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_xlsx_sheet_rows_ws_row` ON `xlsx_sheet_rows` (`worksheet_id`,`row_number`);--> statement-breakpoint
CREATE TABLE `xlsx_workbooks` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`manifest_file_id` text NOT NULL,
	`document_id` text,
	`file_name` text NOT NULL,
	`relative_path` text NOT NULL,
	`sha256` text NOT NULL,
	`file_size_bytes` integer NOT NULL,
	`zip_entry_count` integer DEFAULT 0 NOT NULL,
	`total_uncompressed_bytes` integer DEFAULT 0 NOT NULL,
	`compression_ratio` real DEFAULT 0 NOT NULL,
	`shared_strings_count` integer DEFAULT 0 NOT NULL,
	`worksheet_count` integer DEFAULT 0 NOT NULL,
	`hidden_sheet_count` integer DEFAULT 0 NOT NULL,
	`very_hidden_sheet_count` integer DEFAULT 0 NOT NULL,
	`total_formulas` integer DEFAULT 0 NOT NULL,
	`total_error_cells` integer DEFAULT 0 NOT NULL,
	`total_merged_ranges` integer DEFAULT 0 NOT NULL,
	`ingestion_status` text DEFAULT 'PENDING' NOT NULL,
	`ingestion_error` text,
	`ingested_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`manifest_file_id`) REFERENCES `dataset_manifest_files`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_xlsx_workbooks_project` ON `xlsx_workbooks` (`project_id`);--> statement-breakpoint
CREATE INDEX `idx_xlsx_workbooks_status` ON `xlsx_workbooks` (`ingestion_status`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_xlsx_workbooks_manifest_file` ON `xlsx_workbooks` (`manifest_file_id`);--> statement-breakpoint
CREATE TABLE `xlsx_worksheets` (
	`id` text PRIMARY KEY NOT NULL,
	`workbook_id` text NOT NULL,
	`project_id` text NOT NULL,
	`sheet_index` integer NOT NULL,
	`sheet_name` text NOT NULL,
	`visibility_state` text DEFAULT 'visible' NOT NULL,
	`target_xml_path` text NOT NULL,
	`row_count` integer DEFAULT 0 NOT NULL,
	`col_count` integer DEFAULT 0 NOT NULL,
	`formula_count` integer DEFAULT 0 NOT NULL,
	`formulas_with_cached_value` integer DEFAULT 0 NOT NULL,
	`formulas_with_empty_cached_element` integer DEFAULT 0 NOT NULL,
	`formulas_without_cached_element` integer DEFAULT 0 NOT NULL,
	`formula_error_count` integer DEFAULT 0 NOT NULL,
	`non_formula_error_count` integer DEFAULT 0 NOT NULL,
	`unknown_error_count` integer DEFAULT 0 NOT NULL,
	`error_summary_json` text,
	`merged_ranges_json` text,
	`hidden_row_indices_json` text,
	`hidden_col_ranges_json` text,
	`hidden_row_count` integer DEFAULT 0 NOT NULL,
	`hidden_col_count` integer DEFAULT 0 NOT NULL,
	`extraction_status` text DEFAULT 'PARSED' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workbook_id`) REFERENCES `xlsx_workbooks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_xlsx_worksheets_project` ON `xlsx_worksheets` (`project_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_xlsx_worksheets_wb_idx` ON `xlsx_worksheets` (`workbook_id`,`sheet_index`);