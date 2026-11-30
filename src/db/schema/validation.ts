import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { crossDocFindings } from "./cross-doc";
import { documents, pages } from "./documents";
import { projects } from "./projects";

export const STANDARD_BODIES = [
  "IRC",
  "MORTH",
  "NHAI",
  "BIS",
  "MOEF",
  "DETERMINISTIC",
] as const;

export const RULE_SEVERITIES = [
  "CRITICAL",
  "MAJOR",
  "MINOR",
  "ADVISORY",
] as const;

export const FINDING_STATUSES = [
  "OPEN",
  "ACKNOWLEDGED",
  "RESOLVED",
  "WAIVED",
] as const;

export const VALIDATION_JOB_STATUSES = [
  "QUEUED",
  "RUNNING",
  "COMPLETED",
  "FAILED",
] as const;

export const VALIDATION_CHECK_CATEGORIES = [
  "BOQ",
  "QUANTITY",
  "SCHEDULE",
  "RULE_CHECK",
] as const;

export const VALIDATION_OUTCOME_STATUSES = [
  "PASS",
  "WARNING",
  "FAIL",
  "NEEDS_REVIEW",
  "UNVERIFIED",
] as const;

export const FINDING_SEVERITIES = [
  "CRITICAL",
  "HIGH",
  "MEDIUM",
  "LOW",
  "INFO",
] as const;

export const RULE_VERIFICATION_STATUSES = ["VERIFIED", "UNVERIFIED"] as const;

export const FINDING_REVIEW_ACTIONS = [
  "PENDING_REVIEW",
  "ACKNOWLEDGED",
  "ACCEPTED_OVERRIDE",
  "DISMISSED",
  "RESOLVED",
] as const;

export const OBSERVATION_TYPES = [
  "TECHNICAL_QUERY",
  "NON_CONFORMANCE",
  "DATA_GAP",
  "REVIEW_NOTE",
] as const;

export const OBSERVATION_STATUSES = [
  "OPEN",
  "IN_DISCUSSION",
  "CLOSED",
] as const;

export type StandardBody = (typeof STANDARD_BODIES)[number];
export type ValidationJobStatus = (typeof VALIDATION_JOB_STATUSES)[number];
export type ValidationCheckCategory =
  (typeof VALIDATION_CHECK_CATEGORIES)[number];
export type ValidationOutcomeStatus =
  (typeof VALIDATION_OUTCOME_STATUSES)[number];
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];
export type RuleVerificationStatus =
  (typeof RULE_VERIFICATION_STATUSES)[number];
export type FindingReviewAction = (typeof FINDING_REVIEW_ACTIONS)[number];

export const standardRules = sqliteTable(
  "standard_rules",
  {
    id: text("id").primaryKey(),
    ruleCode: text("rule_code").notNull().unique(),
    standardBody: text("standard_body", { enum: STANDARD_BODIES }).notNull(),
    standardName: text("standard_name"),
    standardEdition: text("standard_edition"),
    standardRef: text("standard_ref").notNull(),
    title: text("title").notNull(),
    category: text("category").notNull(),
    severity: text("severity", { enum: RULE_SEVERITIES }).notNull(),
    findingSeverity: text("finding_severity", { enum: FINDING_SEVERITIES }),
    applicabilityJson: text("applicability_json"),
    requiredFieldsJson: text("required_fields_json"),
    ruleExpressionJson: text("rule_expression_json").notNull(),
    description: text("description").notNull(),
    sourceReference: text("source_reference"),
    verificationStatus: text("verification_status", {
      enum: RULE_VERIFICATION_STATUSES,
    })
      .notNull()
      .default("UNVERIFIED"),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_standard_rules_body_active").on(
      table.standardBody,
      table.isActive
    ),
    index("idx_standard_rules_verification").on(table.verificationStatus),
  ]
);

export const validationJobs = sqliteTable(
  "validation_jobs",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    status: text("status", { enum: VALIDATION_JOB_STATUSES })
      .notNull()
      .default("QUEUED"),
    checkScopesJson: text("check_scopes_json").notNull(),
    roundingTolerance: real("rounding_tolerance").notNull().default(0.01),
    inputSnapshotHash: text("input_snapshot_hash").notNull(),
    totalChecks: integer("total_checks").notNull().default(0),
    passedCount: integer("passed_count").notNull().default(0),
    warningCount: integer("warning_count").notNull().default(0),
    failedCount: integer("failed_count").notNull().default(0),
    needsReviewCount: integer("needs_review_count").notNull().default(0),
    unverifiedCount: integer("unverified_count").notNull().default(0),
    errorMessage: text("error_message"),
    startedAt: text("started_at"),
    completedAt: text("completed_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_validation_jobs_project_status").on(
      table.projectId,
      table.status
    ),
    index("idx_validation_jobs_dedup").on(
      table.projectId,
      table.inputSnapshotHash
    ),
  ]
);

export const validationFindings = sqliteTable(
  "validation_findings",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    jobId: text("job_id").references(() => validationJobs.id, {
      onDelete: "cascade",
    }),
    ruleId: text("rule_id").references(() => standardRules.id, {
      onDelete: "set null",
    }),
    documentId: text("document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    pageId: text("page_id").references(() => pages.id, {
      onDelete: "set null",
    }),
    sourcePageNumber: integer("source_page_number"),
    findingCode: text("finding_code").notNull(),
    checkCategory: text("check_category", {
      enum: VALIDATION_CHECK_CATEGORIES,
    }),
    validationStatus: text("validation_status", {
      enum: VALIDATION_OUTCOME_STATUSES,
    }),
    severity: text("severity", { enum: RULE_SEVERITIES }).notNull(),
    findingSeverity: text("finding_severity", { enum: FINDING_SEVERITIES }),
    status: text("status", { enum: FINDING_STATUSES })
      .notNull()
      .default("OPEN"),
    title: text("title").notNull(),
    description: text("description").notNull(),
    expectedValue: text("expected_value"),
    actualValue: text("actual_value"),
    differenceValue: text("difference_value"),
    calculationFormula: text("calculation_formula"),
    calculationEvidenceJson: text("calculation_evidence_json"),
    relatedResultIdsJson: text("related_result_ids_json"),
    remediationHint: text("remediation_hint"),
    reviewerAction: text("reviewer_action", { enum: FINDING_REVIEW_ACTIONS })
      .notNull()
      .default("PENDING_REVIEW"),
    reviewerComment: text("reviewer_comment"),
    reviewerIdentity: text("reviewer_identity"),
    reviewedAt: text("reviewed_at"),
    validatedAt: text("validated_at"),
    dedupKey: text("dedup_key"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_validation_findings_project_status").on(
      table.projectId,
      table.severity,
      table.status
    ),
    index("idx_validation_findings_job").on(table.jobId),
    index("idx_validation_findings_outcome").on(
      table.projectId,
      table.checkCategory,
      table.validationStatus
    ),
    uniqueIndex("uq_validation_findings_job_dedup").on(
      table.jobId,
      table.dedupKey
    ),
  ]
);

export const validationFindingReviews = sqliteTable(
  "validation_finding_reviews",
  {
    id: text("id").primaryKey(),
    findingId: text("finding_id")
      .notNull()
      .references(() => validationFindings.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    action: text("action", { enum: FINDING_REVIEW_ACTIONS }).notNull(),
    previousAction: text("previous_action", {
      enum: FINDING_REVIEW_ACTIONS,
    }).notNull(),
    comment: text("comment"),
    reviewerIdentity: text("reviewer_identity").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_finding_reviews_finding_created").on(
      table.findingId,
      table.createdAt
    ),
  ]
);

export const observations = sqliteTable(
  "observations",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    findingId: text("finding_id").references(() => validationFindings.id, {
      onDelete: "set null",
    }),
    crossDocFindingId: text("cross_doc_finding_id").references(
      () => crossDocFindings.id,
      {
        onDelete: "set null",
      }
    ),
    documentId: text("document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    pageId: text("page_id").references(() => pages.id, {
      onDelete: "set null",
    }),
    authorName: text("author_name").notNull(),
    authorRole: text("author_role").notNull(),
    observationType: text("observation_type", {
      enum: OBSERVATION_TYPES,
    }).notNull(),
    status: text("status", { enum: OBSERVATION_STATUSES })
      .notNull()
      .default("OPEN"),
    comment: text("comment").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_observations_project_status").on(table.projectId, table.status),
    index("idx_observations_cross_doc_finding").on(table.crossDocFindingId),
  ]
);

export type StandardRuleRecord = typeof standardRules.$inferSelect;
export type ValidationJobRecord = typeof validationJobs.$inferSelect;
export type ValidationFindingRecord = typeof validationFindings.$inferSelect;
export type ValidationFindingReviewRecord =
  typeof validationFindingReviews.$inferSelect;
export type ObservationRecord = typeof observations.$inferSelect;
