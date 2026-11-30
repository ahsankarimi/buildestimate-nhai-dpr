ALTER TABLE `documents` ADD `table_count` integer;--> statement-breakpoint
ALTER TABLE `documents` ADD `processing_started_at` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `processing_completed_at` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `processing_error` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `pdf_metadata_json` text;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_documents_project_checksum` ON `documents` (`project_id`,`sha256_checksum`);--> statement-breakpoint
ALTER TABLE `pages` ADD `width_points` real;--> statement-breakpoint
ALTER TABLE `pages` ADD `height_points` real;--> statement-breakpoint
ALTER TABLE `pages` ADD `rotation` integer;--> statement-breakpoint
ALTER TABLE `pages` ADD `char_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `pages` ADD `text_source` text DEFAULT 'NONE' NOT NULL;--> statement-breakpoint
ALTER TABLE `pages` ADD `ocr_status` text DEFAULT 'NOT_NEEDED' NOT NULL;--> statement-breakpoint
ALTER TABLE `pages` ADD `ocr_language` text;--> statement-breakpoint
ALTER TABLE `pages` ADD `ocr_text` text;--> statement-breakpoint
ALTER TABLE `pages` ADD `ocr_error` text;--> statement-breakpoint
ALTER TABLE `pages` ADD `tables_json` text;--> statement-breakpoint
ALTER TABLE `pages` ADD `extraction_meta_json` text;--> statement-breakpoint
ALTER TABLE `pages` ADD `updated_at` text;--> statement-breakpoint
CREATE INDEX `idx_pages_document_ocr` ON `pages` (`document_id`,`ocr_status`);