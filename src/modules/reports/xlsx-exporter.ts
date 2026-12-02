import ExcelJS from "exceljs";
import type {
  DprReviewReportData,
  ReportValidationFinding,
} from "./dpr-report-builder";

/**
 * Escapes leading formula-triggering characters (`=`, `+`, `-`, `@`, `\t`, `\r`)
 * so Excel never interprets untrusted DPR text as an executable formula.
 */
export function escapeExcelCellText(value: string | null | undefined): string {
  if (value === null || value === undefined) {
    return "";
  }
  const str = String(value);
  if (str.length === 0) {
    return "";
  }
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function styleHeaderRow(sheet: ExcelJS.Worksheet, columnCount: number) {
  const row = sheet.getRow(1);
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF1E293B" },
  };
  row.alignment = { vertical: "middle", wrapText: true };
  row.height = 24;
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  if (columnCount > 0) {
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: columnCount },
    };
  }
}

function applyColumnWidths(sheet: ExcelJS.Worksheet, widths: number[]) {
  widths.forEach((width, index) => {
    sheet.getColumn(index + 1).width = width;
  });
}

function readEvidenceNumber(
  inputs: Record<string, unknown> | null,
  key: string
): number | null {
  if (!inputs) return null;
  const val = inputs[key];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function readEvidenceString(
  inputs: Record<string, unknown> | null,
  key: string
): string | null {
  if (!inputs) return null;
  const val = inputs[key];
  return typeof val === "string" && val.trim().length > 0 ? val : null;
}

function formatValidationSourceRef(f: ReportValidationFinding): {
  file: string;
  sheetOrSection: string;
  rowOrPage: string | number;
} {
  if (f.workbookFileName || f.sheetName || f.rowNumber !== null) {
    return {
      file: f.workbookFileName ?? "",
      sheetOrSection: f.sheetName ?? "",
      rowOrPage: f.rowNumber ?? "",
    };
  }
  return {
    file: f.documentFileName ?? "",
    sheetOrSection: f.checkCategory,
    rowOrPage: f.sourcePageNumber ?? "",
  };
}

export async function exportDprReportToXlsx(
  report: DprReviewReportData
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "BuildEstimate NHAI DPR Review";
  workbook.created = new Date(report.generatedAt);

  // 1. Executive Summary
  const summarySheet = workbook.addWorksheet("Executive Summary");
  summarySheet.addRow(["Field", "Value"]);
  styleHeaderRow(summarySheet, 2);
  applyColumnWidths(summarySheet, [38, 90]);

  const summaryRows: Array<[string, string | number]> = [
    ["Project Code", escapeExcelCellText(report.project.projectCode)],
    ["Project Name", escapeExcelCellText(report.project.name)],
    ["Highway", escapeExcelCellText(report.project.highwayNumber)],
    ["State", escapeExcelCellText(report.project.state)],
    ["Corridor Length (km)", report.project.corridorLengthKm],
    ["Project Type", escapeExcelCellText(report.project.projectType)],
    ["Report Generated At (UTC)", report.generatedAt],
    ["Documents Count", report.coverage.documentsCount],
    ["Manifest Files Count", report.coverage.manifestFilesCount],
    ["Validation Jobs Included", report.coverage.validationJobIds.join(", ") || "None"],
    ["Cross-Doc Job ID", report.coverage.crossDocJobId ?? "None"],
    ["Total Validation Findings", report.summary.totalValidationFindings],
    ["BOQ Findings", report.summary.boqFindingsCount],
    ["Schedule Findings", report.summary.scheduleFindingsCount],
    ["Other Validation Findings", report.summary.otherValidationFindingsCount],
    ["Cross-Document Findings", report.summary.crossDocFindingsCount],
    ["Validation PASS Count", report.summary.validationByStatus.PASS ?? 0],
    ["Validation WARNING Count", report.summary.validationByStatus.WARNING ?? 0],
    ["Validation FAIL Count", report.summary.validationByStatus.FAIL ?? 0],
    ["Validation NEEDS_REVIEW Count", report.summary.validationByStatus.NEEDS_REVIEW ?? 0],
    ["Validation UNVERIFIED Count", report.summary.validationByStatus.UNVERIFIED ?? 0],
    ["Observations Count", report.coverage.observationsCount],
    ["Audit Logs Count", report.coverage.auditLogsCount],
    ["", ""],
    ["MANDATORY ENGINEERING DISCLOSURES", ""],
  ];

  for (const [k, v] of summaryRows) {
    summarySheet.addRow([k, v]);
  }
  report.mandatoryDisclosures.forEach((disclosure, idx) => {
    summarySheet.addRow([`Disclosure ${idx + 1}`, escapeExcelCellText(disclosure)]);
  });

  // 2. All Findings
  const allSheet = workbook.addWorksheet("All Findings");
  allSheet.addRow([
    "Source",
    "Finding ID",
    "Job ID",
    "Rule Code",
    "Status / Classification",
    "Severity",
    "Review Classification",
    "Title",
    "File / Workbook",
    "Sheet / Domain",
    "Row / Page",
    "Expected",
    "Actual",
    "Difference",
    "Recommended Action",
  ]);
  styleHeaderRow(allSheet, 15);
  applyColumnWidths(allSheet, [14, 38, 38, 16, 22, 12, 28, 46, 36, 20, 12, 24, 28, 20, 44]);

  const allValidation = [
    ...report.boqFindings,
    ...report.scheduleFindings,
    ...report.otherValidationFindings,
  ];

  for (const f of allValidation) {
    const src = formatValidationSourceRef(f);
    allSheet.addRow([
      f.checkCategory,
      f.id,
      f.jobId,
      escapeExcelCellText(f.ruleCode),
      escapeExcelCellText(f.validationStatus),
      escapeExcelCellText(f.severity),
      escapeExcelCellText(f.reviewClassification),
      escapeExcelCellText(f.title),
      escapeExcelCellText(src.file),
      escapeExcelCellText(src.sheetOrSection),
      src.rowOrPage,
      escapeExcelCellText(f.expectedValue),
      escapeExcelCellText(f.actualValue),
      escapeExcelCellText(f.differenceValue),
      escapeExcelCellText(f.suggestedAction),
    ]);
  }

  for (const cf of report.crossDocFindings) {
    allSheet.addRow([
      "CROSS_DOC",
      cf.id,
      cf.jobId,
      escapeExcelCellText(cf.ruleCode),
      escapeExcelCellText(`${cf.classification} (${cf.verificationStatus})`),
      escapeExcelCellText(cf.severity),
      escapeExcelCellText(cf.classification),
      escapeExcelCellText(cf.title),
      "",
      escapeExcelCellText(cf.domainCategory),
      "",
      escapeExcelCellText(cf.expectedValue),
      escapeExcelCellText(cf.actualValue),
      escapeExcelCellText(cf.differenceValue),
      escapeExcelCellText(cf.recommendedAction),
    ]);
  }

  // 3. BOQ Findings
  const boqSheet = workbook.addWorksheet("BOQ Findings");
  boqSheet.addRow([
    "Finding ID",
    "Rule Code",
    "Status",
    "Severity",
    "Review Classification",
    "Workbook",
    "Sheet",
    "Row",
    "Title",
    "Quantity",
    "Unit",
    "Rate (INR)",
    "Reported Amount (INR)",
    "Expected",
    "Actual",
    "Formula",
    "Recommended Action",
  ]);
  styleHeaderRow(boqSheet, 17);
  applyColumnWidths(boqSheet, [38, 14, 15, 12, 28, 36, 18, 8, 46, 16, 12, 16, 20, 22, 26, 30, 42]);

  for (const f of report.boqFindings) {
    const inputs = (f.calculationEvidence?.inputs ?? null) as Record<string, unknown> | null;
    const qty = readEvidenceNumber(inputs, "quantity") ?? readEvidenceNumber(inputs, "normalizedQuantity");
    const rate = readEvidenceNumber(inputs, "rateInr") ?? readEvidenceNumber(inputs, "normalizedRateInr");
    const amt =
      readEvidenceNumber(inputs, "reportedAmountInr") ??
      readEvidenceNumber(inputs, "normalizedAmountInr");
    const unit =
      readEvidenceString(inputs, "rawUnit") ??
      readEvidenceString(inputs, "unit") ??
      readEvidenceString(inputs, "canonicalUnit");

    boqSheet.addRow([
      f.id,
      escapeExcelCellText(f.ruleCode),
      escapeExcelCellText(f.validationStatus),
      escapeExcelCellText(f.severity),
      escapeExcelCellText(f.reviewClassification),
      escapeExcelCellText(f.workbookFileName),
      escapeExcelCellText(f.sheetName),
      f.rowNumber ?? "",
      escapeExcelCellText(f.title),
      qty ?? escapeExcelCellText(readEvidenceString(inputs, "rawQuantity")),
      escapeExcelCellText(unit),
      rate ?? escapeExcelCellText(readEvidenceString(inputs, "rawRate")),
      amt ?? escapeExcelCellText(readEvidenceString(inputs, "rawAmount")),
      escapeExcelCellText(f.expectedValue),
      escapeExcelCellText(f.actualValue),
      escapeExcelCellText(f.calculationFormula),
      escapeExcelCellText(f.suggestedAction),
    ]);
  }

  // 4. Schedule Findings
  const schSheet = workbook.addWorksheet("Schedule Findings");
  schSheet.addRow([
    "Finding ID",
    "Job ID",
    "Rule Code",
    "Status",
    "Severity",
    "Title",
    "Description",
    "Document",
    "Page",
    "Expected",
    "Actual",
    "Recommended Action",
  ]);
  styleHeaderRow(schSheet, 12);
  applyColumnWidths(schSheet, [38, 38, 16, 16, 12, 42, 55, 32, 8, 24, 24, 42]);

  for (const f of report.scheduleFindings) {
    schSheet.addRow([
      f.id,
      f.jobId,
      escapeExcelCellText(f.ruleCode),
      escapeExcelCellText(f.validationStatus),
      escapeExcelCellText(f.severity),
      escapeExcelCellText(f.title),
      escapeExcelCellText(f.explanation),
      escapeExcelCellText(f.documentFileName),
      f.sourcePageNumber ?? "",
      escapeExcelCellText(f.expectedValue),
      escapeExcelCellText(f.actualValue),
      escapeExcelCellText(f.suggestedAction),
    ]);
  }

  // 5. Cross-Document Findings
  const cdSheet = workbook.addWorksheet("Cross-Document Findings");
  cdSheet.addRow([
    "Finding ID",
    "Job ID",
    "Rule Code",
    "Domain",
    "Classification",
    "Severity",
    "Verification Status",
    "Title",
    "Explanation",
    "Expected",
    "Actual",
    "Difference",
    "Recommended Action",
    "Evidence Count",
  ]);
  styleHeaderRow(cdSheet, 14);
  applyColumnWidths(cdSheet, [38, 38, 18, 22, 20, 12, 18, 42, 55, 24, 24, 20, 42, 14]);

  for (const cf of report.crossDocFindings) {
    cdSheet.addRow([
      cf.id,
      cf.jobId,
      escapeExcelCellText(cf.ruleCode),
      escapeExcelCellText(cf.domainCategory),
      escapeExcelCellText(cf.classification),
      escapeExcelCellText(cf.severity),
      escapeExcelCellText(cf.verificationStatus),
      escapeExcelCellText(cf.title),
      escapeExcelCellText(cf.explanation),
      escapeExcelCellText(cf.expectedValue),
      escapeExcelCellText(cf.actualValue),
      escapeExcelCellText(cf.differenceValue),
      escapeExcelCellText(cf.recommendedAction),
      cf.evidenceItems.length,
    ]);
  }

  // 6. Evidence & Calculation Details
  const evSheet = workbook.addWorksheet("Evidence & Calculation Details");
  evSheet.addRow([
    "Source",
    "Finding ID",
    "Rule Code",
    "Role / Type",
    "Source File / Kind",
    "Sheet / Location",
    "Row / Page",
    "Original / Raw Value",
    "Calculation / Normalized Value",
  ]);
  styleHeaderRow(evSheet, 9);
  applyColumnWidths(evSheet, [14, 38, 16, 18, 34, 24, 12, 42, 55]);

  for (const f of allValidation) {
    if (!f.calculationEvidence && !f.calculationFormula) continue;
    const src = formatValidationSourceRef(f);
    evSheet.addRow([
      f.checkCategory,
      f.id,
      escapeExcelCellText(f.ruleCode),
      "CALCULATION",
      escapeExcelCellText(src.file),
      escapeExcelCellText(src.sheetOrSection),
      src.rowOrPage,
      escapeExcelCellText(f.actualValue),
      escapeExcelCellText(
        f.calculationEvidence ? JSON.stringify(f.calculationEvidence) : f.calculationFormula
      ),
    ]);
  }

  for (const cf of report.crossDocFindings) {
    for (const ev of cf.evidenceItems) {
      const loc = ev.sourceLocation ?? {};
      const fileLabel =
        typeof loc.fileName === "string" ? loc.fileName : ev.sourceKind;
      const sheetOrSlide =
        typeof loc.sheetName === "string"
          ? loc.sheetName
          : typeof loc.slideNumber === "number"
            ? `Slide ${loc.slideNumber}`
            : typeof loc.placemarkName === "string"
              ? loc.placemarkName
              : ev.scopeKey;
      const rowOrPage =
        typeof loc.rowNumber === "number"
          ? loc.rowNumber
          : typeof loc.pageNumber === "number"
            ? loc.pageNumber
            : "";

      evSheet.addRow([
        "CROSS_DOC",
        cf.id,
        escapeExcelCellText(cf.ruleCode),
        escapeExcelCellText(ev.role),
        escapeExcelCellText(fileLabel),
        escapeExcelCellText(sheetOrSlide),
        rowOrPage,
        escapeExcelCellText(ev.originalValue),
        escapeExcelCellText(
          ev.normalizedValue
            ? `${ev.normalizedValue}${ev.normalizedUnit ? ` ${ev.normalizedUnit}` : ""}`
            : ""
        ),
      ]);
    }
  }

  // 7. Coverage & Limitations
  const covSheet = workbook.addWorksheet("Coverage & Limitations");
  covSheet.addRow(["Category", "Detail"]);
  styleHeaderRow(covSheet, 2);
  applyColumnWidths(covSheet, [34, 95]);
  covSheet.addRow(["Documents Ingested", report.coverage.documentsCount]);
  covSheet.addRow(["Dataset Manifest Files", report.coverage.manifestFilesCount]);
  covSheet.addRow(["Validation Jobs Aggregated", report.coverage.validationJobIds.join(", ") || "None"]);
  covSheet.addRow(["Cross-Doc Job ID", report.coverage.crossDocJobId ?? "None"]);
  covSheet.addRow(["Cross-Doc Identity Status", escapeExcelCellText(report.coverage.crossDocIdentityStatus ?? "N/A")]);
  covSheet.addRow(["Resolved Highway", escapeExcelCellText(report.coverage.crossDocResolvedHighway ?? "N/A")]);
  report.mandatoryDisclosures.forEach((d, idx) => {
    covSheet.addRow([`Limitation / Disclosure ${idx + 1}`, escapeExcelCellText(d)]);
  });

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
