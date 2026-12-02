import type {
  CrossDocClassification,
  CrossDocDomainCategory,
  CrossDocEvidenceRole,
  CrossDocIdentityStatus,
  CrossDocJobStatus,
  CrossDocReviewAction,
  CrossDocSeverity,
  CrossDocSeverityDomain,
  CrossDocSourceKind,
  CrossDocVerificationStatus,
} from "@/db/schema/cross-doc";

export type {
  CrossDocClassification,
  CrossDocDomainCategory,
  CrossDocEvidenceRole,
  CrossDocIdentityStatus,
  CrossDocJobStatus,
  CrossDocReviewAction,
  CrossDocSeverity,
  CrossDocSeverityDomain,
  CrossDocSourceKind,
  CrossDocVerificationStatus,
};

export const CROSS_DOC_RULE_SET_VERSION = "1.0.0" as const;
export const CROSS_DOC_MAX_ROWS_PER_SHEET = 2000 as const;
export const CROSS_DOC_XLSX_BATCH_SIZE = 250 as const;
export const CROSS_DOC_MAX_EVIDENCE_ITEMS = 2500 as const;
export const CROSS_DOC_BATCH_INSERT_SIZE = 250 as const;
export const CROSS_DOC_LEASE_DURATION_MS = 60_000 as const;
export const CROSS_DOC_MAX_TX_MS = 10_000 as const;

/**
 * Application comparison tolerances (NOT engineering standards).
 */
export const CROSS_DOC_DEFAULT_BOQ_TOLERANCE_PCT = 0.005 as const; // 0.5%
export const CROSS_DOC_DEFAULT_CHAINAGE_TOLERANCE_KM = 0.1 as const; // +/- 0.1 km

export const CROSS_DOC_RULE_CODES = [
  "XDOC-META-001",
  "XDOC-META-002",
  "XDOC-QUAL-001",
  "XDOC-CH-001",
  "XDOC-BOQ-001",
  "XDOC-STR-001",
  "XDOC-PDF-001",
  "XDOC-PDF-002",
  "XDOC-PDF-003",
  "XDOC-PDF-004",
  "XDOC-SCH-001",
  "XDOC-STR-002",
  "XDOC-PARAM-001",
] as const;

export type CrossDocRuleCode = (typeof CROSS_DOC_RULE_CODES)[number];

export interface CrossDocToleranceConfig {
  boqTolerancePct: number;
  chainageToleranceKm: number;
  maxRowsPerSheet: number;
}

export interface CrossDocSourceLocation {
  sourceType: CrossDocSourceKind;
  table: string;
  recordId: string;
  documentId?: string;
  pageNumber?: number;
  evidenceSnippet?: string;
  fileName?: string;
  relativePath?: string;
  manifestFileId?: string;
  worksheetId?: string;
  sheetName?: string;
  rowNumber?: number;
  cellAddress?: string;
  presentationId?: string;
  slideNumber?: number;
  tableIndex?: number;
  rowIndex?: number;
  shapeName?: string;
  kmzDocumentId?: string;
  placemarkName?: string;
  note?: string;
}

export interface CrossDocEvidenceCandidate {
  candidateKey: string;
  sourceKind: CrossDocSourceKind;
  sourceRecordId: string;
  sourceRevision: string | null;
  sourceLocation: CrossDocSourceLocation;
  domainCategory: CrossDocDomainCategory;
  scopeKey: string;
  originalValue: string | null;
  normalizedValue: string | null;
  normalizedUnit: string | null;
  extractionStatus: string;
  provenanceHash: string;
}

export interface CrossDocSheetCoverage {
  worksheetId: string;
  workbookId: string;
  fileName: string;
  sheetName: string;
  totalRows: number;
  scannedRows: number;
  omittedRows: number;
  coverageStatus: "PARTIAL" | "COMPLETE";
}

export interface CrossDocCoverageSummary {
  xlsxSheets: CrossDocSheetCoverage[];
  pdfTotalCount: number;
  pdfParsedCount: number;
  pdfMissingCount: number;
  evidenceItemCount: number;
  evidenceItemCap: number;
  evidenceTruncated: boolean;
  kmzCorroboratingOnly: boolean;
}

export interface CrossDocIdentitySignal {
  sourceKind: CrossDocSourceKind;
  sourceLabel: string;
  sourceRecordId: string;
  candidateKey?: string;
  highwayCodes: string[];
  rawHighwayText: string | null;
  states: string[];
  rawStateText: string | null;
  isCorroboratingGeographyOnly: boolean;
  isTemplateArtifactSuspect: boolean;
  lineageNote: string;
}

export interface CrossDocIdentityMismatch {
  field: "highway_number" | "state";
  projectValue: string | null;
  artifactValue: string;
  sourceLabels: string[];
  candidateKeys: string[];
}

export interface CrossDocTemplateArtifactSignal {
  detectedCode: string;
  rawText: string;
  sourceLabel: string;
  sourceRecordId: string;
  candidateKey?: string;
}

export interface CrossDocCorroboratingGeographySignal {
  sourceLabel: string;
  sourceRecordId: string;
  note: string;
}

export interface CrossDocIdentityResolution {
  identityStatus: CrossDocIdentityStatus;
  resolvedHighwayCode: string | null;
  projectHighwayCode: string | null;
  projectState: string | null;
  artifactConsensusHighwayCode: string | null;
  artifactConsensusState: string | null;
  engineeringComparisonBlocked: boolean;
  blockReason: string | null;
  lineageClassification:
    | "UNVERIFIED_CORROBORATION_UNKNOWN_LINEAGE"
    | "PROJECT_MATCHED"
    | "UNRESOLVED";
  confirmedDbArtifactMismatches: CrossDocIdentityMismatch[];
  potentialTemplateArtifacts: CrossDocTemplateArtifactSignal[];
  corroboratingGeographySignals: CrossDocCorroboratingGeographySignal[];
}

export interface CrossDocFindingEvidenceLinkCandidate {
  candidateKey: string;
  role: CrossDocEvidenceRole;
}

export interface CrossDocFindingCandidate {
  ruleCode: CrossDocRuleCode;
  ruleVersion: string;
  domainCategory: CrossDocDomainCategory;
  severityDomain: CrossDocSeverityDomain;
  classification: CrossDocClassification;
  severity: CrossDocSeverity;
  verificationStatus: CrossDocVerificationStatus;
  title: string;
  explanation: string;
  expectedValue: string | null;
  actualValue: string | null;
  differenceValue: string | null;
  toleranceApplied: string | null;
  recommendedAction: string | null;
  dedupKey: string;
  evidenceLinks: CrossDocFindingEvidenceLinkCandidate[];
}

export interface CrossDocJobResult {
  jobId: string;
  projectId: string;
  status: CrossDocJobStatus;
  identityStatus: CrossDocIdentityStatus;
  resolvedHighwayCode: string | null;
  inputSnapshotHash: string;
  ruleSetVersion: string;
  cached: boolean;
  totalFindings: number;
  confirmedCount: number;
  potentialCount: number;
  missingEvidenceCount: number;
  uncertaintyCount: number;
  coverageSummary: CrossDocCoverageSummary;
  txDurationMs: number | null;
  startedAt: string | null;
  completedAt: string | null;
}

