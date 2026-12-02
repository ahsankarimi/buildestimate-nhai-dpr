import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { auditLogs } from "@/db/schema/audit";
import {
  crossDocEvidenceItems,
  crossDocFindingEvidence,
  crossDocFindings,
  crossDocJobs,
} from "@/db/schema/cross-doc";
import { datasetManifestFiles, datasetManifests } from "@/db/schema/datasets";
import { documents } from "@/db/schema/documents";
import { projects } from "@/db/schema/projects";
import { observations, validationFindings } from "@/db/schema/validation";
import { extractXlsxSourceInfo } from "@/modules/review-dashboard/validation-findings-view";
import {
  getValidationJobById,
  listProjectValidationJobs,
} from "@/modules/validation/service";

export class ReportNotFoundError extends Error {
  readonly statusCode = 404;
  constructor(message: string) {
    super(message);
    this.name = "ReportNotFoundError";
  }
}

export interface ReportValidationFinding {
  id: string;
  jobId: string;
  ruleCode: string;
  checkCategory: string;
  validationStatus: string;
  severity: string;
  title: string;
  explanation: string;
  expectedValue: string | null;
  actualValue: string | null;
  differenceValue: string | null;
  calculationFormula: string | null;
  calculationEvidence: Record<string, unknown> | null;
  suggestedAction: string | null;
  reviewerAction: string;
  documentId: string | null;
  documentFileName: string | null;
  sourcePageNumber: number | null;
  workbookId: string | null;
  workbookFileName: string | null;
  worksheetId: string | null;
  sheetName: string | null;
  rowNumber: number | null;
  reviewClassification: string;
  dedupKey: string;
}

export interface ReportCrossDocEvidenceItem {
  role: string;
  sourceKind: string;
  scopeKey: string;
  originalValue: string | null;
  normalizedValue: string | null;
  normalizedUnit: string | null;
  sourceLocation: Record<string, unknown> | null;
}

export interface ReportCrossDocFinding {
  id: string;
  jobId: string;
  ruleCode: string;
  domainCategory: string;
  classification: string;
  severity: string;
  verificationStatus: string;
  title: string;
  explanation: string;
  expectedValue: string | null;
  actualValue: string | null;
  differenceValue: string | null;
  recommendedAction: string | null;
  reviewerAction: string;
  evidenceItems: ReportCrossDocEvidenceItem[];
}

export interface DprReviewReportData {
  generatedAt: string;
  project: {
    id: string;
    projectCode: string;
    name: string;
    highwayNumber: string;
    state: string;
    corridorLengthKm: number;
    projectType: string;
  };
  coverage: {
    documentsCount: number;
    manifestFilesCount: number;
    observationsCount: number;
    auditLogsCount: number;
    validationJobIds: string[];
    crossDocJobId: string | null;
    crossDocIdentityStatus: string | null;
    crossDocResolvedHighway: string | null;
    crossDocCoverageSummary: Record<string, unknown> | null;
  };
  summary: {
    totalValidationFindings: number;
    boqFindingsCount: number;
    scheduleFindingsCount: number;
    otherValidationFindingsCount: number;
    crossDocFindingsCount: number;
    validationByStatus: Record<string, number>;
    validationBySeverity: Record<string, number>;
    crossDocByClassification: Record<string, number>;
    crossDocBySeverity: Record<string, number>;
  };
  boqFindings: ReportValidationFinding[];
  scheduleFindings: ReportValidationFinding[];
  otherValidationFindings: ReportValidationFinding[];
  crossDocFindings: ReportCrossDocFinding[];
  mandatoryDisclosures: string[];
}

export const MANDATORY_ENGINEERING_DISCLOSURES: readonly string[] = [
  "AI-Assisted Review Only: This report is an automated/AI-assisted DPR review output and does NOT constitute engineering certification, design approval, or NHAI statutory clearance.",
  "Engineer-Review Item (Abs-SR(RE) Row 9): The negative quantity (-86,398.63 Cum) and negative amount (-Rs. 1,28,53,524.19) under DET-BOQ-003 is flagged for human engineer review ('Mes-SR(RE)'!I49) and is not a confirmed engineering design defect.",
  "Partial Sheet Coverage (12 of 17 RECAP HAM Sub-Estimates): Visible Abs-* / ABS * sheets cover 12 of the 17 sub-estimates in RECAP (HAM), excluding Bridge, Culvert, Grade Separator, and MLFF Tolling.",
  "Incomplete Cost Comparison: The Rs. 572.07 Cr sum of visible Abs-* line items must NOT be represented as a complete comparison against the Rs. 790.08 Cr RECAP (HAM) Total Civil Cost.",
  "Unverified Rules Excluded: IRC, MoRTH, and dimensional quantity (DET-QTY) checks that remain UNVERIFIED or un-evaluated must never be interpreted as verified engineering compliance.",
  "Formatting vs. Substantive Notices: Formatting-only unit notices (e.g., 'Sqmt', 'Sq.m.', 'Metre', casing differences) are distinguished from substantive validation issues (e.g., Abs-Bus Bay row 8 Unit = '0' or missing/negative quantities).",
];

function safeJsonParse<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function classifyValidationFindingForReport(f: {
  ruleCode: string;
  validationStatus: string;
  severity: string;
  sheetName: string | null;
  rowNumber: number | null;
  actualValue: string | null;
}): string {
  if (f.ruleCode === "DET-BOQ-003") {
    return "ENGINEER_REVIEW_REQUIRED";
  }
  if (f.ruleCode === "DET-BOQ-002") {
    return "MISSING_SOURCE_INFORMATION";
  }
  if (f.ruleCode === "DET-BOQ-004") {
    if (f.actualValue === "0") {
      return "LIKELY_VALID_SOURCE_DEFECT";
    }
    return "FORMATTING_ONLY_UNIT_NOTICE";
  }
  if (f.ruleCode === "DET-BOQ-005" && f.validationStatus === "NEEDS_REVIEW") {
    return "INSUFFICIENT_EVIDENCE_PARTIAL_SCOPE";
  }
  if (f.validationStatus === "PASS") {
    return "VERIFIED_PASS";
  }
  if (f.validationStatus === "UNVERIFIED") {
    return "UNVERIFIED_RULE";
  }
  return f.validationStatus;
}

/**
 * Read-only report data builder aggregating all latest distinct completed
 * validation jobs (e.g. BOQ + Schedule) and the latest non-archived Cross-Doc job.
 */
export async function buildDprReviewReport(
  db: AppDatabase,
  projectId: string
): Promise<DprReviewReportData> {
  const [project] = await db
    .select({
      id: projects.id,
      projectCode: projects.projectCode,
      name: projects.name,
      highwayNumber: projects.highwayNumber,
      state: projects.state,
      corridorLengthKm: projects.corridorLengthKm,
      projectType: projects.projectType,
    })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) {
    throw new ReportNotFoundError(`Project ${projectId} was not found.`);
  }

  const [docCountRow, mfCountRow, obsCountRow, auditCountRow] = await Promise.all([
    db
      .select({ count: sql<number>`COUNT(*)` })
      .from(documents)
      .where(eq(documents.projectId, projectId)),
    db
      .select({ count: sql<number>`COUNT(*)` })
      .from(datasetManifestFiles)
      .innerJoin(datasetManifests, eq(datasetManifestFiles.manifestId, datasetManifests.id))
      .where(eq(datasetManifests.projectId, projectId)),
    db
      .select({ count: sql<number>`COUNT(*)` })
      .from(observations)
      .where(eq(observations.projectId, projectId)),
    db
      .select({ count: sql<number>`COUNT(*)` })
      .from(auditLogs)
      .where(eq(auditLogs.projectId, projectId)),
  ]);

  // 1. Aggregate all COMPLETED validation jobs (newest first), deduplicating by dedupKey
  const allJobs = await listProjectValidationJobs(db, projectId);
  const completedValJobs = allJobs.filter((j) => j.status === "COMPLETED");

  const completedJobIds = completedValJobs.map((j) => j.id);
  const dedupKeyByFindingId = new Map<string, string>();
  if (completedJobIds.length > 0) {
    const rawKeys = await db
      .select({ id: validationFindings.id, dedupKey: validationFindings.dedupKey })
      .from(validationFindings)
      .where(inArray(validationFindings.jobId, completedJobIds));
    for (const row of rawKeys) {
      if (row.dedupKey) {
        dedupKeyByFindingId.set(row.id, row.dedupKey);
      }
    }
  }

  const seenDedupKeys = new Set<string>();
  const includedJobIds = new Set<string>();
  const aggregatedValidation: ReportValidationFinding[] = [];

  for (const job of completedValJobs) {
    const detail = await getValidationJobById(db, job.id, projectId);
    let contributedFromJob = false;

    for (const f of detail.findings) {
      const dedupKey = dedupKeyByFindingId.get(f.id) ?? f.id;
      if (seenDedupKeys.has(dedupKey)) {
        continue;
      }
      seenDedupKeys.add(dedupKey);
      contributedFromJob = true;

      const xlsx = extractXlsxSourceInfo(f.calculationEvidence);
      aggregatedValidation.push({
        id: f.id,
        jobId: f.jobId ?? job.id,
        ruleCode: f.ruleCode,
        checkCategory: f.checkCategory,
        validationStatus: f.validationStatus,
        severity: f.severity,
        title: f.title,
        explanation: f.explanation,
        expectedValue: f.expectedValue,
        actualValue: f.actualValue,
        differenceValue: f.differenceValue,
        calculationFormula: f.calculationFormula,
        calculationEvidence: f.calculationEvidence,
        suggestedAction: f.suggestedAction,
        reviewerAction: f.reviewerAction,
        documentId: f.documentId,
        documentFileName: f.documentFileName,
        sourcePageNumber: f.sourcePageNumber,
        workbookId: xlsx?.workbookId ?? null,
        workbookFileName: xlsx?.fileName ?? null,
        worksheetId: xlsx?.worksheetId ?? null,
        sheetName: xlsx?.sheetName ?? null,
        rowNumber: xlsx?.rowNumber ?? null,
        reviewClassification: classifyValidationFindingForReport({
          ruleCode: f.ruleCode,
          validationStatus: f.validationStatus,
          severity: f.severity,
          sheetName: xlsx?.sheetName ?? null,
          rowNumber: xlsx?.rowNumber ?? null,
          actualValue: f.actualValue,
        }),
        dedupKey,
      });
    }

    if (contributedFromJob) {
      includedJobIds.add(job.id);
    }
  }

  const boqFindings = aggregatedValidation.filter((f) => f.checkCategory === "BOQ");
  const scheduleFindings = aggregatedValidation.filter((f) => f.checkCategory === "SCHEDULE");
  const otherValidationFindings = aggregatedValidation.filter(
    (f) => f.checkCategory !== "BOQ" && f.checkCategory !== "SCHEDULE"
  );

  // 2. Load latest COMPLETED non-archived Cross-Doc job + all findings + evidence
  const [latestCrossDocJob] = await db
    .select()
    .from(crossDocJobs)
    .where(
      and(
        eq(crossDocJobs.projectId, projectId),
        eq(crossDocJobs.status, "COMPLETED"),
        isNull(crossDocJobs.archivedAt)
      )
    )
    .orderBy(desc(crossDocJobs.completedAt), desc(crossDocJobs.createdAt))
    .limit(1);

  const crossDocList: ReportCrossDocFinding[] = [];
  if (latestCrossDocJob) {
    const cdRows = await db
      .select()
      .from(crossDocFindings)
      .where(
        and(
          eq(crossDocFindings.jobId, latestCrossDocJob.id),
          eq(crossDocFindings.projectId, projectId)
        )
      )
      .orderBy(asc(crossDocFindings.createdAt), asc(crossDocFindings.id));

    const cdLinks = await db
      .select({
        findingId: crossDocFindingEvidence.findingId,
        role: crossDocFindingEvidence.role,
        sourceKind: crossDocEvidenceItems.sourceKind,
        scopeKey: crossDocEvidenceItems.scopeKey,
        originalValue: crossDocEvidenceItems.originalValue,
        normalizedValue: crossDocEvidenceItems.normalizedValue,
        normalizedUnit: crossDocEvidenceItems.normalizedUnit,
        sourceLocationJson: crossDocEvidenceItems.sourceLocationJson,
      })
      .from(crossDocFindingEvidence)
      .innerJoin(
        crossDocEvidenceItems,
        eq(crossDocFindingEvidence.evidenceId, crossDocEvidenceItems.id)
      )
      .where(
        and(
          eq(crossDocFindingEvidence.jobId, latestCrossDocJob.id),
          eq(crossDocFindingEvidence.projectId, projectId)
        )
      );

    const evidenceByFinding = new Map<string, ReportCrossDocEvidenceItem[]>();
    for (const link of cdLinks) {
      const list = evidenceByFinding.get(link.findingId) ?? [];
      list.push({
        role: link.role,
        sourceKind: link.sourceKind,
        scopeKey: link.scopeKey,
        originalValue: link.originalValue,
        normalizedValue: link.normalizedValue,
        normalizedUnit: link.normalizedUnit,
        sourceLocation: safeJsonParse<Record<string, unknown>>(link.sourceLocationJson),
      });
      evidenceByFinding.set(link.findingId, list);
    }

    for (const row of cdRows) {
      crossDocList.push({
        id: row.id,
        jobId: row.jobId,
        ruleCode: row.ruleCode,
        domainCategory: row.domainCategory,
        classification: row.classification,
        severity: row.severity,
        verificationStatus: row.verificationStatus,
        title: row.title,
        explanation: row.explanation,
        expectedValue: row.expectedValue,
        actualValue: row.actualValue,
        differenceValue: row.differenceValue,
        recommendedAction: row.recommendedAction,
        reviewerAction: row.reviewerAction,
        evidenceItems: evidenceByFinding.get(row.id) ?? [],
      });
    }
  }

  const validationByStatus: Record<string, number> = {};
  const validationBySeverity: Record<string, number> = {};
  for (const f of aggregatedValidation) {
    validationByStatus[f.validationStatus] = (validationByStatus[f.validationStatus] ?? 0) + 1;
    validationBySeverity[f.severity] = (validationBySeverity[f.severity] ?? 0) + 1;
  }

  const crossDocByClassification: Record<string, number> = {};
  const crossDocBySeverity: Record<string, number> = {};
  for (const f of crossDocList) {
    crossDocByClassification[f.classification] =
      (crossDocByClassification[f.classification] ?? 0) + 1;
    crossDocBySeverity[f.severity] = (crossDocBySeverity[f.severity] ?? 0) + 1;
  }

  return {
    generatedAt: new Date().toISOString(),
    project,
    coverage: {
      documentsCount: Number(docCountRow[0]?.count ?? 0),
      manifestFilesCount: Number(mfCountRow[0]?.count ?? 0),
      observationsCount: Number(obsCountRow[0]?.count ?? 0),
      auditLogsCount: Number(auditCountRow[0]?.count ?? 0),
      validationJobIds: Array.from(includedJobIds),
      crossDocJobId: latestCrossDocJob?.id ?? null,
      crossDocIdentityStatus: latestCrossDocJob?.identityStatus ?? null,
      crossDocResolvedHighway: latestCrossDocJob?.resolvedHighwayCode ?? null,
      crossDocCoverageSummary: safeJsonParse<Record<string, unknown>>(
        latestCrossDocJob?.coverageSummaryJson
      ),
    },
    summary: {
      totalValidationFindings: aggregatedValidation.length,
      boqFindingsCount: boqFindings.length,
      scheduleFindingsCount: scheduleFindings.length,
      otherValidationFindingsCount: otherValidationFindings.length,
      crossDocFindingsCount: crossDocList.length,
      validationByStatus,
      validationBySeverity,
      crossDocByClassification,
      crossDocBySeverity,
    },
    boqFindings,
    scheduleFindings,
    otherValidationFindings,
    crossDocFindings: crossDocList,
    mandatoryDisclosures: [...MANDATORY_ENGINEERING_DISCLOSURES],
  };
}
