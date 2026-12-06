CREATE TABLE `visitor_workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`owner_token_hash` text NOT NULL,
	`created_by_ip_hash` text,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`expires_at` text NOT NULL,
	`last_accessed_at` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `visitor_workspaces_project_id_unique` ON `visitor_workspaces` (`project_id`);--> statement-breakpoint
CREATE INDEX `idx_visitor_workspaces_status_expires` ON `visitor_workspaces` (`status`,`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_visitor_workspaces_ip_status` ON `visitor_workspaces` (`created_by_ip_hash`,`status`);