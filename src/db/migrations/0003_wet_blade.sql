CREATE TABLE `validation_finding_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`finding_id` text NOT NULL,
	`project_id` text NOT NULL,
	`action` text NOT NULL,
	`previous_action` text NOT NULL,
	`comment` text,
	`reviewer_identity` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`finding_id`) REFERENCES `validation_findings`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_finding_reviews_finding_created` ON `validation_finding_reviews` (`finding_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `validation_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`status` text DEFAULT 'QUEUED' NOT NULL,
	`check_scopes_json` text NOT NULL,
	`rounding_tolerance` real DEFAULT 0.01 NOT NULL,
	`input_snapshot_hash` text NOT NULL,
	`total_checks` integer DEFAULT 0 NOT NULL,
	`passed_count` integer DEFAULT 0 NOT NULL,
	`warning_count` integer DEFAULT 0 NOT NULL,
	`failed_count` integer DEFAULT 0 NOT NULL,
	`needs_review_count` integer DEFAULT 0 NOT NULL,
	`unverified_count` integer DEFAULT 0 NOT NULL,
	`error_message` text,
	`started_at` text,
	`completed_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_validation_jobs_project_status` ON `validation_jobs` (`project_id`,`status`);--> statement-breakpoint
CREATE INDEX `idx_validation_jobs_dedup` ON `validation_jobs` (`project_id`,`input_snapshot_hash`);--> statement-breakpoint
ALTER TABLE `standard_rules` ADD `standard_name` text;--> statement-breakpoint
ALTER TABLE `standard_rules` ADD `standard_edition` text;--> statement-breakpoint
ALTER TABLE `standard_rules` ADD `finding_severity` text;--> statement-breakpoint
ALTER TABLE `standard_rules` ADD `applicability_json` text;--> statement-breakpoint
ALTER TABLE `standard_rules` ADD `required_fields_json` text;--> statement-breakpoint
ALTER TABLE `standard_rules` ADD `source_reference` text;--> statement-breakpoint
ALTER TABLE `standard_rules` ADD `verification_status` text DEFAULT 'UNVERIFIED' NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_standard_rules_verification` ON `standard_rules` (`verification_status`);--> statement-breakpoint
ALTER TABLE `validation_findings` ADD `job_id` text REFERENCES validation_jobs(id);--> statement-breakpoint
ALTER TABLE `validation_findings` ADD `source_page_number` integer;--> statement-breakpoint
ALTER TABLE `validation_findings` ADD `check_category` text;--> statement-breakpoint
ALTER TABLE `validation_findings` ADD `validation_status` text;--> statement-breakpoint
ALTER TABLE `validation_findings` ADD `finding_severity` text;--> statement-breakpoint
ALTER TABLE `validation_findings` ADD `difference_value` text;--> statement-breakpoint
ALTER TABLE `validation_findings` ADD `calculation_formula` text;--> statement-breakpoint
ALTER TABLE `validation_findings` ADD `calculation_evidence_json` text;--> statement-breakpoint
ALTER TABLE `validation_findings` ADD `related_result_ids_json` text;--> statement-breakpoint
ALTER TABLE `validation_findings` ADD `reviewer_action` text DEFAULT 'PENDING_REVIEW' NOT NULL;--> statement-breakpoint
ALTER TABLE `validation_findings` ADD `reviewer_comment` text;--> statement-breakpoint
ALTER TABLE `validation_findings` ADD `reviewer_identity` text;--> statement-breakpoint
ALTER TABLE `validation_findings` ADD `reviewed_at` text;--> statement-breakpoint
ALTER TABLE `validation_findings` ADD `validated_at` text;--> statement-breakpoint
ALTER TABLE `validation_findings` ADD `dedup_key` text;--> statement-breakpoint
CREATE INDEX `idx_validation_findings_job` ON `validation_findings` (`job_id`);--> statement-breakpoint
CREATE INDEX `idx_validation_findings_outcome` ON `validation_findings` (`project_id`,`check_category`,`validation_status`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_validation_findings_job_dedup` ON `validation_findings` (`job_id`,`dedup_key`);