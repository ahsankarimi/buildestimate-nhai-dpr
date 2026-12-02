import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { AppDatabase } from "@/db/index";
import {
  auditLogs,
  documents,
  extractedBoqItems,
  extractedFacts,
  extractedSchedules,
  extractedStructures,
  extractionResults,
  pages,
  projects,
  standardRules,
  validationFindingReviews,
  validationFindings,
  validationJobs,
} from "@/db/schema";
import { ValidationHttpError } from "@/modules/validation/http-errors";
import {
  BUILTIN_ENGINEERING_RULES,
  evaluateRuleDefinition,
  legacySeverityToFindingSeverity,
  severityToLegacySeverity,
} from "@/modules/validation/rules/registry";
import type { EngineeringRuleDefinition } from "@/modules/validation/rules/types";
import {
  createCustomRuleSchema,
  declarativeRuleExpressionSchema,
  type CreateCustomRuleRequest,
  type ListFindingsQuery,
  type ReviewFindingRequest,
  type RunValidationRequest,
} from "@/modules/validation/schemas";
import {
  DEFAULT_VALIDATION_TOLERANCE,
  type FindingLegacyStatus,
  type FindingReviewAction,
  type FindingSeverity,
  type ProjectValidationInputs,
  type ValidationCheckCategory,
  type ValidationFindingCandidate,
  type ValidationOutcomeStatus,
  type ValidationSummaryCounts,
  type ValidationToleranceConfig,
} from "@/modules/validation/types";
import { validateBoqItems } from "@/modules/validation/validators/boq-validator";
import { loadXlsxBoqValidationRows } from "@/modules/validation/adapters/xlsx-boq-adapter";
import { IRC_MORTH_COMPLIANCE_RULES } from "@/modules/validation/standards/irc-morth-registry";
import {
  parseLengthToMeters,
  validateProjectQuantities,
} from "@/modules/validation/validators/quantity-validator";
import { validateProjectSchedules } from "@/modules/validation/validators/schedule-validator";
import { validateStandardsCompliance } from "@/modules/validation/validators/standards-validator";

function safeJsonParse<T>(raw: string | null): T | null {
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function mapReviewActionToLegacyStatus(action: FindingReviewAction): FindingLegacyStatus {
  switch (action) {
    case "PENDING_REVIEW":
      return "OPEN";
    case "ACKNOWLEDGED":
      return "ACKNOWLEDGED";
    case "RESOLVED":
      return "RESOLVED";
    case "ACCEPTED_OVERRIDE":
    case "DISMISSED":
      return "WAIVED";
  }
}

function emptySummaryCounts(): ValidationSummaryCounts {
  return {
    totalFindings: 0,
    passedCount: 0,
    warningCount: 0,
    failedCount: 0,
    needsReviewCount: 0,
    unverifiedCount: 0,
    byCategory: {
      BOQ: 0,
      QUANTITY: 0,
      SCHEDULE: 0,
      RULE_CHECK: 0,
    },
    bySeverity: {
      CRITICAL: 0,
      HIGH: 0,
      MEDIUM: 0,
      LOW: 0,
      INFO: 0,
    },
  };
}

export function computeSummaryCounts(
  rows: Array<{
    checkCategory: ValidationCheckCategory | null;
    validationStatus: ValidationOutcomeStatus | null;
    findingSeverity: FindingSeverity | null;
    severity: string;
  }>
): ValidationSummaryCounts {
  const summary = emptySummaryCounts();
  summary.totalFindings = rows.length;

  for (const row of rows) {
    const status = row.validationStatus ?? "NEEDS_REVIEW";
    if (status === "PASS") summary.passedCount += 1;
    else if (status === "WARNING") summary.warningCount += 1;
    else if (status === "FAIL") summary.failedCount += 1;
    else if (status === "NEEDS_REVIEW") summary.needsReviewCount += 1;
    else if (status === "UNVERIFIED") summary.unverifiedCount += 1;

    const category = row.checkCategory ?? "RULE_CHECK";
    summary.byCategory[category] += 1;

    const sev = row.findingSeverity ?? legacySeverityToFindingSeverity(row.severity);
    summary.bySeverity[sev] += 1;
  }
  return summary;
}

export async function syncBuiltinRulesToDatabase(db: AppDatabase): Promise<void> {
  const existing = await db
    .select({
      id: standardRules.id,
      ruleCode: standardRules.ruleCode,
    })
    .from(standardRules);

  const existingCodes = new Set(existing.map((r) => r.ruleCode));
  const now = new Date().toISOString();

  const allBuiltinRules = [...BUILTIN_ENGINEERING_RULES, ...IRC_MORTH_COMPLIANCE_RULES];
  for (const rule of allBuiltinRules) {
    if (existingCodes.has(rule.ruleCode)) {
      continue;
    }
    await db
      .insert(standardRules)
      .values({
        id: randomUUID(),
        ruleCode: rule.ruleCode,
        standardBody: rule.standardBody,
        standardName: rule.standardName,
        standardEdition: rule.standardEdition,
        standardRef: rule.clauseRef,
        title: rule.title,
        category: rule.checkCategory,
        severity: severityToLegacySeverity(rule.severity),
        findingSeverity: rule.severity,
        applicabilityJson: JSON.stringify(rule.applicability),
        requiredFieldsJson: JSON.stringify(rule.requiredFields),
        ruleExpressionJson: JSON.stringify({
          type: "BUILTIN",
          formulaDescription: rule.formulaDescription,
        }),
        description: rule.description,
        sourceReference: rule.sourceReference,
        verificationStatus: rule.verificationStatus,
        isActive: rule.isActive,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();
  }
}

export async function listValidationRules(db: AppDatabase) {
  await syncBuiltinRulesToDatabase(db);
  const rows = await db.select().from(standardRules);
  const allBuiltinRules = [...BUILTIN_ENGINEERING_RULES, ...IRC_MORTH_COMPLIANCE_RULES];
  const builtinCodes = new Set(allBuiltinRules.map((r) => r.ruleCode));

  return rows
    .map((row) => {
      const builtin = allBuiltinRules.find((b) => b.ruleCode === row.ruleCode);
      const parsedExpr = safeJsonParse<Record<string, unknown>>(row.ruleExpressionJson);
      const isBuiltin = builtinCodes.has(row.ruleCode);
      const declarative =
        !isBuiltin && parsedExpr && parsedExpr.type === "DECLARATIVE"
          ? declarativeRuleExpressionSchema.safeParse(parsedExpr.expression).data ?? null
          : null;

      return {
        id: row.id,
        ruleCode: row.ruleCode,
        standardBody: row.standardBody,
        standardName: row.standardName ?? builtin?.standardName ?? row.standardBody,
        standardEdition: row.standardEdition ?? builtin?.standardEdition ?? null,
        clauseRef: row.standardRef,
        title: row.title,
        description: row.description,
        checkCategory: (builtin?.checkCategory ?? row.category ?? "RULE_CHECK") as ValidationCheckCategory,
        severity: row.findingSeverity ?? legacySeverityToFindingSeverity(row.severity),
        applicability: safeJsonParse<string[]>(row.applicabilityJson) ?? builtin?.applicability ?? [],
        requiredFields:
          safeJsonParse<string[]>(row.requiredFieldsJson) ?? builtin?.requiredFields ?? [],
        formulaDescription:
          (typeof parsedExpr?.formulaDescription === "string"
            ? parsedExpr.formulaDescription
            : null) ??
          declarative?.check.formulaLabel ??
          builtin?.formulaDescription ??
          "",
        sourceReference: row.sourceReference ?? builtin?.sourceReference ?? null,
        verificationStatus: row.verificationStatus,
        isBuiltin,
        isActive: row.isActive,
        declarativeExpression: declarative,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    })
    .sort((a, b) => {
      if (a.verificationStatus !== b.verificationStatus) {
        return a.verificationStatus === "VERIFIED" ? -1 : 1;
      }
      return a.ruleCode.localeCompare(b.ruleCode);
    });
}

export async function createCustomValidationRule(
  db: AppDatabase,
  rawInput: CreateCustomRuleRequest
) {
  // Validate consistently at the service boundary so direct service callers
  // cannot bypass API Zod validation.
  const parsed = createCustomRuleSchema.safeParse(rawInput);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new ValidationHttpError(
      400,
      "INVALID_CUSTOM_RULE",
      firstIssue?.message ?? "Invalid custom validation rule definition."
    );
  }
  const input = parsed.data;

  await syncBuiltinRulesToDatabase(db);

  const existing = await db
    .select({ id: standardRules.id })
    .from(standardRules)
    .where(eq(standardRules.ruleCode, input.ruleCode))
    .limit(1);

  if (existing.length > 0) {
    throw new ValidationHttpError(
      409,
      "DUPLICATE_RULE_CODE",
      `Validation rule with code "${input.ruleCode}" already exists.`
    );
  }

  const now = new Date().toISOString();
  const id = randomUUID();

  // BUG-11: Persist rule and audit log atomically inside a single transaction.
  await db.transaction(async (tx) => {
    await tx.insert(standardRules).values({
      id,
      ruleCode: input.ruleCode,
      standardBody: input.standardBody,
      standardName: input.standardName,
      standardEdition: input.standardEdition ?? null,
      standardRef: input.clauseRef,
      title: input.title,
      category: "RULE_CHECK",
      severity: severityToLegacySeverity(input.severity),
      findingSeverity: input.severity,
      applicabilityJson: JSON.stringify(
        input.expression.applicability
          ? [
              `${input.expression.targetScope}: ${input.expression.applicability.field} ${input.expression.applicability.operator} ${String(input.expression.applicability.value ?? "")}`.trim(),
            ]
          : [`All ${input.expression.targetScope} records`]
      ),
      requiredFieldsJson: JSON.stringify(input.expression.requiredFields),
      ruleExpressionJson: JSON.stringify({
        type: "DECLARATIVE",
        formulaDescription: input.expression.check.formulaLabel,
        expression: input.expression,
      }),
      description: input.description,
      sourceReference: input.sourceReference,
      verificationStatus: input.verificationStatus,
      isActive: input.isActive,
      createdAt: now,
      updatedAt: now,
    });

    await tx.insert(auditLogs).values({
      id: randomUUID(),
      projectId: null,
      entityType: "standard_rule",
      entityId: id,
      action: "RULE_CREATED",
      actor: "engineer",
      metadataJson: JSON.stringify({
        ruleCode: input.ruleCode,
        standardBody: input.standardBody,
        verificationStatus: input.verificationStatus,
      }),
      createdAt: now,
    });
  });

  const rules = await listValidationRules(db);
  return rules.find((r) => r.id === id) ?? null;
}

export async function loadProjectValidationInputs(
  db: AppDatabase,
  projectId: string
): Promise<ProjectValidationInputs> {
  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) {
    throw new ValidationHttpError(404, "PROJECT_NOT_FOUND", `Project ${projectId} was not found.`);
  }

  const [boqRows, structureRows, scheduleRows, factRows] = await Promise.all([
    db.select().from(extractedBoqItems).where(eq(extractedBoqItems.projectId, projectId)),
    db.select().from(extractedStructures).where(eq(extractedStructures.projectId, projectId)),
    db.select().from(extractedSchedules).where(eq(extractedSchedules.projectId, projectId)),
    db.select().from(extractedFacts).where(eq(extractedFacts.projectId, projectId)),
  ]);

  // BUG-06: Respect extraction review decisions.
  // Fetch review_status & reviewed_value_json for all linked extractionResults
  // so REJECTED items are excluded and EDITED items use reviewedValueJson.
  const relevantResultIds = [
    ...boqRows.map((b) => b.extractionResultId),
    ...structureRows.map((s) => s.extractionResultId),
    ...scheduleRows.map((s) => s.extractionResultId),
    ...factRows.map((f) => f.extractionResultId),
  ].filter((id): id is string => typeof id === "string" && id.length > 0);

  const reviewMap = new Map<
    string,
    { reviewStatus: string | null; reviewedValueJson: string | null }
  >();
  if (relevantResultIds.length > 0) {
    const reviewRows = await db
      .select({
        id: extractionResults.id,
        reviewStatus: extractionResults.reviewStatus,
        reviewedValueJson: extractionResults.reviewedValueJson,
      })
      .from(extractionResults)
      .where(inArray(extractionResults.id, relevantResultIds));
    for (const r of reviewRows) {
      reviewMap.set(r.id, {
        reviewStatus: r.reviewStatus,
        reviewedValueJson: r.reviewedValueJson,
      });
    }
  }

  function isRejected(extractionResultId: string | null): boolean {
    if (!extractionResultId) return false;
    return reviewMap.get(extractionResultId)?.reviewStatus === "REJECTED";
  }

  function getEditedJson(extractionResultId: string | null): Record<string, unknown> | null {
    if (!extractionResultId) return null;
    const r = reviewMap.get(extractionResultId);
    if (r?.reviewStatus !== "EDITED" || !r.reviewedValueJson) return null;
    return safeJsonParse<Record<string, unknown>>(r.reviewedValueJson);
  }

  const widthFact = factRows.find(
    (f) =>
      !isRejected(f.extractionResultId) &&
      f.numericValue !== null &&
      (f.factKey.toLowerCase().includes("carriageway_width") ||
        f.factKey.toLowerCase().includes("pavement_width"))
  );

  // Parse carriageway width with unit conversion so "7000 mm" → 7 m, "7 m" → 7 m.
  // A missing unit defaults to metres (the most common DPR convention).
  let carriagewayWidthM: number | null = null;
  if (widthFact !== undefined && widthFact.numericValue !== null) {
    const edited = getEditedJson(widthFact.extractionResultId);
    const numericVal =
      edited !== null && typeof edited["numericValue"] === "number"
        ? (edited["numericValue"] as number)
        : widthFact.numericValue;
    const unitVal =
      edited !== null && typeof edited["unit"] === "string"
        ? (edited["unit"] as string)
        : widthFact.unit;

    const rawWidthStr =
      unitVal && unitVal.trim().length > 0
        ? `${numericVal} ${unitVal.trim()}`
        : numericVal;
    const widthParsed = parseLengthToMeters(rawWidthStr);
    if (widthParsed.status === "OK" && widthParsed.value > 0) {
      carriagewayWidthM = widthParsed.value;
    }
    // INCOMPATIBLE_UNIT or INVALID → stays null so validator emits NEEDS_REVIEW
  }

  const mappedExtractedBoqItems = boqRows
    .filter((b) => !isRejected(b.extractionResultId))
    .map((b) => {
      const edited = getEditedJson(b.extractionResultId);
      return {
        id: b.id,
        extractionResultId: b.extractionResultId,
        documentId: b.documentId,
        sourcePageNumber: b.sourcePageNumber,
        itemNumber:
          edited !== null && typeof edited["itemNumber"] === "string"
            ? edited["itemNumber"]
            : b.itemNumber,
        morthSpecRef:
          edited !== null && typeof edited["morthSpecRef"] === "string"
            ? edited["morthSpecRef"]
            : b.morthSpecRef,
        description:
          edited !== null && typeof edited["description"] === "string"
            ? edited["description"]
            : b.description,
        unit:
          edited !== null && typeof edited["unit"] === "string"
            ? edited["unit"]
            : b.unit,
        rawQuantity:
          edited !== null && typeof edited["rawQuantity"] === "string"
            ? edited["rawQuantity"]
            : b.rawQuantity,
        rawRate:
          edited !== null && typeof edited["rawRate"] === "string"
            ? edited["rawRate"]
            : b.rawRate,
        rawAmount:
          edited !== null && typeof edited["rawAmount"] === "string"
            ? edited["rawAmount"]
            : b.rawAmount,
        normalizedQuantity:
          edited !== null && typeof edited["normalizedQuantity"] === "number"
            ? edited["normalizedQuantity"]
            : b.normalizedQuantity,
        normalizedRateInr:
          edited !== null && typeof edited["normalizedRateInr"] === "number"
            ? edited["normalizedRateInr"]
            : b.normalizedRateInr,
        normalizedAmountInr:
          edited !== null && typeof edited["normalizedAmountInr"] === "number"
            ? edited["normalizedAmountInr"]
            : b.normalizedAmountInr,
        extractionStatus: b.extractionStatus,
      };
    });

  // Only fall back to read-only XLSX abstract BOQ rows when extracted_boq_items is empty.
  // Never mix Module 3 extracted BOQ rows with XLSX abstract rows.
  const effectiveBoqItems =
    boqRows.length === 0 ? await loadXlsxBoqValidationRows(db, projectId) : mappedExtractedBoqItems;

  return {
    projectId,
    projectLengthKm: project.corridorLengthKm ?? null,
    carriagewayWidthM,
    boqItems: effectiveBoqItems,
    structures: structureRows
      .filter((s) => !isRejected(s.extractionResultId))
      .map((s) => {
        const edited = getEditedJson(s.extractionResultId);
        return {
          id: s.id,
          extractionResultId: s.extractionResultId,
          documentId: s.documentId,
          sourcePageNumber: s.sourcePageNumber,
          structureIdCode: s.structureIdCode,
          chainage: s.chainage,
          structureType:
            edited !== null && typeof edited["structureType"] === "string"
              ? edited["structureType"]
              : s.structureType,
          spanArrangement:
            edited !== null && typeof edited["spanArrangement"] === "string"
              ? edited["spanArrangement"]
              : s.spanArrangement,
          totalLength:
            edited !== null && typeof edited["totalLength"] === "string"
              ? edited["totalLength"]
              : s.totalLength,
          carriagewayWidth:
            edited !== null && typeof edited["carriagewayWidth"] === "string"
              ? edited["carriagewayWidth"]
              : s.carriagewayWidth,
          numberOfSpans:
            edited !== null && typeof edited["numberOfSpans"] === "number"
              ? edited["numberOfSpans"]
              : s.numberOfSpans,
          foundationType: s.foundationType,
          otherDimensionsJson: safeJsonParse<Record<string, unknown>>(
            edited !== null && typeof edited["otherDimensionsJson"] === "string"
              ? edited["otherDimensionsJson"]
              : s.otherDimensionsJson
          ),
          extractionStatus: s.extractionStatus,
        };
      }),
    schedules: scheduleRows
      .filter((sch) => !isRejected(sch.extractionResultId))
      .map((sch) => {
        const edited = getEditedJson(sch.extractionResultId);
        return {
          id: sch.id,
          extractionResultId: sch.extractionResultId,
          documentId: sch.documentId,
          sourcePageNumber: sch.sourcePageNumber,
          activityName:
            edited !== null && typeof edited["activityName"] === "string"
              ? edited["activityName"]
              : sch.activityName,
          durationText:
            edited !== null && typeof edited["durationText"] === "string"
              ? edited["durationText"]
              : sch.durationText,
          startInfo:
            edited !== null && typeof edited["startInfo"] === "string"
              ? edited["startInfo"]
              : sch.startInfo,
          endInfo:
            edited !== null && typeof edited["endInfo"] === "string"
              ? edited["endInfo"]
              : sch.endInfo,
          dependenciesText:
            edited !== null && typeof edited["dependenciesText"] === "string"
              ? edited["dependenciesText"]
              : sch.dependenciesText,
          milestoneName:
            edited !== null && typeof edited["milestoneName"] === "string"
              ? edited["milestoneName"]
              : sch.milestoneName,
          extractionStatus: sch.extractionStatus,
        };
      }),
    facts: factRows
      .filter((f) => !isRejected(f.extractionResultId))
      .map((f) => {
        const edited = getEditedJson(f.extractionResultId);
        return {
          id: f.id,
          extractionResultId: f.extractionResultId,
          documentId: f.documentId,
          sourcePageNumber: f.sourcePageNumber,
          factCategory: f.factCategory,
          factKey: f.factKey,
          factValue:
            edited !== null && typeof edited["factValue"] === "string"
              ? edited["factValue"]
              : f.factValue,
          numericValue:
            edited !== null && typeof edited["numericValue"] === "number"
              ? edited["numericValue"]
              : f.numericValue,
          unit:
            edited !== null && typeof edited["unit"] === "string"
              ? edited["unit"]
              : f.unit,
          chainageFromKm: f.chainageFromKm,
          chainageToKm: f.chainageToKm,
          sourceQuote: f.sourceQuote,
          extractionStatus: f.extractionStatus,
        };
      }),
    standardsContext: await (async () => {
      const laneFact = factRows.find((f) => /numberOfLanes|lane/i.test(f.factKey));
      const combinedLaneText = `${project.name ?? ""} ${laneFact?.factValue ?? ""}`;
      const roadCategory = /4\s*-?\s*lan(?:e|ing)|four\s*-?\s*lan(?:e|ing)/i.test(combinedLaneText)
        ? ("4-LANE" as const)
        : /2\s*-?\s*lan(?:e|ing)|two\s*-?\s*lan(?:e|ing)/i.test(combinedLaneText)
          ? ("2-LANE" as const)
          : ("UNKNOWN" as const);

      const terrainFact = factRows.find((f) => /terrain/i.test(f.factKey));
      let terrain: "PLAIN_ROLLING" | "MOUNTAINOUS_STEEP" | "UNKNOWN" = "UNKNOWN";
      if (terrainFact?.factValue) {
        if (/plain|rolling/i.test(terrainFact.factValue)) terrain = "PLAIN_ROLLING";
        else if (/mountain|steep|hilly/i.test(terrainFact.factValue)) terrain = "MOUNTAINOUS_STEEP";
      }

      const projDocs = await db
        .select({ id: documents.id, fileName: documents.fileName })
        .from(documents)
        .where(eq(documents.projectId, projectId));
      const schedDDoc = projDocs.find((d) => /schedule[\s_-]*d/i.test(d.fileName));
      let governedStandard: string | null = null;
      const scheduleDDeviations: string[] = [];

      if (schedDDoc) {
        const schedDPages = await db
          .select({ pageNumber: pages.pageNumber, rawText: pages.rawText })
          .from(pages)
          .where(eq(pages.documentId, schedDDoc.id));
        const allSchedDText = schedDPages.map((p) => p.rawText ?? "").join("\n");
        const stdMatch =
          (roadCategory === "4-LANE"
            ? allSchedDText.match(/IRC\s*:\s*SP\s*:\s*84\s*-\s*\d{4}/i)
            : null) ?? allSchedDText.match(/IRC\s*:\s*SP\s*:\s*\d+\s*-\s*\d{4}/i);
        if (stdMatch) {
          governedStandard = stdMatch[0].replace(/\s+/g, "").toUpperCase();
        }
        if (/deviation[\s\S]{0,400}median/i.test(allSchedDText) || /median\s+type\s*&\s*width/i.test(allSchedDText)) {
          scheduleDDeviations.push("Median");
        }
        if (/width\s+of\s+(?:the\s+)?structures?/i.test(allSchedDText)) {
          scheduleDDeviations.push("Width of Structure (Cl. 7.3)");
        }
        if (/intermediate\s+sight\s+distance/i.test(allSchedDText)) {
          scheduleDDeviations.push("Sight Distance");
        }
      }

      return {
        projectName: project.name ?? null,
        highwayNumber: project.highwayNumber ?? null,
        projectType: project.projectType ?? null,
        roadCategory,
        terrain,
        governedStandard,
        scheduleDDeviations,
      };
    })(),
  };
}

function buildInputSnapshotHash(
  inputs: ProjectValidationInputs,
  tolerances: ValidationToleranceConfig,
  rules: Array<{
    ruleCode: string;
    verificationStatus: string;
    isActive: boolean;
    declarativeExpressionJson?: string | null;
  }>
): string {
  const payload = {
    projectLengthKm: inputs.projectLengthKm,
    carriagewayWidthM: inputs.carriagewayWidthM,
    boq: inputs.boqItems.map((b) => [
      b.id,
      b.itemNumber,
      b.morthSpecRef,
      b.description,
      b.rawQuantity,
      b.rawRate,
      b.rawAmount,
      b.normalizedQuantity,
      b.normalizedRateInr,
      b.normalizedAmountInr,
      b.unit,
      b.xlsxSource
        ? [b.xlsxSource.workbookId, b.xlsxSource.worksheetId, b.xlsxSource.rowNumber]
        : null,
    ]),
    structures: inputs.structures.map((s) => [
      s.id,
      s.structureType,
      s.spanArrangement,
      s.totalLength,
      s.carriagewayWidth,
      s.numberOfSpans,
      s.otherDimensionsJson,
    ]),
    schedules: inputs.schedules.map((sch) => [
      sch.id,
      sch.activityName,
      sch.durationText,
      sch.startInfo,
      sch.endInfo,
      sch.dependenciesText,
      sch.milestoneName,
    ]),
    facts: inputs.facts.map((f) => [
      f.id,
      f.factKey,
      f.factValue,
      f.numericValue,
      f.unit,
      f.chainageFromKm,
      f.chainageToKm,
    ]),
    tolerances,
    rules: rules
      .filter((r) => r.isActive)
      .map((r) => [r.ruleCode, r.verificationStatus, r.declarativeExpressionJson ?? null])
      .sort(),
  };

  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function mergeTolerances(
  override?: RunValidationRequest["tolerance"]
): ValidationToleranceConfig {
  return {
    amountAbsoluteToleranceInr:
      override?.amountAbsoluteToleranceInr ?? DEFAULT_VALIDATION_TOLERANCE.amountAbsoluteToleranceInr,
    amountPercentTolerance:
      override?.amountPercentTolerance ?? DEFAULT_VALIDATION_TOLERANCE.amountPercentTolerance,
    totalAbsoluteToleranceInr:
      override?.totalAbsoluteToleranceInr ?? DEFAULT_VALIDATION_TOLERANCE.totalAbsoluteToleranceInr,
    quantityRelativeTolerance:
      override?.quantityRelativeTolerance ?? DEFAULT_VALIDATION_TOLERANCE.quantityRelativeTolerance,
    scheduleDurationToleranceDays:
      override?.scheduleDurationToleranceDays ??
      DEFAULT_VALIDATION_TOLERANCE.scheduleDurationToleranceDays,
  };
}

function serializeFindingRow(
  row: typeof validationFindings.$inferSelect,
  docMap: Map<string, { title: string; fileName: string }>,
  ruleMap: Map<
    string,
    {
      ruleCode: string;
      standardBody: string;
      standardName: string | null;
      standardRef: string;
      verificationStatus: string;
      sourceReference: string | null;
    }
  >
) {
  const doc = row.documentId ? docMap.get(row.documentId) : undefined;
  const rule = row.ruleId ? ruleMap.get(row.ruleId) : undefined;
  return {
    id: row.id,
    projectId: row.projectId,
    jobId: row.jobId,
    ruleId: row.ruleId,
    ruleCode: rule?.ruleCode ?? row.findingCode,
    standardBody: rule?.standardBody ?? null,
    standardName: rule?.standardName ?? null,
    clauseRef: rule?.standardRef ?? null,
    ruleVerificationStatus: rule?.verificationStatus ?? null,
    sourceReference: rule?.sourceReference ?? null,
    documentId: row.documentId,
    documentTitle: doc?.title ?? null,
    documentFileName: doc?.fileName ?? null,
    pageId: row.pageId,
    sourcePageNumber: row.sourcePageNumber,
    checkCategory: row.checkCategory ?? "RULE_CHECK",
    validationStatus: row.validationStatus ?? "NEEDS_REVIEW",
    severity: row.findingSeverity ?? legacySeverityToFindingSeverity(row.severity),
    legacyStatus: row.status,
    title: row.title,
    explanation: row.description,
    expectedValue: row.expectedValue,
    actualValue: row.actualValue,
    differenceValue: row.differenceValue,
    calculationFormula: row.calculationFormula,
    calculationEvidence: safeJsonParse<Record<string, unknown>>(row.calculationEvidenceJson),
    relatedResultIds: safeJsonParse<string[]>(row.relatedResultIdsJson) ?? [],
    suggestedAction: row.remediationHint,
    reviewerAction: row.reviewerAction,
    reviewerComment: row.reviewerComment,
    reviewerIdentity: row.reviewerIdentity,
    reviewedAt: row.reviewedAt,
    validatedAt: row.validatedAt ?? row.createdAt,
  };
}

async function enrichFindings(
  db: AppDatabase,
  rows: Array<typeof validationFindings.$inferSelect>
) {
  if (rows.length === 0) {
    return [];
  }
  const docIds = Array.from(
    new Set(rows.map((r) => r.documentId).filter((id): id is string => Boolean(id)))
  );
  const ruleIds = Array.from(
    new Set(rows.map((r) => r.ruleId).filter((id): id is string => Boolean(id)))
  );

  const [docRows, ruleRows] = await Promise.all([
    docIds.length > 0
      ? db
          .select({ id: documents.id, title: documents.title, fileName: documents.fileName })
          .from(documents)
          .where(inArray(documents.id, docIds))
      : Promise.resolve([]),
    ruleIds.length > 0
      ? db
          .select({
            id: standardRules.id,
            ruleCode: standardRules.ruleCode,
            standardBody: standardRules.standardBody,
            standardName: standardRules.standardName,
            standardRef: standardRules.standardRef,
            verificationStatus: standardRules.verificationStatus,
            sourceReference: standardRules.sourceReference,
          })
          .from(standardRules)
          .where(inArray(standardRules.id, ruleIds))
      : Promise.resolve([]),
  ]);

  const docMap = new Map(docRows.map((d) => [d.id, d]));
  const ruleMap = new Map(ruleRows.map((r) => [r.id, r]));

  return rows.map((row) => serializeFindingRow(row, docMap, ruleMap));
}

export async function runProjectValidation(
  db: AppDatabase,
  projectId: string,
  request: RunValidationRequest
) {
  const inputs = await loadProjectValidationInputs(db, projectId);
  const tolerances = mergeTolerances(request.tolerance);
  const allRules = await listValidationRules(db);

  const requestedSet =
    request.ruleCodes && request.ruleCodes.length > 0 ? new Set(request.ruleCodes) : null;
  const activeRules = allRules.filter(
    (r) => r.isActive && (!requestedSet || requestedSet.has(r.ruleCode))
  );

  const inputSnapshotHash = buildInputSnapshotHash(inputs, tolerances, activeRules);

  // Prevent duplicate active RUNNING validation job for same snapshot.
  const activeRunning = await db
    .select()
    .from(validationJobs)
    .where(
      and(
        eq(validationJobs.projectId, projectId),
        eq(validationJobs.inputSnapshotHash, inputSnapshotHash),
        eq(validationJobs.status, "RUNNING")
      )
    )
    .limit(1);

  if (activeRunning.length > 0) {
    throw new ValidationHttpError(
      409,
      "VALIDATION_JOB_IN_PROGRESS",
      `Validation job ${activeRunning[0].id} is already running for this exact project snapshot.`
    );
  }

  // Return cached COMPLETED job when forceRevalidate is false and inputs/rules match identically.
  if (!request.forceRevalidate) {
    const existingCompleted = await db
      .select()
      .from(validationJobs)
      .where(
        and(
          eq(validationJobs.projectId, projectId),
          eq(validationJobs.inputSnapshotHash, inputSnapshotHash),
          eq(validationJobs.status, "COMPLETED")
        )
      )
      .orderBy(desc(validationJobs.createdAt))
      .limit(1);

    if (existingCompleted.length > 0) {
      const existingJob = existingCompleted[0];
      const existingFindingsRows = await db
        .select()
        .from(validationFindings)
        .where(eq(validationFindings.jobId, existingJob.id));

      return {
        deduplicated: true,
        job: existingJob,
        summary: computeSummaryCounts(existingFindingsRows),
        findings: await enrichFindings(db, existingFindingsRows),
      };
    }
  }

  const now = new Date().toISOString();
  const jobId = randomUUID();

  await db.insert(validationJobs).values({
    id: jobId,
    projectId,
    status: "RUNNING",
    checkScopesJson: JSON.stringify({
      categories: ["BOQ", "QUANTITY", "SCHEDULE", "RULE_CHECK"],
      tolerances,
      ruleCodes: activeRules.map((r) => r.ruleCode),
    }),
    roundingTolerance: tolerances.amountAbsoluteToleranceInr,
    inputSnapshotHash,
    startedAt: now,
    createdAt: now,
    updatedAt: now,
  });

  try {
    const activeCodeSet = new Set(activeRules.map((r) => r.ruleCode));
    const candidates: ValidationFindingCandidate[] = [];

    const nonXlsxInputs: ProjectValidationInputs = {
      ...inputs,
      boqItems: inputs.boqItems.filter((b) => !b.xlsxSource),
    };

    // Execute Phase 1: BOQ arithmetic & totals
    const boqCandidates = validateBoqItems(inputs.boqItems, inputs.facts, tolerances).filter(
      (c) => activeCodeSet.has(c.ruleCode)
    );
    candidates.push(...boqCandidates);

    // Execute Phase 2: Quantity geometric checks (exclude abstract XLSX BOQ rows alone)
    const qtyCandidates = validateProjectQuantities(nonXlsxInputs, tolerances).filter((c) =>
      activeCodeSet.has(c.ruleCode)
    );
    candidates.push(...qtyCandidates);

    // Execute Phase 3: Technical Schedule checks
    const schCandidates = validateProjectSchedules(inputs.schedules, tolerances).filter((c) =>
      activeCodeSet.has(c.ruleCode)
    );
    candidates.push(...schCandidates);

    // Execute Phase 3B: Evidence-backed IRC / MoRTH Technical Compliance Checks
    const stdCandidates = validateStandardsCompliance(
      nonXlsxInputs,
      tolerances,
      activeCodeSet
    );
    candidates.push(...stdCandidates);

    // Execute Phase 4: Declarative custom rules + Unverified standard rule markers
    for (const rule of activeRules) {
      if (rule.isBuiltin && rule.verificationStatus === "VERIFIED") {
        // Already evaluated by deterministic specialized validators above
        continue;
      }
      const ruleDef: EngineeringRuleDefinition = {
        ruleCode: rule.ruleCode,
        standardBody: rule.standardBody,
        standardName: rule.standardName,
        standardEdition: rule.standardEdition,
        clauseRef: rule.clauseRef,
        title: rule.title,
        description: rule.description,
        checkCategory: rule.checkCategory,
        severity: rule.severity,
        applicability: rule.applicability,
        requiredFields: rule.requiredFields,
        formulaDescription: rule.formulaDescription,
        sourceReference: rule.sourceReference ?? "Official engineering standard source required",
        verificationStatus: rule.verificationStatus,
        isBuiltin: rule.isBuiltin,
        isActive: rule.isActive,
        declarativeExpression: rule.declarativeExpression,
      };
      candidates.push(...evaluateRuleDefinition(ruleDef, nonXlsxInputs));
    }

    // Resolve page IDs & valid document IDs cleanly (no orphaned FK errors)
    const projectDocs = await db
      .select({ id: documents.id })
      .from(documents)
      .where(eq(documents.projectId, projectId));
    const validDocIds = new Set(projectDocs.map((d) => d.id));

    const projectPages =
      validDocIds.size > 0
        ? await db
            .select({ id: pages.id, documentId: pages.documentId, pageNumber: pages.pageNumber })
            .from(pages)
            .where(inArray(pages.documentId, Array.from(validDocIds)))
        : [];
    const pageLookup = new Map<string, string>();
    for (const p of projectPages) {
      pageLookup.set(`${p.documentId}:${p.pageNumber}`, p.id);
    }

    const ruleIdByCode = new Map(allRules.map((r) => [r.ruleCode, r.id]));

    // Deduplicate candidates by dedupKey within this job
    const dedupMap = new Map<string, ValidationFindingCandidate>();
    for (const candidate of candidates) {
      if (!dedupMap.has(candidate.dedupKey)) {
        dedupMap.set(candidate.dedupKey, candidate);
      }
    }
    const uniqueCandidates = Array.from(dedupMap.values());
    const validatedAt = new Date().toISOString();
    const summary = computeSummaryCounts(
      uniqueCandidates.map((c) => ({
        checkCategory: c.checkCategory,
        validationStatus: c.validationStatus,
        findingSeverity: c.severity,
        severity: severityToLegacySeverity(c.severity),
      }))
    );
    const completedAt = new Date().toISOString();

    await db.transaction(async (tx) => {
      if (uniqueCandidates.length > 0) {
        const insertValues = uniqueCandidates.map((c) => {
          const safeDocId =
            c.sourceDocumentId && validDocIds.has(c.sourceDocumentId) ? c.sourceDocumentId : null;
          const safePageId =
            safeDocId && c.sourcePageNumber !== null
              ? pageLookup.get(`${safeDocId}:${c.sourcePageNumber}`) ?? null
              : null;

          return {
            id: randomUUID(),
            projectId,
            jobId,
            ruleId: ruleIdByCode.get(c.ruleCode) ?? null,
            documentId: safeDocId,
            pageId: safePageId,
            sourcePageNumber: c.sourcePageNumber,
            findingCode: c.ruleCode,
            checkCategory: c.checkCategory,
            validationStatus: c.validationStatus,
            severity: severityToLegacySeverity(c.severity),
            findingSeverity: c.severity,
            status: "OPEN" as const,
            title: c.title,
            description: c.explanation,
            expectedValue: c.expectedValue,
            actualValue: c.actualValue,
            differenceValue: c.differenceValue,
            calculationFormula: c.calculationFormula,
            calculationEvidenceJson: c.calculationEvidence
              ? JSON.stringify(c.calculationEvidence)
              : null,
            relatedResultIdsJson: JSON.stringify(c.relatedResultIds),
            remediationHint: c.suggestedAction,
            reviewerAction: "PENDING_REVIEW" as const,
            validatedAt,
            dedupKey: c.dedupKey,
            createdAt: validatedAt,
            updatedAt: validatedAt,
          };
        });

        await tx.insert(validationFindings).values(insertValues);
      }

      await tx
        .update(validationJobs)
        .set({
          status: "COMPLETED",
          totalChecks: summary.totalFindings,
          passedCount: summary.passedCount,
          warningCount: summary.warningCount,
          failedCount: summary.failedCount,
          needsReviewCount: summary.needsReviewCount,
          unverifiedCount: summary.unverifiedCount,
          completedAt,
          updatedAt: completedAt,
        })
        .where(eq(validationJobs.id, jobId));

      await tx.insert(auditLogs).values({
        id: randomUUID(),
        projectId,
        entityType: "validation_job",
        entityId: jobId,
        action: "VALIDATION_RUN",
        actor: request.triggeredBy,
        metadataJson: JSON.stringify({
          totalFindings: summary.totalFindings,
          passedCount: summary.passedCount,
          warningCount: summary.warningCount,
          failedCount: summary.failedCount,
          needsReviewCount: summary.needsReviewCount,
          unverifiedCount: summary.unverifiedCount,
          forceRevalidate: request.forceRevalidate,
        }),
        createdAt: completedAt,
      });
    });

    const [completedJob] = await db
      .select()
      .from(validationJobs)
      .where(eq(validationJobs.id, jobId))
      .limit(1);

    const insertedRows = await db
      .select()
      .from(validationFindings)
      .where(eq(validationFindings.jobId, jobId));

    return {
      deduplicated: false,
      job: completedJob,
      summary,
      findings: await enrichFindings(db, insertedRows),
    };
  } catch (error) {
    const failedAt = new Date().toISOString();
    const message = error instanceof Error ? error.message : "Unknown validation failure";
    await db
      .update(validationJobs)
      .set({
        status: "FAILED",
        errorMessage: message,
        completedAt: failedAt,
        updatedAt: failedAt,
      })
      .where(eq(validationJobs.id, jobId));
    throw error;
  }
}

export async function listProjectValidationJobs(db: AppDatabase, projectId: string) {
  const [project] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) {
    throw new ValidationHttpError(404, "PROJECT_NOT_FOUND", `Project ${projectId} was not found.`);
  }

  return db
    .select()
    .from(validationJobs)
    .where(eq(validationJobs.projectId, projectId))
    .orderBy(desc(validationJobs.createdAt));
}

export async function getValidationJobById(
  db: AppDatabase,
  jobId: string,
  projectId: string
) {
  const [job] = await db
    .select()
    .from(validationJobs)
    .where(eq(validationJobs.id, jobId))
    .limit(1);

  // Never disclose whether a foreign project's job exists — always 404
  if (!job || job.projectId !== projectId) {
    throw new ValidationHttpError(
      404,
      "VALIDATION_JOB_NOT_FOUND",
      `Validation job ${jobId} was not found.`
    );
  }

  const rows = await db
    .select()
    .from(validationFindings)
    .where(eq(validationFindings.jobId, jobId));

  return {
    job,
    summary: computeSummaryCounts(rows),
    findings: await enrichFindings(db, rows),
  };
}

export async function listProjectFindings(
  db: AppDatabase,
  projectId: string,
  query: ListFindingsQuery
) {
  const [project] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) {
    throw new ValidationHttpError(404, "PROJECT_NOT_FOUND", `Project ${projectId} was not found.`);
  }

  let targetJobId = query.jobId ?? null;
  if (targetJobId) {
    const [scopedJob] = await db
      .select({ id: validationJobs.id })
      .from(validationJobs)
      .where(
        and(eq(validationJobs.id, targetJobId), eq(validationJobs.projectId, projectId))
      )
      .limit(1);
    if (!scopedJob) {
      throw new ValidationHttpError(
        404,
        "VALIDATION_JOB_NOT_FOUND",
        `Validation job ${targetJobId} was not found for project ${projectId}.`
      );
    }
  } else {
    const [latestJob] = await db
      .select({ id: validationJobs.id })
      .from(validationJobs)
      .where(
        and(eq(validationJobs.projectId, projectId), eq(validationJobs.status, "COMPLETED"))
      )
      .orderBy(desc(validationJobs.createdAt))
      .limit(1);
    targetJobId = latestJob?.id ?? null;
  }

  if (!targetJobId) {
    return {
      jobId: null,
      summary: emptySummaryCounts(),
      findings: [],
    };
  }

  const allJobRows = await db
    .select()
    .from(validationFindings)
    .where(
      and(
        eq(validationFindings.projectId, projectId),
        eq(validationFindings.jobId, targetJobId)
      )
    );

  const summary = computeSummaryCounts(allJobRows);

  const filtered = allJobRows.filter((row) => {
    if (query.category && row.checkCategory !== query.category) return false;
    if (query.status && row.validationStatus !== query.status) return false;
    if (query.severity) {
      const effectiveSev = row.findingSeverity ?? legacySeverityToFindingSeverity(row.severity);
      if (effectiveSev !== query.severity) return false;
    }
    if (query.reviewAction && row.reviewerAction !== query.reviewAction) return false;
    if (query.documentId && row.documentId !== query.documentId) return false;
    if (query.ruleCode && row.findingCode !== query.ruleCode) return false;
    return true;
  });

  return {
    jobId: targetJobId,
    summary,
    findings: await enrichFindings(db, filtered),
  };
}

export async function getFindingDetails(
  db: AppDatabase,
  findingId: string,
  expectedProjectId?: string
) {
  const [row] = await db
    .select()
    .from(validationFindings)
    .where(eq(validationFindings.id, findingId))
    .limit(1);

  if (!row || (expectedProjectId && row.projectId !== expectedProjectId)) {
    throw new ValidationHttpError(404, "FINDING_NOT_FOUND", `Finding ${findingId} was not found.`);
  }

  const [enriched] = await enrichFindings(db, [row]);
  const reviews = await db
    .select()
    .from(validationFindingReviews)
    .where(eq(validationFindingReviews.findingId, findingId))
    .orderBy(desc(validationFindingReviews.createdAt));

  const relatedIds = enriched.relatedResultIds;
  const relatedExtractions =
    relatedIds.length > 0
      ? await db
          .select({
            id: extractionResults.id,
            category: extractionResults.category,
            fieldKey: extractionResults.fieldKey,
            itemLabel: extractionResults.itemLabel,
            sourcePageNumber: extractionResults.sourcePageNumber,
            evidenceSnippet: extractionResults.evidenceSnippet,
            confidence: extractionResults.confidence,
            extractionStatus: extractionResults.extractionStatus,
          })
          .from(extractionResults)
          .where(
            and(
              inArray(extractionResults.id, relatedIds),
              eq(extractionResults.projectId, row.projectId)
            )
          )
      : [];

  return {
    finding: enriched,
    relatedExtractions,
    reviewHistory: reviews,
  };
}

export async function reviewValidationFinding(
  db: AppDatabase,
  findingId: string,
  input: ReviewFindingRequest,
  expectedProjectId?: string
) {
  const [existing] = await db
    .select()
    .from(validationFindings)
    .where(eq(validationFindings.id, findingId))
    .limit(1);

  if (!existing || (expectedProjectId && existing.projectId !== expectedProjectId)) {
    throw new ValidationHttpError(404, "FINDING_NOT_FOUND", `Finding ${findingId} was not found.`);
  }

  const now = new Date().toISOString();
  const nextLegacyStatus = mapReviewActionToLegacyStatus(input.action);

  await db.transaction(async (tx) => {
    await tx
      .update(validationFindings)
      .set({
        reviewerAction: input.action,
        status: nextLegacyStatus,
        reviewerComment: input.comment,
        reviewerIdentity: input.reviewerIdentity,
        reviewedAt: now,
        updatedAt: now,
      })
      .where(eq(validationFindings.id, findingId));

    await tx.insert(validationFindingReviews).values({
      id: randomUUID(),
      findingId,
      projectId: existing.projectId,
      action: input.action,
      previousAction: existing.reviewerAction,
      comment: input.comment,
      reviewerIdentity: input.reviewerIdentity,
      createdAt: now,
    });

    await tx.insert(auditLogs).values({
      id: randomUUID(),
      projectId: existing.projectId,
      entityType: "validation_finding",
      entityId: findingId,
      action: "FINDING_REVIEWED",
      actor: input.reviewerIdentity,
      metadataJson: JSON.stringify({
        previousAction: existing.reviewerAction,
        newAction: input.action,
        comment: input.comment,
      }),
      createdAt: now,
    });
  });

  return getFindingDetails(db, findingId, expectedProjectId);
}
