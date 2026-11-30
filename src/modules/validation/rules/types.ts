import type { DeclarativeRuleExpression } from "@/modules/validation/schemas";
import type {
  FindingSeverity,
  ProjectValidationInputs,
  RuleVerificationStatus,
  StandardBody,
  ValidationCheckCategory,
  ValidationFindingCandidate,
  ValidationToleranceConfig,
} from "@/modules/validation/types";

export interface EngineeringRuleDefinition {
  ruleCode: string;
  standardBody: StandardBody;
  standardName: string;
  standardEdition: string | null;
  clauseRef: string;
  title: string;
  description: string;
  checkCategory: ValidationCheckCategory;
  severity: FindingSeverity;
  applicability: string[];
  requiredFields: string[];
  formulaDescription: string;
  sourceReference: string;
  verificationStatus: RuleVerificationStatus;
  isBuiltin: boolean;
  isActive: boolean;
  declarativeExpression: DeclarativeRuleExpression | null;
}

export interface RuleEvaluationContext {
  inputs: ProjectValidationInputs;
  tolerances: ValidationToleranceConfig;
}

export type BuiltinRuleEvaluator = (
  ctx: RuleEvaluationContext
) => ValidationFindingCandidate[];
