import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { DprReviewReportData } from "./dpr-report-builder";

const PAGE_WIDTH = 595.28; // A4
const PAGE_HEIGHT = 841.89;
const MARGIN_X = 44;
const MARGIN_TOP = 48;
const MARGIN_BOTTOM = 44;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2;

/**
 * Converts Unicode punctuation/currency symbols to WinAnsi-safe ASCII equivalents
 * so `pdf-lib` StandardFonts never fail encoding real DPR text.
 */
export function toPdfSafeText(input: string | null | undefined): string {
  if (!input) return "";
  return String(input)
    .replace(/₹/g, "Rs. ")
    .replace(/[–—]/g, "-")
    .replace(/×/g, "x")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function wrapText(
  text: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number
): string[] {
  const safe = toPdfSafeText(text);
  if (!safe) return [""];
  const words = safe.split(" ");
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
      }
      // Handle ultra-long unbroken tokens safely
      if (font.widthOfTextAtSize(word, fontSize) > maxWidth) {
        let chunk = "";
        for (const ch of word) {
          if (font.widthOfTextAtSize(chunk + ch, fontSize) <= maxWidth) {
            chunk += ch;
          } else {
            if (chunk) lines.push(chunk);
            chunk = ch;
          }
        }
        current = chunk;
      } else {
        current = word;
      }
    }
  }
  if (current) {
    lines.push(current);
  }
  return lines;
}

export async function exportDprReportToPdf(
  report: DprReviewReportData
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  let page: PDFPage = pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let cursorY = PAGE_HEIGHT - MARGIN_TOP;

  function ensureSpace(heightNeeded: number) {
    if (cursorY - heightNeeded < MARGIN_BOTTOM) {
      page = pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      cursorY = PAGE_HEIGHT - MARGIN_TOP;
    }
  }

  function drawSectionHeading(title: string) {
    ensureSpace(32);
    cursorY -= 8;
    page.drawText(toPdfSafeText(title), {
      x: MARGIN_X,
      y: cursorY,
      size: 13,
      font: fontBold,
      color: rgb(0.06, 0.09, 0.16),
    });
    cursorY -= 6;
    page.drawLine({
      start: { x: MARGIN_X, y: cursorY },
      end: { x: PAGE_WIDTH - MARGIN_X, y: cursorY },
      thickness: 0.75,
      color: rgb(0.8, 0.84, 0.9),
    });
    cursorY -= 12;
  }

  function drawParagraph(
    text: string,
    opts: { size?: number; bold?: boolean; indent?: number; color?: [number, number, number] } = {}
  ) {
    const size = opts.size ?? 9.5;
    const font = opts.bold ? fontBold : fontRegular;
    const indent = opts.indent ?? 0;
    const lineHeight = size + 3.5;
    const lines = wrapText(text, font, size, CONTENT_WIDTH - indent);
    const [r, g, b] = opts.color ?? [0.15, 0.2, 0.28];

    for (const line of lines) {
      ensureSpace(lineHeight + 2);
      page.drawText(line, {
        x: MARGIN_X + indent,
        y: cursorY,
        size,
        font,
        color: rgb(r, g, b),
      });
      cursorY -= lineHeight;
    }
  }

  // 1. Cover & Project Header
  drawParagraph("NHAI DPR INTELLIGENCE - TECHNICAL REVIEW REPORT", {
    size: 16,
    bold: true,
    color: [0.06, 0.09, 0.16],
  });
  cursorY -= 4;
  drawParagraph(
    `Project: ${report.project.name} (${report.project.projectCode})`,
    { size: 11, bold: true }
  );
  drawParagraph(
    `Highway: ${report.project.highwayNumber} | State: ${report.project.state} | Length: ${report.project.corridorLengthKm} km | Type: ${report.project.projectType}`,
    { size: 9.5 }
  );
  drawParagraph(`Generated At (UTC): ${report.generatedAt}`, { size: 8.5, color: [0.35, 0.4, 0.48] });
  drawParagraph(
    "Disclaimer: Local demo project review report. AI-assisted deterministic output; not engineering certification.",
    { size: 8.5, bold: true, color: [0.55, 0.2, 0.1] }
  );

  // 2. Executive Summary
  drawSectionHeading("1. Executive Summary & Aggregated Finding Counts");
  drawParagraph(
    `Total Validation Findings: ${report.summary.totalValidationFindings} (BOQ: ${report.summary.boqFindingsCount}, Schedule: ${report.summary.scheduleFindingsCount}, Other: ${report.summary.otherValidationFindingsCount}) | Cross-Document Findings: ${report.summary.crossDocFindingsCount}`,
    { size: 9.5, bold: true }
  );
  drawParagraph(
    `Validation Outcomes: PASS=${report.summary.validationByStatus.PASS ?? 0}, WARNING=${report.summary.validationByStatus.WARNING ?? 0}, FAIL=${report.summary.validationByStatus.FAIL ?? 0}, NEEDS_REVIEW=${report.summary.validationByStatus.NEEDS_REVIEW ?? 0}, UNVERIFIED=${report.summary.validationByStatus.UNVERIFIED ?? 0}`,
    { size: 9 }
  );
  drawParagraph(
    `Validation Severities: CRITICAL=${report.summary.validationBySeverity.CRITICAL ?? 0}, HIGH=${report.summary.validationBySeverity.HIGH ?? 0}, MEDIUM=${report.summary.validationBySeverity.MEDIUM ?? 0}, LOW=${report.summary.validationBySeverity.LOW ?? 0}, INFO=${report.summary.validationBySeverity.INFO ?? 0}`,
    { size: 9 }
  );
  drawParagraph(
    `Cross-Doc Classifications: ${
      Object.entries(report.summary.crossDocByClassification)
        .map(([k, v]) => `${k}=${v}`)
        .join(", ") || "None"
    }`,
    { size: 9 }
  );

  // 3. Mandatory Disclosures
  drawSectionHeading("2. Mandatory Engineering Disclosures & Limitations");
  report.mandatoryDisclosures.forEach((d, idx) => {
    drawParagraph(`${idx + 1}. ${d}`, { size: 9, indent: 6 });
    cursorY -= 2;
  });

  // 4. Critical / High / Engineer-Review Items
  drawSectionHeading("3. Priority Engineer-Review & Non-PASS BOQ Findings");
  const nonPassBoq = report.boqFindings.filter((f) => f.validationStatus !== "PASS");
  if (nonPassBoq.length === 0) {
    drawParagraph("No non-PASS BOQ findings recorded.", { size: 9 });
  } else {
    for (const f of nonPassBoq) {
      const loc = f.workbookFileName
        ? `${f.workbookFileName} | ${f.sheetName ?? "Sheet"} | Row ${f.rowNumber ?? "?"}`
        : `${f.documentFileName ?? "Source"} | Page ${f.sourcePageNumber ?? "?"}`;
      drawParagraph(
        `[${f.ruleCode} | ${f.validationStatus} | ${f.severity} | ${f.reviewClassification}] ${f.title}`,
        { size: 9, bold: true }
      );
      drawParagraph(`Source: ${loc}`, { size: 8.5, indent: 8, color: [0.25, 0.3, 0.4] });
      drawParagraph(
        `Expected: ${f.expectedValue ?? "N/A"} | Actual: ${f.actualValue ?? "N/A"}`,
        { size: 8.5, indent: 8 }
      );
      drawParagraph(f.explanation, { size: 8.5, indent: 8 });
      cursorY -= 3;
    }
  }

  // 5. BOQ Validation Summary
  drawSectionHeading("4. BOQ Validation Summary (DET-BOQ-001 through DET-BOQ-006)");
  const boqPassCount = report.boqFindings.filter((f) => f.validationStatus === "PASS").length;
  drawParagraph(
    `Evaluated ${report.boqFindings.length} BOQ findings across visible abstract sheets: ${boqPassCount} arithmetic PASS items and ${nonPassBoq.length} non-PASS items (see Section 3 for full non-PASS detail and Excel export for all ${report.boqFindings.length} rows).`,
    { size: 9 }
  );

  // 6. Schedule Validation Results
  drawSectionHeading("5. Schedule Validation Results (DET-SCH-001, DET-SCH-002)");
  if (report.scheduleFindings.length === 0) {
    drawParagraph("No schedule validation findings recorded.", { size: 9 });
  } else {
    for (const f of report.scheduleFindings) {
      drawParagraph(
        `[${f.ruleCode} | ${f.validationStatus} | ${f.severity}] ${f.title}`,
        { size: 9, bold: true }
      );
      drawParagraph(
        `Source: ${f.documentFileName ?? "N/A"} (Page ${f.sourcePageNumber ?? "N/A"}) | ${f.explanation}`,
        { size: 8.5, indent: 8 }
      );
      cursorY -= 2;
    }
  }

  // 7. Cross-Document Findings
  drawSectionHeading("6. Cross-Document Comparison Findings");
  if (report.crossDocFindings.length === 0) {
    drawParagraph("No cross-document findings recorded.", { size: 9 });
  } else {
    for (const cf of report.crossDocFindings) {
      drawParagraph(
        `[${cf.ruleCode} | ${cf.classification} | ${cf.severity} | ${cf.verificationStatus}] ${cf.title}`,
        { size: 9, bold: true }
      );
      drawParagraph(cf.explanation, { size: 8.5, indent: 8 });
      if (cf.evidenceItems.length > 0) {
        const evSummary = cf.evidenceItems
          .slice(0, 4)
          .map((e) => `${e.sourceKind}:${e.scopeKey}=${e.originalValue ?? e.normalizedValue ?? "N/A"}`)
          .join(" ; ");
        drawParagraph(`Evidence (${cf.evidenceItems.length}): ${evSummary}`, {
          size: 8,
          indent: 8,
          color: [0.3, 0.35, 0.45],
        });
      }
      cursorY -= 2;
    }
  }

  // 8. Coverage & Job Traceability
  drawSectionHeading("7. Coverage, Job IDs & Audit Metadata");
  drawParagraph(
    `Documents: ${report.coverage.documentsCount} | Manifest Files: ${report.coverage.manifestFilesCount} | Observations: ${report.coverage.observationsCount} | Audit Logs: ${report.coverage.auditLogsCount}`,
    { size: 9 }
  );
  drawParagraph(
    `Aggregated Validation Job IDs: ${report.coverage.validationJobIds.join(", ") || "None"}`,
    { size: 8.5 }
  );
  drawParagraph(
    `Cross-Document Job ID: ${report.coverage.crossDocJobId ?? "None"} (Identity: ${report.coverage.crossDocIdentityStatus ?? "N/A"}, Highway: ${report.coverage.crossDocResolvedHighway ?? "N/A"})`,
    { size: 8.5 }
  );

  // Add page numbers on every page
  const pages = pdfDoc.getPages();
  pages.forEach((p, idx) => {
    p.drawText(`Page ${idx + 1} of ${pages.length} | ${toPdfSafeText(report.project.projectCode)}`, {
      x: MARGIN_X,
      y: 22,
      size: 8,
      font: fontRegular,
      color: rgb(0.45, 0.5, 0.58),
    });
  });

  return pdfDoc.save();
}
