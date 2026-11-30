CREATE TABLE `dataset_manifest_files` (
	`id` text PRIMARY KEY NOT NULL,
	`manifest_id` text NOT NULL,
	`relative_path` text NOT NULL,
	`original_filename` text NOT NULL,
	`extension` text NOT NULL,
	`mime_type` text NOT NULL,
	`file_size_bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`source_category` text NOT NULL,
	`source_role` text NOT NULL,
	`registration_status` text DEFAULT 'VERIFIED' NOT NULL,
	`last_verified_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`manifest_id`) REFERENCES `dataset_manifests`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_dataset_manifest_files_manifest` ON `dataset_manifest_files` (`manifest_id`);--> statement-breakpoint
CREATE INDEX `idx_dataset_manifest_files_sha256` ON `dataset_manifest_files` (`manifest_id`,`sha256`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_dataset_manifest_files_path` ON `dataset_manifest_files` (`manifest_id`,`relative_path`);--> statement-breakpoint
CREATE TABLE `dataset_manifests` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`dataset_name` text NOT NULL,
	`dataset_root` text NOT NULL,
	`registration_status` text DEFAULT 'REGISTERED' NOT NULL,
	`total_files` integer DEFAULT 0 NOT NULL,
	`source_file_count` integer DEFAULT 0 NOT NULL,
	`inventory_file_count` integer DEFAULT 0 NOT NULL,
	`total_bytes` integer DEFAULT 0 NOT NULL,
	`registered_at` text NOT NULL,
	`last_scanned_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_dataset_manifests_project` ON `dataset_manifests` (`project_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_dataset_manifests_project_root` ON `dataset_manifests` (`project_id`,`dataset_root`);