import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { documents, pages } from "./documents";
import { projects } from "./projects";

export const FACT_CATEGORIES = [
  "ALIGNMENT",
  "PAVEMENT",
  "STRUCTURE",
  "TRAFFIC",
  "COST",
  "LAND_ACQUISITION",
  "UTILITY_SHIFTING",
  "ENVIRONMENT",
  "SCHEDULE",
  "OTHER",
] as const;

export const EXTRACTION_CATEGORIES = [
  "PROJECT_METADATA",
  "HIGHWAY_ALIGNMENT",
  "BOQ_INFORMATION",
  "BRIDGES_STRUCTURES",
  "PAVEMENT_DESIGN",
  "GEOTECHNICAL_INFORMATION",
  "TECHNICAL_SCHEDULE",
] as const;

export const EXTRACTION_CATEGORY_LABELS: Record<
  (typeof EXTRACTION_CATEGORIES)[number],
  string
> = {
  PROJECT_METADATA: "Project Metadata",
  HIGHWAY_ALIGNMENT: "Highway Alignment",
  BOQ_INFORMATION: "BOQ Information",
  BRIDGES_STRUCTURES: "Bridges & Structures",
  PAVEMENT_DESIGN: "Pavement Design",
  GEOTECHNICAL_INFORMATION: "Geotechnical Information",
  TECHNICAL_SCHEDULE: "Technical Schedule",
};

export const EXTRACTION_JOB_STATUSES = [
  "QUEUED",
  "RUNNING",
  "COMPLETED",
  "COMPLETED_WITH_ERRORS",
  "FAILED",
] as const;

export const EXTRACTION_FIELD_STATUSES = [
  "EXTRACTED",
  "NOT_FOUND",
  "NEEDS_REVIEW",
  "LOW_CONFIDENCE",
] as const;

export const VERIFICATION_STATUSES = [
  "VERIFIED",
  "UNVERIFIED",
  "PAGE_NOT_FOUND",
  "SNIPPET_MISMATCH",
  "SCHEMA_INVALID",
  "NOT_APPLICABLE",
] as const;

export const REVIEW_STATUSES = [
  "PENDING_REVIEW",
  "APPROVED",
  "REJECTED",
  "EDITED",
] as const;

export const REVIEW_ACTIONS = ["APPROVED", "REJECTED", "EDITED"] as const;

export type ExtractionCategory = (typeof EXTRACTION_CATEGORIES)[number];
export type FactCategory = (typeof FACT_CATEGORIES)[number];
export type ExtractionJobStatus = (typeof EXTRACTION_JOB_STATUSES)[number];
export type ExtractionFieldStatus = (typeof EXTRACTION_FIELD_STATUSES)[number];
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];

export const extractionJobs = sqliteTable(
  "extraction_jobs",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    documentClassification: text("document_classification").notNull(),
    targetCategoriesJson: text("target_categories_json").notNull(),
    status: text("status", { enum: EXTRACTION_JOB_STATUSES })
      .notNull()
      .default("QUEUED"),
    modelName: text("model_name").notNull(),
    promptVersion: text("prompt_version").notNull(),
    schemaVersion: text("schema_version").notNull(),
    totalPages: integer("total_pages").notNull(),
    totalChunks: integer("total_chunks").notNull(),
    completedChunks: integer("completed_chunks").notNull().default(0),
    failedChunks: integer("failed_chunks").notNull().default(0),
    chunkMaxPages: integer("chunk_max_pages").notNull(),
    chunkMaxChars: integer("chunk_max_chars").notNull(),
    contentHash: text("content_hash").notNull(),
    errorMessage: text("error_message"),
    startedAt: text("started_at"),
    completedAt: text("completed_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_extraction_jobs_doc_status").on(table.documentId, table.status),
    index("idx_extraction_jobs_project").on(table.projectId, table.createdAt),
    index("idx_extraction_jobs_dedup").on(
      table.documentId,
      table.contentHash,
      table.modelName,
      table.schemaVersion
    ),
  ]
);

export const extractionResults = sqliteTable(
  "extraction_results",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id")
      .notNull()
      .references(() => extractionJobs.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    category: text("category", { enum: EXTRACTION_CATEGORIES }).notNull(),
    fieldKey: text("field_key").notNull(),
    itemLabel: text("item_label").notNull(),
    extractedValueJson: text("extracted_value_json").notNull(),
    normalizedValueJson: text("normalized_value_json"),
    rawModelOutputJson: text("raw_model_output_json"),
    sourcePageNumber: integer("source_page_number"),
    evidenceSnippet: text("evidence_snippet"),
    confidence: real("confidence").notNull().default(0),
    extractionStatus: text("extraction_status", {
      enum: EXTRACTION_FIELD_STATUSES,
    }).notNull(),
    verificationStatus: text("verification_status", {
      enum: VERIFICATION_STATUSES,
    }).notNull(),
    verificationNote: text("verification_note"),
    reviewStatus: text("review_status", { enum: REVIEW_STATUSES })
      .notNull()
      .default("PENDING_REVIEW"),
    reviewedValueJson: text("reviewed_value_json"),
    reviewerComment: text("reviewer_comment"),
    reviewerIdentity: text("reviewer_identity"),
    reviewedAt: text("reviewed_at"),
    modelName: text("model_name").notNull(),
    promptVersion: text("prompt_version").notNull(),
    schemaVersion: text("schema_version").notNull(),
    dedupKey: text("dedup_key").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("uq_extraction_results_job_dedup").on(
      table.jobId,
      table.dedupKey
    ),
    index("idx_extraction_results_doc_cat").on(
      table.documentId,
      table.category
    ),
    index("idx_extraction_results_project_review").on(
      table.projectId,
      table.extractionStatus,
      table.reviewStatus
    ),
  ]
);

export const evidenceReferences = sqliteTable(
  "evidence_references",
  {
    id: text("id").primaryKey(),
    extractionResultId: text("extraction_result_id")
      .notNull()
      .references(() => extractionResults.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    pageId: text("page_id").references(() => pages.id, {
      onDelete: "set null",
    }),
    pageNumber: integer("page_number"),
    evidenceSnippet: text("evidence_snippet"),
    verified: integer("verified", { mode: "boolean" }).notNull().default(false),
    verificationMethod: text("verification_method").notNull(),
    matchOffset: integer("match_offset"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_evidence_refs_result").on(table.extractionResultId),
    index("idx_evidence_refs_doc_page").on(table.documentId, table.pageNumber),
  ]
);

export const extractedFacts = sqliteTable(
  "extracted_facts",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    pageId: text("page_id").references(() => pages.id, {
      onDelete: "set null",
    }),
    jobId: text("job_id").references(() => extractionJobs.id, {
      onDelete: "cascade",
    }),
    extractionResultId: text("extraction_result_id").references(
      () => extractionResults.id,
      { onDelete: "cascade" }
    ),
    factCategory: text("fact_category", { enum: FACT_CATEGORIES }).notNull(),
    factKey: text("fact_key").notNull(),
    factValue: text("fact_value").notNull(),
    numericValue: real("numeric_value"),
    unit: text("unit"),
    chainageFromKm: real("chainage_from_km"),
    chainageToKm: real("chainage_to_km"),
    sourcePageNumber: integer("source_page_number"),
    extractionStatus: text("extraction_status", {
      enum: EXTRACTION_FIELD_STATUSES,
    }),
    reviewStatus: text("review_status", { enum: REVIEW_STATUSES }),
    confidence: real("confidence").notNull().default(1.0),
    sourceQuote: text("source_quote"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_extracted_facts_project_cat").on(
      table.projectId,
      table.factCategory
    ),
    index("idx_extracted_facts_document").on(table.documentId),
    index("idx_extracted_facts_job").on(table.jobId),
  ]
);

export const extractedBoqItems = sqliteTable(
  "extracted_boq_items",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id")
      .notNull()
      .references(() => extractionJobs.id, { onDelete: "cascade" }),
    extractionResultId: text("extraction_result_id")
      .notNull()
      .references(() => extractionResults.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    pageId: text("page_id").references(() => pages.id, {
      onDelete: "set null",
    }),
    sourcePageNumber: integer("source_page_number"),
    itemNumber: text("item_number"),
    morthSpecRef: text("morth_spec_ref"),
    description: text("description").notNull(),
    unit: text("unit"),
    rawQuantity: text("raw_quantity"),
    rawRate: text("raw_rate"),
    rawAmount: text("raw_amount"),
    normalizedQuantity: real("normalized_quantity"),
    normalizedRateInr: real("normalized_rate_inr"),
    normalizedAmountInr: real("normalized_amount_inr"),
    confidence: real("confidence").notNull().default(0),
    extractionStatus: text("extraction_status", {
      enum: EXTRACTION_FIELD_STATUSES,
    }).notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_extracted_boq_project_doc").on(
      table.projectId,
      table.documentId
    ),
    index("idx_extracted_boq_job").on(table.jobId),
  ]
);

export const extractedStructures = sqliteTable(
  "extracted_structures",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id")
      .notNull()
      .references(() => extractionJobs.id, { onDelete: "cascade" }),
    extractionResultId: text("extraction_result_id")
      .notNull()
      .references(() => extractionResults.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    pageId: text("page_id").references(() => pages.id, {
      onDelete: "set null",
    }),
    sourcePageNumber: integer("source_page_number"),
    structureIdCode: text("structure_id_code"),
    chainage: text("chainage"),
    structureType: text("structure_type"),
    spanArrangement: text("span_arrangement"),
    totalLength: text("total_length"),
    carriagewayWidth: text("carriageway_width"),
    numberOfSpans: integer("number_of_spans"),
    foundationType: text("foundation_type"),
    otherDimensionsJson: text("other_dimensions_json"),
    confidence: real("confidence").notNull().default(0),
    extractionStatus: text("extraction_status", {
      enum: EXTRACTION_FIELD_STATUSES,
    }).notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_extracted_structures_project_doc").on(
      table.projectId,
      table.documentId
    ),
    index("idx_extracted_structures_job").on(table.jobId),
  ]
);

export const extractedSchedules = sqliteTable(
  "extracted_schedules",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id")
      .notNull()
      .references(() => extractionJobs.id, { onDelete: "cascade" }),
    extractionResultId: text("extraction_result_id")
      .notNull()
      .references(() => extractionResults.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    pageId: text("page_id").references(() => pages.id, {
      onDelete: "set null",
    }),
    sourcePageNumber: integer("source_page_number"),
    activityName: text("activity_name").notNull(),
    durationText: text("duration_text"),
    startInfo: text("start_info"),
    endInfo: text("end_info"),
    dependenciesText: text("dependencies_text"),
    milestoneName: text("milestone_name"),
    confidence: real("confidence").notNull().default(0),
    extractionStatus: text("extraction_status", {
      enum: EXTRACTION_FIELD_STATUSES,
    }).notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_extracted_schedules_project_doc").on(
      table.projectId,
      table.documentId
    ),
    index("idx_extracted_schedules_job").on(table.jobId),
  ]
);

export const extractionReviewHistory = sqliteTable(
  "extraction_review_history",
  {
    id: text("id").primaryKey(),
    extractionResultId: text("extraction_result_id")
      .notNull()
      .references(() => extractionResults.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    action: text("action", { enum: REVIEW_ACTIONS }).notNull(),
    previousReviewStatus: text("previous_review_status", {
      enum: REVIEW_STATUSES,
    }).notNull(),
    newReviewStatus: text("new_review_status", {
      enum: REVIEW_STATUSES,
    }).notNull(),
    previousValueJson: text("previous_value_json"),
    newValueJson: text("new_value_json"),
    comment: text("comment"),
    reviewerIdentity: text("reviewer_identity").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_review_history_result_created").on(
      table.extractionResultId,
      table.createdAt
    ),
  ]
);

export const boqItems = sqliteTable(
  "boq_items",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    documentId: text("document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    pageId: text("page_id").references(() => pages.id, {
      onDelete: "set null",
    }),
    itemNumber: text("item_number").notNull(),
    morthClause: text("morth_clause"),
    description: text("description").notNull(),
    category: text("category").notNull(),
    unit: text("unit").notNull(),
    quantity: real("quantity").notNull(),
    unitRateInr: real("unit_rate_inr").notNull(),
    amountInr: real("amount_inr").notNull(),
    sorReference: text("sor_reference"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_boq_items_project_item").on(table.projectId, table.itemNumber),
  ]
);

export const scheduleActivities = sqliteTable(
  "schedule_activities",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    documentId: text("document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    pageId: text("page_id").references(() => pages.id, {
      onDelete: "set null",
    }),
    activityCode: text("activity_code").notNull(),
    wbsSection: text("wbs_section"),
    name: text("name").notNull(),
    startMonth: integer("start_month").notNull(),
    endMonth: integer("end_month").notNull(),
    durationMonths: integer("duration_months").notNull(),
    predecessorCodes: text("predecessor_codes"),
    isCriticalPath: integer("is_critical_path", { mode: "boolean" })
      .notNull()
      .default(false),
    weightagePercent: real("weightage_percent"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_schedule_project_code").on(table.projectId, table.activityCode),
  ]
);

export type ExtractionJobRecord = typeof extractionJobs.$inferSelect;
export type ExtractionResultRecord = typeof extractionResults.$inferSelect;
export type EvidenceReferenceRecord = typeof evidenceReferences.$inferSelect;
export type ExtractedFactRecord = typeof extractedFacts.$inferSelect;
export type ExtractedBoqItemRecord = typeof extractedBoqItems.$inferSelect;
export type ExtractedStructureRecord = typeof extractedStructures.$inferSelect;
export type ExtractedScheduleRecord = typeof extractedSchedules.$inferSelect;
export type ExtractionReviewHistoryRecord =
  typeof extractionReviewHistory.$inferSelect;
export type BoqItemRecord = typeof boqItems.$inferSelect;
export type ScheduleActivityRecord = typeof scheduleActivities.$inferSelect;
