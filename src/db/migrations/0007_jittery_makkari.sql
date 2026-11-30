CREATE TABLE `kmz_coordinate_blocks` (
	`id` text PRIMARY KEY NOT NULL,
	`geometry_id` text NOT NULL,
	`placemark_id` text NOT NULL,
	`kmz_document_id` text NOT NULL,
	`project_id` text NOT NULL,
	`block_index` integer NOT NULL,
	`ring_role` text DEFAULT 'NONE' NOT NULL,
	`ring_index` integer DEFAULT 0 NOT NULL,
	`source_entry_path` text NOT NULL,
	`tuple_count` integer DEFAULT 0 NOT NULL,
	`valid_count` integer DEFAULT 0 NOT NULL,
	`invalid_count` integer DEFAULT 0 NOT NULL,
	`zero_origin_count` integer DEFAULT 0 NOT NULL,
	`has_altitude` integer DEFAULT false NOT NULL,
	`min_lon` real,
	`max_lon` real,
	`min_lat` real,
	`max_lat` real,
	`coordinate_text` text NOT NULL,
	`tuples_json` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`geometry_id`) REFERENCES `kmz_geometries`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`placemark_id`) REFERENCES `kmz_placemarks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`kmz_document_id`) REFERENCES `kmz_documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_kmz_blocks_geom_ring` ON `kmz_coordinate_blocks` (`geometry_id`,`ring_role`,`ring_index`);--> statement-breakpoint
CREATE INDEX `idx_kmz_blocks_placemark` ON `kmz_coordinate_blocks` (`placemark_id`);--> statement-breakpoint
CREATE INDEX `idx_kmz_blocks_doc` ON `kmz_coordinate_blocks` (`kmz_document_id`);--> statement-breakpoint
CREATE INDEX `idx_kmz_blocks_project` ON `kmz_coordinate_blocks` (`project_id`);--> statement-breakpoint
CREATE TABLE `kmz_documents` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`manifest_file_id` text NOT NULL,
	`document_id` text,
	`file_name` text NOT NULL,
	`relative_path` text NOT NULL,
	`file_size_bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`source_format` text NOT NULL,
	`parser_version` text DEFAULT '5.2C' NOT NULL,
	`extraction_status` text DEFAULT 'PENDING' NOT NULL,
	`kml_file_count` integer DEFAULT 0 NOT NULL,
	`placemark_count` integer DEFAULT 0 NOT NULL,
	`geometry_count` integer DEFAULT 0 NOT NULL,
	`point_count` integer DEFAULT 0 NOT NULL,
	`multi_geometry_count` integer DEFAULT 0 NOT NULL,
	`line_string_count` integer DEFAULT 0 NOT NULL,
	`polygon_count` integer DEFAULT 0 NOT NULL,
	`coordinate_block_count` integer DEFAULT 0 NOT NULL,
	`coordinate_tuple_count` integer DEFAULT 0 NOT NULL,
	`zero_origin_tuple_count` integer DEFAULT 0 NOT NULL,
	`invalid_tuple_count` integer DEFAULT 0 NOT NULL,
	`warning_count` integer DEFAULT 0 NOT NULL,
	`error_count` integer DEFAULT 0 NOT NULL,
	`documents_metadata_json` text,
	`warnings_json` text,
	`ingested_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`manifest_file_id`) REFERENCES `dataset_manifest_files`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_kmz_documents_manifest_file` ON `kmz_documents` (`manifest_file_id`);--> statement-breakpoint
CREATE INDEX `idx_kmz_documents_project` ON `kmz_documents` (`project_id`);--> statement-breakpoint
CREATE INDEX `idx_kmz_documents_status` ON `kmz_documents` (`extraction_status`);--> statement-breakpoint
CREATE TABLE `kmz_geometries` (
	`id` text PRIMARY KEY NOT NULL,
	`placemark_id` text NOT NULL,
	`kmz_document_id` text NOT NULL,
	`project_id` text NOT NULL,
	`parent_geometry_id` text,
	`geometry_index` integer NOT NULL,
	`geometry_type` text NOT NULL,
	`altitude_mode` text,
	`unsupported_tag_name` text,
	`warning_message` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`placemark_id`) REFERENCES `kmz_placemarks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`kmz_document_id`) REFERENCES `kmz_documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_geometry_id`) REFERENCES `kmz_geometries`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_kmz_geometries_placemark` ON `kmz_geometries` (`placemark_id`,`geometry_index`);--> statement-breakpoint
CREATE INDEX `idx_kmz_geometries_parent` ON `kmz_geometries` (`parent_geometry_id`);--> statement-breakpoint
CREATE INDEX `idx_kmz_geometries_doc_type` ON `kmz_geometries` (`kmz_document_id`,`geometry_type`);--> statement-breakpoint
CREATE INDEX `idx_kmz_geometries_project` ON `kmz_geometries` (`project_id`);--> statement-breakpoint
CREATE TABLE `kmz_placemarks` (
	`id` text PRIMARY KEY NOT NULL,
	`kmz_document_id` text NOT NULL,
	`project_id` text NOT NULL,
	`placemark_index` integer NOT NULL,
	`source_entry_path` text NOT NULL,
	`kml_document_name` text,
	`placemark_id_attr` text,
	`name` text,
	`description` text,
	`folder_path_json` text NOT NULL,
	`style_url` text,
	`inline_style_json` text,
	`extended_data_json` text,
	`geometry_count` integer DEFAULT 0 NOT NULL,
	`extraction_status` text NOT NULL,
	`warnings_json` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`kmz_document_id`) REFERENCES `kmz_documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_kmz_placemarks_doc_idx` ON `kmz_placemarks` (`kmz_document_id`,`placemark_index`);--> statement-breakpoint
CREATE INDEX `idx_kmz_placemarks_project` ON `kmz_placemarks` (`project_id`);--> statement-breakpoint
CREATE INDEX `idx_kmz_placemarks_status` ON `kmz_placemarks` (`kmz_document_id`,`extraction_status`);