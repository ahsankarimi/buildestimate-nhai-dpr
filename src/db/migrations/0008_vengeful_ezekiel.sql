CREATE TABLE `cross_doc_evidence_items` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`project_id` text NOT NULL,
	`source_kind` text NOT NULL,
	`source_record_id` text NOT NULL,
	`source_revision` text,
	`source_location_json` text NOT NULL,
	`domain_category` text NOT NULL,
	`scope_key` text NOT NULL,
	`original_value` text,
	`normalized_value` text,
	`normalized_unit` text,
	`extraction_status` text NOT NULL,
	`provenance_hash` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `cross_doc_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_cross_doc_evidence_id_job_proj` ON `cross_doc_evidence_items` (`id`,`job_id`,`project_id`);--> statement-breakpoint
CREATE INDEX `idx_cross_doc_evidence_job` ON `cross_doc_evidence_items` (`job_id`);--> statement-breakpoint
CREATE INDEX `idx_cross_doc_evidence_project_domain` ON `cross_doc_evidence_items` (`project_id`,`domain_category`);--> statement-breakpoint
CREATE TABLE `cross_doc_finding_evidence` (
	`id` text PRIMARY KEY NOT NULL,
	`finding_id` text NOT NULL,
	`evidence_id` text NOT NULL,
	`job_id` text NOT NULL,
	`project_id` text NOT NULL,
	`role` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`finding_id`,`job_id`,`project_id`) REFERENCES `cross_doc_findings`(`id`,`job_id`,`project_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`evidence_id`,`job_id`,`project_id`) REFERENCES `cross_doc_evidence_items`(`id`,`job_id`,`project_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_cross_doc_fe_finding_evidence` ON `cross_doc_finding_evidence` (`finding_id`,`evidence_id`);--> statement-breakpoint
CREATE INDEX `idx_cross_doc_fe_finding` ON `cross_doc_finding_evidence` (`finding_id`);--> statement-breakpoint
CREATE INDEX `idx_cross_doc_fe_evidence` ON `cross_doc_finding_evidence` (`evidence_id`);--> statement-breakpoint
CREATE TABLE `cross_doc_finding_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`finding_id` text NOT NULL,
	`project_id` text NOT NULL,
	`previous_action` text NOT NULL,
	`new_action` text NOT NULL,
	`reviewer_identity` text,
	`comment` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`finding_id`) REFERENCES `cross_doc_findings`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `idx_cross_doc_reviews_finding` ON `cross_doc_finding_reviews` (`finding_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_cross_doc_reviews_project` ON `cross_doc_finding_reviews` (`project_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `cross_doc_findings` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`project_id` text NOT NULL,
	`rule_code` text NOT NULL,
	`rule_version` text NOT NULL,
	`domain_category` text NOT NULL,
	`severity_domain` text NOT NULL,
	`classification` text NOT NULL,
	`severity` text NOT NULL,
	`verification_status` text NOT NULL,
	`title` text NOT NULL,
	`explanation` text NOT NULL,
	`expected_value` text,
	`actual_value` text,
	`difference_value` text,
	`tolerance_applied` text,
	`recommended_action` text,
	`reviewer_action` text DEFAULT 'PENDING_REVIEW' NOT NULL,
	`reviewer_comment` text,
	`reviewed_at` text,
	`dedup_key` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `cross_doc_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_cross_doc_findings_id_job_proj` ON `cross_doc_findings` (`id`,`job_id`,`project_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_cross_doc_findings_job_dedup` ON `cross_doc_findings` (`job_id`,`dedup_key`);--> statement-breakpoint
CREATE INDEX `idx_cross_doc_findings_project_class` ON `cross_doc_findings` (`project_id`,`classification`,`severity`);--> statement-breakpoint
CREATE TABLE `cross_doc_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`status` text DEFAULT 'QUEUED' NOT NULL,
	`identity_status` text DEFAULT 'UNRESOLVED' NOT NULL,
	`resolved_highway_code` text,
	`input_snapshot_hash` text NOT NULL,
	`rule_set_version` text NOT NULL,
	`lease_owner_id` text NOT NULL,
	`heartbeat_at` text NOT NULL,
	`lease_expires_at` text NOT NULL,
	`coverage_summary_json` text,
	`total_findings` integer DEFAULT 0 NOT NULL,
	`confirmed_count` integer DEFAULT 0 NOT NULL,
	`potential_count` integer DEFAULT 0 NOT NULL,
	`missing_evidence_count` integer DEFAULT 0 NOT NULL,
	`uncertainty_count` integer DEFAULT 0 NOT NULL,
	`error_message` text,
	`archived_at` text,
	`started_at` text,
	`completed_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_cross_doc_jobs_active_project` ON `cross_doc_jobs` (`project_id`) WHERE "cross_doc_jobs"."status" IN ('QUEUED', 'RUNNING');--> statement-breakpoint
CREATE INDEX `idx_cross_doc_jobs_cache` ON `cross_doc_jobs` (`project_id`,`input_snapshot_hash`,`rule_set_version`,`status`);--> statement-breakpoint
CREATE INDEX `idx_cross_doc_jobs_project_archived` ON `cross_doc_jobs` (`project_id`,`archived_at`);--> statement-breakpoint
-- Append-only immutability triggers for cross_doc_finding_reviews (Drizzle Kit does not emit triggers natively)
CREATE TRIGGER `trg_cross_doc_finding_reviews_no_update`
BEFORE UPDATE ON `cross_doc_finding_reviews`
BEGIN
	SELECT RAISE(ABORT, 'cross_doc_finding_reviews is append-only: UPDATE prohibited');
END;--> statement-breakpoint
CREATE TRIGGER `trg_cross_doc_finding_reviews_no_delete`
BEFORE DELETE ON `cross_doc_finding_reviews`
BEGIN
	SELECT RAISE(ABORT, 'cross_doc_finding_reviews is append-only: DELETE prohibited');
END;