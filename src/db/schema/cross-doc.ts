import { sql } from "drizzle-orm";
import {
  foreignKey,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { projects } from "./projects";

export const CROSS_DOC_JOB_STATUSES = [
  "QUEUED",
  "RUNNING",
  "COMPLETED",
  "FAILED",
] as const;

export const CROSS_DOC_IDENTITY_STATUSES = [
  "MATCHED",
  "MISMATCH_BLOCKED",
  "UNRESOLVED",
] as const;

export const CROSS_DOC_SOURCE_KINDS = [
  "PROJECT_RECORD",
  "MANIFEST",
  "XLSX",
  "PPTX",
  "KMZ",
  "PDF",
  "PDF_MISSING",
] as const;

export const CROSS_DOC_DOMAIN_CATEGORIES = [
  "PROJECT_METADATA",
  "ALIGNMENT_CHAINAGE",
  "BOQ_QUANTITY",
  "STRUCTURE_ASSET",
  "TECHNICAL_PARAMETER",
  "SOURCE_QUALITY",
] as const;

export const CROSS_DOC_SEVERITY_DOMAINS = [
  "DATA_INTEGRITY",
  "ENGINEERING_COMPARISON",
] as const;

export const CROSS_DOC_CLASSIFICATIONS = [
  "CONFIRMED_DISCREPANCY",
  "POTENTIAL_DISCREPANCY",
  "MISSING_EVIDENCE",
  "UNVERIFIED_ENGINEERING_RULE",
  "EXTRACTION_UNCERTAINTY",
] as const;

export const CROSS_DOC_SEVERITIES = [
  "CRITICAL",
  "HIGH",
  "MEDIUM",
  "LOW",
  "INFORMATIONAL",
] as const;

export const CROSS_DOC_VERIFICATION_STATUSES = [
  "VERIFIED",
  "UNVERIFIED",
  "NEEDS_REVIEW",
] as const;

export const CROSS_DOC_REVIEW_ACTIONS = [
  "PENDING_REVIEW",
  "ACKNOWLEDGED",
  "ACCEPTED_OVERRIDE",
  "DISMISSED",
  "RESOLVED",
] as const;

export const CROSS_DOC_EVIDENCE_ROLES = [
  "PRIMARY",
  "COUNTERPART",
  "CONTEXT",
] as const;

export type CrossDocJobStatus = (typeof CROSS_DOC_JOB_STATUSES)[number];
export type CrossDocIdentityStatus =
  (typeof CROSS_DOC_IDENTITY_STATUSES)[number];
export type CrossDocSourceKind = (typeof CROSS_DOC_SOURCE_KINDS)[number];
export type CrossDocDomainCategory =
  (typeof CROSS_DOC_DOMAIN_CATEGORIES)[number];
export type CrossDocSeverityDomain =
  (typeof CROSS_DOC_SEVERITY_DOMAINS)[number];
export type CrossDocClassification =
  (typeof CROSS_DOC_CLASSIFICATIONS)[number];
export type CrossDocSeverity = (typeof CROSS_DOC_SEVERITIES)[number];
export type CrossDocVerificationStatus =
  (typeof CROSS_DOC_VERIFICATION_STATUSES)[number];
export type CrossDocReviewAction = (typeof CROSS_DOC_REVIEW_ACTIONS)[number];
export type CrossDocEvidenceRole = (typeof CROSS_DOC_EVIDENCE_ROLES)[number];

export const crossDocJobs = sqliteTable(
  "cross_doc_jobs",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    status: text("status", { enum: CROSS_DOC_JOB_STATUSES })
      .notNull()
      .default("QUEUED"),
    identityStatus: text("identity_status", {
      enum: CROSS_DOC_IDENTITY_STATUSES,
    })
      .notNull()
      .default("UNRESOLVED"),
    resolvedHighwayCode: text("resolved_highway_code"),
    inputSnapshotHash: text("input_snapshot_hash").notNull(),
    ruleSetVersion: text("rule_set_version").notNull(),
    leaseOwnerId: text("lease_owner_id").notNull(),
    heartbeatAt: text("heartbeat_at").notNull(),
    leaseExpiresAt: text("lease_expires_at").notNull(),
    coverageSummaryJson: text("coverage_summary_json"),
    totalFindings: integer("total_findings").notNull().default(0),
    confirmedCount: integer("confirmed_count").notNull().default(0),
    potentialCount: integer("potential_count").notNull().default(0),
    missingEvidenceCount: integer("missing_evidence_count").notNull().default(0),
    uncertaintyCount: integer("uncertainty_count").notNull().default(0),
    errorMessage: text("error_message"),
    archivedAt: text("archived_at"),
    startedAt: text("started_at"),
    completedAt: text("completed_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("uq_cross_doc_jobs_active_project")
      .on(table.projectId)
      .where(sql`${table.status} IN ('QUEUED', 'RUNNING')`),
    index("idx_cross_doc_jobs_cache").on(
      table.projectId,
      table.inputSnapshotHash,
      table.ruleSetVersion,
      table.status
    ),
    index("idx_cross_doc_jobs_project_archived").on(
      table.projectId,
      table.archivedAt
    ),
  ]
);

export const crossDocEvidenceItems = sqliteTable(
  "cross_doc_evidence_items",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id")
      .notNull()
      .references(() => crossDocJobs.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    sourceKind: text("source_kind", { enum: CROSS_DOC_SOURCE_KINDS }).notNull(),
    sourceRecordId: text("source_record_id").notNull(),
    sourceRevision: text("source_revision"),
    sourceLocationJson: text("source_location_json").notNull(),
    domainCategory: text("domain_category", {
      enum: CROSS_DOC_DOMAIN_CATEGORIES,
    }).notNull(),
    scopeKey: text("scope_key").notNull(),
    originalValue: text("original_value"),
    normalizedValue: text("normalized_value"),
    normalizedUnit: text("normalized_unit"),
    extractionStatus: text("extraction_status").notNull(),
    provenanceHash: text("provenance_hash").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("uq_cross_doc_evidence_id_job_proj").on(
      table.id,
      table.jobId,
      table.projectId
    ),
    index("idx_cross_doc_evidence_job").on(table.jobId),
    index("idx_cross_doc_evidence_project_domain").on(
      table.projectId,
      table.domainCategory
    ),
  ]
);

export const crossDocFindings = sqliteTable(
  "cross_doc_findings",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id")
      .notNull()
      .references(() => crossDocJobs.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    ruleCode: text("rule_code").notNull(),
    ruleVersion: text("rule_version").notNull(),
    domainCategory: text("domain_category", {
      enum: CROSS_DOC_DOMAIN_CATEGORIES,
    }).notNull(),
    severityDomain: text("severity_domain", {
      enum: CROSS_DOC_SEVERITY_DOMAINS,
    }).notNull(),
    classification: text("classification", {
      enum: CROSS_DOC_CLASSIFICATIONS,
    }).notNull(),
    severity: text("severity", { enum: CROSS_DOC_SEVERITIES }).notNull(),
    verificationStatus: text("verification_status", {
      enum: CROSS_DOC_VERIFICATION_STATUSES,
    }).notNull(),
    title: text("title").notNull(),
    explanation: text("explanation").notNull(),
    expectedValue: text("expected_value"),
    actualValue: text("actual_value"),
    differenceValue: text("difference_value"),
    toleranceApplied: text("tolerance_applied"),
    recommendedAction: text("recommended_action"),
    reviewerAction: text("reviewer_action", { enum: CROSS_DOC_REVIEW_ACTIONS })
      .notNull()
      .default("PENDING_REVIEW"),
    reviewerComment: text("reviewer_comment"),
    reviewedAt: text("reviewed_at"),
    dedupKey: text("dedup_key").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("uq_cross_doc_findings_id_job_proj").on(
      table.id,
      table.jobId,
      table.projectId
    ),
    uniqueIndex("uq_cross_doc_findings_job_dedup").on(
      table.jobId,
      table.dedupKey
    ),
    index("idx_cross_doc_findings_project_class").on(
      table.projectId,
      table.classification,
      table.severity
    ),
  ]
);

export const crossDocFindingEvidence = sqliteTable(
  "cross_doc_finding_evidence",
  {
    id: text("id").primaryKey(),
    findingId: text("finding_id").notNull(),
    evidenceId: text("evidence_id").notNull(),
    jobId: text("job_id").notNull(),
    projectId: text("project_id").notNull(),
    role: text("role", { enum: CROSS_DOC_EVIDENCE_ROLES }).notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "fk_cross_doc_fe_finding",
      columns: [table.findingId, table.jobId, table.projectId],
      foreignColumns: [
        crossDocFindings.id,
        crossDocFindings.jobId,
        crossDocFindings.projectId,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "fk_cross_doc_fe_evidence",
      columns: [table.evidenceId, table.jobId, table.projectId],
      foreignColumns: [
        crossDocEvidenceItems.id,
        crossDocEvidenceItems.jobId,
        crossDocEvidenceItems.projectId,
      ],
    }).onDelete("cascade"),
    uniqueIndex("uq_cross_doc_fe_finding_evidence").on(
      table.findingId,
      table.evidenceId
    ),
    index("idx_cross_doc_fe_finding").on(table.findingId),
    index("idx_cross_doc_fe_evidence").on(table.evidenceId),
  ]
);

export const crossDocFindingReviews = sqliteTable(
  "cross_doc_finding_reviews",
  {
    id: text("id").primaryKey(),
    findingId: text("finding_id")
      .notNull()
      .references(() => crossDocFindings.id, { onDelete: "restrict" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    previousAction: text("previous_action", {
      enum: CROSS_DOC_REVIEW_ACTIONS,
    }).notNull(),
    newAction: text("new_action", {
      enum: CROSS_DOC_REVIEW_ACTIONS,
    }).notNull(),
    reviewerIdentity: text("reviewer_identity"),
    comment: text("comment"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_cross_doc_reviews_finding").on(table.findingId, table.createdAt),
    index("idx_cross_doc_reviews_project").on(table.projectId, table.createdAt),
  ]
);

export type CrossDocJobRecord = typeof crossDocJobs.$inferSelect;
export type NewCrossDocJobRecord = typeof crossDocJobs.$inferInsert;
export type CrossDocEvidenceItemRecord =
  typeof crossDocEvidenceItems.$inferSelect;
export type NewCrossDocEvidenceItemRecord =
  typeof crossDocEvidenceItems.$inferInsert;
export type CrossDocFindingRecord = typeof crossDocFindings.$inferSelect;
export type NewCrossDocFindingRecord = typeof crossDocFindings.$inferInsert;
export type CrossDocFindingEvidenceRecord =
  typeof crossDocFindingEvidence.$inferSelect;
export type NewCrossDocFindingEvidenceRecord =
  typeof crossDocFindingEvidence.$inferInsert;
export type CrossDocFindingReviewRecord =
  typeof crossDocFindingReviews.$inferSelect;
export type NewCrossDocFindingReviewRecord =
  typeof crossDocFindingReviews.$inferInsert;
