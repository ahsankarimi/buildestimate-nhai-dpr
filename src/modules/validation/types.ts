import type {
  FINDING_REVIEW_ACTIONS,
  FINDING_SEVERITIES,
  FINDING_STATUSES,
  RULE_SEVERITIES,
  RULE_VERIFICATION_STATUSES,
  STANDARD_BODIES,
  VALIDATION_CHECK_CATEGORIES,
  VALIDATION_JOB_STATUSES,
  VALIDATION_OUTCOME_STATUSES,
} from "@/db/schema/validation";

export type StandardBody = (typeof STANDARD_BODIES)[number];
export type RuleSeverity = (typeof RULE_SEVERITIES)[number];
export type FindingLegacyStatus = (typeof FINDING_STATUSES)[number];
export type ValidationJobStatus = (typeof VALIDATION_JOB_STATUSES)[number];
export type ValidationCheckCategory = (typeof VALIDATION_CHECK_CATEGORIES)[number];
export type ValidationOutcomeStatus = (typeof VALIDATION_OUTCOME_STATUSES)[number];
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];
export type RuleVerificationStatus = (typeof RULE_VERIFICATION_STATUSES)[number];
export type FindingReviewAction = (typeof FINDING_REVIEW_ACTIONS)[number];

export interface ValidationToleranceConfig {
  /** Absolute INR tolerance allowed for Quantity * Rate = Amount checks. */
  amountAbsoluteToleranceInr: number;
  /** Relative percentage tolerance (e.g. 0.005 = 0.5%) for line item amount. */
  amountPercentTolerance: number;
  /** Absolute INR tolerance allowed for subtotal and grand total checks. */
  totalAbsoluteToleranceInr: number;
  /** Relative percentage tolerance allowed for geometric quantity comparisons. */
  quantityRelativeTolerance: number;
  /** Tolerance in days when comparing schedule dates vs duration text. */
  scheduleDurationToleranceDays: number;
}

export const DEFAULT_VALIDATION_TOLERANCE: ValidationToleranceConfig = {
  amountAbsoluteToleranceInr: 1,
  amountPercentTolerance: 0.005,
  totalAbsoluteToleranceInr: 5,
  quantityRelativeTolerance: 0.02,
  scheduleDurationToleranceDays: 2,
};

export interface ValidationCalculationEvidence {
  inputs: Record<string, unknown>;
  intermediateValues?: Record<string, unknown>;
  toleranceApplied?: Record<string, unknown>;
  notes?: string[];
}

export interface ValidationFindingCandidate {
  ruleCode: string;
  title: string;
  checkCategory: ValidationCheckCategory;
  validationStatus: ValidationOutcomeStatus;
  severity: FindingSeverity;
  explanation: string;
  expectedValue: string | null;
  actualValue: string | null;
  differenceValue: string | null;
  calculationFormula: string | null;
  calculationEvidence: ValidationCalculationEvidence | null;
  sourceDocumentId: string | null;
  sourcePageNumber: number | null;
  relatedResultIds: string[];
  suggestedAction: string | null;
  dedupKey: string;
}

export interface XlsxBoqSourceReference {
  workbookId: string;
  fileName: string;
  worksheetId: string;
  sheetName: string;
  rowNumber: number;
}

export interface ExtractedBoqValidationRow {
  id: string;
  extractionResultId: string | null;
  documentId: string | null;
  sourcePageNumber: number | null;
  itemNumber: string | null;
  morthSpecRef: string | null;
  description: string;
  unit: string | null;
  rawQuantity: string | null;
  rawRate: string | null;
  rawAmount: string | null;
  normalizedQuantity: number | null;
  normalizedRateInr: number | null;
  normalizedAmountInr: number | null;
  extractionStatus: string | null;
  xlsxSource?: XlsxBoqSourceReference | null;
}

export interface ExtractedStructureValidationRow {
  id: string;
  extractionResultId: string | null;
  documentId: string;
  sourcePageNumber: number | null;
  structureIdCode: string | null;
  chainage: string | null;
  structureType: string | null;
  spanArrangement: string | null;
  totalLength: string | null;
  carriagewayWidth: string | null;
  numberOfSpans: number | null;
  foundationType: string | null;
  otherDimensionsJson: Record<string, unknown> | null;
  extractionStatus: string | null;
}

export interface ExtractedScheduleValidationRow {
  id: string;
  extractionResultId: string | null;
  documentId: string;
  sourcePageNumber: number | null;
  activityName: string;
  durationText: string | null;
  startInfo: string | null;
  endInfo: string | null;
  dependenciesText: string | null;
  milestoneName: string | null;
  extractionStatus: string | null;
}

export interface ExtractedFactValidationRow {
  id: string;
  extractionResultId: string | null;
  documentId: string;
  sourcePageNumber: number | null;
  factCategory: string;
  factKey: string;
  factValue: string | null;
  numericValue: number | null;
  unit: string | null;
  chainageFromKm: number | null;
  chainageToKm: number | null;
  sourceQuote: string | null;
  extractionStatus: string | null;
}

export interface ProjectStandardsContext {
  projectName: string | null;
  highwayNumber: string | null;
  projectType: string | null;
  roadCategory: "4-LANE" | "2-LANE" | "UNKNOWN";
  terrain: "PLAIN_ROLLING" | "MOUNTAINOUS_STEEP" | "UNKNOWN";
  governedStandard: string | null;
  scheduleDDeviations: string[];
}

export interface ProjectValidationInputs {
  projectId: string;
  projectLengthKm: number | null;
  carriagewayWidthM: number | null;
  boqItems: ExtractedBoqValidationRow[];
  structures: ExtractedStructureValidationRow[];
  schedules: ExtractedScheduleValidationRow[];
  facts: ExtractedFactValidationRow[];
  standardsContext?: ProjectStandardsContext;
}

export interface ValidationSummaryCounts {
  totalFindings: number;
  passedCount: number;
  warningCount: number;
  failedCount: number;
  needsReviewCount: number;
  unverifiedCount: number;
  byCategory: Record<ValidationCheckCategory, number>;
  bySeverity: Record<FindingSeverity, number>;
}
