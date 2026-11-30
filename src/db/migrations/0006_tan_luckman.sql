CREATE TABLE `pptx_extracted_items` (
	`id` text PRIMARY KEY NOT NULL,
	`slide_id` text NOT NULL,
	`presentation_id` text NOT NULL,
	`project_id` text NOT NULL,
	`item_index` integer NOT NULL,
	`slide_number` integer NOT NULL,
	`slide_order` integer NOT NULL,
	`content_type` text NOT NULL,
	`text` text NOT NULL,
	`source_part_path` text NOT NULL,
	`shape_id` text,
	`shape_name` text,
	`relationship_id` text,
	`extraction_status` text NOT NULL,
	`warnings_json` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`slide_id`) REFERENCES `pptx_slides`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`presentation_id`) REFERENCES `pptx_presentations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_pptx_items_slide` ON `pptx_extracted_items` (`slide_id`,`item_index`);--> statement-breakpoint
CREATE INDEX `idx_pptx_items_pres_type` ON `pptx_extracted_items` (`presentation_id`,`content_type`);--> statement-breakpoint
CREATE INDEX `idx_pptx_items_project` ON `pptx_extracted_items` (`project_id`);--> statement-breakpoint
CREATE TABLE `pptx_media_references` (
	`id` text PRIMARY KEY NOT NULL,
	`slide_id` text NOT NULL,
	`presentation_id` text NOT NULL,
	`project_id` text NOT NULL,
	`relationship_id` text NOT NULL,
	`target_part_path` text NOT NULL,
	`source_part_path` text NOT NULL,
	`shape_id` text,
	`shape_name` text,
	`media_type` text NOT NULL,
	`extension` text NOT NULL,
	`extraction_status` text DEFAULT 'EXTRACTED' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`slide_id`) REFERENCES `pptx_slides`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`presentation_id`) REFERENCES `pptx_presentations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_pptx_media_slide` ON `pptx_media_references` (`slide_id`);--> statement-breakpoint
CREATE INDEX `idx_pptx_media_pres` ON `pptx_media_references` (`presentation_id`);--> statement-breakpoint
CREATE INDEX `idx_pptx_media_project` ON `pptx_media_references` (`project_id`);--> statement-breakpoint
CREATE TABLE `pptx_presentations` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`manifest_file_id` text NOT NULL,
	`document_id` text,
	`file_name` text NOT NULL,
	`relative_path` text NOT NULL,
	`file_size_bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`parser_version` text DEFAULT '5.2A' NOT NULL,
	`extraction_status` text DEFAULT 'PENDING' NOT NULL,
	`slide_count` integer DEFAULT 0 NOT NULL,
	`hidden_slide_count` integer DEFAULT 0 NOT NULL,
	`extracted_item_count` integer DEFAULT 0 NOT NULL,
	`table_count` integer DEFAULT 0 NOT NULL,
	`media_reference_count` integer DEFAULT 0 NOT NULL,
	`notes_count` integer DEFAULT 0 NOT NULL,
	`chart_count` integer DEFAULT 0 NOT NULL,
	`warning_count` integer DEFAULT 0 NOT NULL,
	`error_count` integer DEFAULT 0 NOT NULL,
	`extraction_metadata_json` text,
	`ingested_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`manifest_file_id`) REFERENCES `dataset_manifest_files`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_pptx_presentations_manifest_file` ON `pptx_presentations` (`manifest_file_id`);--> statement-breakpoint
CREATE INDEX `idx_pptx_presentations_project` ON `pptx_presentations` (`project_id`);--> statement-breakpoint
CREATE INDEX `idx_pptx_presentations_status` ON `pptx_presentations` (`extraction_status`);--> statement-breakpoint
CREATE TABLE `pptx_slides` (
	`id` text PRIMARY KEY NOT NULL,
	`presentation_id` text NOT NULL,
	`project_id` text NOT NULL,
	`slide_number` integer NOT NULL,
	`slide_order` integer NOT NULL,
	`slide_id_attr` text,
	`source_part_path` text NOT NULL,
	`is_hidden` integer DEFAULT false NOT NULL,
	`extraction_status` text DEFAULT 'EXTRACTED' NOT NULL,
	`title` text,
	`item_count` integer DEFAULT 0 NOT NULL,
	`table_count` integer DEFAULT 0 NOT NULL,
	`media_reference_count` integer DEFAULT 0 NOT NULL,
	`notes_present` integer DEFAULT false NOT NULL,
	`warnings_json` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`presentation_id`) REFERENCES `pptx_presentations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_pptx_slides_pres_number` ON `pptx_slides` (`presentation_id`,`slide_number`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_pptx_slides_pres_order` ON `pptx_slides` (`presentation_id`,`slide_order`);--> statement-breakpoint
CREATE INDEX `idx_pptx_slides_project` ON `pptx_slides` (`project_id`);--> statement-breakpoint
CREATE TABLE `pptx_speaker_notes` (
	`id` text PRIMARY KEY NOT NULL,
	`slide_id` text NOT NULL,
	`presentation_id` text NOT NULL,
	`project_id` text NOT NULL,
	`source_part_path` text NOT NULL,
	`notes_text` text NOT NULL,
	`extraction_status` text DEFAULT 'EXTRACTED' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`slide_id`) REFERENCES `pptx_slides`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`presentation_id`) REFERENCES `pptx_presentations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_pptx_notes_slide` ON `pptx_speaker_notes` (`slide_id`);--> statement-breakpoint
CREATE INDEX `idx_pptx_notes_pres` ON `pptx_speaker_notes` (`presentation_id`);--> statement-breakpoint
CREATE INDEX `idx_pptx_notes_project` ON `pptx_speaker_notes` (`project_id`);--> statement-breakpoint
CREATE TABLE `pptx_tables` (
	`id` text PRIMARY KEY NOT NULL,
	`slide_id` text NOT NULL,
	`presentation_id` text NOT NULL,
	`project_id` text NOT NULL,
	`table_index` integer NOT NULL,
	`source_part_path` text NOT NULL,
	`shape_id` text,
	`shape_name` text,
	`relationship_id` text,
	`row_count` integer DEFAULT 0 NOT NULL,
	`col_count` integer DEFAULT 0 NOT NULL,
	`has_merged_cells` integer DEFAULT false NOT NULL,
	`review_required` integer DEFAULT false NOT NULL,
	`extraction_status` text NOT NULL,
	`rows_json` text NOT NULL,
	`warnings_json` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`slide_id`) REFERENCES `pptx_slides`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`presentation_id`) REFERENCES `pptx_presentations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_pptx_tables_slide_idx` ON `pptx_tables` (`slide_id`,`table_index`);--> statement-breakpoint
CREATE INDEX `idx_pptx_tables_project` ON `pptx_tables` (`project_id`);--> statement-breakpoint
CREATE INDEX `idx_pptx_tables_pres` ON `pptx_tables` (`presentation_id`);