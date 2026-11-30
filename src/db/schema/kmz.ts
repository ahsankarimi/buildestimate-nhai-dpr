import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import { datasetManifestFiles } from "./datasets";
import { documents } from "./documents";
import { projects } from "./projects";

export const KMZ_SOURCE_FORMATS = ["KMZ", "KML"] as const;

export const KMZ_DOCUMENT_STATUSES = [
  "PENDING",
  "PROCESSING",
  "EXTRACTED",
  "NEEDS_REVIEW",
  "EMPTY",
  "FAILED",
] as const;

export const KMZ_PLACEMARK_STATUSES = [
  "EXTRACTED",
  "EMPTY",
  "NEEDS_REVIEW",
  "UNSUPPORTED",
  "ERROR",
] as const;

export const KMZ_GEOMETRY_TYPES = [
  "Point",
  "LineString",
  "Polygon",
  "MultiGeometry",
  "Unsupported",
] as const;

export const KMZ_RING_ROLES = ["NONE", "OUTER", "INNER"] as const;

export type KmzSourceFormat = (typeof KMZ_SOURCE_FORMATS)[number];
export type KmzDocumentStatus = (typeof KMZ_DOCUMENT_STATUSES)[number];
export type KmzPlacemarkStatus = (typeof KMZ_PLACEMARK_STATUSES)[number];
export type KmzGeometryType = (typeof KMZ_GEOMETRY_TYPES)[number];
export type KmzRingRole = (typeof KMZ_RING_ROLES)[number];

export const kmzDocuments = sqliteTable(
  "kmz_documents",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    manifestFileId: text("manifest_file_id")
      .notNull()
      .references(() => datasetManifestFiles.id, { onDelete: "cascade" }),
    documentId: text("document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    fileName: text("file_name").notNull(),
    relativePath: text("relative_path").notNull(),
    fileSizeBytes: integer("file_size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    sourceFormat: text("source_format", {
      enum: KMZ_SOURCE_FORMATS,
    }).notNull(),
    parserVersion: text("parser_version").notNull().default("5.2C"),
    extractionStatus: text("extraction_status", {
      enum: KMZ_DOCUMENT_STATUSES,
    })
      .notNull()
      .default("PENDING"),
    kmlFileCount: integer("kml_file_count").notNull().default(0),
    placemarkCount: integer("placemark_count").notNull().default(0),
    geometryCount: integer("geometry_count").notNull().default(0),
    pointCount: integer("point_count").notNull().default(0),
    multiGeometryCount: integer("multi_geometry_count").notNull().default(0),
    lineStringCount: integer("line_string_count").notNull().default(0),
    polygonCount: integer("polygon_count").notNull().default(0),
    coordinateBlockCount: integer("coordinate_block_count")
      .notNull()
      .default(0),
    coordinateTupleCount: integer("coordinate_tuple_count")
      .notNull()
      .default(0),
    zeroOriginTupleCount: integer("zero_origin_tuple_count")
      .notNull()
      .default(0),
    invalidTupleCount: integer("invalid_tuple_count").notNull().default(0),
    warningCount: integer("warning_count").notNull().default(0),
    errorCount: integer("error_count").notNull().default(0),
    documentsMetadataJson: text("documents_metadata_json"),
    warningsJson: text("warnings_json"),
    ingestedAt: text("ingested_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("uq_kmz_documents_manifest_file").on(table.manifestFileId),
    index("idx_kmz_documents_project").on(table.projectId),
    index("idx_kmz_documents_status").on(table.extractionStatus),
  ]
);

export const kmzPlacemarks = sqliteTable(
  "kmz_placemarks",
  {
    id: text("id").primaryKey(),
    kmzDocumentId: text("kmz_document_id")
      .notNull()
      .references(() => kmzDocuments.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    placemarkIndex: integer("placemark_index").notNull(),
    sourceEntryPath: text("source_entry_path").notNull(),
    kmlDocumentName: text("kml_document_name"),
    placemarkIdAttr: text("placemark_id_attr"),
    name: text("name"),
    description: text("description"),
    folderPathJson: text("folder_path_json").notNull(),
    styleUrl: text("style_url"),
    inlineStyleJson: text("inline_style_json"),
    extendedDataJson: text("extended_data_json"),
    geometryCount: integer("geometry_count").notNull().default(0),
    extractionStatus: text("extraction_status", {
      enum: KMZ_PLACEMARK_STATUSES,
    }).notNull(),
    warningsJson: text("warnings_json"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("uq_kmz_placemarks_doc_idx").on(
      table.kmzDocumentId,
      table.placemarkIndex
    ),
    index("idx_kmz_placemarks_project").on(table.projectId),
    index("idx_kmz_placemarks_status").on(
      table.kmzDocumentId,
      table.extractionStatus
    ),
  ]
);

export const kmzGeometries = sqliteTable(
  "kmz_geometries",
  {
    id: text("id").primaryKey(),
    placemarkId: text("placemark_id")
      .notNull()
      .references(() => kmzPlacemarks.id, { onDelete: "cascade" }),
    kmzDocumentId: text("kmz_document_id")
      .notNull()
      .references(() => kmzDocuments.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    parentGeometryId: text("parent_geometry_id").references(
      (): AnySQLiteColumn => kmzGeometries.id,
      { onDelete: "cascade" }
    ),
    geometryIndex: integer("geometry_index").notNull(),
    geometryType: text("geometry_type", {
      enum: KMZ_GEOMETRY_TYPES,
    }).notNull(),
    altitudeMode: text("altitude_mode"),
    unsupportedTagName: text("unsupported_tag_name"),
    warningMessage: text("warning_message"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_kmz_geometries_placemark").on(
      table.placemarkId,
      table.geometryIndex
    ),
    index("idx_kmz_geometries_parent").on(table.parentGeometryId),
    index("idx_kmz_geometries_doc_type").on(
      table.kmzDocumentId,
      table.geometryType
    ),
    index("idx_kmz_geometries_project").on(table.projectId),
  ]
);

export const kmzCoordinateBlocks = sqliteTable(
  "kmz_coordinate_blocks",
  {
    id: text("id").primaryKey(),
    geometryId: text("geometry_id")
      .notNull()
      .references(() => kmzGeometries.id, { onDelete: "cascade" }),
    placemarkId: text("placemark_id")
      .notNull()
      .references(() => kmzPlacemarks.id, { onDelete: "cascade" }),
    kmzDocumentId: text("kmz_document_id")
      .notNull()
      .references(() => kmzDocuments.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    blockIndex: integer("block_index").notNull(),
    ringRole: text("ring_role", {
      enum: KMZ_RING_ROLES,
    })
      .notNull()
      .default("NONE"),
    ringIndex: integer("ring_index").notNull().default(0),
    sourceEntryPath: text("source_entry_path").notNull(),
    tupleCount: integer("tuple_count").notNull().default(0),
    validCount: integer("valid_count").notNull().default(0),
    invalidCount: integer("invalid_count").notNull().default(0),
    zeroOriginCount: integer("zero_origin_count").notNull().default(0),
    hasAltitude: integer("has_altitude", { mode: "boolean" })
      .notNull()
      .default(false),
    minLon: real("min_lon"),
    maxLon: real("max_lon"),
    minLat: real("min_lat"),
    maxLat: real("max_lat"),
    coordinateText: text("coordinate_text").notNull(),
    tuplesJson: text("tuples_json").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("uq_kmz_blocks_geom_ring").on(
      table.geometryId,
      table.ringRole,
      table.ringIndex
    ),
    index("idx_kmz_blocks_placemark").on(table.placemarkId),
    index("idx_kmz_blocks_doc").on(table.kmzDocumentId),
    index("idx_kmz_blocks_project").on(table.projectId),
  ]
);

export type KmzDocumentRecord = typeof kmzDocuments.$inferSelect;
export type NewKmzDocumentRecord = typeof kmzDocuments.$inferInsert;
export type KmzPlacemarkRecord = typeof kmzPlacemarks.$inferSelect;
export type NewKmzPlacemarkRecord = typeof kmzPlacemarks.$inferInsert;
export type KmzGeometryRecord = typeof kmzGeometries.$inferSelect;
export type NewKmzGeometryRecord = typeof kmzGeometries.$inferInsert;
export type KmzCoordinateBlockRecord = typeof kmzCoordinateBlocks.$inferSelect;
export type NewKmzCoordinateBlockRecord =
  typeof kmzCoordinateBlocks.$inferInsert;
