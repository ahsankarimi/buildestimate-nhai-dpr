import type { KmzAdapterResult } from "./adapters/kmz-adapter";
import type { ManifestAdapterResult } from "./adapters/manifest-adapter";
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

  return findings;
}
