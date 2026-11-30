CREATE TABLE `evidence_references` (
	`id` text PRIMARY KEY NOT NULL,
	`extraction_result_id` text NOT NULL,
	`document_id` text NOT NULL,
	`page_id` text,
	`page_number` integer,
	`evidence_snippet` text,
	`verified` integer DEFAULT false NOT NULL,
	`verification_method` text NOT NULL,
	`match_offset` integer,
	`created_at` text NOT NULL,
	FOREIGN KEY (`extraction_result_id`) REFERENCES `extraction_results`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_evidence_refs_result` ON `evidence_references` (`extraction_result_id`);--> statement-breakpoint
CREATE INDEX `idx_evidence_refs_doc_page` ON `evidence_references` (`document_id`,`page_number`);--> statement-breakpoint
CREATE TABLE `extracted_boq_items` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`extraction_result_id` text NOT NULL,
	`project_id` text NOT NULL,
	`document_id` text NOT NULL,
	`page_id` text,
	`source_page_number` integer,
	`item_number` text,
	`morth_spec_ref` text,
	`description` text NOT NULL,
	`unit` text,
	`raw_quantity` text,
	`raw_rate` text,
	`raw_amount` text,
	`normalized_quantity` real,
	`normalized_rate_inr` real,
	`normalized_amount_inr` real,
	`confidence` real DEFAULT 0 NOT NULL,
	`extraction_status` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `extraction_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`extraction_result_id`) REFERENCES `extraction_results`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_extracted_boq_project_doc` ON `extracted_boq_items` (`project_id`,`document_id`);--> statement-breakpoint
CREATE INDEX `idx_extracted_boq_job` ON `extracted_boq_items` (`job_id`);--> statement-breakpoint
CREATE TABLE `extracted_schedules` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`extraction_result_id` text NOT NULL,
	`project_id` text NOT NULL,
	`document_id` text NOT NULL,
	`page_id` text,
	`source_page_number` integer,
	`activity_name` text NOT NULL,
	`duration_text` text,
	`start_info` text,
	`end_info` text,
	`dependencies_text` text,
	`milestone_name` text,
	`confidence` real DEFAULT 0 NOT NULL,
	`extraction_status` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `extraction_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`extraction_result_id`) REFERENCES `extraction_results`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_extracted_schedules_project_doc` ON `extracted_schedules` (`project_id`,`document_id`);--> statement-breakpoint
CREATE INDEX `idx_extracted_schedules_job` ON `extracted_schedules` (`job_id`);--> statement-breakpoint
CREATE TABLE `extracted_structures` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`extraction_result_id` text NOT NULL,
	`project_id` text NOT NULL,
	`document_id` text NOT NULL,
	`page_id` text,
	`source_page_number` integer,
	`structure_id_code` text,
	`chainage` text,
	`structure_type` text,
	`span_arrangement` text,
	`total_length` text,
	`carriageway_width` text,
	`number_of_spans` integer,
	`foundation_type` text,
	`other_dimensions_json` text,
	`confidence` real DEFAULT 0 NOT NULL,
	`extraction_status` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `extraction_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`extraction_result_id`) REFERENCES `extraction_results`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_extracted_structures_project_doc` ON `extracted_structures` (`project_id`,`document_id`);--> statement-breakpoint
CREATE INDEX `idx_extracted_structures_job` ON `extracted_structures` (`job_id`);--> statement-breakpoint
CREATE TABLE `extraction_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`document_id` text NOT NULL,
	`document_classification` text NOT NULL,
	`target_categories_json` text NOT NULL,
	`status` text DEFAULT 'QUEUED' NOT NULL,
	`model_name` text NOT NULL,
	`prompt_version` text NOT NULL,
	`schema_version` text NOT NULL,
	`total_pages` integer NOT NULL,
	`total_chunks` integer NOT NULL,
	`completed_chunks` integer DEFAULT 0 NOT NULL,
	`failed_chunks` integer DEFAULT 0 NOT NULL,
	`chunk_max_pages` integer NOT NULL,
	`chunk_max_chars` integer NOT NULL,
	`content_hash` text NOT NULL,
	`error_message` text,
	`started_at` text,
	`completed_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_extraction_jobs_doc_status` ON `extraction_jobs` (`document_id`,`status`);--> statement-breakpoint
CREATE INDEX `idx_extraction_jobs_project` ON `extraction_jobs` (`project_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_extraction_jobs_dedup` ON `extraction_jobs` (`document_id`,`content_hash`,`model_name`,`schema_version`);--> statement-breakpoint
CREATE TABLE `extraction_results` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`project_id` text NOT NULL,
	`document_id` text NOT NULL,
	`category` text NOT NULL,
	`field_key` text NOT NULL,
	`item_label` text NOT NULL,
	`extracted_value_json` text NOT NULL,
	`normalized_value_json` text,
	`raw_model_output_json` text,
	`source_page_number` integer,
	`evidence_snippet` text,
	`confidence` real DEFAULT 0 NOT NULL,
	`extraction_status` text NOT NULL,
	`verification_status` text NOT NULL,
	`verification_note` text,
	`review_status` text DEFAULT 'PENDING_REVIEW' NOT NULL,
	`reviewed_value_json` text,
	`reviewer_comment` text,
	`reviewer_identity` text,
	`reviewed_at` text,
	`model_name` text NOT NULL,
	`prompt_version` text NOT NULL,
	`schema_version` text NOT NULL,
	`dedup_key` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `extraction_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_extraction_results_job_dedup` ON `extraction_results` (`job_id`,`dedup_key`);--> statement-breakpoint
CREATE INDEX `idx_extraction_results_doc_cat` ON `extraction_results` (`document_id`,`category`);--> statement-breakpoint
CREATE INDEX `idx_extraction_results_project_review` ON `extraction_results` (`project_id`,`extraction_status`,`review_status`);--> statement-breakpoint
CREATE TABLE `extraction_review_history` (
	`id` text PRIMARY KEY NOT NULL,
	`extraction_result_id` text NOT NULL,
	`project_id` text NOT NULL,
	`action` text NOT NULL,
	`previous_review_status` text NOT NULL,
	`new_review_status` text NOT NULL,
	`previous_value_json` text,
	`new_value_json` text,
	`comment` text,
	`reviewer_identity` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`extraction_result_id`) REFERENCES `extraction_results`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_review_history_result_created` ON `extraction_review_history` (`extraction_result_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `extracted_facts` ADD `job_id` text REFERENCES extraction_jobs(id);--> statement-breakpoint
ALTER TABLE `extracted_facts` ADD `extraction_result_id` text REFERENCES extraction_results(id);--> statement-breakpoint
ALTER TABLE `extracted_facts` ADD `source_page_number` integer;--> statement-breakpoint
ALTER TABLE `extracted_facts` ADD `extraction_status` text;--> statement-breakpoint
ALTER TABLE `extracted_facts` ADD `review_status` text;--> statement-breakpoint
CREATE INDEX `idx_extracted_facts_job` ON `extracted_facts` (`job_id`);