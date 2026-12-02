import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ReviewDashboardClient,
  type ValidationFindingSummaryItem,
} from "@/app/projects/[projectId]/review/ReviewDashboardClient";
import { ValidationDashboardClient } from "@/components/validation/ValidationDashboardClient";
import type { ReviewDashboardOverviewResult } from "@/modules/review-dashboard/types";
import {
  DEFAULT_VALIDATION_FINDINGS_FILTER,
  extractXlsxSourceInfo,
  filterValidationFindings,
  formatXlsxSourceLabel,
  paginateValidationFindings,
} from "@/modules/review-dashboard/validation-findings-view";

describe("Module 7 Step 2B-14B — Review & Validation Dashboard BOQ UI", () => {
  const projectId = "81cac681-a30f-440d-8330-443059aa49e8";

  const baseOverview: ReviewDashboardOverviewResult = {
    project: {
      id: projectId,
      projectCode: "NHAI-NH753B-2026-V01",
      name: "NH-753B DPR Review Project",
      highwayNumber: "NH-753B",
      state: "Maharashtra",
      corridorLengthKm: 56.2,
    },
    localDemoNotice:
      "Local Demo Review Context (No Auth / RBAC): Not production-secure multi-user access; actions are recorded under unauthenticated-local-demo.",
    crossDocAvailability: {
      available: true,
      reason: "AVAILABLE",
      message: "Available",
    },
    crossDocObservationLinkAvailability: {
      available: true,
      reason: "AVAILABLE",
      message: "Available",
    },
    crossDoc: {
      job: null,
      coverageSummary: null,
      findings: [],
      pagination: { offset: 0, limit: 25, total: 0 },
    },
    validationSummary: {
      totalFindings: 122,
      passedCount: 106,
      warningCount: 14,
      failedCount: 1,
      needsReviewCount: 1,
      unverifiedCount: 0,
      byCategory: { BOQ: 122, QUANTITY: 0, SCHEDULE: 0, RULE_CHECK: 0 },
      bySeverity: { CRITICAL: 1, HIGH: 0, MEDIUM: 11, LOW: 3, INFO: 107 },
    },
    observationCounts: { open: 0, inDiscussion: 0, closed: 0, total: 0 },
    auditLogCount: 0,
  };

  function makeBoqFinding(
    index: number,
    overrides: Partial<ValidationFindingSummaryItem> = {}
  ): ValidationFindingSummaryItem {
    return {
      id: `finding-${index}`,
      ruleCode: "DET-BOQ-001",
      title: `BOQ Arithmetic Verified — Item ${index}`,
      explanation: `Verified row ${index}`,
      severity: "INFO",
      checkCategory: "BOQ",
      validationStatus: "PASS",
      ruleVerificationStatus: "VERIFIED",
      sourceReference: "Deterministic BOQ check",
      documentFileName: null,
      sourcePageNumber: null,
      expectedValue: "₹1,000.00",
      actualValue: "₹1,000.00",
      differenceValue: "₹0.00",
      calculationFormula: "Amount = Quantity × Rate",
      calculationEvidence: {
        inputs: {
          workbookId: "wb-1",
          fileName: "Cost Estimate - Road works (R4) (15.09.2026).xlsx",
          worksheetId: "ws-1",
          sheetName: "Abs-MCW(RE)",
          rowNumber: 5 + index,
        },
      },
      ...overrides,
    };
  }

  it("extracts XLSX workbook/sheet/row evidence safely and handles null/malformed payloads", () => {
    expect(extractXlsxSourceInfo(null)).toBeNull();
    expect(extractXlsxSourceInfo(undefined)).toBeNull();
    expect(extractXlsxSourceInfo({ inputs: "not-an-object" })).toBeNull();
    expect(extractXlsxSourceInfo({ inputs: { quantity: 10 } })).toBeNull();

    const parsed = extractXlsxSourceInfo({
      inputs: {
        workbookId: "wb-1",
        fileName: "Cost Estimate.xlsx",
        worksheetId: "ws-9",
        sheetName: "Abs-SR(RE)",
        rowNumber: 9,
      },
    });
    expect(parsed).toEqual({
      workbookId: "wb-1",
      fileName: "Cost Estimate.xlsx",
      worksheetId: "ws-9",
      sheetName: "Abs-SR(RE)",
      rowNumber: 9,
    });
    expect(formatXlsxSourceLabel(parsed!)).toBe("Cost Estimate.xlsx · Abs-SR(RE) · Row 9");
  });

  it("paginates all 122 findings cleanly and supports search, individual, combined, and reset filters", () => {
    const all122: ValidationFindingSummaryItem[] = Array.from({ length: 122 }, (_, i) => {
      if (i === 0) {
        return makeBoqFinding(i + 1, {
          ruleCode: "DET-BOQ-003",
          validationStatus: "FAIL",
          severity: "CRITICAL",
          title: "Invalid or Negative BOQ Numeric Value — Abs-SR(RE):4",
          expectedValue: "Non-negative finite numeric values (>= 0)",
          actualValue: "quantity=-86398.63; amount=-12853524.19",
          calculationEvidence: {
            inputs: {
              workbookId: "wb-1",
              fileName: "Cost Estimate - Road works (R4) (15.09.2026).xlsx",
              worksheetId: "ws-sr",
              sheetName: "Abs-SR(RE)",
              rowNumber: 9,
            },
          },
        });
      }
      if (i === 1) {
        return makeBoqFinding(i + 1, {
          ruleCode: "DET-BOQ-004",
          validationStatus: "WARNING",
          severity: "MEDIUM",
          title: 'Unrecognized BOQ Unit "Sqmt"',
          expectedValue: "Standardized civil unit",
          actualValue: "Sqmt",
          calculationEvidence: {
            inputs: {
              workbookId: "wb-1",
              fileName: "Cost Estimate - Road works (R4) (15.09.2026).xlsx",
              worksheetId: "ws-sr",
              sheetName: "Abs-SR(RE)",
              rowNumber: 16,
            },
          },
        });
      }
      return makeBoqFinding(i + 1);
    });

    const page1 = paginateValidationFindings(all122, 1, 25);
    expect(page1.totalItems).toBe(122);
    expect(page1.totalPages).toBe(5);
    expect(page1.items).toHaveLength(25);
    expect(page1.startIndex).toBe(1);
    expect(page1.endIndex).toBe(25);

    const page5 = paginateValidationFindings(all122, 5, 25);
    expect(page5.items).toHaveLength(22);
    expect(page5.startIndex).toBe(101);
    expect(page5.endIndex).toBe(122);

    // Search by sheet + row
    const bySheet = filterValidationFindings(all122, {
      ...DEFAULT_VALIDATION_FINDINGS_FILTER,
      search: "Abs-SR(RE)",
    });
    expect(bySheet).toHaveLength(2);

    const byRow = filterValidationFindings(all122, {
      ...DEFAULT_VALIDATION_FINDINGS_FILTER,
      search: "Row 9",
    });
    expect(byRow.some((f) => f.ruleCode === "DET-BOQ-003")).toBe(true);

    // Individual status, severity, ruleCode filters
    expect(
      filterValidationFindings(all122, { ...DEFAULT_VALIDATION_FINDINGS_FILTER, status: "FAIL" })
    ).toHaveLength(1);
    expect(
      filterValidationFindings(all122, { ...DEFAULT_VALIDATION_FINDINGS_FILTER, severity: "MEDIUM" })
    ).toHaveLength(1);
    expect(
      filterValidationFindings(all122, { ...DEFAULT_VALIDATION_FINDINGS_FILTER, ruleCode: "DET-BOQ-004" })
    ).toHaveLength(1);

    // Combined filter + empty state + reset
    const emptyMatch = filterValidationFindings(all122, {
      search: "nonexistent-sheet",
      status: "FAIL",
      severity: "CRITICAL",
      ruleCode: "DET-BOQ-003",
    });
    expect(emptyMatch).toHaveLength(0);

    const reset = filterValidationFindings(all122, DEFAULT_VALIDATION_FINDINGS_FILTER);
    expect(reset).toHaveLength(122);
  });

  it("renders XLSX workbook/sheet/row evidence, expected/actual values, filters, and pagination in ReviewDashboardClient", () => {
    const findings: ValidationFindingSummaryItem[] = [
      makeBoqFinding(1, {
        ruleCode: "DET-BOQ-003",
        validationStatus: "FAIL",
        severity: "CRITICAL",
        title: "Negative Borrow Pit Quantity",
        expectedValue: ">= 0",
        actualValue: "-86398.63",
        calculationEvidence: {
          inputs: {
            workbookId: "wb-1",
            fileName: "Cost Estimate - Road works (R4) (15.09.2026).xlsx",
            worksheetId: "ws-sr",
            sheetName: "Abs-SR(RE)",
            rowNumber: 9,
          },
        },
      }),
      makeBoqFinding(2, {
        calculationEvidence: null,
        expectedValue: null,
        actualValue: null,
      }),
      ...Array.from({ length: 28 }, (_, idx) => makeBoqFinding(idx + 3)),
    ];

    const markup = renderToStaticMarkup(
      createElement(ReviewDashboardClient, {
        initialOverview: baseOverview,
        initialObservations: {
          observations: [],
          crossDocObservationLinkAvailability: baseOverview.crossDocObservationLinkAvailability,
          pagination: { offset: 0, limit: 25, total: 0 },
        },
        initialAuditLogs: {
          auditLogs: [],
          pagination: { offset: 0, limit: 25, total: 0 },
        },
        initialValidationFindings: findings,
        initialActiveTab: "findings",
      })
    );

    expect(markup).toContain("Validation Findings (30 of 30)");
    expect(markup).toContain("Showing 1–25 of 30");
    expect(markup).toContain("Page 1 of 2");
    expect(markup).toContain("Source Workbook: Cost Estimate - Road works (R4) (15.09.2026).xlsx · Abs-SR(RE) · Row 9");
    expect(markup).toContain("Calculation Evidence");
    expect(markup).toContain("-86398.63");
    expect(markup).toContain("All Statuses");
    expect(markup).toContain("All Severities");
    expect(markup).toContain("All Rules");
  });

  it("renders XLSX source label instead of Project-level check in ValidationDashboardClient when documentId is null", () => {
    const markup = renderToStaticMarkup(
      createElement(ValidationDashboardClient, {
        projectId,
        projectCode: "NHAI-NH753B-2026-V01",
        projectName: "NH-753B DPR Review Project",
        initialJob: null,
        initialJobs: [],
        initialSummary: baseOverview.validationSummary,
        initialRules: [],
        initialFindings: [
          {
            id: "vf-xlsx-1",
            projectId,
            jobId: "job-1",
            ruleId: "rule-1",
            ruleCode: "DET-BOQ-003",
            standardBody: "INTERNAL",
            standardName: "Deterministic BOQ",
            clauseRef: "DET-BOQ-003",
            ruleVerificationStatus: "VERIFIED",
            sourceReference: "Deterministic BOQ check",
            documentId: null,
            documentTitle: null,
            documentFileName: null,
            pageId: null,
            sourcePageNumber: null,
            checkCategory: "BOQ",
            validationStatus: "FAIL",
            severity: "CRITICAL",
            legacyStatus: "OPEN",
            title: "Negative Borrow Pit Quantity",
            explanation: "Negative value in Abs-SR(RE) row 9",
            expectedValue: ">= 0",
            actualValue: "-86398.63",
            differenceValue: null,
            calculationFormula: "Quantity >= 0",
            calculationEvidence: {
              inputs: {
                workbookId: "wb-1",
                fileName: "Cost Estimate - Road works (R4) (15.09.2026).xlsx",
                worksheetId: "ws-sr",
                sheetName: "Abs-SR(RE)",
                rowNumber: 9,
              },
            },
            relatedResultIds: [],
            suggestedAction: "Inspect Abs-SR(RE) row 9",
            reviewerAction: "PENDING_REVIEW",
            reviewerComment: null,
            reviewerIdentity: null,
            reviewedAt: null,
            validatedAt: "2026-12-01T15:07:53.279Z",
          },
          {
            id: "vf-proj-1",
            projectId,
            jobId: "job-1",
            ruleId: "rule-2",
            ruleCode: "DET-QTY-001",
            standardBody: "INTERNAL",
            standardName: "Deterministic Quantity",
            clauseRef: "DET-QTY-001",
            ruleVerificationStatus: "VERIFIED",
            sourceReference: "Deterministic Quantity check",
            documentId: null,
            documentTitle: null,
            documentFileName: null,
            pageId: null,
            sourcePageNumber: null,
            checkCategory: "QUANTITY",
            validationStatus: "NEEDS_REVIEW",
            severity: "INFO",
            legacyStatus: "OPEN",
            title: "Project Length Check",
            explanation: "Project-level length check",
            expectedValue: null,
            actualValue: null,
            differenceValue: null,
            calculationFormula: null,
            calculationEvidence: null,
            relatedResultIds: [],
            suggestedAction: null,
            reviewerAction: "PENDING_REVIEW",
            reviewerComment: null,
            reviewerIdentity: null,
            reviewedAt: null,
            validatedAt: "2026-12-01T15:07:53.279Z",
          },
        ],
      })
    );

    expect(markup).toContain("Cost Estimate - Road works (R4) (15.09.2026).xlsx · Abs-SR(RE) · Row 9");
    expect(markup).toContain("Project-level check");
  });
});
