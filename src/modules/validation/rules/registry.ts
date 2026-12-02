import {
  declarativeRuleExpressionSchema,
  type DeclarativeRuleExpression,
} from "@/modules/validation/schemas";
import type {
  FindingSeverity,
  ProjectValidationInputs,
  RuleSeverity,
  StandardBody,
  ValidationFindingCandidate,
} from "@/modules/validation/types";
import type { EngineeringRuleDefinition } from "./types";

/**
 * Built-in rule definitions.
 *
 * Strict integrity policy:
 * - Only deterministic mathematical, geometric, and scheduling consistency rules
 *   are marked VERIFIED (`standardBody: "DETERMINISTIC"`).
 * - External code standards (IRC, MoRTH, BIS, NHAI) without verified local
 *   standard specification text & numeric limits MUST remain marked UNVERIFIED
 *   and are never allowed to emit PASS or FAIL compliance verdicts.
 */
export const BUILTIN_ENGINEERING_RULES: EngineeringRuleDefinition[] = [
  {
    ruleCode: "DET-BOQ-001",
    standardBody: "DETERMINISTIC",
    standardName: "Deterministic BOQ Arithmetic",
    standardEdition: "v1.0",
    clauseRef: "Arithmetic Identity: Amount = Quantity × Rate",
    title: "BOQ Line-Item Amount Multiplication Verification",
    description:
      "Verifies that each BOQ line item amount equals Quantity × Rate within configured absolute and relative rounding tolerances.",
    checkCategory: "BOQ",
    severity: "HIGH",
    applicability: ["All extracted BOQ line items where Quantity, Rate, and Amount are present."],
    requiredFields: ["normalizedQuantity", "normalizedRateInr", "normalizedAmountInr"],
    formulaDescription: "Expected Amount = Quantity × Rate; |Actual Amount - Expected Amount| <= max(absTol, pctTol × Expected Amount)",
    sourceReference: "Deterministic engineering arithmetic verification (internal rule)",
    verificationStatus: "VERIFIED",
    isBuiltin: true,
    isActive: true,
    declarativeExpression: null,
  },
  {
    ruleCode: "DET-BOQ-002",
    standardBody: "DETERMINISTIC",
    standardName: "Deterministic BOQ Completeness",
    standardEdition: "v1.0",
    clauseRef: "BOQ Line-Item Field Completeness",
    title: "BOQ Missing Quantity, Rate, Unit, or Amount Detection",
    description:
      "Flags extracted BOQ items missing quantity, unit, rate, or amount so engineers can review incomplete bill entries.",
    checkCategory: "BOQ",
    severity: "HIGH",
    applicability: ["All non-header extracted BOQ line items."],
    requiredFields: ["unit", "normalizedQuantity", "normalizedRateInr", "normalizedAmountInr"],
    formulaDescription: "Check unit != empty and Quantity, Rate, Amount are present finite numbers",
    sourceReference: "Deterministic BOQ completeness check (internal rule)",
    verificationStatus: "VERIFIED",
    isBuiltin: true,
    isActive: true,
    declarativeExpression: null,
  },
  {
    ruleCode: "DET-BOQ-003",
    standardBody: "DETERMINISTIC",
    standardName: "Deterministic BOQ Validity",
    standardEdition: "v1.0",
    clauseRef: "Non-negative Finite Numeric Domain",
    title: "BOQ Negative or Invalid Numeric Value Detection",
    description:
      "Detects negative quantities, negative rates, negative amounts, or unparseable raw numeric tokens in BOQ items.",
    checkCategory: "BOQ",
    severity: "CRITICAL",
    applicability: ["All extracted BOQ line items."],
    requiredFields: ["rawQuantity", "rawRate", "rawAmount"],
    formulaDescription: "Quantity >= 0, Rate >= 0, Amount >= 0, and raw strings parse cleanly when provided",
    sourceReference: "Deterministic numeric domain validation (internal rule)",
    verificationStatus: "VERIFIED",
    isBuiltin: true,
    isActive: true,
    declarativeExpression: null,
  },
  {
    ruleCode: "DET-BOQ-004",
    standardBody: "DETERMINISTIC",
    standardName: "Deterministic BOQ Unit Consistency",
    standardEdition: "v1.0",
    clauseRef: "Unit Normalization & Alias Consistency",
    title: "BOQ Unit Standardization and Consistency Verification",
    description:
      "Checks whether BOQ units are recognized standard civil units and flags conflicting or non-standard unit labels for similar item series.",
    checkCategory: "BOQ",
    severity: "MEDIUM",
    applicability: ["All extracted BOQ line items with a unit string."],
    requiredFields: ["unit", "description"],
    formulaDescription: "Normalize unit token (cum/m3, sqm/m2, rmt/m, mt/t, kg, nos) and check domain compatibility",
    sourceReference: "Deterministic civil unit taxonomy (internal rule)",
    verificationStatus: "VERIFIED",
    isBuiltin: true,
    isActive: true,
    declarativeExpression: null,
  },
  {
    ruleCode: "DET-BOQ-005",
    standardBody: "DETERMINISTIC",
    standardName: "Deterministic BOQ Aggregation",
    standardEdition: "v1.0",
    clauseRef: "Summation Identity: Total = Σ(Line Amounts)",
    title: "BOQ Subtotal and Grand Total Summation Verification",
    description:
      "Compares summed BOQ line-item amounts against extracted subtotal and grand total rows or project cost facts.",
    checkCategory: "BOQ",
    severity: "HIGH",
    applicability: ["Projects with BOQ line items and extracted subtotal/grand total rows or cost facts."],
    requiredFields: ["normalizedAmountInr", "itemNumber"],
    formulaDescription: "Expected Total = Σ(Line Item Amounts); |Reported Total - Expected Total| <= totalAbsoluteToleranceInr",
    sourceReference: "Deterministic summation arithmetic (internal rule)",
    verificationStatus: "VERIFIED",
    isBuiltin: true,
    isActive: true,
    declarativeExpression: null,
  },
  {
    ruleCode: "DET-BOQ-006",
    standardBody: "DETERMINISTIC",
    standardName: "Deterministic BOQ Uniqueness",
    standardEdition: "v1.0",
    clauseRef: "BOQ Item Number Uniqueness",
    title: "BOQ Duplicate Item Number Detection",
    description:
      "Flags repeated BOQ item numbers across regular bill items so engineers can verify double-counting or multi-part extraction.",
    checkCategory: "BOQ",
    severity: "MEDIUM",
    applicability: ["All regular extracted BOQ line items with a non-empty itemNumber."],
    requiredFields: ["itemNumber", "description"],
    formulaDescription: "Count(BOQ Item Number) == 1 across regular bill rows",
    sourceReference: "Deterministic BOQ item uniqueness check (internal rule)",
    verificationStatus: "VERIFIED",
    isBuiltin: true,
    isActive: true,
    declarativeExpression: null,
  },
  {
    ruleCode: "DET-QTY-001",
    standardBody: "DETERMINISTIC",
    standardName: "Deterministic Chainage Geometry",
    standardEdition: "v1.0",
    clauseRef: "Linear Length = Chainage_To - Chainage_From",
    title: "Project Chainage Span vs Reported Length Verification",
    description:
      "Verifies project length (km) against extracted start and end chainages when both boundaries are available.",
    checkCategory: "QUANTITY",
    severity: "HIGH",
    applicability: ["Projects with start/end chainage facts and reported project length."],
    requiredFields: ["chainageFromKm", "chainageToKm", "projectLengthKm"],
    formulaDescription: "Computed Length (km) = |To_km - From_km|",
    sourceReference: "Deterministic linear geometry (internal rule)",
    verificationStatus: "VERIFIED",
    isBuiltin: true,
    isActive: true,
    declarativeExpression: null,
  },
  {
    ruleCode: "DET-QTY-002",
    standardBody: "DETERMINISTIC",
    standardName: "Deterministic Bridge Span Geometry",
    standardEdition: "v1.0",
    clauseRef: "Bridge Length = Σ(Span Lengths)",
    title: "Structure Span Arrangement vs Reported Total Length Verification",
    description:
      "Verifies bridge/flyover total length against span arrangement expressions such as '3 x 25m' or '2x15 + 1x30' when dimensions exist.",
    checkCategory: "QUANTITY",
    severity: "MEDIUM",
    applicability: ["Extracted structures with spanArrangement and totalLength."],
    requiredFields: ["spanArrangement", "totalLength"],
    formulaDescription: "Computed Length (m) = Σ(numberOfSpans_i × spanLength_i)",
    sourceReference: "Deterministic structural geometry (internal rule)",
    verificationStatus: "VERIFIED",
    isBuiltin: true,
    isActive: true,
    declarativeExpression: null,
  },
  {
    ruleCode: "DET-QTY-003",
    standardBody: "DETERMINISTIC",
    standardName: "Deterministic Geometric Quantity Check",
    standardEdition: "v1.0",
    clauseRef: "Euclidean Length / Area / Volume / Count Checks",
    title: "Geometric Length, Area, Volume, and Count Consistency Verification",
    description:
      "Validates extracted Length, Area (L × W), Volume (L × W × H/T), and Count quantities strictly when explicit source dimensions exist; marks insufficient inputs as NEEDS_REVIEW.",
    checkCategory: "QUANTITY",
    severity: "MEDIUM",
    applicability: ["Structures, pavement facts, or BOQ items accompanied by explicit dimensions in source facts."],
    requiredFields: ["dimensions", "reportedQuantity"],
    formulaDescription: "Area = L × W; Volume = L × W × Depth; Length = Ch_end - Ch_start; Count = Σ(Span/Unit counts)",
    sourceReference: "Deterministic Euclidean geometry (internal rule)",
    verificationStatus: "VERIFIED",
    isBuiltin: true,
    isActive: true,
    declarativeExpression: null,
  },
  {
    ruleCode: "DET-SCH-001",
    standardBody: "DETERMINISTIC",
    standardName: "Deterministic Schedule Integrity",
    standardEdition: "v1.0",
    clauseRef: "Calendar / Duration Ordering & Bounds",
    title: "Schedule Activity Dates and Duration Validity Verification",
    description:
      "Checks start/end ordering, negative or zero durations, invalid date formats, and duration consistency against stated start/end bounds.",
    checkCategory: "SCHEDULE",
    severity: "HIGH",
    applicability: ["All extracted technical schedule activities."],
    requiredFields: ["activityName", "startInfo", "endInfo", "durationText"],
    formulaDescription: "End >= Start and Duration > 0; |ReportedDurationDays - ComputedSpanDays| <= tolerance",
    sourceReference: "Deterministic calendar & CPM schedule logic (internal rule)",
    verificationStatus: "VERIFIED",
    isBuiltin: true,
    isActive: true,
    declarativeExpression: null,
  },
  {
    ruleCode: "DET-SCH-002",
    standardBody: "DETERMINISTIC",
    standardName: "Deterministic Schedule Network",
    standardEdition: "v1.0",
    clauseRef: "DAG Dependency & Milestone Ordering",
    title: "Schedule Dependency Graph, Cycle, and Milestone Consistency Verification",
    description:
      "Validates referenced predecessors, detects cyclic dependencies and milestone inversions, and distinguishes optional missing dependencies (NEEDS_REVIEW/INFO) from hard errors.",
    checkCategory: "SCHEDULE",
    severity: "HIGH",
    applicability: ["Extracted schedule activities with dependencies or milestones."],
    requiredFields: ["activityName", "dependenciesText", "milestoneName"],
    formulaDescription: "Dependency graph is acyclic (DAG); successor Start >= predecessor End when both dates exist",
    sourceReference: "Deterministic CPM dependency graph validation (internal rule)",
    verificationStatus: "VERIFIED",
    isBuiltin: true,
    isActive: true,
    declarativeExpression: null,
  },
  {
    ruleCode: "STD-IRC-SP84-UNVERIFIED",
    standardBody: "IRC",
    standardName: "IRC:SP:84 (Manual of Specifications & Standards for Four Laning of Highways)",
    standardEdition: "Unverified local threshold",
    clauseRef: "Clause text not loaded locally (Pending Verification)",
    title: "4-Lane Highway Geometric & Cross-Sectional Compliance Check",
    description:
      "Placeholder standard rule for highway cross-section and lane/shoulder geometry compliance. Marked UNVERIFIED until exact IRC:SP:84 clause text and edition thresholds are curated and verified by an engineer.",
    checkCategory: "RULE_CHECK",
    severity: "INFO",
    applicability: ["Highway DPR projects specifying 4-lane cross-sections."],
    requiredFields: ["carriagewayWidthM", "projectLengthKm"],
    formulaDescription: "Blocked: Exact IRC clause limits not verified in local standard library",
    sourceReference: "IRC:SP:84 official publication (requires manual engineer verification before activation)",
    verificationStatus: "UNVERIFIED",
    isBuiltin: true,
    isActive: true,
    declarativeExpression: null,
  },
  {
    ruleCode: "STD-MORTH-5REV-UNVERIFIED",
    standardBody: "MORTH",
    standardName: "MoRTH Specifications for Road and Bridge Works",
    standardEdition: "5th Revision (Clause verification pending)",
    clauseRef: "Clause text not loaded locally (Pending Verification)",
    title: "MoRTH Specification Reference & Material Clause Verification",
    description:
      "Placeholder rule to verify BOQ MoRTH specification references against official clause applicability. Marked UNVERIFIED to prevent fabricated standard interpretations.",
    checkCategory: "RULE_CHECK",
    severity: "INFO",
    applicability: ["BOQ line items referencing MoRTH technical clauses."],
    requiredFields: ["morthSpecRef", "description"],
    formulaDescription: "Blocked: Official MoRTH clause applicability matrix not verified locally",
    sourceReference: "MoRTH 5th Revision specification manual (requires manual engineer verification before activation)",
    verificationStatus: "UNVERIFIED",
    isBuiltin: true,
    isActive: true,
    declarativeExpression: null,
  },
];

export function severityToLegacySeverity(severity: FindingSeverity): RuleSeverity {
  switch (severity) {
    case "CRITICAL":
      return "CRITICAL";
    case "HIGH":
      return "MAJOR";
    case "MEDIUM":
      return "MINOR";
    case "LOW":
    case "INFO":
      return "ADVISORY";
  }
}

export function legacySeverityToFindingSeverity(severity: string): FindingSeverity {
  switch (severity) {
    case "CRITICAL":
      return "CRITICAL";
    case "MAJOR":
      return "HIGH";
    case "MINOR":
      return "MEDIUM";
    case "ADVISORY":
      return "INFO";
    case "HIGH":
    case "MEDIUM":
    case "LOW":
    case "INFO":
      return severity;
    default:
      return "MEDIUM";
  }
}

interface TargetRecord {
  id: string | null;
  documentId: string | null;
  sourcePageNumber: number | null;
  label: string;
  fields: Record<string, unknown>;
}

function getRecordsForScope(
  scope: DeclarativeRuleExpression["targetScope"],
  inputs: ProjectValidationInputs
): TargetRecord[] {
  switch (scope) {
    case "PROJECT": {
      const nonXlsxBoqCount = inputs.boqItems.filter((b) => !b.xlsxSource).length;
      return [
        {
          id: inputs.projectId,
          documentId: null,
          sourcePageNumber: null,
          label: `Project ${inputs.projectId}`,
          fields: {
            projectId: inputs.projectId,
            projectLengthKm: inputs.projectLengthKm,
            carriagewayWidthM: inputs.carriagewayWidthM,
            boqCount: nonXlsxBoqCount,
            structureCount: inputs.structures.length,
            scheduleCount: inputs.schedules.length,
            factCount: inputs.facts.length,
          },
        },
      ];
    }
    case "BOQ_ITEM":
      return inputs.boqItems
        .filter((item) => !item.xlsxSource)
        .map((item) => ({
          id: item.extractionResultId ?? item.id,
          documentId: item.documentId,
          sourcePageNumber: item.sourcePageNumber,
          label: item.itemNumber
            ? `BOQ Item ${item.itemNumber}`
            : item.description.slice(0, 60),
          fields: {
            ...item,
          },
        }));
    case "STRUCTURE":
      return inputs.structures.map((s) => ({
        id: s.extractionResultId ?? s.id,
        documentId: s.documentId,
        sourcePageNumber: s.sourcePageNumber,
        label: s.structureIdCode
          ? `${s.structureType ?? "Structure"} (${s.structureIdCode})`
          : (s.structureType ?? "Structure"),
        fields: {
          ...s,
        },
      }));
    case "SCHEDULE":
      return inputs.schedules.map((sch) => ({
        id: sch.extractionResultId ?? sch.id,
        documentId: sch.documentId,
        sourcePageNumber: sch.sourcePageNumber,
        label: sch.activityName,
        fields: {
          ...sch,
        },
      }));
    case "FACT":
      return inputs.facts.map((fact) => ({
        id: fact.extractionResultId ?? fact.id,
        documentId: fact.documentId,
        sourcePageNumber: fact.sourcePageNumber,
        label: `${fact.factCategory}:${fact.factKey}`,
        fields: {
          ...fact,
        },
      }));
  }
}

function safeReadField(fields: Record<string, unknown>, fieldName: string): unknown {
  if (fieldName === "__proto__" || fieldName === "constructor" || fieldName === "prototype") {
    return undefined;
  }
  return Object.hasOwn(fields, fieldName) ? fields[fieldName] : undefined;
}

function matchesApplicability(
  record: TargetRecord,
  applicability: DeclarativeRuleExpression["applicability"]
): boolean {
  if (!applicability) {
    return true;
  }
  const val = safeReadField(record.fields, applicability.field);
  if (val === undefined || val === null) {
    return false;
  }
  switch (applicability.operator) {
    case "EXISTS":
      return typeof val === "string" ? val.trim().length > 0 : true;
    case "EQUALS":
      return String(val).toLowerCase() === String(applicability.value ?? "").toLowerCase();
    case "CONTAINS":
      return String(val).toLowerCase().includes(String(applicability.value ?? "").toLowerCase());
    case "GT":
      return typeof val === "number" && typeof applicability.value === "number" && val > applicability.value;
    case "GTE":
      return typeof val === "number" && typeof applicability.value === "number" && val >= applicability.value;
    case "LT":
      return typeof val === "number" && typeof applicability.value === "number" && val < applicability.value;
    case "LTE":
      return typeof val === "number" && typeof applicability.value === "number" && val <= applicability.value;
  }
}

function evaluateCheckCondition(
  left: unknown,
  check: DeclarativeRuleExpression["check"]
): { passed: boolean; expectedText: string } {
  const right = check.rightValue;

  // For every operator except NOT_EMPTY, a null/undefined left value must never
  // silently PASS. String(null) === "null" !== "0" would make NEQ pass on null,
  // which is incorrect — the field simply has no value.
  if (check.operator !== "NOT_EMPTY" && (left === null || left === undefined)) {
    return {
      passed: false,
      expectedText:
        check.operator === "NEQ"
          ? `!= ${String(right)} (actual: missing/null)`
          : `${check.operator} ${String(right ?? "")} (actual: missing/null)`,
    };
  }

  switch (check.operator) {
    case "NOT_EMPTY": {
      const ok =
        left !== null &&
        left !== undefined &&
        (typeof left !== "string" || left.trim().length > 0);
      return { passed: ok, expectedText: "Non-empty value" };
    }
    case "EQ":
      if (right === undefined) {
        return { passed: false, expectedText: "== <missing comparison value>" };
      }
      return {
        passed: String(left) === String(right),
        expectedText: `== ${String(right)}`,
      };
    case "NEQ":
      if (right === undefined) {
        return { passed: false, expectedText: "!= <missing comparison value>" };
      }
      return {
        passed: String(left) !== String(right),
        expectedText: `!= ${String(right)}`,
      };
    case "GT":
      return {
        passed:
          typeof left === "number" &&
          Number.isFinite(left) &&
          typeof right === "number" &&
          Number.isFinite(right) &&
          left > right,
        expectedText: `> ${String(right)}`,
      };
    case "GTE":
      return {
        passed:
          typeof left === "number" &&
          Number.isFinite(left) &&
          typeof right === "number" &&
          Number.isFinite(right) &&
          left >= right,
        expectedText: `>= ${String(right)}`,
      };
    case "LT":
      return {
        passed:
          typeof left === "number" &&
          Number.isFinite(left) &&
          typeof right === "number" &&
          Number.isFinite(right) &&
          left < right,
        expectedText: `< ${String(right)}`,
      };
    case "LTE":
      return {
        passed:
          typeof left === "number" &&
          Number.isFinite(left) &&
          typeof right === "number" &&
          Number.isFinite(right) &&
          left <= right,
        expectedText: `<= ${String(right)}`,
      };
    case "BETWEEN": {
      if (
        typeof right !== "number" ||
        typeof check.maxValue !== "number" ||
        !Number.isFinite(right) ||
        !Number.isFinite(check.maxValue) ||
        right > check.maxValue
      ) {
        return {
          passed: false,
          expectedText: "Invalid numeric BETWEEN bounds",
        };
      }
      return {
        passed:
          typeof left === "number" &&
          Number.isFinite(left) &&
          left >= right &&
          left <= check.maxValue,
        expectedText: `Between ${right} and ${check.maxValue}`,
      };
    }
  }
}

/**
 * Evaluates a declarative rule stored in `standard_rules` or built-in registry.
 *
 * CRITICAL GUARANTEE:
 * If `rule.verificationStatus !== "VERIFIED"`, this evaluator NEVER emits PASS or FAIL.
 * It emits `UNVERIFIED` with clear attribution and source reference requirements.
 */
export function evaluateRuleDefinition(
  rule: EngineeringRuleDefinition,
  inputs: ProjectValidationInputs
): ValidationFindingCandidate[] {
  if (!rule.isActive) {
    return [];
  }

  if (rule.verificationStatus !== "VERIFIED") {
    return [
      {
        ruleCode: rule.ruleCode,
        title: `${rule.title} (Rule Unverified)`,
        checkCategory: "RULE_CHECK",
        validationStatus: "UNVERIFIED",
        severity: "INFO",
        explanation:
          `Rule ${rule.ruleCode} (${rule.standardName}, ${rule.clauseRef}) is marked UNVERIFIED. ` +
          `Compliance verdict (PASS/FAIL) is intentionally withheld until the official standard clause and limits are verified.`,
        expectedValue: `Verified standard source (${rule.sourceReference})`,
        actualValue: "UNVERIFIED",
        differenceValue: null,
        calculationFormula: rule.formulaDescription,
        calculationEvidence: {
          inputs: {
            standardBody: rule.standardBody,
            standardName: rule.standardName,
            standardEdition: rule.standardEdition,
            clauseRef: rule.clauseRef,
            verificationStatus: rule.verificationStatus,
          },
          notes: [
            "No official IRC/MoRTH/BIS/NHAI clause limits were fabricated or enforced.",
            `Required fields if verified: ${rule.requiredFields.join(", ")}`,
          ],
        },
        sourceDocumentId: null,
        sourcePageNumber: null,
        relatedResultIds: [],
        suggestedAction: `Verify official clause text from ${rule.sourceReference} and update rule status to VERIFIED before enforcement.`,
        dedupKey: `rule:${rule.ruleCode}:unverified`,
      },
    ];
  }

  const rawExpr = rule.declarativeExpression;
  if (!rawExpr) {
    return [];
  }

  // Consistently enforce declarative schema invariants at evaluation time so
  // malformed persisted rules can never be evaluated as valid PASS/FAIL rules.
  const exprParsed = declarativeRuleExpressionSchema.safeParse(rawExpr);
  if (!exprParsed.success) {
    return [
      {
        ruleCode: rule.ruleCode,
        title: `${rule.title} (Invalid Rule Expression)`,
        checkCategory: "RULE_CHECK",
        validationStatus: "NEEDS_REVIEW",
        severity: "MEDIUM",
        explanation: `Rule ${rule.ruleCode} has an invalid declarative expression (${exprParsed.error.issues[0]?.message ?? "schema check failed"}) and cannot be evaluated.`,
        expectedValue: "Valid declarative rule expression",
        actualValue: "Invalid expression",
        differenceValue: null,
        calculationFormula: rule.formulaDescription,
        calculationEvidence: {
          inputs: { ruleCode: rule.ruleCode },
          notes: exprParsed.error.issues.map((i) => i.message),
        },
        sourceDocumentId: null,
        sourcePageNumber: null,
        relatedResultIds: [],
        suggestedAction: "Correct or deactivate this custom rule definition.",
        dedupKey: `rule:${rule.ruleCode}:invalid-expression`,
      },
    ];
  }
  const expr = exprParsed.data;

  const records = getRecordsForScope(expr.targetScope, inputs).filter((r) =>
    matchesApplicability(r, expr.applicability)
  );

  if (records.length === 0) {
    return [
      {
        ruleCode: rule.ruleCode,
        title: `${rule.title} — Insufficient Applicable Data`,
        checkCategory: "RULE_CHECK",
        validationStatus: "NEEDS_REVIEW",
        severity: "INFO",
        explanation: `No ${expr.targetScope} records matched applicability for verified rule ${rule.ruleCode}.`,
        expectedValue: `Applicable ${expr.targetScope} record with fields: ${rule.requiredFields.join(", ")}`,
        actualValue: "0 matching records",
        differenceValue: null,
        calculationFormula: expr.check.formulaLabel,
        calculationEvidence: {
          inputs: {
            targetScope: expr.targetScope,
            applicability: expr.applicability ?? null,
          },
        },
        sourceDocumentId: null,
        sourcePageNumber: null,
        relatedResultIds: [],
        suggestedAction: "Upload or extract relevant DPR data if this rule applies to the project.",
        dedupKey: `rule:${rule.ruleCode}:no-records`,
      },
    ];
  }

  const findings: ValidationFindingCandidate[] = [];
  for (const record of records) {
    const missingRequired = expr.requiredFields.filter((f) => {
      const val = safeReadField(record.fields, f);
      return val === null || val === undefined || (typeof val === "string" && val.trim().length === 0);
    });

    const targetKey = record.id ?? record.label;

    if (missingRequired.length > 0) {
      findings.push({
        ruleCode: rule.ruleCode,
        title: `${rule.title} — Missing Required Fields (${record.label})`,
        checkCategory: "RULE_CHECK",
        validationStatus: "NEEDS_REVIEW",
        severity: "LOW",
        explanation: `Cannot evaluate verified rule ${rule.ruleCode} for ${record.label}; missing required field(s): ${missingRequired.join(", ")}.`,
        expectedValue: `Present values for: ${missingRequired.join(", ")}`,
        actualValue: `Missing: ${missingRequired.join(", ")}`,
        differenceValue: null,
        calculationFormula: expr.check.formulaLabel,
        calculationEvidence: {
          inputs: record.fields,
          notes: [`Missing required fields: ${missingRequired.join(", ")}`],
        },
        sourceDocumentId: record.documentId,
        sourcePageNumber: record.sourcePageNumber,
        relatedResultIds: record.id ? [record.id] : [],
        suggestedAction: `Provide extracted or verified values for ${missingRequired.join(", ")}.`,
        dedupKey: `rule:${rule.ruleCode}:${targetKey}:missing`,
      });
      continue;
    }

    const leftVal = safeReadField(record.fields, expr.check.leftField);
    if (expr.check.operator !== "NOT_EMPTY" && (leftVal === null || leftVal === undefined)) {
      findings.push({
        ruleCode: rule.ruleCode,
        title: `${rule.title} — Missing Target Field (${record.label})`,
        checkCategory: "RULE_CHECK",
        validationStatus: "NEEDS_REVIEW",
        severity: "LOW",
        explanation: `Cannot evaluate verified rule ${rule.ruleCode} (${rule.clauseRef}) for ${record.label} because "${expr.check.leftField}" is missing/null.`,
        expectedValue: `Non-null value for ${expr.check.leftField}`,
        actualValue: "null / missing",
        differenceValue: null,
        calculationFormula: expr.check.formulaLabel,
        calculationEvidence: {
          inputs: {
            targetLabel: record.label,
            [expr.check.leftField]: leftVal ?? null,
          },
          notes: [`Target field "${expr.check.leftField}" is null/missing; never passes ${expr.check.operator}.`],
        },
        sourceDocumentId: record.documentId,
        sourcePageNumber: record.sourcePageNumber,
        relatedResultIds: record.id ? [record.id] : [],
        suggestedAction: `Provide an extracted or verified value for ${expr.check.leftField}.`,
        dedupKey: `rule:${rule.ruleCode}:${targetKey}:null-left`,
      });
      continue;
    }

    const checkOutcome = evaluateCheckCondition(leftVal, expr.check);
    findings.push({
      ruleCode: rule.ruleCode,
      title: `${rule.title} (${record.label})`,
      checkCategory: "RULE_CHECK",
      validationStatus: checkOutcome.passed ? "PASS" : "FAIL",
      severity: checkOutcome.passed ? "INFO" : rule.severity,
      explanation: checkOutcome.passed
        ? `Verified rule ${rule.ruleCode} (${rule.clauseRef}) passed for ${record.label}: ${expr.check.leftField} = ${String(leftVal)} satisfies ${checkOutcome.expectedText}.`
        : `Verified rule ${rule.ruleCode} (${rule.clauseRef}) failed for ${record.label}: ${expr.check.leftField} = ${String(leftVal)}, expected ${checkOutcome.expectedText}.`,
      expectedValue: checkOutcome.expectedText,
      actualValue: String(leftVal),
      differenceValue:
        !checkOutcome.passed &&
        typeof leftVal === "number" &&
        typeof expr.check.rightValue === "number"
          ? String(Number((leftVal - expr.check.rightValue).toFixed(4)))
          : "0",
      calculationFormula: expr.check.formulaLabel,
      calculationEvidence: {
        inputs: {
          targetLabel: record.label,
          [expr.check.leftField]: leftVal,
        },
      },
      sourceDocumentId: record.documentId,
      sourcePageNumber: record.sourcePageNumber,
      relatedResultIds: record.id ? [record.id] : [],
      suggestedAction: checkOutcome.passed
        ? null
        : `Review ${record.label} against ${rule.standardName} (${rule.clauseRef}).`,
      dedupKey: `rule:${rule.ruleCode}:${targetKey}`,
    });
  }

  return findings;
}

export function normalizeStandardBody(value: string): StandardBody {
  const upper = value.toUpperCase();
  if (
    upper === "IRC" ||
    upper === "MORTH" ||
    upper === "NHAI" ||
    upper === "BIS" ||
    upper === "MOEF" ||
    upper === "DETERMINISTIC"
  ) {
    return upper;
  }
  return "DETERMINISTIC";
}
