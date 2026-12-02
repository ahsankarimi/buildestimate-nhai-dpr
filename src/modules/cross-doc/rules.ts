import type { KmzAdapterResult } from "./adapters/kmz-adapter";
import type { ManifestAdapterResult } from "./adapters/manifest-adapter";
import type { PdfAdapterResult } from "./adapters/pdf-adapter";
import type { PptxAdapterResult } from "./adapters/pptx-adapter";
import type { XlsxAdapterResult } from "./adapters/xlsx-adapter";
import {
  CROSS_DOC_DEFAULT_BOQ_TOLERANCE_PCT,
  CROSS_DOC_DEFAULT_CHAINAGE_TOLERANCE_KM,
  CROSS_DOC_RULE_SET_VERSION,
  type CrossDocFindingCandidate,
  type CrossDocFindingEvidenceLinkCandidate,
  type CrossDocIdentityResolution,
  type CrossDocToleranceConfig,
} from "./types";

export interface AuthoritativeBoqRowMapping {
  mappingId: string;
  kind: "SUB_ESTIMATE" | "SUBTOTAL_OR_TOTAL";
  xlsxRowNumber: number;
  xlsxLabel: string;
  pptxSlideNumber: number;
  pptxTableIndex: number;
  pptxRowIndex: number; // 0-based in pptx_tables.rows_json (rowIndex=0 is header)
  pptxLabel: string;
}

/**
 * Sole authoritative 23-row BOQ mapping for Phase 2B (`RECAP (HAM)` only):
 * - 17 individual sub-estimates (`RECAP (HAM)` rows 4..20 -> Slides 25 & 26)
 * - 6 subtotal/total rows (`RECAP (HAM)` rows 21, 27, 28, 29, 31, 45 -> Slides 26 & 27)
 *
 * Explicitly excludes `RECAP (EPC)` and Slide 36 `Total Capital cost` (`1075.23 Cr`).
 */
export const AUTHORITATIVE_BOQ_MAPPINGS: readonly AuthoritativeBoqRowMapping[] = [
  // 17 Individual Sub-Estimates
  { mappingId: "boq-sub-1", kind: "SUB_ESTIMATE", xlsxRowNumber: 4, xlsxLabel: "Sub Estimate No. 1 : Road Work - Main Carriageway (Reconstruction)", pptxSlideNumber: 25, pptxTableIndex: 0, pptxRowIndex: 1, pptxLabel: "Road Work - Main Carriageway" },
  { mappingId: "boq-sub-2", kind: "SUB_ESTIMATE", xlsxRowNumber: 5, xlsxLabel: "Sub Estimate No. 2 : Road Work - Service Road At Structure & Approaches", pptxSlideNumber: 25, pptxTableIndex: 0, pptxRowIndex: 2, pptxLabel: "Road Work - Service Road at Structures & Approaches" },
  { mappingId: "boq-sub-3", kind: "SUB_ESTIMATE", xlsxRowNumber: 6, xlsxLabel: "Sub Estimate No. 3 : Drain", pptxSlideNumber: 25, pptxTableIndex: 0, pptxRowIndex: 3, pptxLabel: "Drain" },
  { mappingId: "boq-sub-4", kind: "SUB_ESTIMATE", xlsxRowNumber: 7, xlsxLabel: "Sub Estimate No. 4 : Miscellaneous Items", pptxSlideNumber: 25, pptxTableIndex: 0, pptxRowIndex: 4, pptxLabel: "Miscellaneous Items" },
  { mappingId: "boq-sub-5", kind: "SUB_ESTIMATE", xlsxRowNumber: 8, xlsxLabel: "Sub Estimate No. 5 : Traffic Signs & Markings", pptxSlideNumber: 25, pptxTableIndex: 0, pptxRowIndex: 5, pptxLabel: "Traffic Signs & Markings" },
  { mappingId: "boq-sub-6", kind: "SUB_ESTIMATE", xlsxRowNumber: 9, xlsxLabel: "Sub Estimate No. 6 : Reinforced Earth Wall", pptxSlideNumber: 25, pptxTableIndex: 0, pptxRowIndex: 6, pptxLabel: "Reinforced Earth Wall" },
  { mappingId: "boq-sub-8", kind: "SUB_ESTIMATE", xlsxRowNumber: 10, xlsxLabel: "Sub Estimate No. 8 : Grade Separated Structure", pptxSlideNumber: 25, pptxTableIndex: 0, pptxRowIndex: 7, pptxLabel: "Grade Separated Structure" },
  { mappingId: "boq-sub-9a", kind: "SUB_ESTIMATE", xlsxRowNumber: 11, xlsxLabel: "Sub Estimate No. 9A : Major Bridges", pptxSlideNumber: 25, pptxTableIndex: 0, pptxRowIndex: 8, pptxLabel: "Major Bridges" },
  { mappingId: "boq-sub-9b", kind: "SUB_ESTIMATE", xlsxRowNumber: 12, xlsxLabel: "Sub Estimate No. 9B : Minor Bridges", pptxSlideNumber: 25, pptxTableIndex: 0, pptxRowIndex: 9, pptxLabel: "Minor Bridges" },
  { mappingId: "boq-sub-10", kind: "SUB_ESTIMATE", xlsxRowNumber: 13, xlsxLabel: "Sub Estimate No. 10 : Culverts", pptxSlideNumber: 25, pptxTableIndex: 0, pptxRowIndex: 10, pptxLabel: "Culverts" },
  { mappingId: "boq-sub-11", kind: "SUB_ESTIMATE", xlsxRowNumber: 14, xlsxLabel: "Sub Estimate No. 11 : Toe Wall", pptxSlideNumber: 25, pptxTableIndex: 0, pptxRowIndex: 11, pptxLabel: "Toe Wall" },
  { mappingId: "boq-sub-12", kind: "SUB_ESTIMATE", xlsxRowNumber: 15, xlsxLabel: "Sub Estimate No. 12 : Breast wall", pptxSlideNumber: 25, pptxTableIndex: 0, pptxRowIndex: 12, pptxLabel: "Breast wall" },
  { mappingId: "boq-sub-13", kind: "SUB_ESTIMATE", xlsxRowNumber: 16, xlsxLabel: "Sub Estimate No. 13 : Retaining Wall", pptxSlideNumber: 25, pptxTableIndex: 0, pptxRowIndex: 13, pptxLabel: "Retaining Wall" },
  { mappingId: "boq-sub-14", kind: "SUB_ESTIMATE", xlsxRowNumber: 17, xlsxLabel: "Sub Estimate No. 14 : Junction Development", pptxSlideNumber: 25, pptxTableIndex: 0, pptxRowIndex: 14, pptxLabel: "Junction Development" },
  { mappingId: "boq-sub-15", kind: "SUB_ESTIMATE", xlsxRowNumber: 18, xlsxLabel: "Sub Estimate No. 15 : Highway Lighting", pptxSlideNumber: 25, pptxTableIndex: 0, pptxRowIndex: 15, pptxLabel: "Highway Lighting" },
  { mappingId: "boq-sub-16", kind: "SUB_ESTIMATE", xlsxRowNumber: 19, xlsxLabel: "Sub Estimate No. 16 : Multi Lane Free Flow Tolling System (Lump Provision)", pptxSlideNumber: 25, pptxTableIndex: 0, pptxRowIndex: 16, pptxLabel: "Multi-Lane Free Flow Toll Collection System" },
  { mappingId: "boq-sub-17", kind: "SUB_ESTIMATE", xlsxRowNumber: 20, xlsxLabel: "Sub Estimate No. 17 : Bus Bay", pptxSlideNumber: 26, pptxTableIndex: 0, pptxRowIndex: 1, pptxLabel: "Bus Bays" },
  // 6 Subtotal / Total Rows
  { mappingId: "boq-tot-civil", kind: "SUBTOTAL_OR_TOTAL", xlsxRowNumber: 21, xlsxLabel: "Total Civil Cost:", pptxSlideNumber: 26, pptxTableIndex: 0, pptxRowIndex: 2, pptxLabel: "Total Civil Cost:" },
  { mappingId: "boq-tot-cess", kind: "SUBTOTAL_OR_TOTAL", xlsxRowNumber: 27, xlsxLabel: "Labour Cess @ 1%", pptxSlideNumber: 26, pptxTableIndex: 0, pptxRowIndex: 3, pptxLabel: "Labour Cess @ 1%" },
  { mappingId: "boq-tot-utility", kind: "SUBTOTAL_OR_TOTAL", xlsxRowNumber: 28, xlsxLabel: "Utility Shifting Excl GST", pptxSlideNumber: 26, pptxTableIndex: 0, pptxRowIndex: 4, pptxLabel: "Utility Shifting Excl. GST" },
  { mappingId: "boq-tot-a", kind: "SUBTOTAL_OR_TOTAL", xlsxRowNumber: 29, xlsxLabel: "(A) Total Civil Cost incl. labour cess & utility shifting:", pptxSlideNumber: 26, pptxTableIndex: 0, pptxRowIndex: 5, pptxLabel: "(A) Total Civil Cost incl. Labour Cess & Utility Shifting:" },
  { mappingId: "boq-tot-b", kind: "SUBTOTAL_OR_TOTAL", xlsxRowNumber: 31, xlsxLabel: "(B) Total Estimated Civil Construction Cost with GST (A+i):", pptxSlideNumber: 26, pptxTableIndex: 0, pptxRowIndex: 7, pptxLabel: "(B) Total Estimated Civil Construction Cost with GST (A+i):" },
  { mappingId: "boq-tot-project", kind: "SUBTOTAL_OR_TOTAL", xlsxRowNumber: 45, xlsxLabel: "Total Project Cost (B+C+D+E):", pptxSlideNumber: 27, pptxTableIndex: 0, pptxRowIndex: 5, pptxLabel: "Total Project Cost (B+C+D+E):" },
] as const;

export interface CrossDocRuleEvaluationInput {
  identityResolution: CrossDocIdentityResolution;
  manifest: ManifestAdapterResult;
  xlsx: XlsxAdapterResult;
  pptx: PptxAdapterResult;
  kmz: KmzAdapterResult;
  pdf?: PdfAdapterResult;
  toleranceConfig?: Partial<CrossDocToleranceConfig>;
}

function parseTrailingNumber(cells: string[]): number | null {
  for (let i = cells.length - 1; i >= 0; i -= 1) {
    const cleaned = cells[i].replace(/,/g, "").replace(/Cr\.?/gi, "").trim();
    if (!cleaned) continue;
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * Evaluates all 6 approved deterministic Phase 2B rules without mutating
 * project state or inventing external engineering standards.
 */
export function evaluateCrossDocRules(
  input: CrossDocRuleEvaluationInput
): CrossDocFindingCandidate[] {
  const boqTolerancePct =
    input.toleranceConfig?.boqTolerancePct ??
    CROSS_DOC_DEFAULT_BOQ_TOLERANCE_PCT;
  const chainageToleranceKm =
    input.toleranceConfig?.chainageToleranceKm ??
    CROSS_DOC_DEFAULT_CHAINAGE_TOLERANCE_KM;

  const findings: CrossDocFindingCandidate[] = [];
  const projectId = input.manifest.project?.id ?? "unknown-project";

  // -------------------------------------------------------------------------
  // 1. XDOC-META-001: Project Metadata & Identity Consistency
  // -------------------------------------------------------------------------
  for (const mismatch of input.identityResolution.confirmedDbArtifactMismatches) {
    const projectEvidenceKey = `project:${projectId}:${mismatch.field}`;
    const links: CrossDocFindingEvidenceLinkCandidate[] = [
      { candidateKey: projectEvidenceKey, role: "PRIMARY" },
      ...mismatch.candidateKeys.map((k) => ({
        candidateKey: k,
        role: "COUNTERPART" as const,
      })),
    ];

    findings.push({
      ruleCode: "XDOC-META-001",
      ruleVersion: CROSS_DOC_RULE_SET_VERSION,
      domainCategory: "PROJECT_METADATA",
      severityDomain: "DATA_INTEGRITY",
      classification: "CONFIRMED_DISCREPANCY",
      severity: "CRITICAL",
      verificationStatus: "VERIFIED",
      title: `Project ${mismatch.field} mismatch: DB "${mismatch.projectValue ?? "null"}" vs DPR artifacts "${mismatch.artifactValue}"`,
      explanation: `Database record projects.${mismatch.field} ("${mismatch.projectValue ?? "null"}") conflicts with registered DPR artifacts (${mismatch.sourceLabels.join(", ")} -> "${mismatch.artifactValue}"). Cross-artifact agreement is treated as corroboration with unknown independent provenance lineage, not independently verified external truth. Project record is NOT mutated.`,
      expectedValue: mismatch.artifactValue,
      actualValue: mismatch.projectValue,
      differenceValue: `${mismatch.projectValue ?? "null"} != ${mismatch.artifactValue}`,
      toleranceApplied: null,
      recommendedAction:
        "Review and reconcile the project database record before relying on project-anchored engineering comparisons.",
      dedupKey: `XDOC-META-001:mismatch:${mismatch.field}`,
      evidenceLinks: links,
    });
  }

  for (const suspect of input.identityResolution.potentialTemplateArtifacts) {
    findings.push({
      ruleCode: "XDOC-META-001",
      ruleVersion: CROSS_DOC_RULE_SET_VERSION,
      domainCategory: "PROJECT_METADATA",
      severityDomain: "DATA_INTEGRITY",
      classification: "POTENTIAL_DISCREPANCY",
      severity: "HIGH",
      verificationStatus: "NEEDS_REVIEW",
      title: `Potential stray template artifact detected: ${suspect.detectedCode} in ${suspect.sourceLabel}`,
      explanation: `${suspect.sourceLabel} contains "${suspect.rawText}" (${suspect.detectedCode}), which disagrees with the primary DPR artifact consensus (${input.identityResolution.artifactConsensusHighwayCode ?? "UNRESOLVED"}).`,
      expectedValue:
        input.identityResolution.artifactConsensusHighwayCode ?? null,
      actualValue: suspect.detectedCode,
      differenceValue: suspect.rawText,
      toleranceApplied: null,
      recommendedAction:
        "Verify whether this text is a leftover presentation template artifact.",
      dedupKey: `XDOC-META-001:template:${suspect.sourceRecordId}:${suspect.detectedCode}`,
      evidenceLinks: suspect.candidateKey
        ? [{ candidateKey: suspect.candidateKey, role: "PRIMARY" }]
        : [],
    });
  }

  if (
    input.identityResolution.identityStatus === "UNRESOLVED" &&
    input.identityResolution.confirmedDbArtifactMismatches.length === 0
  ) {
    findings.push({
      ruleCode: "XDOC-META-001",
      ruleVersion: CROSS_DOC_RULE_SET_VERSION,
      domainCategory: "PROJECT_METADATA",
      severityDomain: "DATA_INTEGRITY",
      classification: "EXTRACTION_UNCERTAINTY",
      severity: "HIGH",
      verificationStatus: "NEEDS_REVIEW",
      title: "Project highway identity unresolved across non-KMZ primary artifacts",
      explanation:
        input.identityResolution.blockReason ??
        "Highway identity could not be unambiguously resolved across non-KMZ primary artifacts.",
      expectedValue: input.identityResolution.projectHighwayCode,
      actualValue: input.identityResolution.artifactConsensusHighwayCode,
      differenceValue: null,
      toleranceApplied: null,
      recommendedAction:
        "Provide consistent non-KMZ primary identity evidence before running project-anchored comparisons.",
      dedupKey: "XDOC-META-001:unresolved",
      evidenceLinks: [],
    });
  }

  // -------------------------------------------------------------------------
  // 2. XDOC-META-002: Per-File Un-Ingested PDF Missing Evidence & Duplicate Hash
  // -------------------------------------------------------------------------
  const missingPdfs = input.manifest.evidence.filter(
    (e) => e.sourceKind === "PDF_MISSING"
  );
  for (const pdf of missingPdfs) {
    const fileName = pdf.originalValue ?? pdf.sourceRecordId;
    const exceedsCap = pdf.normalizedValue === "EXCEEDS_50MB_UPLOAD_CAP";
    const isCriticalScheduleOrPlan =
      /schedule|plan\s*&\s*profile/i.test(fileName) || exceedsCap;

    findings.push({
      ruleCode: "XDOC-META-002",
      ruleVersion: CROSS_DOC_RULE_SET_VERSION,
      domainCategory: "PROJECT_METADATA",
      severityDomain: "DATA_INTEGRITY",
      classification: "MISSING_EVIDENCE",
      severity: isCriticalScheduleOrPlan ? "HIGH" : "MEDIUM",
      verificationStatus: "VERIFIED",
      title: `Un-ingested PDF in manifest: ${fileName}`,
      explanation: exceedsCap
        ? `Manifest PDF "${fileName}" has no PARSED record in documents and exceeds the default 50 MB upload cap (${pdf.sourceLocation.note ?? "size > 50 MB"}).`
        : `Manifest PDF "${fileName}" has no PARSED record in documents (${pdf.sourceLocation.note ?? "un-ingested"}).`,
      expectedValue: "PARSED record in documents",
      actualValue: pdf.normalizedValue ?? "UNINGESTED_PDF",
      differenceValue: null,
      toleranceApplied: null,
      recommendedAction: exceedsCap
        ? "Increase upload/ingestion capacity or split/ingest the drawing PDF so Schedule/Alignment claims can be verified."
        : "Ingest and parse this registered PDF into documents.",
      dedupKey: `XDOC-META-002:pdf:${pdf.sourceRecordId}`,
      evidenceLinks: [{ candidateKey: pdf.candidateKey, role: "PRIMARY" }],
    });
  }

  const dupHashItems = input.manifest.evidence.filter(
    (e) => e.scopeKey === "manifest_duplicate_hash"
  );
  for (const dup of dupHashItems) {
    findings.push({
      ruleCode: "XDOC-META-002",
      ruleVersion: CROSS_DOC_RULE_SET_VERSION,
      domainCategory: "SOURCE_QUALITY",
      severityDomain: "DATA_INTEGRITY",
      classification: "EXTRACTION_UNCERTAINTY",
      severity: "INFORMATIONAL",
      verificationStatus: "NEEDS_REVIEW",
      title: `Duplicate SHA-256 registered in manifest: ${dup.sourceLocation.fileName ?? dup.sourceRecordId}`,
      explanation: `Manifest file "${dup.originalValue ?? dup.sourceRecordId}" has registration_status = DUPLICATE_HASH. Matching against documents is evaluated by (project_id, sha256_checksum, PARSED).`,
      expectedValue: "Unique manifest file checksum",
      actualValue: "DUPLICATE_HASH",
      differenceValue: null,
      toleranceApplied: null,
      recommendedAction:
        "Confirm whether duplicate-checksum manifest entries represent intentional copies.",
      dedupKey: `XDOC-META-002:dup:${dup.sourceRecordId}`,
      evidenceLinks: [{ candidateKey: dup.candidateKey, role: "PRIMARY" }],
    });
  }

  // -------------------------------------------------------------------------
  // 3. XDOC-QUAL-001: Source Extraction & Coverage Quality
  // -------------------------------------------------------------------------
  if (
    input.xlsx.totalFormulaErrorCells > 0 ||
    input.xlsx.hiddenSheetCount > 0
  ) {
    const wbQualityLinks = input.xlsx.evidence
      .filter((e) => e.scopeKey === "xlsx_workbook_quality")
      .map((e) => ({ candidateKey: e.candidateKey, role: "PRIMARY" as const }));

    findings.push({
      ruleCode: "XDOC-QUAL-001",
      ruleVersion: CROSS_DOC_RULE_SET_VERSION,
      domainCategory: "SOURCE_QUALITY",
      severityDomain: "DATA_INTEGRITY",
      classification: "EXTRACTION_UNCERTAINTY",
      severity: "MEDIUM",
      verificationStatus: "NEEDS_REVIEW",
      title: `XLSX source quality warnings: ${input.xlsx.totalFormulaErrorCells} formula error cells, ${input.xlsx.hiddenSheetCount} hidden sheets`,
      explanation: `Persisted XLSX workbooks report ${input.xlsx.totalFormulaErrorCells} formula error cells and ${input.xlsx.hiddenSheetCount} hidden/veryHidden sheets. Hidden or error-bearing sheets require manual review before treating workbook totals as complete.`,
      expectedValue: "0 formula errors, 0 hidden sheets",
      actualValue: `${input.xlsx.totalFormulaErrorCells} errors, ${input.xlsx.hiddenSheetCount} hidden`,
      differenceValue: null,
      toleranceApplied: null,
      recommendedAction:
        "Inspect hidden sheets and formula error cells in the XLSX explorer.",
      dedupKey: "XDOC-QUAL-001:xlsx_quality",
      evidenceLinks: wbQualityLinks,
    });
  }

  const xlsxEvidenceKeys = new Set(input.xlsx.evidence.map((e) => e.candidateKey));
  for (const cov of input.xlsx.sheetCoverages) {
    if (cov.coverageStatus === "PARTIAL") {
      const partialKey = `xlsx:${cov.worksheetId}:partial_coverage`;
      const partialLinks: CrossDocFindingEvidenceLinkCandidate[] =
        xlsxEvidenceKeys.has(partialKey)
          ? [{ candidateKey: partialKey, role: "PRIMARY" }]
          : [];

      findings.push({
        ruleCode: "XDOC-QUAL-001",
        ruleVersion: CROSS_DOC_RULE_SET_VERSION,
        domainCategory: "SOURCE_QUALITY",
        severityDomain: "DATA_INTEGRITY",
        classification: "EXTRACTION_UNCERTAINTY",
        severity: "MEDIUM",
        verificationStatus: "NEEDS_REVIEW",
        title: `Partial runtime row scan on worksheet "${cov.sheetName}" (${cov.scannedRows} / ${cov.totalRows} rows)`,
        explanation: `Bounded keyset adapter scanned ${cov.scannedRows} of ${cov.totalRows} rows (${cov.omittedRows} omitted). Complete-scope PASS/FAIL is prohibited under PARTIAL coverage.`,
        expectedValue: `${cov.totalRows} rows`,
        actualValue: `${cov.scannedRows} scanned (${cov.coverageStatus})`,
        differenceValue: `${cov.omittedRows} omitted`,
        toleranceApplied: null,
        recommendedAction:
          "Preserve PARTIAL / NEEDS_REVIEW status for engineering checks anchored to this worksheet.",
        dedupKey: `XDOC-QUAL-001:partial:${cov.worksheetId}`,
        evidenceLinks: partialLinks,
      });
    }
  }

  if (input.kmz.totalZeroOriginTuples > 0 || input.kmz.hasRawRangeInf) {
    const kmzQualityLinks = input.kmz.evidence
      .filter((e) => e.sourceKind === "KMZ")
      .map((e) => ({ candidateKey: e.candidateKey, role: "CONTEXT" as const }));

    findings.push({
      ruleCode: "XDOC-QUAL-001",
      ruleVersion: CROSS_DOC_RULE_SET_VERSION,
      domainCategory: "SOURCE_QUALITY",
      severityDomain: "DATA_INTEGRITY",
      classification: "EXTRACTION_UNCERTAINTY",
      severity: "MEDIUM",
      verificationStatus: "NEEDS_REVIEW",
      title: `KMZ spatial quality warnings: ${input.kmz.totalZeroOriginTuples} zero-origin (0,0) tuples${input.kmz.hasRawRangeInf ? ', LookAt rawRange="inf"' : ""}`,
      explanation: `KMZ documents contain ${input.kmz.totalZeroOriginTuples} zero-origin (0,0) coordinate tuples${input.kmz.hasRawRangeInf ? ' and LookAt rawRange="inf"' : ""}. KMZ is corroborating geographic context only.`,
      expectedValue: "0 zero-origin tuples",
      actualValue: `${input.kmz.totalZeroOriginTuples} zero-origin tuples`,
      differenceValue: null,
      toleranceApplied: null,
      recommendedAction:
        "Exclude (0,0) tuples and treat KMZ spatial data as corroborating context only.",
      dedupKey: "XDOC-QUAL-001:kmz_quality",
      evidenceLinks: kmzQualityLinks,
    });
  }

  // -------------------------------------------------------------------------
  // 4. XDOC-CH-001: Alignment & Chainage Comparison (Guarded + Partial-Safe)
  // -------------------------------------------------------------------------
  if (input.identityResolution.engineeringComparisonBlocked) {
    const projLengthKey = `project:${projectId}:corridor_length_km`;
    findings.push({
      ruleCode: "XDOC-CH-001",
      ruleVersion: CROSS_DOC_RULE_SET_VERSION,
      domainCategory: "ALIGNMENT_CHAINAGE",
      severityDomain: "ENGINEERING_COMPARISON",
      classification: "EXTRACTION_UNCERTAINTY",
      severity: "HIGH",
      verificationStatus: "NEEDS_REVIEW",
      title: `Project-anchored corridor length comparison blocked (${input.identityResolution.identityStatus})`,
      explanation: `Comparison against projects.corridor_length_km (${input.manifest.project?.corridorLengthKm ?? "unknown"} km) is blocked because identity_status = ${input.identityResolution.identityStatus}.`,
      expectedValue: null,
      actualValue: input.manifest.project
        ? `${input.manifest.project.corridorLengthKm} km`
        : null,
      differenceValue: null,
      toleranceApplied: `±${chainageToleranceKm} km (application comparison tolerance)`,
      recommendedAction:
        "Resolve project identity mismatch before comparing against projects.corridor_length_km.",
      dedupKey: "XDOC-CH-001:identity_blocked",
      evidenceLinks: [{ candidateKey: projLengthKey, role: "PRIMARY" }],
    });
  }

  const pptxLengthKm =
    input.pptx.corridorLengthsKm[0]?.lengthKm ??
    (input.pptx.slideChainageRange.startMeters !== null &&
    input.pptx.slideChainageRange.endMeters !== null
      ? (input.pptx.slideChainageRange.endMeters -
          input.pptx.slideChainageRange.startMeters) /
        1000
      : null);

  const hcrSpanKm =
    input.xlsx.hcrChainage.startStationMeters !== null &&
    input.xlsx.hcrChainage.endStationObservedMeters !== null
      ? (input.xlsx.hcrChainage.endStationObservedMeters -
          input.xlsx.hcrChainage.startStationMeters) /
        1000
      : null;

  if (pptxLengthKm !== null || hcrSpanKm !== null) {
    const diffKm =
      pptxLengthKm !== null && hcrSpanKm !== null
        ? Math.abs(pptxLengthKm - hcrSpanKm)
        : null;
    const isPartial = input.xlsx.hcrChainage.coverageStatus === "PARTIAL";
    const exceedsTolerance = diffKm !== null && diffKm > chainageToleranceKm;

    const chLinks: CrossDocFindingEvidenceLinkCandidate[] = [];
    if (input.pptx.slideChainageRange.candidateKey) {
      chLinks.push({
        candidateKey: input.pptx.slideChainageRange.candidateKey,
        role: "PRIMARY",
      });
    }
    if (input.pptx.corridorLengthsKm[0]?.candidateKey) {
      chLinks.push({
        candidateKey: input.pptx.corridorLengthsKm[0].candidateKey,
        role: "PRIMARY",
      });
    }
    for (const xlsxEv of input.xlsx.evidence) {
      if (
        xlsxEv.scopeKey === "xlsx_hcr_start_station" ||
        xlsxEv.scopeKey === "xlsx_hcr_observed_end_station"
      ) {
        chLinks.push({
          candidateKey: xlsxEv.candidateKey,
          role: "COUNTERPART",
        });
      }
    }

    findings.push({
      ruleCode: "XDOC-CH-001",
      ruleVersion: CROSS_DOC_RULE_SET_VERSION,
      domainCategory: "ALIGNMENT_CHAINAGE",
      severityDomain: "ENGINEERING_COMPARISON",
      classification: exceedsTolerance
        ? "POTENTIAL_DISCREPANCY"
        : "EXTRACTION_UNCERTAINTY",
      severity: exceedsTolerance ? "MEDIUM" : "INFORMATIONAL",
      verificationStatus: "NEEDS_REVIEW",
      title: `DPR corridor length cross-check (${isPartial ? "PARTIAL HCR coverage" : "observed span"}): PPTX ${pptxLengthKm?.toFixed(2) ?? "N/A"} km vs HCR ${hcrSpanKm?.toFixed(2) ?? "N/A"} km`,
      explanation: `PPTX reports ${pptxLengthKm?.toFixed(2) ?? "N/A"} km vs XLSX HCR observed span ${hcrSpanKm?.toFixed(5) ?? "N/A"} km. Because HCR coverage is ${input.xlsx.hcrChainage.coverageStatus ?? "UNKNOWN"}, Schedule A / Plan & Profile PDFs are missing, and source lineage is unverified, complete-scope PASS/FAIL is prohibited.`,
      expectedValue: pptxLengthKm !== null ? `${pptxLengthKm.toFixed(2)} km` : null,
      actualValue: hcrSpanKm !== null ? `${hcrSpanKm.toFixed(5)} km` : null,
      differenceValue: diffKm !== null ? `${diffKm.toFixed(5)} km` : null,
      toleranceApplied: `±${chainageToleranceKm} km (application comparison tolerance, NOT an engineering standard)`,
      recommendedAction:
        "Ingest Schedule A and Plan & Profile PDFs for authoritative chainage verification.",
      dedupKey: "XDOC-CH-001:dpr_span_partial",
      evidenceLinks: chLinks,
    });
  }

  // -------------------------------------------------------------------------
  // 5. XDOC-BOQ-001: Sole Authoritative 23-Row RECAP (HAM) vs PPTX Slides 25-27
  // -------------------------------------------------------------------------
  const xlsxByRow = new Map(
    input.xlsx.recapHamRows.map((r) => [r.rowNumber, r])
  );
  const pptxByLoc = new Map(
    input.pptx.boqTableRows.map((r) => [
      `${r.slideNumber}:${r.tableIndex}:${r.rowIndex}`,
      r,
    ])
  );

  for (const mapping of AUTHORITATIVE_BOQ_MAPPINGS) {
    const xlsxRow = xlsxByRow.get(mapping.xlsxRowNumber);
    const pptxRow = pptxByLoc.get(
      `${mapping.pptxSlideNumber}:${mapping.pptxTableIndex}:${mapping.pptxRowIndex}`
    );

    if (!xlsxRow || !pptxRow) {
      const links: CrossDocFindingEvidenceLinkCandidate[] = [];
      if (xlsxRow) {
        links.push({ candidateKey: xlsxRow.candidateKey, role: "PRIMARY" });
      }
      if (pptxRow) {
        links.push({ candidateKey: pptxRow.candidateKey, role: "COUNTERPART" });
      }
      findings.push({
        ruleCode: "XDOC-BOQ-001",
        ruleVersion: CROSS_DOC_RULE_SET_VERSION,
        domainCategory: "BOQ_QUANTITY",
        severityDomain: "ENGINEERING_COMPARISON",
        classification: "MISSING_EVIDENCE",
        severity: "MEDIUM",
        verificationStatus: "NEEDS_REVIEW",
        title: `BOQ mapping incomplete (${mapping.mappingId}): ${mapping.xlsxLabel}`,
        explanation: `Missing ${!xlsxRow ? "RECAP (HAM) XLSX row " + mapping.xlsxRowNumber : "PPTX Slide " + mapping.pptxSlideNumber + " rowIndex " + mapping.pptxRowIndex} for authoritative HAM BOQ pair.`,
        expectedValue: xlsxRow ? `${xlsxRow.amountCr.toFixed(2)} Cr.` : null,
        actualValue: pptxRow
          ? `${parseTrailingNumber(pptxRow.cells)?.toFixed(2) ?? "N/A"} Cr.`
          : null,
        differenceValue: null,
        toleranceApplied: `${(boqTolerancePct * 100).toFixed(2)}% (application comparison tolerance, NOT an engineering standard)`,
        recommendedAction:
          "Ensure both RECAP (HAM) and PPTX Slides 25–27 tables are extracted.",
        dedupKey: `XDOC-BOQ-001:${mapping.mappingId}`,
        evidenceLinks: links,
      });
      continue;
    }

    const pptxCr = parseTrailingNumber(pptxRow.cells);
    const excelCr = xlsxRow.amountCr;

    if (pptxCr === null) {
      findings.push({
        ruleCode: "XDOC-BOQ-001",
        ruleVersion: CROSS_DOC_RULE_SET_VERSION,
        domainCategory: "BOQ_QUANTITY",
        severityDomain: "ENGINEERING_COMPARISON",
        classification: "EXTRACTION_UNCERTAINTY",
        severity: "MEDIUM",
        verificationStatus: "NEEDS_REVIEW",
        title: `BOQ PPTX value unparseable (${mapping.mappingId}): ${mapping.pptxLabel}`,
        explanation: `Could not parse numeric Cr. value from PPTX Slide ${mapping.pptxSlideNumber} rowIndex ${mapping.pptxRowIndex}.`,
        expectedValue: `${excelCr.toFixed(4)} Cr.`,
        actualValue: pptxRow.cells.join(" | "),
        differenceValue: null,
        toleranceApplied: `${(boqTolerancePct * 100).toFixed(2)}% (application comparison tolerance, NOT an engineering standard)`,
        recommendedAction: "Review PPTX table cell formatting.",
        dedupKey: `XDOC-BOQ-001:${mapping.mappingId}`,
        evidenceLinks: [
          { candidateKey: xlsxRow.candidateKey, role: "PRIMARY" },
          { candidateKey: pptxRow.candidateKey, role: "COUNTERPART" },
        ],
      });
      continue;
    }

    const absDiff = Math.abs(excelCr - pptxCr);
    const relDiff = excelCr !== 0 ? absDiff / Math.abs(excelCr) : absDiff;
    const exceedsTolerance = relDiff > boqTolerancePct;

    findings.push({
      ruleCode: "XDOC-BOQ-001",
      ruleVersion: CROSS_DOC_RULE_SET_VERSION,
      domainCategory: "BOQ_QUANTITY",
      severityDomain: "ENGINEERING_COMPARISON",
      classification: exceedsTolerance
        ? "CONFIRMED_DISCREPANCY"
        : "UNVERIFIED_ENGINEERING_RULE",
      severity: exceedsTolerance ? "HIGH" : "INFORMATIONAL",
      verificationStatus: "NEEDS_REVIEW",
      title: exceedsTolerance
        ? `BOQ discrepancy (${mapping.mappingId}): ${mapping.xlsxLabel}`
        : `BOQ cross-check within tolerance (${mapping.mappingId}, NEEDS_REVIEW): ${mapping.xlsxLabel}`,
      explanation: exceedsTolerance
        ? `RECAP (HAM) row ${mapping.xlsxRowNumber} (${excelCr.toFixed(4)} Cr.) differs from PPTX Slide ${mapping.pptxSlideNumber} rowIndex ${mapping.pptxRowIndex} (${pptxCr.toFixed(2)} Cr.) by ${(relDiff * 100).toFixed(3)}%, exceeding the ${(boqTolerancePct * 100).toFixed(2)}% application comparison tolerance (NOT an engineering standard).`
        : `RECAP (HAM) row ${mapping.xlsxRowNumber} (${excelCr.toFixed(4)} Cr.) aligns with PPTX Slide ${mapping.pptxSlideNumber} rowIndex ${mapping.pptxRowIndex} (${pptxCr.toFixed(2)} Cr.) within ${(boqTolerancePct * 100).toFixed(2)}% application comparison tolerance (NOT an engineering standard). Marked NEEDS_REVIEW due to un-ingested Schedule B PDF and shared consultant DPR lineage.`,
      expectedValue: `${excelCr.toFixed(4)} Cr.`,
      actualValue: `${pptxCr.toFixed(2)} Cr.`,
      differenceValue: `${absDiff.toFixed(4)} Cr. (${(relDiff * 100).toFixed(3)}%)`,
      toleranceApplied: `${(boqTolerancePct * 100).toFixed(2)}% (application comparison tolerance, NOT an engineering standard)`,
      recommendedAction: exceedsTolerance
        ? "Reconcile RECAP (HAM) cost estimate against PATSC PPT and Schedule B."
        : "Verify against authoritative Schedule B PDF once ingested.",
      dedupKey: `XDOC-BOQ-001:${mapping.mappingId}`,
      evidenceLinks: [
        { candidateKey: xlsxRow.candidateKey, role: "PRIMARY" },
        { candidateKey: pptxRow.candidateKey, role: "COUNTERPART" },
      ],
    });
  }

  // -------------------------------------------------------------------------
  // 6. XDOC-STR-001: Structure & Asset Evidence Check
  // -------------------------------------------------------------------------
  const parsedPdfNames = input.manifest.parsedPdfFileNames ?? [];
  const requiredSchedules = [
    { label: "Schedule B", pattern: /\bschedule[\s_-]*b\b/i },
    { label: "Schedule C", pattern: /\bschedule[\s_-]*c\b/i },
    { label: "Schedule D", pattern: /\bschedule[\s_-]*d\b/i },
  ] as const;
  const missingSchedules = requiredSchedules
    .filter((sched) => !parsedPdfNames.some((name) => sched.pattern.test(name)))
    .map((sched) => sched.label);

  if (
    missingSchedules.length > 0 &&
    (input.pptx.structureRowCount > 0 || missingPdfs.length > 0)
  ) {
    const strLinks = input.pptx.evidence
      .filter((e) => e.domainCategory === "STRUCTURE_ASSET")
      .slice(0, 10)
      .map((e) => ({ candidateKey: e.candidateKey, role: "PRIMARY" as const }));

    findings.push({
      ruleCode: "XDOC-STR-001",
      ruleVersion: CROSS_DOC_RULE_SET_VERSION,
      domainCategory: "STRUCTURE_ASSET",
      severityDomain: "ENGINEERING_COMPARISON",
      classification: "MISSING_EVIDENCE",
      severity: "MEDIUM",
      verificationStatus: "NEEDS_REVIEW",
      title: `Structure verification incomplete: ${input.pptx.structureRowCount} PPTX Slide 18 rows without parsed ${missingSchedules.join(", ")}`,
      explanation: `PPTX Slide 18 contains ${input.pptx.structureRowCount} structure rows, and required schedule PDF(s) (${missingSchedules.join(", ")}) are not PARSED in documents. No unverified IRC/MoRTH/NHAI/BIS standard clauses are asserted.`,
      expectedValue: "Parsed Schedule B, Schedule C, Schedule D PDFs",
      actualValue: `${input.pptx.structureRowCount} PPTX Slide 18 rows; missing: ${missingSchedules.join(", ")}`,
      differenceValue: null,
      toleranceApplied: null,
      recommendedAction: `Ingest and parse missing schedule PDF(s) (${missingSchedules.join(", ")}) to enable full structure cross-checking.`,
      dedupKey: "XDOC-STR-001:missing_schedules",
      evidenceLinks: strLinks,
    });
  }

  // -------------------------------------------------------------------------
  // 7. XDOC-PDF-001..004: Persisted PDF Evidence Cross-Document Checks
  // -------------------------------------------------------------------------
  if (input.pdf && (input.pdf.summary.parsedPdfCount > 0 || input.pdf.evidence.length > 0)) {
    const pdfEvidenceByKey = new Map(
      input.pdf.evidence.map((ev) => [ev.candidateKey, ev])
    );
    const project = input.manifest.project;

    const formatPdfLoc = (fileName: string, pageNumber: number | null): string =>
      pageNumber !== null ? `${fileName} (p.${pageNumber})` : fileName;

    const normalizeCode = (v: string): string =>
      v.replace(/[\s\-_]+/g, "").toUpperCase();

    const tokenizeLabel = (v: string): string[] =>
      v
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !["and", "for", "the", "with", "per", "nos", "cum", "sqm"].includes(t));

    // XDOC-PDF-001: PDF Project Identity & Metadata Consistency
    if (project) {
      const expectedHighway = normalizeCode(project.highwayNumber);
      const expectedState = project.state.trim().toUpperCase();
      const seenIdentityKeys = new Set<string>();

      for (const sig of input.pdf.identitySignals) {
        if (!sig.candidateKey) continue;
        const ev = pdfEvidenceByKey.get(sig.candidateKey);
        const pageNum = ev?.sourceLocation.pageNumber ?? null;
        const docName = ev?.sourceLocation.fileName ?? sig.sourceLabel;
        const snippet =
          ev?.sourceLocation.evidenceSnippet ??
          sig.rawHighwayText ??
          sig.rawStateText ??
          "";

        for (const hwCode of sig.highwayCodes) {
          const detectedHighway = normalizeCode(hwCode);
          if (detectedHighway && detectedHighway !== expectedHighway) {
            const dedupKey = `XDOC-PDF-001:highway:${sig.candidateKey}:${detectedHighway}`;
            if (!seenIdentityKeys.has(dedupKey)) {
              seenIdentityKeys.add(dedupKey);
              findings.push({
                ruleCode: "XDOC-PDF-001",
                ruleVersion: CROSS_DOC_RULE_SET_VERSION,
                domainCategory: "PROJECT_METADATA",
                severityDomain: "DATA_INTEGRITY",
                classification: "CONFIRMED_DISCREPANCY",
                severity: "HIGH",
                verificationStatus: "VERIFIED",
                title: `PDF highway identity mismatch in ${formatPdfLoc(docName, pageNum)}: "${hwCode}" vs project "${project.highwayNumber}"`,
                explanation: `Extracted PDF text in ${formatPdfLoc(docName, pageNum)} references highway "${hwCode}" (snippet: "${snippet}"), which conflicts with project record highwayNumber "${project.highwayNumber}".`,
                expectedValue: project.highwayNumber,
                actualValue: hwCode,
                differenceValue: `${hwCode} != ${project.highwayNumber}`,
                toleranceApplied: null,
                recommendedAction:
                  "Verify whether the PDF belongs to another highway package or contains a copy-paste template reference.",
                dedupKey,
                evidenceLinks: [
                  { candidateKey: sig.candidateKey, role: "PRIMARY" },
                  { candidateKey: `project:${projectId}:highwayNumber`, role: "COUNTERPART" },
                ],
              });
            }
          }
        }

        for (const stateName of sig.states) {
          const detectedState = stateName.trim().toUpperCase();
          if (detectedState && detectedState !== expectedState) {
            const dedupKey = `XDOC-PDF-001:state:${sig.candidateKey}:${detectedState}`;
            if (!seenIdentityKeys.has(dedupKey)) {
              seenIdentityKeys.add(dedupKey);
              findings.push({
                ruleCode: "XDOC-PDF-001",
                ruleVersion: CROSS_DOC_RULE_SET_VERSION,
                domainCategory: "PROJECT_METADATA",
                severityDomain: "DATA_INTEGRITY",
                classification: "POTENTIAL_DISCREPANCY",
                severity: "HIGH",
                verificationStatus: "NEEDS_REVIEW",
                title: `PDF state reference mismatch in ${formatPdfLoc(docName, pageNum)}: "${stateName}" vs project "${project.state}"`,
                explanation: `Extracted PDF text in ${formatPdfLoc(docName, pageNum)} references state "${stateName}" (snippet: "${snippet}"), differing from project record state "${project.state}".`,
                expectedValue: project.state,
                actualValue: stateName,
                differenceValue: `${stateName} != ${project.state}`,
                toleranceApplied: null,
                recommendedAction:
                  "Review the PDF page context to confirm whether the state name is a regional comparison or wrong-project content.",
                dedupKey,
                evidenceLinks: [
                  { candidateKey: sig.candidateKey, role: "PRIMARY" },
                  { candidateKey: `project:${projectId}:state`, role: "COUNTERPART" },
                ],
              });
            }
          }
        }
      }
    }

    // XDOC-PDF-002: PDF Corridor Length & Chainage Consistency
    const refProjectKm = project && project.corridorLengthKm > 0 ? project.corridorLengthKm : null;
    const refPptxKm = input.pptx.corridorLengthsKm[0]?.lengthKm ?? null;
    const refHcrFullKm =
      input.xlsx.hcrChainage.coverageStatus === "COMPLETE" &&
      input.xlsx.hcrChainage.startStationMeters !== null &&
      input.xlsx.hcrChainage.endStationObservedMeters !== null
        ? Math.abs(
            input.xlsx.hcrChainage.endStationObservedMeters -
              input.xlsx.hcrChainage.startStationMeters
          ) / 1000
        : null;

    for (const fact of input.pdf.corridorFacts) {
      const pdfLoc = formatPdfLoc(fact.fileName, fact.pageNumber);
      if (!fact.reliable) {
        findings.push({
          ruleCode: "XDOC-PDF-002",
          ruleVersion: CROSS_DOC_RULE_SET_VERSION,
          domainCategory: "ALIGNMENT_CHAINAGE",
          severityDomain: "ENGINEERING_COMPARISON",
          classification: "EXTRACTION_UNCERTAINTY",
          severity: "MEDIUM",
          verificationStatus: "NEEDS_REVIEW",
          title: `PDF corridor/chainage extraction requires review in ${pdfLoc}`,
          explanation: `Corridor/chainage fact in ${pdfLoc} (quote: "${fact.sourceQuote ?? "N/A"}") is flagged for review (${fact.uncertaintyReason ?? "unverified extraction"}) and was not treated as a confirmed discrepancy.`,
          expectedValue: refProjectKm !== null ? `${refProjectKm.toFixed(3)} km` : null,
          actualValue: fact.lengthKm !== null ? `${fact.lengthKm.toFixed(3)} km` : fact.sourceQuote,
          differenceValue: null,
          toleranceApplied: `±${chainageToleranceKm} km`,
          recommendedAction: "Verify the extracted chainage/length value directly on the cited PDF page.",
          dedupKey: `XDOC-PDF-002:uncertain:${fact.candidateKey}`,
          evidenceLinks: [{ candidateKey: fact.candidateKey, role: "PRIMARY" }],
        });
        continue;
      }

      if (fact.lengthKm !== null) {
        const counterparts: Array<{
          label: string;
          km: number;
          candidateKey?: string;
          authoritative: boolean;
        }> = [];
        if (refProjectKm !== null) {
          counterparts.push({
            label: `Project DB (${project!.projectCode})`,
            km: refProjectKm,
            candidateKey: `project:${projectId}:corridorLengthKm`,
            authoritative: true,
          });
        }
        if (refHcrFullKm !== null) {
          counterparts.push({
            label: "XLSX HCR (FULL)",
            km: refHcrFullKm,
            authoritative: true,
          });
        }
        if (refPptxKm !== null) {
          counterparts.push({
            label: "PPTX Overview",
            km: refPptxKm,
            candidateKey: input.pptx.corridorLengthsKm[0]?.candidateKey,
            authoritative: false,
          });
        }

        for (const cp of counterparts) {
          const diffKm = Math.abs(fact.lengthKm - cp.km);
          if (diffKm > chainageToleranceKm) {
            const links: CrossDocFindingEvidenceLinkCandidate[] = [
              { candidateKey: fact.candidateKey, role: "PRIMARY" },
            ];
            if (cp.candidateKey) {
              links.push({ candidateKey: cp.candidateKey, role: "COUNTERPART" });
            }
            findings.push({
              ruleCode: "XDOC-PDF-002",
              ruleVersion: CROSS_DOC_RULE_SET_VERSION,
              domainCategory: "ALIGNMENT_CHAINAGE",
              severityDomain: "ENGINEERING_COMPARISON",
              classification: cp.authoritative ? "CONFIRMED_DISCREPANCY" : "POTENTIAL_DISCREPANCY",
              severity: cp.authoritative ? "HIGH" : "MEDIUM",
              verificationStatus: cp.authoritative ? "VERIFIED" : "NEEDS_REVIEW",
              title: `PDF corridor length mismatch in ${pdfLoc}: ${fact.lengthKm.toFixed(3)} km vs ${cp.label} ${cp.km.toFixed(3)} km`,
              explanation: `PDF ${pdfLoc} reports corridor length ${fact.lengthKm.toFixed(3)} km (quote: "${fact.sourceQuote ?? "N/A"}"), differing by ${diffKm.toFixed(3)} km from ${cp.label} (${cp.km.toFixed(3)} km), exceeding tolerance ±${chainageToleranceKm} km.`,
              expectedValue: `${cp.km.toFixed(3)} km`,
              actualValue: `${fact.lengthKm.toFixed(3)} km`,
              differenceValue: `${diffKm.toFixed(3)} km`,
              toleranceApplied: `±${chainageToleranceKm} km`,
              recommendedAction: "Reconcile corridor length between the DPR PDF text, alignment HCR, and project metadata.",
              dedupKey: `XDOC-PDF-002:length:${fact.candidateKey}:${cp.label}`,
              evidenceLinks: links,
            });
          }
        }
      }

      if (
        fact.chainageFromKm !== null &&
        fact.chainageToKm !== null &&
        refProjectKm !== null
      ) {
        const derivedSpanKm = Math.abs(fact.chainageToKm - fact.chainageFromKm);
        const diffSpanKm = Math.abs(derivedSpanKm - refProjectKm);
        if (diffSpanKm > chainageToleranceKm) {
          findings.push({
            ruleCode: "XDOC-PDF-002",
            ruleVersion: CROSS_DOC_RULE_SET_VERSION,
            domainCategory: "ALIGNMENT_CHAINAGE",
            severityDomain: "ENGINEERING_COMPARISON",
            classification: "POTENTIAL_DISCREPANCY",
            severity: "HIGH",
            verificationStatus: "NEEDS_REVIEW",
            title: `PDF chainage span mismatch in ${pdfLoc}: Km ${fact.chainageFromKm.toFixed(3)}–${fact.chainageToKm.toFixed(3)} (${derivedSpanKm.toFixed(3)} km) vs ${refProjectKm.toFixed(3)} km`,
            explanation: `Chainage range Km ${fact.chainageFromKm.toFixed(3)} to Km ${fact.chainageToKm.toFixed(3)} in ${pdfLoc} (quote: "${fact.sourceQuote ?? "N/A"}") implies ${derivedSpanKm.toFixed(3)} km vs project corridorLengthKm ${refProjectKm.toFixed(3)} km (diff ${diffSpanKm.toFixed(3)} km).`,
            expectedValue: `${refProjectKm.toFixed(3)} km`,
            actualValue: `${derivedSpanKm.toFixed(3)} km (Km ${fact.chainageFromKm.toFixed(3)}–${fact.chainageToKm.toFixed(3)})`,
            differenceValue: `${diffSpanKm.toFixed(3)} km`,
            toleranceApplied: `±${chainageToleranceKm} km`,
            recommendedAction: "Confirm whether the PDF chainage range represents a sub-section/bypass or an alignment discrepancy.",
            dedupKey: `XDOC-PDF-002:span:${fact.candidateKey}`,
            evidenceLinks: [
              { candidateKey: fact.candidateKey, role: "PRIMARY" },
              { candidateKey: `project:${projectId}:corridorLengthKm`, role: "COUNTERPART" },
            ],
          });
        }
      }
    }

    // XDOC-PDF-003: PDF Cost Summaries & BOQ Consistency
    const recapTotalRow =
      input.xlsx.recapHamRows.find((r) =>
        /total\s*(?:project|civil|estimated|capital)?\s*cost|grand\s*total/i.test(r.description)
      ) ?? null;

    for (const costFact of input.pdf.costFacts) {
      const pdfLoc = formatPdfLoc(costFact.fileName, costFact.pageNumber);
      if (!costFact.reliable) {
        findings.push({
          ruleCode: "XDOC-PDF-003",
          ruleVersion: CROSS_DOC_RULE_SET_VERSION,
          domainCategory: "BOQ_QUANTITY",
          severityDomain: "ENGINEERING_COMPARISON",
          classification: "EXTRACTION_UNCERTAINTY",
          severity: "MEDIUM",
          verificationStatus: "NEEDS_REVIEW",
          title: `PDF cost summary requires review in ${pdfLoc}: "${costFact.rawValue}${costFact.rawUnit ? ` ${costFact.rawUnit}` : ""}"`,
          explanation: `Cost fact "${costFact.factKey}" in ${pdfLoc} (${costFact.rawValue}${costFact.rawUnit ? ` ${costFact.rawUnit}` : ""}) is flagged (${costFact.uncertaintyReason ?? "unverified/ambiguous unit"}) and cannot be used for automated pass/fail.`,
          expectedValue: project?.estimatedCostCr !== null && project?.estimatedCostCr !== undefined ? `${project.estimatedCostCr.toFixed(2)} Cr.` : null,
          actualValue: `${costFact.rawValue}${costFact.rawUnit ? ` ${costFact.rawUnit}` : ""}`,
          differenceValue: null,
          toleranceApplied: `${(boqTolerancePct * 100).toFixed(2)}%`,
          recommendedAction: "Verify cost unit (Cr./Lakhs/INR) and confidence status on the cited PDF page.",
          dedupKey: `XDOC-PDF-003:uncertain_cost:${costFact.candidateKey}`,
          evidenceLinks: [{ candidateKey: costFact.candidateKey, role: "PRIMARY" }],
        });
        continue;
      }

      if (costFact.amountCr !== null) {
        const refCr = recapTotalRow?.amountCr ?? project?.estimatedCostCr ?? null;
        const refLabel = recapTotalRow
          ? `XLSX RECAP (${recapTotalRow.description})`
          : project?.estimatedCostCr !== null && project?.estimatedCostCr !== undefined
            ? `Project DB (${project.projectCode})`
            : null;
        if (refCr !== null && refCr > 0 && refLabel) {
          const pctDiff = Math.abs(costFact.amountCr - refCr) / refCr;
          if (pctDiff > boqTolerancePct) {
            const links: CrossDocFindingEvidenceLinkCandidate[] = [
              { candidateKey: costFact.candidateKey, role: "PRIMARY" },
            ];
            if (recapTotalRow) {
              links.push({ candidateKey: recapTotalRow.candidateKey, role: "COUNTERPART" });
            }
            findings.push({
              ruleCode: "XDOC-PDF-003",
              ruleVersion: CROSS_DOC_RULE_SET_VERSION,
              domainCategory: "BOQ_QUANTITY",
              severityDomain: "ENGINEERING_COMPARISON",
              classification: "CONFIRMED_DISCREPANCY",
              severity: "HIGH",
              verificationStatus: "VERIFIED",
              title: `PDF cost mismatch in ${pdfLoc}: ${costFact.amountCr.toFixed(2)} Cr. vs ${refLabel} ${refCr.toFixed(2)} Cr.`,
              explanation: `PDF ${pdfLoc} cost fact "${costFact.factKey}" normalized to ${costFact.amountCr.toFixed(2)} Cr. (raw: "${costFact.rawValue} ${costFact.rawUnit ?? ""}", quote: "${costFact.sourceQuote ?? "N/A"}"), differing by ${(pctDiff * 100).toFixed(2)}% from ${refLabel} (${refCr.toFixed(2)} Cr.), exceeding ${(boqTolerancePct * 100).toFixed(2)}% tolerance.`,
              expectedValue: `${refCr.toFixed(2)} Cr.`,
              actualValue: `${costFact.amountCr.toFixed(2)} Cr.`,
              differenceValue: `${(costFact.amountCr - refCr).toFixed(2)} Cr. (${(pctDiff * 100).toFixed(2)}%)`,
              toleranceApplied: `${(boqTolerancePct * 100).toFixed(2)}%`,
              recommendedAction: "Reconcile project/civil cost figures between the DPR PDF summary and the RECAP (HAM) workbook.",
              dedupKey: `XDOC-PDF-003:cost:${costFact.candidateKey}`,
              evidenceLinks: links,
            });
          }
        }
      }
    }

    for (const boqItem of input.pdf.boqItems) {
      const pdfLoc = formatPdfLoc(boqItem.fileName, boqItem.pageNumber);
      if (!boqItem.reliable) {
        findings.push({
          ruleCode: "XDOC-PDF-003",
          ruleVersion: CROSS_DOC_RULE_SET_VERSION,
          domainCategory: "BOQ_QUANTITY",
          severityDomain: "ENGINEERING_COMPARISON",
          classification: "EXTRACTION_UNCERTAINTY",
          severity: "MEDIUM",
          verificationStatus: "NEEDS_REVIEW",
          title: `PDF BOQ item requires review in ${pdfLoc}: "${boqItem.description.slice(0, 60)}"`,
          explanation: `Extracted PDF BOQ item in ${pdfLoc} is flagged (${boqItem.uncertaintyReason ?? "unverified/low confidence"}) and excluded from confirmed mismatch assertions.`,
          expectedValue: null,
          actualValue: boqItem.amountInr !== null ? `${(boqItem.amountInr / 1e7).toFixed(2)} Cr.` : boqItem.description,
          differenceValue: null,
          toleranceApplied: `${(boqTolerancePct * 100).toFixed(2)}%`,
          recommendedAction: "Inspect the extracted BOQ line item on the cited PDF page.",
          dedupKey: `XDOC-PDF-003:uncertain_boq:${boqItem.candidateKey}`,
          evidenceLinks: [{ candidateKey: boqItem.candidateKey, role: "PRIMARY" }],
        });
        continue;
      }

      if (boqItem.amountInr !== null && input.xlsx.recapHamRows.length > 0) {
        const pdfTokens = new Set(tokenizeLabel(boqItem.description));
        let bestMatch: { row: (typeof input.xlsx.recapHamRows)[number]; overlap: number } | null = null;
        for (const row of input.xlsx.recapHamRows) {
          const rowTokens = tokenizeLabel(row.description);
          const overlap = rowTokens.filter((t) => pdfTokens.has(t)).length;
          if (overlap >= 2 && (!bestMatch || overlap > bestMatch.overlap)) {
            bestMatch = { row, overlap };
          }
        }

        if (bestMatch && bestMatch.row.amountCr > 0) {
          const pdfCr = boqItem.amountInr / 1e7;
          const pctDiff = Math.abs(pdfCr - bestMatch.row.amountCr) / bestMatch.row.amountCr;
          if (pctDiff > boqTolerancePct) {
            findings.push({
              ruleCode: "XDOC-PDF-003",
              ruleVersion: CROSS_DOC_RULE_SET_VERSION,
              domainCategory: "BOQ_QUANTITY",
              severityDomain: "ENGINEERING_COMPARISON",
              classification: "CONFIRMED_DISCREPANCY",
              severity: "HIGH",
              verificationStatus: "VERIFIED",
              title: `PDF BOQ item mismatch in ${pdfLoc}: ${pdfCr.toFixed(2)} Cr. vs XLSX RECAP row ${bestMatch.row.rowNumber} (${bestMatch.row.amountCr.toFixed(2)} Cr.)`,
              explanation: `PDF BOQ item "${boqItem.description}" in ${pdfLoc} totals ${pdfCr.toFixed(2)} Cr. (${boqItem.amountInr.toLocaleString("en-IN")} INR), differing by ${(pctDiff * 100).toFixed(2)}% from XLSX RECAP (HAM) row ${bestMatch.row.rowNumber} ("${bestMatch.row.description}": ${bestMatch.row.amountCr.toFixed(2)} Cr.).`,
              expectedValue: `${bestMatch.row.amountCr.toFixed(2)} Cr.`,
              actualValue: `${pdfCr.toFixed(2)} Cr.`,
              differenceValue: `${(pdfCr - bestMatch.row.amountCr).toFixed(2)} Cr. (${(pctDiff * 100).toFixed(2)}%)`,
              toleranceApplied: `${(boqTolerancePct * 100).toFixed(2)}%`,
              recommendedAction: "Reconcile BOQ item amount between the DPR PDF table and RECAP (HAM) sheet.",
              dedupKey: `XDOC-PDF-003:boq:${boqItem.candidateKey}:row${bestMatch.row.rowNumber}`,
              evidenceLinks: [
                { candidateKey: boqItem.candidateKey, role: "PRIMARY" },
                { candidateKey: bestMatch.row.candidateKey, role: "COUNTERPART" },
              ],
            });
          }
        }
      }
    }

    // XDOC-PDF-004: PDF Technical Schedule & Structure Consistency
    const parseSpanArrangementMeters = (arrangement: string): number | null => {
      const matches = [...arrangement.matchAll(/(\d+)\s*[xX×]\s*(\d+(?:\.\d+)?)\s*(m|mm|cm)?/g)];
      if (matches.length === 0) return null;
      let total = 0;
      for (const m of matches) {
        const count = Number(m[1]);
        const span = Number(m[2]);
        const unit = (m[3] ?? "m").toLowerCase();
        const factor = unit === "mm" ? 0.001 : unit === "cm" ? 0.01 : 1;
        total += count * span * factor;
      }
      return total > 0 ? total : null;
    };

    for (const str of input.pdf.structures) {
      const pdfLoc = formatPdfLoc(str.fileName, str.pageNumber);
      if (!str.reliable) {
        findings.push({
          ruleCode: "XDOC-PDF-004",
          ruleVersion: CROSS_DOC_RULE_SET_VERSION,
          domainCategory: "STRUCTURE_ASSET",
          severityDomain: "ENGINEERING_COMPARISON",
          classification: "EXTRACTION_UNCERTAINTY",
          severity: "MEDIUM",
          verificationStatus: "NEEDS_REVIEW",
          title: `PDF structure extraction requires review in ${pdfLoc}: ${str.structureIdCode ?? str.structureType ?? "Structure"}`,
          explanation: `Extracted PDF structure in ${pdfLoc} is flagged (${str.uncertaintyReason ?? "unverified/low confidence"}) and requires manual confirmation.`,
          expectedValue: null,
          actualValue: str.spanArrangement ?? (str.totalLengthM !== null ? `${str.totalLengthM} m` : null),
          differenceValue: null,
          toleranceApplied: null,
          recommendedAction: "Confirm structure dimensions and span arrangement on the cited PDF page.",
          dedupKey: `XDOC-PDF-004:uncertain_str:${str.candidateKey}`,
          evidenceLinks: [{ candidateKey: str.candidateKey, role: "PRIMARY" }],
        });
        continue;
      }

      if (str.spanArrangement && str.totalLengthM !== null && str.totalLengthM > 0) {
        const computedM = parseSpanArrangementMeters(str.spanArrangement);
        if (computedM !== null) {
          const diffM = Math.abs(computedM - str.totalLengthM);
          const tolM = Math.max(2, str.totalLengthM * 0.05);
          if (diffM > tolM) {
            findings.push({
              ruleCode: "XDOC-PDF-004",
              ruleVersion: CROSS_DOC_RULE_SET_VERSION,
              domainCategory: "STRUCTURE_ASSET",
              severityDomain: "ENGINEERING_COMPARISON",
              classification: "POTENTIAL_DISCREPANCY",
              severity: "MEDIUM",
              verificationStatus: "NEEDS_REVIEW",
              title: `PDF structure span vs total length mismatch in ${pdfLoc}: ${str.structureIdCode ?? str.structureType ?? "Structure"}`,
              explanation: `Structure ${str.structureIdCode ?? str.structureType ?? "entry"} in ${pdfLoc} lists span arrangement "${str.spanArrangement}" (${computedM.toFixed(2)} m) vs totalLength ${str.totalLengthM.toFixed(2)} m (diff ${diffM.toFixed(2)} m).`,
              expectedValue: `${computedM.toFixed(2)} m (${str.spanArrangement})`,
              actualValue: `${str.totalLengthM.toFixed(2)} m`,
              differenceValue: `${diffM.toFixed(2)} m`,
              toleranceApplied: `±${tolM.toFixed(2)} m`,
              recommendedAction: "Verify structure span arrangement and overall length on the cited PDF page.",
              dedupKey: `XDOC-PDF-004:str_span:${str.candidateKey}`,
              evidenceLinks: [{ candidateKey: str.candidateKey, role: "PRIMARY" }],
            });
          }
        }
      }
    }

    const scheduleByMilestone = new Map<string, typeof input.pdf.schedules>();
    for (const sched of input.pdf.schedules) {
      const pdfLoc = formatPdfLoc(sched.fileName, sched.pageNumber);
      if (!sched.reliable) {
        findings.push({
          ruleCode: "XDOC-PDF-004",
          ruleVersion: CROSS_DOC_RULE_SET_VERSION,
          domainCategory: "TECHNICAL_PARAMETER",
          severityDomain: "ENGINEERING_COMPARISON",
          classification: "EXTRACTION_UNCERTAINTY",
          severity: "MEDIUM",
          verificationStatus: "NEEDS_REVIEW",
          title: `PDF schedule entry requires review in ${pdfLoc}: "${sched.activityName}"`,
          explanation: `Schedule entry "${sched.activityName}" in ${pdfLoc} is flagged (${sched.uncertaintyReason ?? "unverified/ambiguous duration"}) and cannot be used for automated pass/fail.`,
          expectedValue: null,
          actualValue: sched.durationText ?? (sched.durationDays !== null ? `${sched.durationDays} days` : null),
          differenceValue: null,
          toleranceApplied: null,
          recommendedAction: "Verify the schedule duration and milestone text on the cited PDF page.",
          dedupKey: `XDOC-PDF-004:uncertain_sched:${sched.candidateKey}`,
          evidenceLinks: [{ candidateKey: sched.candidateKey, role: "PRIMARY" }],
        });
        continue;
      }

      if (sched.durationDays !== null && sched.durationDays <= 0) {
        findings.push({
          ruleCode: "XDOC-PDF-004",
          ruleVersion: CROSS_DOC_RULE_SET_VERSION,
          domainCategory: "TECHNICAL_PARAMETER",
          severityDomain: "ENGINEERING_COMPARISON",
          classification: "CONFIRMED_DISCREPANCY",
          severity: "HIGH",
          verificationStatus: "VERIFIED",
          title: `Invalid non-positive schedule duration in ${pdfLoc}: "${sched.activityName}" (${sched.durationDays} days)`,
          explanation: `Reliable schedule row "${sched.activityName}" in ${pdfLoc} has non-positive duration (${sched.durationDays} days).`,
          expectedValue: "> 0 days",
          actualValue: `${sched.durationDays} days`,
          differenceValue: `${sched.durationDays} days`,
          toleranceApplied: null,
          recommendedAction: "Correct or re-extract the schedule duration on the cited PDF page.",
          dedupKey: `XDOC-PDF-004:invalid_sched:${sched.candidateKey}`,
          evidenceLinks: [{ candidateKey: sched.candidateKey, role: "PRIMARY" }],
        });
      }

      if (sched.durationDays !== null && sched.durationDays > 0) {
        const key = (sched.milestoneName ?? sched.activityName).trim().toLowerCase();
        const bucket = scheduleByMilestone.get(key) ?? [];
        bucket.push(sched);
        scheduleByMilestone.set(key, bucket);
      }
    }

    for (const [milestoneKey, rows] of scheduleByMilestone.entries()) {
      if (rows.length < 2) continue;
      const first = rows[0];
      for (let i = 1; i < rows.length; i += 1) {
        const other = rows[i];
        if (
          first.durationDays !== null &&
          other.durationDays !== null &&
          Math.abs(first.durationDays - other.durationDays) > 1
        ) {
          findings.push({
            ruleCode: "XDOC-PDF-004",
            ruleVersion: CROSS_DOC_RULE_SET_VERSION,
            domainCategory: "TECHNICAL_PARAMETER",
            severityDomain: "ENGINEERING_COMPARISON",
            classification: "CONFIRMED_DISCREPANCY",
            severity: "HIGH",
            verificationStatus: "VERIFIED",
            title: `Conflicting PDF schedule durations for "${first.milestoneName ?? first.activityName}": ${first.durationDays} days vs ${other.durationDays} days`,
            explanation: `${formatPdfLoc(first.fileName, first.pageNumber)} reports ${first.durationDays} days ("${first.durationText ?? first.durationDays}") whereas ${formatPdfLoc(other.fileName, other.pageNumber)} reports ${other.durationDays} days ("${other.durationText ?? other.durationDays}").`,
            expectedValue: `${first.durationDays} days`,
            actualValue: `${other.durationDays} days`,
            differenceValue: `${Math.abs(first.durationDays - other.durationDays)} days`,
            toleranceApplied: "±1 day",
            recommendedAction: "Reconcile milestone duration across the DPR PDF schedule sections.",
            dedupKey: `XDOC-PDF-004:sched_conflict:${milestoneKey}:${first.candidateKey}:${other.candidateKey}`,
            evidenceLinks: [
              { candidateKey: first.candidateKey, role: "PRIMARY" },
              { candidateKey: other.candidateKey, role: "COUNTERPART" },
            ],
          });
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 8. XDOC-SCH-001: Deep Technical Schedule Cross-Checking (PDF/XLSX/PPTX/KMZ)
  // -------------------------------------------------------------------------
  const formatPdfPageLoc = (fileName: string, pageNumber: number | null): string =>
    pageNumber !== null ? `${fileName} (p.${pageNumber})` : fileName;

  const normalizeQuantityWithUnit = (
    qty: number,
    unit: string | null | undefined
  ): { value: number; canonicalUnit: string } | null => {
    if (!Number.isFinite(qty) || !unit) return null;
    const u = unit.trim().toLowerCase().replace(/\./g, "");
    if (u === "km" || u === "kilometre" || u === "kilometres" || u === "kilometer" || u === "kilometers") {
      return { value: qty * 1000, canonicalUnit: "m" };
    }
    if (u === "m" || u === "meter" || u === "meters" || u === "metre" || u === "metres" || u === "rm" || u === "rmt") {
      return { value: qty, canonicalUnit: "m" };
    }
    if (u === "mm") return { value: qty / 1000, canonicalUnit: "m" };
    if (u === "cm") return { value: qty / 100, canonicalUnit: "m" };
    if (u === "cum" || u === "m3" || u === "cbm") return { value: qty, canonicalUnit: "cum" };
    if (u === "sqm" || u === "m2") return { value: qty, canonicalUnit: "sqm" };
    if (u === "mt" || u === "tonne" || u === "tonnes") return { value: qty * 1000, canonicalUnit: "kg" };
    if (u === "kg") return { value: qty, canonicalUnit: "kg" };
    if (u === "nos" || u === "no" || u === "number" || u === "numbers") return { value: qty, canonicalUnit: "nos" };
    return null;
  };

  const extractTokens = (text: string): string[] =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !["and", "for", "the", "with", "per", "length", "total"].includes(t));

  // 8a. PDF BOQ/Schedule item quantities vs PPTX feature quantities/lengths
  if (input.pdf && (input.pptx.featureCounts?.length ?? 0) > 0) {
    const pptxFeatures = input.pptx.featureCounts ?? [];
    for (const boqItem of input.pdf.boqItems) {
      if (!boqItem.reliable || boqItem.quantity === null || !boqItem.unit) continue;
      const pdfNorm = normalizeQuantityWithUnit(boqItem.quantity, boqItem.unit);
      if (!pdfNorm) continue;

      const pdfTokens = new Set(extractTokens(boqItem.description));
      for (const feat of pptxFeatures) {
        const featTokens = extractTokens(feat.category);
        const overlap = featTokens.filter((t) => pdfTokens.has(t)).length;
        if (overlap < 1 || (!feat.category.toLowerCase().includes("wall") && overlap < 2)) {
          continue;
        }
        const featVal = feat.lengthKm ?? feat.count;
        const featUnit = feat.lengthKm !== null ? "km" : feat.count !== null ? "nos" : null;
        if (featVal === null || !featUnit) continue;

        const featNorm = normalizeQuantityWithUnit(featVal, featUnit);
        if (!featNorm) continue;

        const pdfLoc = formatPdfPageLoc(boqItem.fileName, boqItem.pageNumber);
        const pptxLoc = `${feat.fileName} (Slide ${feat.slideNumber}, Row ${feat.rowIndex})`;

        if (pdfNorm.canonicalUnit !== featNorm.canonicalUnit) {
          findings.push({
            ruleCode: "XDOC-SCH-001",
            ruleVersion: CROSS_DOC_RULE_SET_VERSION,
            domainCategory: "BOQ_QUANTITY",
            severityDomain: "ENGINEERING_COMPARISON",
            classification: "POTENTIAL_DISCREPANCY",
            severity: "HIGH",
            verificationStatus: "NEEDS_REVIEW",
            title: `Schedule unit mismatch for "${boqItem.description.slice(0, 50)}": ${pdfLoc} (${boqItem.unit}) vs ${pptxLoc} (${featUnit})`,
            explanation: `${pdfLoc} reports quantity ${boqItem.quantity} ${boqItem.unit}, whereas ${pptxLoc} ("${feat.category}") reports ${featVal} ${featUnit} (incompatible units ${pdfNorm.canonicalUnit} vs ${featNorm.canonicalUnit}).`,
            expectedValue: `${featVal} ${featUnit}`,
            actualValue: `${boqItem.quantity} ${boqItem.unit}`,
            differenceValue: `Unit mismatch (${pdfNorm.canonicalUnit} vs ${featNorm.canonicalUnit})`,
            toleranceApplied: null,
            recommendedAction: "Verify schedule item unit and measurement basis across DPR PDF and PPTX summary.",
            dedupKey: `XDOC-SCH-001:unit:${boqItem.candidateKey}:${feat.candidateKey}`,
            evidenceLinks: [
              { candidateKey: boqItem.candidateKey, role: "PRIMARY" },
              { candidateKey: feat.candidateKey, role: "COUNTERPART" },
            ],
          });
        } else {
          const pctDiff =
            Math.abs(pdfNorm.value - featNorm.value) /
            Math.max(Math.abs(featNorm.value), 1e-6);
          if (pctDiff > boqTolerancePct) {
            findings.push({
              ruleCode: "XDOC-SCH-001",
              ruleVersion: CROSS_DOC_RULE_SET_VERSION,
              domainCategory: "BOQ_QUANTITY",
              severityDomain: "ENGINEERING_COMPARISON",
              classification: "CONFIRMED_DISCREPANCY",
              severity: "HIGH",
              verificationStatus: "VERIFIED",
              title: `Schedule quantity mismatch for "${boqItem.description.slice(0, 50)}": ${pdfLoc} vs ${pptxLoc}`,
              explanation: `${pdfLoc} reports ${boqItem.quantity} ${boqItem.unit} (${pdfNorm.value.toFixed(2)} ${pdfNorm.canonicalUnit}), whereas ${pptxLoc} ("${feat.category}") reports ${featVal} ${featUnit} (${featNorm.value.toFixed(2)} ${featNorm.canonicalUnit}), differing by ${(pctDiff * 100).toFixed(2)}% (tolerance ${(boqTolerancePct * 100).toFixed(2)}%).`,
              expectedValue: `${featNorm.value.toFixed(2)} ${featNorm.canonicalUnit}`,
              actualValue: `${pdfNorm.value.toFixed(2)} ${pdfNorm.canonicalUnit}`,
              differenceValue: `${(pdfNorm.value - featNorm.value).toFixed(2)} ${pdfNorm.canonicalUnit} (${(pctDiff * 100).toFixed(2)}%)`,
              toleranceApplied: `${(boqTolerancePct * 100).toFixed(2)}%`,
              recommendedAction: "Reconcile technical schedule quantity between DPR PDF and PPTX summary table.",
              dedupKey: `XDOC-SCH-001:qty:${boqItem.candidateKey}:${feat.candidateKey}`,
              evidenceLinks: [
                { candidateKey: boqItem.candidateKey, role: "PRIMARY" },
                { candidateKey: feat.candidateKey, role: "COUNTERPART" },
              ],
            });
          }
        }
      }
    }
  }

  // 8b. Schedule chainage endpoint bounds: PDF chainage pair vs PPTX Slide 1 & KMZ bounds
  const chainageTolM = chainageToleranceKm * 1000;
  if (input.pdf) {
    const pdfPairs = input.pdf.corridorFacts.filter(
      (f) => f.reliable && f.chainageFromKm !== null && f.chainageToKm !== null
    );
    const pptxRange = input.pptx.slideChainageRange;
    const kmzRange = input.kmz.kmzChainageRange;

    for (const pair of pdfPairs) {
      const pdfStartM = pair.chainageFromKm! * 1000;
      const pdfEndM = pair.chainageToKm! * 1000;
      const pdfLoc = formatPdfPageLoc(pair.fileName, pair.pageNumber);

      if (
        pptxRange.startMeters !== null &&
        pptxRange.endMeters !== null &&
        pptxRange.candidateKey
      ) {
        const startDiffM = Math.abs(pdfStartM - pptxRange.startMeters);
        const endDiffM = Math.abs(pdfEndM - pptxRange.endMeters);
        if (startDiffM > chainageTolM || endDiffM > chainageTolM) {
          findings.push({
            ruleCode: "XDOC-SCH-001",
            ruleVersion: CROSS_DOC_RULE_SET_VERSION,
            domainCategory: "ALIGNMENT_CHAINAGE",
            severityDomain: "ENGINEERING_COMPARISON",
            classification: "POTENTIAL_DISCREPANCY",
            severity: "HIGH",
            verificationStatus: "NEEDS_REVIEW",
            title: `Schedule chainage range mismatch: ${pdfLoc} vs PPTX Slide 1`,
            explanation: `${pdfLoc} chainage bounds (${(pdfStartM / 1000).toFixed(3)}–${(pdfEndM / 1000).toFixed(3)} km) differ from PPTX Slide 1 (${(pptxRange.startMeters / 1000).toFixed(3)}–${(pptxRange.endMeters / 1000).toFixed(3)} km) by start=${startDiffM.toFixed(1)} m, end=${endDiffM.toFixed(1)} m (tolerance ±${chainageTolM.toFixed(0)} m).`,
            expectedValue: `Km ${(pptxRange.startMeters / 1000).toFixed(3)}–${(pptxRange.endMeters / 1000).toFixed(3)}`,
            actualValue: `Km ${(pdfStartM / 1000).toFixed(3)}–${(pdfEndM / 1000).toFixed(3)}`,
            differenceValue: `start Δ=${startDiffM.toFixed(1)} m, end Δ=${endDiffM.toFixed(1)} m`,
            toleranceApplied: `±${chainageTolM.toFixed(0)} m`,
            recommendedAction: "Confirm whether PPTX Slide 1 uses existing chainage vs PDF design chainage.",
            dedupKey: `XDOC-SCH-001:chainage_pptx:${pair.candidateKey}`,
            evidenceLinks: [
              { candidateKey: pair.candidateKey, role: "PRIMARY" },
              { candidateKey: pptxRange.candidateKey, role: "COUNTERPART" },
            ],
          });
        }
      }

      if (
        kmzRange &&
        kmzRange.minChainageMeters !== null &&
        kmzRange.maxChainageMeters !== null
      ) {
        const startDiffM = Math.abs(pdfStartM - kmzRange.minChainageMeters);
        const endDiffM = Math.abs(pdfEndM - kmzRange.maxChainageMeters);
        if (startDiffM > chainageTolM || endDiffM > chainageTolM) {
          findings.push({
            ruleCode: "XDOC-SCH-001",
            ruleVersion: CROSS_DOC_RULE_SET_VERSION,
            domainCategory: "ALIGNMENT_CHAINAGE",
            severityDomain: "ENGINEERING_COMPARISON",
            classification: "POTENTIAL_DISCREPANCY",
            severity: "MEDIUM",
            verificationStatus: "NEEDS_REVIEW",
            title: `Schedule chainage range vs KMZ placemarks: ${pdfLoc}`,
            explanation: `${pdfLoc} chainage bounds (${(pdfStartM / 1000).toFixed(3)}–${(pdfEndM / 1000).toFixed(3)} km) differ from KMZ placemark bounds (${(kmzRange.minChainageMeters / 1000).toFixed(3)}–${(kmzRange.maxChainageMeters / 1000).toFixed(3)} km; corroborating spatial context only).`,
            expectedValue: `Km ${(kmzRange.minChainageMeters / 1000).toFixed(3)}–${(kmzRange.maxChainageMeters / 1000).toFixed(3)}`,
            actualValue: `Km ${(pdfStartM / 1000).toFixed(3)}–${(pdfEndM / 1000).toFixed(3)}`,
            differenceValue: `start Δ=${startDiffM.toFixed(1)} m, end Δ=${endDiffM.toFixed(1)} m`,
            toleranceApplied: `±${chainageTolM.toFixed(0)} m`,
            recommendedAction: "Verify alignment chainage labels between the DPR PDF and KMZ placemarks.",
            dedupKey: `XDOC-SCH-001:chainage_kmz:${pair.candidateKey}`,
            evidenceLinks: [{ candidateKey: pair.candidateKey, role: "PRIMARY" }],
          });
        }
      }
    }

    // 8c. Schedule startInfo/endInfo date span vs durationDays check
    for (const sched of input.pdf.schedules) {
      if (!sched.reliable || sched.durationDays === null || !sched.startInfo || !sched.endInfo) {
        continue;
      }
      const startMs = Date.parse(sched.startInfo);
      const endMs = Date.parse(sched.endInfo);
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
        const impliedDays = Math.round((endMs - startMs) / 86_400_000);
        const diffDays = Math.abs(impliedDays - sched.durationDays);
        if (diffDays > 5) {
          const pdfLoc = formatPdfPageLoc(sched.fileName, sched.pageNumber);
          findings.push({
            ruleCode: "XDOC-SCH-001",
            ruleVersion: CROSS_DOC_RULE_SET_VERSION,
            domainCategory: "TECHNICAL_PARAMETER",
            severityDomain: "ENGINEERING_COMPARISON",
            classification: "POTENTIAL_DISCREPANCY",
            severity: "MEDIUM",
            verificationStatus: "NEEDS_REVIEW",
            title: `Schedule date span vs duration mismatch in ${pdfLoc}: "${sched.activityName}"`,
            explanation: `${pdfLoc} activity "${sched.activityName}" lists dates ${sched.startInfo} to ${sched.endInfo} (${impliedDays} days) vs duration "${sched.durationText ?? sched.durationDays}" (${sched.durationDays} days).`,
            expectedValue: `${impliedDays} days (${sched.startInfo}..${sched.endInfo})`,
            actualValue: `${sched.durationDays} days`,
            differenceValue: `${diffDays} days`,
            toleranceApplied: "±5 days",
            recommendedAction: "Verify schedule dates and duration on the cited PDF page.",
            dedupKey: `XDOC-SCH-001:date_span:${sched.candidateKey}`,
            evidenceLinks: [{ candidateKey: sched.candidateKey, role: "PRIMARY" }],
          });
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 9. XDOC-STR-002: Deep Structure Dimension & Asset Cross-Checking
  // -------------------------------------------------------------------------
  const normalizeStructType = (t: string | null | undefined): string | null => {
    if (!t) return null;
    const low = t.toLowerCase();
    if (low.includes("major") && low.includes("bridge")) return "major_bridge";
    if (low.includes("minor") && low.includes("bridge")) return "minor_bridge";
    if (low.includes("box") && low.includes("culvert")) return "box_culvert";
    if (low.includes("pipe") && low.includes("culvert")) return "pipe_culvert";
    if (low.includes("culvert")) return "culvert";
    if (low.includes("viaduct")) return "viaduct";
    if (low.includes("lvup")) return "lvup";
    if (low.includes("vup")) return "vup";
    if (low.includes("pup")) return "pup";
    if (low.includes("rob")) return "rob";
    if (low.includes("rub")) return "rub";
    if (low.includes("bridge")) return "bridge";
    return low.replace(/\s+/g, "_");
  };

  const structTypesCompatible = (a: string | null, b: string | null): boolean => {
    if (!a || !b) return true;
    if (a === b) return true;
    if ((a === "bridge" && (b === "major_bridge" || b === "minor_bridge")) ||
        (b === "bridge" && (a === "major_bridge" || a === "minor_bridge"))) {
      return true;
    }
    if ((a === "culvert" && (b === "box_culvert" || b === "pipe_culvert")) ||
        (b === "culvert" && (a === "box_culvert" || a === "pipe_culvert"))) {
      return true;
    }
    return false;
  };

  interface ComparableStructure {
    sourceKind: "PDF" | "XLSX" | "PPTX";
    candidateKey: string;
    locationLabel: string;
    idCode: string | null;
    typeNorm: string | null;
    typeRaw: string | null;
    chainageMeters: number | null;
    numberOfSpans: number | null;
    totalLengthM: number | null;
    widthM: number | null;
    spanArrangement: string | null;
  }

  const xlsxStructs: ComparableStructure[] = (input.xlsx.structureRows ?? []).map((s) => ({
    sourceKind: "XLSX",
    candidateKey: s.candidateKey,
    locationLabel: `${s.fileName} (${s.sheetName}!Row ${s.rowNumber})`,
    idCode: s.structureIdCode,
    typeNorm: normalizeStructType(s.structureType),
    typeRaw: s.structureType,
    chainageMeters: s.chainageMeters,
    numberOfSpans: s.numberOfSpans,
    totalLengthM: s.totalLengthM,
    widthM: s.widthM,
    spanArrangement: s.spanArrangement,
  }));

  const pptxStructs: ComparableStructure[] = (input.pptx.structureRows ?? []).map((s) => ({
    sourceKind: "PPTX",
    candidateKey: s.candidateKey,
    locationLabel: `${s.fileName} (Slide ${s.slideNumber}, Row ${s.rowIndex})`,
    idCode: null,
    typeNorm: normalizeStructType(s.structureType),
    typeRaw: s.structureType,
    chainageMeters: s.chainageMeters,
    numberOfSpans: s.numberOfSpans,
    totalLengthM: s.totalLengthM,
    widthM: null,
    spanArrangement: s.spanArrangement,
  }));

  const pdfStructs: ComparableStructure[] = (input.pdf?.structures ?? [])
    .filter((s) => s.reliable)
    .map((s) => {
      const spanMatch = s.spanArrangement?.match(/(\d+)\s*[xX×]\s*(\d+(?:\.\d+)?)/);
      return {
        sourceKind: "PDF",
        candidateKey: s.candidateKey,
        locationLabel: formatPdfPageLoc(s.fileName, s.pageNumber),
        idCode: s.structureIdCode,
        typeNorm: normalizeStructType(s.structureType),
        typeRaw: s.structureType,
        chainageMeters: s.chainageMeters,
        numberOfSpans: s.numberOfSpans ?? (spanMatch ? Number(spanMatch[1]) : null),
        totalLengthM: s.totalLengthM,
        widthM: s.carriagewayWidthM,
        spanArrangement: s.spanArrangement,
      };
    });

  const compareStructurePair = (a: ComparableStructure, b: ComparableStructure) => {
    const pairKey = [a.candidateKey, b.candidateKey].sort().join("|");

    if (!structTypesCompatible(a.typeNorm, b.typeNorm)) {
      findings.push({
        ruleCode: "XDOC-STR-002",
        ruleVersion: CROSS_DOC_RULE_SET_VERSION,
        domainCategory: "STRUCTURE_ASSET",
        severityDomain: "ENGINEERING_COMPARISON",
        classification: "CONFIRMED_DISCREPANCY",
        severity: "HIGH",
        verificationStatus: "VERIFIED",
        title: `Structure type mismatch at matched location: ${a.locationLabel} (${a.typeRaw}) vs ${b.locationLabel} (${b.typeRaw})`,
        explanation: `${a.locationLabel} classifies the structure as "${a.typeRaw}", whereas ${b.locationLabel} classifies it as "${b.typeRaw}".`,
        expectedValue: a.typeRaw,
        actualValue: b.typeRaw,
        differenceValue: `${a.typeRaw} != ${b.typeRaw}`,
        toleranceApplied: null,
        recommendedAction: "Verify structure classification across DPR PDF, XLSX structure schedules, and PPTX.",
        dedupKey: `XDOC-STR-002:type:${pairKey}`,
        evidenceLinks: [
          { candidateKey: a.candidateKey, role: "PRIMARY" },
          { candidateKey: b.candidateKey, role: "COUNTERPART" },
        ],
      });
    }

    if (
      a.idCode &&
      b.idCode &&
      a.idCode.trim().toLowerCase() === b.idCode.trim().toLowerCase() &&
      a.chainageMeters !== null &&
      b.chainageMeters !== null
    ) {
      const chDiffM = Math.abs(a.chainageMeters - b.chainageMeters);
      if (chDiffM > 100) {
        findings.push({
          ruleCode: "XDOC-STR-002",
          ruleVersion: CROSS_DOC_RULE_SET_VERSION,
          domainCategory: "STRUCTURE_ASSET",
          severityDomain: "ENGINEERING_COMPARISON",
          classification: "CONFIRMED_DISCREPANCY",
          severity: "HIGH",
          verificationStatus: "VERIFIED",
          title: `Structure "${a.idCode}" chainage mismatch: ${a.locationLabel} vs ${b.locationLabel}`,
          explanation: `Structure "${a.idCode}" is at Km ${(a.chainageMeters / 1000).toFixed(3)} in ${a.locationLabel} vs Km ${(b.chainageMeters / 1000).toFixed(3)} in ${b.locationLabel} (diff ${chDiffM.toFixed(1)} m, tolerance ±100 m).`,
          expectedValue: `Km ${(a.chainageMeters / 1000).toFixed(3)}`,
          actualValue: `Km ${(b.chainageMeters / 1000).toFixed(3)}`,
          differenceValue: `${chDiffM.toFixed(1)} m`,
          toleranceApplied: "±100 m",
          recommendedAction: "Confirm whether one source uses existing chainage and the other uses design chainage.",
          dedupKey: `XDOC-STR-002:chainage:${pairKey}`,
          evidenceLinks: [
            { candidateKey: a.candidateKey, role: "PRIMARY" },
            { candidateKey: b.candidateKey, role: "COUNTERPART" },
          ],
        });
      }
    }

    if (
      a.numberOfSpans !== null &&
      b.numberOfSpans !== null &&
      a.numberOfSpans !== b.numberOfSpans
    ) {
      findings.push({
        ruleCode: "XDOC-STR-002",
        ruleVersion: CROSS_DOC_RULE_SET_VERSION,
        domainCategory: "STRUCTURE_ASSET",
        severityDomain: "ENGINEERING_COMPARISON",
        classification: "CONFIRMED_DISCREPANCY",
        severity: "HIGH",
        verificationStatus: "VERIFIED",
        title: `Structure span count mismatch: ${a.locationLabel} (${a.numberOfSpans} spans) vs ${b.locationLabel} (${b.numberOfSpans} spans)`,
        explanation: `${a.locationLabel} specifies ${a.numberOfSpans} spans (${a.spanArrangement ?? "N/A"}), whereas ${b.locationLabel} specifies ${b.numberOfSpans} spans (${b.spanArrangement ?? "N/A"}).`,
        expectedValue: `${a.numberOfSpans} spans`,
        actualValue: `${b.numberOfSpans} spans`,
        differenceValue: `${Math.abs(a.numberOfSpans - b.numberOfSpans)} spans`,
        toleranceApplied: "Exact span count",
        recommendedAction: "Reconcile span arrangement between DPR documents.",
        dedupKey: `XDOC-STR-002:spans:${pairKey}`,
        evidenceLinks: [
          { candidateKey: a.candidateKey, role: "PRIMARY" },
          { candidateKey: b.candidateKey, role: "COUNTERPART" },
        ],
      });
    }

    if (a.totalLengthM !== null && b.totalLengthM !== null) {
      const lenDiffM = Math.abs(a.totalLengthM - b.totalLengthM);
      const lenTolM = Math.max(0.5, Math.max(a.totalLengthM, b.totalLengthM) * 0.02);
      if (lenDiffM > lenTolM) {
        findings.push({
          ruleCode: "XDOC-STR-002",
          ruleVersion: CROSS_DOC_RULE_SET_VERSION,
          domainCategory: "STRUCTURE_ASSET",
          severityDomain: "ENGINEERING_COMPARISON",
          classification: "CONFIRMED_DISCREPANCY",
          severity: "HIGH",
          verificationStatus: "VERIFIED",
          title: `Structure length mismatch: ${a.locationLabel} (${a.totalLengthM.toFixed(2)} m) vs ${b.locationLabel} (${b.totalLengthM.toFixed(2)} m)`,
          explanation: `${a.locationLabel} reports total length ${a.totalLengthM.toFixed(2)} m vs ${b.locationLabel} ${b.totalLengthM.toFixed(2)} m (diff ${lenDiffM.toFixed(2)} m, tolerance ±${lenTolM.toFixed(2)} m).`,
          expectedValue: `${a.totalLengthM.toFixed(2)} m`,
          actualValue: `${b.totalLengthM.toFixed(2)} m`,
          differenceValue: `${lenDiffM.toFixed(2)} m`,
          toleranceApplied: `±${lenTolM.toFixed(2)} m (max(0.5 m, 2%))`,
          recommendedAction: "Reconcile overall structure length across DPR PDF, XLSX, and PPTX tables.",
          dedupKey: `XDOC-STR-002:length:${pairKey}`,
          evidenceLinks: [
            { candidateKey: a.candidateKey, role: "PRIMARY" },
            { candidateKey: b.candidateKey, role: "COUNTERPART" },
          ],
        });
      }
    }

    if (a.widthM !== null && b.widthM !== null) {
      const wDiffM = Math.abs(a.widthM - b.widthM);
      if (wDiffM > 0.25) {
        findings.push({
          ruleCode: "XDOC-STR-002",
          ruleVersion: CROSS_DOC_RULE_SET_VERSION,
          domainCategory: "STRUCTURE_ASSET",
          severityDomain: "ENGINEERING_COMPARISON",
          classification: "CONFIRMED_DISCREPANCY",
          severity: "HIGH",
          verificationStatus: "VERIFIED",
          title: `Structure width mismatch: ${a.locationLabel} (${a.widthM.toFixed(2)} m) vs ${b.locationLabel} (${b.widthM.toFixed(2)} m)`,
          explanation: `${a.locationLabel} reports carriageway/deck width ${a.widthM.toFixed(2)} m vs ${b.locationLabel} ${b.widthM.toFixed(2)} m (diff ${wDiffM.toFixed(2)} m, tolerance ±0.25 m).`,
          expectedValue: `${a.widthM.toFixed(2)} m`,
          actualValue: `${b.widthM.toFixed(2)} m`,
          differenceValue: `${wDiffM.toFixed(2)} m`,
          toleranceApplied: "±0.25 m",
          recommendedAction: "Reconcile structure deck/carriageway width across DPR documents.",
          dedupKey: `XDOC-STR-002:width:${pairKey}`,
          evidenceLinks: [
            { candidateKey: a.candidateKey, role: "PRIMARY" },
            { candidateKey: b.candidateKey, role: "COUNTERPART" },
          ],
        });
      }
    }
  };

  const matchAndCompareAgainstPool = (
    primary: ComparableStructure,
    pool: ComparableStructure[]
  ) => {
    // 1. Exact ID match first
    if (primary.idCode) {
      const idMatches = pool.filter(
        (c) =>
          c.idCode &&
          c.idCode.trim().toLowerCase() === primary.idCode!.trim().toLowerCase()
      );
      if (idMatches.length === 1) {
        compareStructurePair(primary, idMatches[0]);
        return;
      }
    }

    // 2. Chainage proximity match (±100 m)
    if (primary.chainageMeters === null) return;
    const nearMatches = pool.filter(
      (c) =>
        c.chainageMeters !== null &&
        Math.abs(c.chainageMeters - primary.chainageMeters!) <= 100
    );
    if (nearMatches.length === 1) {
      compareStructurePair(primary, nearMatches[0]);
    } else if (nearMatches.length > 1) {
      // Narrow by compatible structure type if possible; otherwise flag ambiguous match safely
      const sameType = nearMatches.filter((c) =>
        structTypesCompatible(primary.typeNorm, c.typeNorm)
      );
      if (sameType.length === 1) {
        compareStructurePair(primary, sameType[0]);
      } else {
        findings.push({
          ruleCode: "XDOC-STR-002",
          ruleVersion: CROSS_DOC_RULE_SET_VERSION,
          domainCategory: "STRUCTURE_ASSET",
          severityDomain: "ENGINEERING_COMPARISON",
          classification: "EXTRACTION_UNCERTAINTY",
          severity: "MEDIUM",
          verificationStatus: "NEEDS_REVIEW",
          title: `Ambiguous structure match near Km ${(primary.chainageMeters / 1000).toFixed(3)} for ${primary.locationLabel}`,
          explanation: `${primary.locationLabel} (${primary.typeRaw ?? "Structure"}) at Km ${(primary.chainageMeters / 1000).toFixed(3)} matched ${nearMatches.length} candidate rows within ±100 m (${nearMatches.map((m) => m.locationLabel).join(", ")}); automated comparison deferred for review.`,
          expectedValue: primary.locationLabel,
          actualValue: `${nearMatches.length} nearby candidates`,
          differenceValue: null,
          toleranceApplied: "±100 m",
          recommendedAction: "Manually disambiguate structures sharing the same chainage window.",
          dedupKey: `XDOC-STR-002:ambiguous:${primary.candidateKey}:${nearMatches[0].sourceKind}`,
          evidenceLinks: [
            { candidateKey: primary.candidateKey, role: "PRIMARY" },
            ...nearMatches.slice(0, 3).map((m) => ({
              candidateKey: m.candidateKey,
              role: "COUNTERPART" as const,
            })),
          ],
        });
      }
    }
  };

  for (const ps of pdfStructs) {
    matchAndCompareAgainstPool(ps, xlsxStructs);
    matchAndCompareAgainstPool(ps, pptxStructs);

    // Corroborating KMZ placemark check by ID or chainage
    const kmzPlacemarks = input.kmz.structurePlacemarks ?? [];
    if (ps.idCode && ps.chainageMeters !== null && kmzPlacemarks.length > 0) {
      const idLow = ps.idCode.trim().toLowerCase();
      const matchedKmz = kmzPlacemarks.find(
        (k) => k.name.toLowerCase().includes(idLow) && k.chainageMeters !== null
      );
      if (matchedKmz && matchedKmz.chainageMeters !== null) {
        const chDiff = Math.abs(ps.chainageMeters - matchedKmz.chainageMeters);
        if (chDiff > 100) {
          findings.push({
            ruleCode: "XDOC-STR-002",
            ruleVersion: CROSS_DOC_RULE_SET_VERSION,
            domainCategory: "STRUCTURE_ASSET",
            severityDomain: "ENGINEERING_COMPARISON",
            classification: "POTENTIAL_DISCREPANCY",
            severity: "MEDIUM",
            verificationStatus: "NEEDS_REVIEW",
            title: `Structure "${ps.idCode}" chainage vs KMZ placemark: ${ps.locationLabel} vs ${matchedKmz.fileName}`,
            explanation: `${ps.locationLabel} places "${ps.idCode}" at Km ${(ps.chainageMeters / 1000).toFixed(3)}, whereas KMZ placemark "${matchedKmz.name}" in ${matchedKmz.fileName} indicates Km ${(matchedKmz.chainageMeters / 1000).toFixed(3)} (diff ${chDiff.toFixed(1)} m; corroborating geography only).`,
            expectedValue: `Km ${(ps.chainageMeters / 1000).toFixed(3)}`,
            actualValue: `Km ${(matchedKmz.chainageMeters / 1000).toFixed(3)}`,
            differenceValue: `${chDiff.toFixed(1)} m`,
            toleranceApplied: "±100 m",
            recommendedAction: "Verify structure chainage against alignment KMZ.",
            dedupKey: `XDOC-STR-002:kmz:${ps.candidateKey}:${matchedKmz.candidateKey}`,
            evidenceLinks: [
              { candidateKey: ps.candidateKey, role: "PRIMARY" },
              { candidateKey: matchedKmz.candidateKey, role: "COUNTERPART" },
            ],
          });
        }
      }
    }
  }

  for (const xs of xlsxStructs) {
    matchAndCompareAgainstPool(xs, pptxStructs);
  }

  // -------------------------------------------------------------------------
  // 10. XDOC-PARAM-001: Technical Parameter Cross-Document Consistency
  // -------------------------------------------------------------------------
  interface NormalizedParam {
    sourceKind: "PDF" | "XLSX" | "PPTX";
    candidateKey: string;
    locationLabel: string;
    paramKey: string;
    qualifier: "EXISTING" | "PROPOSED" | "UNKNOWN";
    numericValue: number | null;
    unit: string | null;
    rawValue: string;
    reliable: boolean;
    uncertaintyReason: string | null;
  }

  const allParams: NormalizedParam[] = [
    ...(input.pdf?.technicalParams ?? []).map((p) => ({
      sourceKind: "PDF" as const,
      candidateKey: p.candidateKey,
      locationLabel: formatPdfPageLoc(p.fileName, p.pageNumber),
      paramKey: p.paramKey,
      qualifier: p.qualifier,
      numericValue: p.numericValue,
      unit: p.unit,
      rawValue: p.rawValue,
      reliable: p.reliable,
      uncertaintyReason: p.uncertaintyReason,
    })),
    ...(input.xlsx.technicalParams ?? []).map((p) => ({
      sourceKind: "XLSX" as const,
      candidateKey: p.candidateKey,
      locationLabel: `${p.fileName} (${p.sheetName}!${p.cellAddress ?? `Row ${p.rowNumber}`})`,
      paramKey: p.paramKey,
      qualifier: p.qualifier,
      numericValue: p.numericValue,
      unit: p.unit,
      rawValue: p.rawValue,
      reliable: true,
      uncertaintyReason: null,
    })),
    ...(input.pptx.technicalParams ?? []).map((p) => ({
      sourceKind: "PPTX" as const,
      candidateKey: p.candidateKey,
      locationLabel: `${p.fileName} (Slide ${p.slideNumber}, Row ${p.rowIndex})`,
      paramKey: p.paramKey,
      qualifier: p.qualifier,
      numericValue: p.numericValue,
      unit: p.unit,
      rawValue: p.rawValue,
      reliable: true,
      uncertaintyReason: null,
    })),
  ];

  for (const p of allParams) {
    if (!p.reliable) {
      findings.push({
        ruleCode: "XDOC-PARAM-001",
        ruleVersion: CROSS_DOC_RULE_SET_VERSION,
        domainCategory: "TECHNICAL_PARAMETER",
        severityDomain: "ENGINEERING_COMPARISON",
        classification: "EXTRACTION_UNCERTAINTY",
        severity: "MEDIUM",
        verificationStatus: "NEEDS_REVIEW",
        title: `Technical parameter "${p.paramKey}" requires review in ${p.locationLabel}`,
        explanation: `Parameter "${p.paramKey}" ("${p.rawValue}") in ${p.locationLabel} is flagged (${p.uncertaintyReason ?? "unverified/ambiguous extraction"}) and excluded from automated pass/fail.`,
        expectedValue: null,
        actualValue: p.rawValue,
        differenceValue: null,
        toleranceApplied: null,
        recommendedAction: "Verify the extracted technical parameter on the cited document location.",
        dedupKey: `XDOC-PARAM-001:uncertain:${p.candidateKey}`,
        evidenceLinks: [{ candidateKey: p.candidateKey, role: "PRIMARY" }],
      });
    }
  }

  const reliableParams = allParams.filter((p) => p.reliable && p.numericValue !== null);
  const paramTolMap: Record<string, number> = {
    lane_count: 0,
    design_speed: 0.5,
    carriageway_width: 0.25,
    formation_width: 0.25,
  };

  for (let i = 0; i < reliableParams.length; i += 1) {
    for (let j = i + 1; j < reliableParams.length; j += 1) {
      const a = reliableParams[i];
      const b = reliableParams[j];
      if (a.sourceKind === b.sourceKind) continue;
      if (a.paramKey !== b.paramKey) continue;

      const sameQualifier =
        a.qualifier !== "UNKNOWN" &&
        b.qualifier !== "UNKNOWN" &&
        a.qualifier === b.qualifier;
      const disjointKnownQualifiers =
        a.qualifier !== "UNKNOWN" &&
        b.qualifier !== "UNKNOWN" &&
        a.qualifier !== b.qualifier;
      if (disjointKnownQualifiers) continue;

      const tol = paramTolMap[a.paramKey] ?? 0.25;
      const diff = Math.abs(a.numericValue! - b.numericValue!);
      if (diff > tol) {
        const pairKey = [a.candidateKey, b.candidateKey].sort().join("|");
        findings.push({
          ruleCode: "XDOC-PARAM-001",
          ruleVersion: CROSS_DOC_RULE_SET_VERSION,
          domainCategory: "TECHNICAL_PARAMETER",
          severityDomain: "ENGINEERING_COMPARISON",
          classification: sameQualifier ? "CONFIRMED_DISCREPANCY" : "POTENTIAL_DISCREPANCY",
          severity: sameQualifier ? "HIGH" : "MEDIUM",
          verificationStatus: sameQualifier ? "VERIFIED" : "NEEDS_REVIEW",
          title: `Technical parameter "${a.paramKey}" mismatch: ${a.locationLabel} (${a.numericValue} ${a.unit ?? ""}) vs ${b.locationLabel} (${b.numericValue} ${b.unit ?? ""})`,
          explanation: `${a.locationLabel} reports ${a.paramKey} (${a.qualifier}) = ${a.numericValue} ${a.unit ?? ""} ("${a.rawValue}"), whereas ${b.locationLabel} reports (${b.qualifier}) = ${b.numericValue} ${b.unit ?? ""} ("${b.rawValue}").`,
          expectedValue: `${a.numericValue} ${a.unit ?? ""}`.trim(),
          actualValue: `${b.numericValue} ${b.unit ?? ""}`.trim(),
          differenceValue: `${diff.toFixed(2)} ${a.unit ?? ""}`.trim(),
          toleranceApplied: `±${tol} ${a.unit ?? ""}`.trim(),
          recommendedAction: "Verify whether both sources refer to the same project stage (existing vs proposed) and reconcile the parameter value.",
          dedupKey: `XDOC-PARAM-001:${a.paramKey}:${pairKey}`,
          evidenceLinks: [
            { candidateKey: a.candidateKey, role: "PRIMARY" },
            { candidateKey: b.candidateKey, role: "COUNTERPART" },
          ],
        });
      }
    }
  }

  return findings;
}
