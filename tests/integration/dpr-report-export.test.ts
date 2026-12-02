import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";

let activeTestConn: DatabaseConnection;

vi.mock("@/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db")>();
  return {
    ...actual,
    getDb: () => activeTestConn.db,
  };
});

import { GET as exportPdfRoute } from "@/app/api/projects/[projectId]/export/pdf/route";
import { GET as exportXlsxRoute } from "@/app/api/projects/[projectId]/export/xlsx/route";
import { ReviewDashboardClient } from "@/app/projects/[projectId]/review/ReviewDashboardClient";
import { runMigrations } from "@/db/migrate";
import {
  crossDocEvidenceItems,
  crossDocFindingEvidence,
  crossDocFindings,
  crossDocJobs,
  validationFindings,
  validationJobs,
} from "@/db/schema";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import {
  MANDATORY_ENGINEERING_DISCLOSURES,
  buildDprReviewReport,
} from "@/modules/reports/dpr-report-builder";
import { exportDprReportToPdf, toPdfSafeText } from "@/modules/reports/pdf-exporter";
import {
  escapeExcelCellText,
  exportDprReportToXlsx,
} from "@/modules/reports/xlsx-exporter";

interface GlobalWithTestDb {
  __nhaiDprDb?: DatabaseConnection;
}

describe("Module 7 Step 2B-15B — DPR PDF & Excel Report Exporters", () => {
  let conn: DatabaseConnection;
  let projectId: string;
  let otherProjectId: string;

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: ":memory:" });
    activeTestConn = conn;
    await runMigrations(conn);

    const project = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-NH753B-2026-V01",
        name: "NH-753B DPR Review Project",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 56.23,
        projectType: "HAM",
      }),
      conn.db
    );
    projectId = project.id;

    const other = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-OTHER-01",
        name: "Isolated Other Project",
        highwayNumber: "NH-48",
        state: "Maharashtra",
        corridorLengthKm: 12,
        projectType: "EPC",
      }),
      conn.db
    );
    otherProjectId = other.id;

    // Seed 3 completed jobs for projectId:
    // 1) Older BOQ job (should be superseded by newer BOQ job for same dedupKey)
    // 2) Schedule job
    // 3) Newer BOQ job
    // 4) Latest Cross-Doc job with evidence
    const oldBoqJobId = randomUUID();
    const schJobId = randomUUID();
    const newBoqJobId = randomUUID();
    const cdJobId = randomUUID();

    await conn.db.insert(validationJobs).values([
      {
        id: oldBoqJobId,
        projectId,
        status: "COMPLETED",
        checkScopesJson: "{}",
        inputSnapshotHash: "snap-old-boq",
        totalChecks: 1,
        createdAt: "2026-12-01T05:00:00.000Z",
        updatedAt: "2026-12-01T05:00:00.000Z",
      },
      {
        id: schJobId,
        projectId,
        status: "COMPLETED",
        checkScopesJson: "{}",
        inputSnapshotHash: "snap-sch",
        totalChecks: 1,
        createdAt: "2026-12-01T06:00:00.000Z",
        updatedAt: "2026-12-01T06:00:00.000Z",
      },
      {
        id: newBoqJobId,
        projectId,
        status: "COMPLETED",
        checkScopesJson: "{}",
        inputSnapshotHash: "snap-new-boq",
        totalChecks: 2,
        createdAt: "2026-12-01T07:00:00.000Z",
        updatedAt: "2026-12-01T07:00:00.000Z",
      },
    ]);

    const findingRows: Array<typeof validationFindings.$inferInsert> = [
      {
        id: randomUUID(),
        projectId,
        jobId: oldBoqJobId,
        findingCode: "DET-BOQ-003",
        checkCategory: "BOQ",
        validationStatus: "FAIL",
        severity: "CRITICAL",
        findingSeverity: "CRITICAL",
        status: "OPEN",
        title: "Stale Negative Quantity",
        description: "Old run",
        relatedResultIdsJson: "[]",
        dedupKey: "boq:numeric-validity:sr-r9",
        createdAt: "2026-12-01T05:00:00.000Z",
        updatedAt: "2026-12-01T05:00:00.000Z",
      },
      {
        id: randomUUID(),
        projectId,
        jobId: schJobId,
        findingCode: "DET-SCH-001",
        checkCategory: "SCHEDULE",
        validationStatus: "PASS",
        severity: "ADVISORY",
        findingSeverity: "INFO",
        status: "OPEN",
        title: "Schedule Duration Verified",
        description: "910 days verified",
        expectedValue: "910 days",
        actualValue: "910 days",
        relatedResultIdsJson: "[]",
        dedupKey: "sch:duration:1",
        createdAt: "2026-12-01T06:00:00.000Z",
        updatedAt: "2026-12-01T06:00:00.000Z",
      },
      {
        id: randomUUID(),
        projectId,
        jobId: newBoqJobId,
        findingCode: "DET-BOQ-003",
        checkCategory: "BOQ",
        validationStatus: "FAIL",
        severity: "CRITICAL",
        findingSeverity: "CRITICAL",
        status: "OPEN",
        title: "Invalid or Negative BOQ Numeric Value — Abs-SR(RE):4",
        description: "=SUM(A1) untrusted description check",
        expectedValue: "Non-negative finite numeric values (>= 0)",
        actualValue: "quantity=-86398.63; amount=-12853524.19",
        calculationFormula: "Quantity >= 0, Rate >= 0, Amount >= 0",
        calculationEvidenceJson: JSON.stringify({
          inputs: {
            quantity: -86398.63,
            rateInr: 148.77,
            reportedAmountInr: -12853524.19,
            workbookId: "wb-1",
            fileName: "Cost Estimate - Road works (R4) (15.09.2026).xlsx",
            worksheetId: "ws-sr",
            sheetName: "Abs-SR(RE)",
            rowNumber: 9,
          },
        }),
        relatedResultIdsJson: "[]",
        dedupKey: "boq:numeric-validity:sr-r9",
        createdAt: "2026-12-01T07:00:00.000Z",
        updatedAt: "2026-12-01T07:00:00.000Z",
      },
      {
        id: randomUUID(),
        projectId,
        jobId: newBoqJobId,
        findingCode: "DET-BOQ-004",
        checkCategory: "BOQ",
        validationStatus: "WARNING",
        severity: "MINOR",
        findingSeverity: "MEDIUM",
        status: "OPEN",
        title: 'Unrecognized BOQ Unit "Sqmt"',
        description: "Sqmt preserved",
        expectedValue: "Standardized civil unit",
        actualValue: "Sqmt",
        calculationEvidenceJson: null, // missing evidence edge case
        relatedResultIdsJson: "[]",
        dedupKey: "boq:unit-unrecognized:mcw-15",
        createdAt: "2026-12-01T07:00:00.000Z",
        updatedAt: "2026-12-01T07:00:00.000Z",
      },
    ];
    await conn.db.insert(validationFindings).values(findingRows);

    const cdFindingId = randomUUID();
    const cdEvId = randomUUID();
    await conn.db.insert(crossDocJobs).values({
      id: cdJobId,
      projectId,
      status: "COMPLETED",
      identityStatus: "MATCHED",
      resolvedHighwayCode: "NH-753B",
      inputSnapshotHash: "snap-1",
      ruleSetVersion: "v1",
      leaseOwnerId: "test",
      heartbeatAt: "2026-12-01T06:00:00.000Z",
      leaseExpiresAt: "2026-12-01T06:05:00.000Z",
      totalFindings: 1,
      completedAt: "2026-12-01T06:00:00.000Z",
      createdAt: "2026-12-01T06:00:00.000Z",
      updatedAt: "2026-12-01T06:00:00.000Z",
    });
    await conn.db.insert(crossDocEvidenceItems).values({
      id: cdEvId,
      jobId: cdJobId,
      projectId,
      sourceKind: "XLSX",
      sourceRecordId: "rec-1",
      sourceLocationJson: JSON.stringify({ fileName: "Cost Estimate.xlsx", sheetName: "RECAP (HAM)", rowNumber: 21 }),
      domainCategory: "BOQ_QUANTITY",
      scopeKey: "recap_ham_civil_cost",
      originalValue: "790.08",
      normalizedValue: "790.08",
      normalizedUnit: "Cr",
      extractionStatus: "EXTRACTED",
      provenanceHash: "prov-1",
      createdAt: "2026-12-01T06:00:00.000Z",
    });
    const cdFindingRow: typeof crossDocFindings.$inferInsert = {
      id: cdFindingId,
      jobId: cdJobId,
      projectId,
      ruleCode: "XDOC-COST-001",
      ruleVersion: "v1",
      domainCategory: "BOQ_QUANTITY",
      severityDomain: "ENGINEERING_COMPARISON",
      classification: "POTENTIAL_DISCREPANCY",
      severity: "MEDIUM",
      verificationStatus: "VERIFIED",
      title: "RECAP (HAM) vs PPTX Civil Cost Comparison",
      explanation: "Partial coverage comparison",
      expectedValue: "790.08 Cr",
      actualValue: "790.08 Cr",
      dedupKey: "xdoc:cost:1",
      createdAt: "2026-12-01T06:00:00.000Z",
      updatedAt: "2026-12-01T06:00:00.000Z",
    };
    await conn.db.insert(crossDocFindings).values(cdFindingRow);
    await conn.db.insert(crossDocFindingEvidence).values({
      id: randomUUID(),
      findingId: cdFindingId,
      evidenceId: cdEvId,
      jobId: cdJobId,
      projectId,
      role: "PRIMARY",
      createdAt: "2026-12-01T06:00:00.000Z",
    });
  });

  afterEach(() => {
    delete (globalThis as GlobalWithTestDb).__nhaiDprDb;
    conn.client.close();
  });

  it("aggregates all distinct completed jobs, deduplicates older reruns, preserves evidence, and includes mandatory disclosures", async () => {
    const report = await buildDprReviewReport(conn.db, projectId);

    // 2 newest BOQ findings + 1 Schedule finding = 3 (old duplicate BOQ finding excluded)
    expect(report.summary.totalValidationFindings).toBe(3);
    expect(report.summary.boqFindingsCount).toBe(2);
    expect(report.summary.scheduleFindingsCount).toBe(1);
    expect(report.summary.crossDocFindingsCount).toBe(1);

    const negFinding = report.boqFindings.find((f) => f.ruleCode === "DET-BOQ-003");
    expect(negFinding?.sheetName).toBe("Abs-SR(RE)");
    expect(negFinding?.rowNumber).toBe(9);
    expect(negFinding?.reviewClassification).toBe("ENGINEER_REVIEW_REQUIRED");

    const missingEvFinding = report.boqFindings.find((f) => f.ruleCode === "DET-BOQ-004");
    expect(missingEvFinding?.calculationEvidence).toBeNull();
    expect(missingEvFinding?.reviewClassification).toBe("FORMATTING_ONLY_UNIT_NOTICE");

    expect(report.crossDocFindings[0]?.evidenceItems).toHaveLength(1);
    expect(report.mandatoryDisclosures).toEqual([...MANDATORY_ENGINEERING_DISCLOSURES]);
  });

  it("generates a valid Excel workbook with all 7 sheets, preserved numbers, and formula-escaped text", async () => {
    expect(escapeExcelCellText("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(escapeExcelCellText("+1+1")).toBe("'+1+1");
    expect(escapeExcelCellText("Normal text")).toBe("Normal text");

    const report = await buildDprReviewReport(conn.db, projectId);
    const buffer = await exportDprReportToXlsx(report);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);

    expect(wb.worksheets.map((ws) => ws.name)).toEqual([
      "Executive Summary",
      "All Findings",
      "BOQ Findings",
      "Schedule Findings",
      "Cross-Document Findings",
      "Evidence & Calculation Details",
      "Coverage & Limitations",
    ]);

    const boqSheet = wb.getWorksheet("BOQ Findings")!;
    // Header + 2 BOQ rows
    expect(boqSheet.rowCount).toBe(3);
    expect(boqSheet.getRow(2).getCell(7).value).toBe("Abs-SR(RE)");
    expect(boqSheet.getRow(2).getCell(8).value).toBe(9);
    expect(boqSheet.getRow(2).getCell(10).value).toBe(-86398.63);
  });

  it("generates a valid multi-section PDF with %PDF- signature and WinAnsi-safe text", async () => {
    expect(toPdfSafeText("₹572.07 Cr – A × B")).toBe("Rs. 572.07 Cr - A x B");

    const report = await buildDprReviewReport(conn.db, projectId);
    const pdfBytes = await exportDprReportToPdf(report);

    expect(pdfBytes.byteLength).toBeGreaterThan(1000);
    const header = Buffer.from(pdfBytes.slice(0, 5)).toString("ascii");
    expect(header).toBe("%PDF-");
  });

  it("serves XLSX and PDF export routes with proper MIME types, headers, project isolation, and error handling", async () => {
    const xlsxRes = await exportXlsxRoute(
      new NextRequest(`http://localhost/api/projects/${projectId}/export/xlsx`),
      { params: Promise.resolve({ projectId }) }
    );
    expect(xlsxRes.status).toBe(200);
    expect(xlsxRes.headers.get("Content-Type")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    expect(xlsxRes.headers.get("Content-Disposition")).toContain(
      'filename="nhai-dpr-report-NHAI-NH753B-2026-V01.xlsx"'
    );

    const pdfRes = await exportPdfRoute(
      new NextRequest(`http://localhost/api/projects/${projectId}/export/pdf`),
      { params: Promise.resolve({ projectId }) }
    );
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("Content-Type")).toBe("application/pdf");
    expect(pdfRes.headers.get("Content-Disposition")).toContain(
      'filename="nhai-dpr-report-NHAI-NH753B-2026-V01.pdf"'
    );

    // Invalid UUID -> 400
    const badRes = await exportPdfRoute(
      new NextRequest("http://localhost/api/projects/not-a-uuid/export/pdf"),
      { params: Promise.resolve({ projectId: "not-a-uuid" }) }
    );
    expect(badRes.status).toBe(400);

    // Non-existent project -> 404
    const missingId = randomUUID();
    const notFoundRes = await exportXlsxRoute(
      new NextRequest(`http://localhost/api/projects/${missingId}/export/xlsx`),
      { params: Promise.resolve({ projectId: missingId }) }
    );
    expect(notFoundRes.status).toBe(404);

    // Project isolation: otherProjectId report has 0 findings from projectId
    const otherReport = await buildDprReviewReport(conn.db, otherProjectId);
    expect(otherReport.summary.totalValidationFindings).toBe(0);
    expect(otherReport.summary.crossDocFindingsCount).toBe(0);
  });

  it("renders Download PDF Report and Download Excel Report buttons in ReviewDashboardClient", () => {
    const markup = renderToStaticMarkup(
      createElement(ReviewDashboardClient, {
        initialOverview: {
          project: {
            id: projectId,
            projectCode: "NHAI-NH753B-2026-V01",
            name: "NH-753B DPR Review Project",
            highwayNumber: "NH-753B",
            state: "Gujarat",
            corridorLengthKm: 56.23,
          },
          localDemoNotice: "Local Demo Review Context",
          crossDocAvailability: { available: true, reason: "AVAILABLE", message: "OK" },
          crossDocObservationLinkAvailability: {
            available: true,
            reason: "AVAILABLE",
            message: "OK",
          },
          crossDoc: {
            job: null,
            coverageSummary: null,
            findings: [],
            pagination: { offset: 0, limit: 25, total: 0 },
          },
          validationSummary: {
            totalFindings: 0,
            passedCount: 0,
            warningCount: 0,
            failedCount: 0,
            needsReviewCount: 0,
            unverifiedCount: 0,
            byCategory: { BOQ: 0, QUANTITY: 0, SCHEDULE: 0, RULE_CHECK: 0 },
            bySeverity: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 },
          },
          observationCounts: { open: 0, inDiscussion: 0, closed: 0, total: 0 },
          auditLogCount: 0,
        },
        initialObservations: {
          observations: [],
          crossDocObservationLinkAvailability: {
            available: true,
            reason: "AVAILABLE",
            message: "OK",
          },
          pagination: { offset: 0, limit: 25, total: 0 },
        },
        initialAuditLogs: {
          auditLogs: [],
          pagination: { offset: 0, limit: 25, total: 0 },
        },
        initialValidationFindings: [],
      })
    );

    expect(markup).toContain("Download PDF Report");
    expect(markup).toContain("Download Excel Report");
  });
});
