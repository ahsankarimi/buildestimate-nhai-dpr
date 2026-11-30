import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { projects } from "./projects";

export const DATASET_MANIFEST_STATUSES = [
  "REGISTERED",
  "VERIFIED",
  "CHANGES_DETECTED",
  "MISSING_FILES",
  "FAILED",
] as const;

export const DATASET_SOURCE_ROLES = [
  "SOURCE_DOCUMENT",
  "INVENTORY_METADATA",
] as const;

export const DATASET_FILE_STATUSES = [
  "VERIFIED",
  "DUPLICATE_HASH",
  "CHANGED",
  "MISSING",
] as const;

export type DatasetManifestStatus = (typeof DATASET_MANIFEST_STATUSES)[number];
export type DatasetSourceRole = (typeof DATASET_SOURCE_ROLES)[number];
export type DatasetFileStatus = (typeof DATASET_FILE_STATUSES)[number];

export const datasetManifests = sqliteTable(
  "dataset_manifests",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    datasetName: text("dataset_name").notNull(),
    datasetRoot: text("dataset_root").notNull(),
    registrationStatus: text("registration_status", {
      enum: DATASET_MANIFEST_STATUSES,
    })
      .notNull()
      .default("REGISTERED"),
    totalFiles: integer("total_files").notNull().default(0),
    sourceFileCount: integer("source_file_count").notNull().default(0),
    inventoryFileCount: integer("inventory_file_count").notNull().default(0),
    totalBytes: integer("total_bytes").notNull().default(0),
    registeredAt: text("registered_at").notNull(),
    lastScannedAt: text("last_scanned_at").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_dataset_manifests_project").on(table.projectId),
    uniqueIndex("uq_dataset_manifests_project_root").on(
      table.projectId,
      table.datasetRoot
    ),
  ]
);

export const datasetManifestFiles = sqliteTable(
  "dataset_manifest_files",
  {
    id: text("id").primaryKey(),
    manifestId: text("manifest_id")
      .notNull()
      .references(() => datasetManifests.id, { onDelete: "cascade" }),
    relativePath: text("relative_path").notNull(),
    originalFilename: text("original_filename").notNull(),
    extension: text("extension").notNull(),
    mimeType: text("mime_type").notNull(),
    fileSizeBytes: integer("file_size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    sourceCategory: text("source_category").notNull(),
    sourceRole: text("source_role", { enum: DATASET_SOURCE_ROLES }).notNull(),
    registrationStatus: text("registration_status", {
      enum: DATASET_FILE_STATUSES,
    })
      .notNull()
      .default("VERIFIED"),
    lastVerifiedAt: text("last_verified_at").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_dataset_manifest_files_manifest").on(table.manifestId),
    index("idx_dataset_manifest_files_sha256").on(
      table.manifestId,
      table.sha256
    ),
    uniqueIndex("uq_dataset_manifest_files_path").on(
      table.manifestId,
      table.relativePath
    ),
  ]
);

export type DatasetManifestRecord = typeof datasetManifests.$inferSelect;
export type NewDatasetManifestRecord = typeof datasetManifests.$inferInsert;
export type DatasetManifestFileRecord = typeof datasetManifestFiles.$inferSelect;
export type NewDatasetManifestFileRecord = typeof datasetManifestFiles.$inferInsert;
