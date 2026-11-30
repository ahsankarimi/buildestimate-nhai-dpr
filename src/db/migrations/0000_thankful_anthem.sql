CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`project_code` text NOT NULL,
	`name` text NOT NULL,
	`highway_number` text NOT NULL,
	`state` text NOT NULL,
	`corridor_length_km` real NOT NULL,
	`project_type` text NOT NULL,
	`dpr_stage` text DEFAULT 'DRAFT' NOT NULL,
	`consultant_name` text,
	`estimated_cost_cr` real,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `projects_project_code_unique` ON `projects` (`project_code`);--> statement-breakpoint
CREATE INDEX `idx_projects_status_created` ON `projects` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_projects_highway` ON `projects` (`highway_number`);--> statement-breakpoint
CREATE TABLE `documents` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`title` text NOT NULL,
	`document_type` text NOT NULL,
	`file_name` text NOT NULL,
	`storage_key` text NOT NULL,
	`mime_type` text NOT NULL,
	`file_size_bytes` integer NOT NULL,
	`sha256_checksum` text NOT NULL,
	`page_count` integer,
	`ingestion_status` text DEFAULT 'PENDING' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_documents_project` ON `documents` (`project_id`);--> statement-breakpoint
CREATE INDEX `idx_documents_status` ON `documents` (`ingestion_status`);--> statement-breakpoint
CREATE TABLE `pages` (
	`id` text PRIMARY KEY NOT NULL,
	`document_id` text NOT NULL,
	`page_number` integer NOT NULL,
	`section_heading` text,
	`raw_text` text,
	`ocr_required` integer DEFAULT false NOT NULL,
	`ocr_confidence` real,
	`extraction_status` text DEFAULT 'PENDING' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_pages_document_page_number` ON `pages` (`document_id`,`page_number`);--> statement-breakpoint
CREATE TABLE `boq_items` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`document_id` text,
	`page_id` text,
	`item_number` text NOT NULL,
	`morth_clause` text,
	`description` text NOT NULL,
	`category` text NOT NULL,
	`unit` text NOT NULL,
	`quantity` real NOT NULL,
	`unit_rate_inr` real NOT NULL,
	`amount_inr` real NOT NULL,
	`sor_reference` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_boq_items_project_item` ON `boq_items` (`project_id`,`item_number`);--> statement-breakpoint
CREATE TABLE `extracted_facts` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`document_id` text NOT NULL,
	`page_id` text,
	`fact_category` text NOT NULL,
	`fact_key` text NOT NULL,
	`fact_value` text NOT NULL,
	`numeric_value` real,
	`unit` text,
	`chainage_from_km` real,
	`chainage_to_km` real,
	`confidence` real DEFAULT 1 NOT NULL,
	`source_quote` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_extracted_facts_project_cat` ON `extracted_facts` (`project_id`,`fact_category`);--> statement-breakpoint
CREATE INDEX `idx_extracted_facts_document` ON `extracted_facts` (`document_id`);--> statement-breakpoint
CREATE TABLE `schedule_activities` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`document_id` text,
	`page_id` text,
	`activity_code` text NOT NULL,
	`wbs_section` text,
	`name` text NOT NULL,
	`start_month` integer NOT NULL,
	`end_month` integer NOT NULL,
	`duration_months` integer NOT NULL,
	`predecessor_codes` text,
	`is_critical_path` integer DEFAULT false NOT NULL,
	`weightage_percent` real,
	`created_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_schedule_project_code` ON `schedule_activities` (`project_id`,`activity_code`);--> statement-breakpoint
CREATE TABLE `observations` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`finding_id` text,
	`document_id` text,
	`page_id` text,
	`author_name` text NOT NULL,
	`author_role` text NOT NULL,
	`observation_type` text NOT NULL,
	`status` text DEFAULT 'OPEN' NOT NULL,
	`comment` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`finding_id`) REFERENCES `validation_findings`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_observations_project_status` ON `observations` (`project_id`,`status`);--> statement-breakpoint
CREATE TABLE `standard_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`rule_code` text NOT NULL,
	`standard_body` text NOT NULL,
	`standard_ref` text NOT NULL,
	`title` text NOT NULL,
	`category` text NOT NULL,
	`severity` text NOT NULL,
	`rule_expression_json` text NOT NULL,
	`description` text NOT NULL,
	`is_active` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `standard_rules_rule_code_unique` ON `standard_rules` (`rule_code`);--> statement-breakpoint
CREATE INDEX `idx_standard_rules_body_active` ON `standard_rules` (`standard_body`,`is_active`);--> statement-breakpoint
CREATE TABLE `validation_findings` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`rule_id` text,
	`document_id` text,
	`page_id` text,
	`finding_code` text NOT NULL,
	`severity` text NOT NULL,
	`status` text DEFAULT 'OPEN' NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`expected_value` text,
	`actual_value` text,
	`remediation_hint` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`rule_id`) REFERENCES `standard_rules`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_validation_findings_project_status` ON `validation_findings` (`project_id`,`severity`,`status`);--> statement-breakpoint
CREATE TABLE `audit_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`action` text NOT NULL,
	`actor` text DEFAULT 'system' NOT NULL,
	`metadata_json` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_audit_logs_project_created` ON `audit_logs` (`project_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_audit_logs_entity` ON `audit_logs` (`entity_type`,`entity_id`);