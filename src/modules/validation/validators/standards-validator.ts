import { IRC_MORTH_COMPLIANCE_REGISTER } from "@/modules/validation/standards/irc-morth-registry";
import type {
  ExtractedFactValidationRow,
  ProjectStandardsContext,
  ProjectValidationInputs,
  ValidationFindingCandidate,
  ValidationToleranceConfig,
} from "@/modules/validation/types";

function parseLengthMeters(raw: string | null | undefined, unitHint?: string | null): number | null {
  if (!raw && !unitHint) return null;
  const combined = `${raw ?? ""} ${unitHint ?? ""}`.replace(/,/g, "").trim();
  const match = combined.match(/([+-]?\d+(?:\.\d+)?)\s*(km|kilometres?|kilometers?|m|meters?|metres?|mm|cm)?/i);
  if (!match) return null;
  const val = Number(match[1]);
  if (!Number.isFinite(val)) return null;
  const unit = (match[2] ?? unitHint ?? "m").toLowerCase();
  if (unit.startsWith("km") || unit.startsWith("kilom")) return val * 1000;
  if (unit === "mm") return val / 1000;
  if (unit === "cm") return val / 100;
  return val;
}

function parseSpeedKmh(raw: string | null | undefined, unitHint?: string | null): number | null {
  if (!raw && !unitHint) return null;
  const combined = `${raw ?? ""} ${unitHint ?? ""}`.replace(/,/g, "").trim();
  const match = combined.match(/([+-]?\d+(?:\.\d+)?)\s*(km\/h|kmph|kph|mph)?/i);
  if (!match) return null;
  const val = Number(match[1]);
  if (!Number.isFinite(val)) return null;
  const unit = (match[2] ?? unitHint ?? "km/h").toLowerCase();
  if (unit === "mph") return val * 1.60934;
  return val;
}

function isLowConfidenceOrNeedsReview(status: string | null | undefined): boolean {
  return status === "LOW_CONFIDENCE" || status === "NEEDS_REVIEW" || status === "NOT_FOUND";
}

function findFactByKeys(
  facts: ExtractedFactValidationRow[],
  keyPatterns: RegExp[]
): ExtractedFactValidationRow | null {
  for (const pat of keyPatterns) {
    const match = facts.find((f) => pat.test(f.factKey));
    if (match) return match;
  }
  return null;
}

function resolveContext(inputs: ProjectValidationInputs): ProjectStandardsContext {
  if (inputs.standardsContext) return inputs.standardsContext;

  let roadCategory: ProjectStandardsContext["roadCategory"] = "UNKNOWN";
  const laneFact = findFactByKeys(inputs.facts, [/numberOfLanes/i, /lane/i]);
  if (laneFact?.factValue) {
    if (/4\s*-?\s*lane|four\s*-?\s*lane/i.test(laneFact.factValue)) {
      roadCategory = "4-LANE";
    } else if (/2\s*-?\s*lane|two\s*-?\s*lane/i.test(laneFact.factValue)) {
      roadCategory = "2-LANE";
    }
  }

  return {
    projectName: null,
    highwayNumber: null,
    projectType: null,
    roadCategory,
    terrain: "UNKNOWN",
    governedStandard: null,
    scheduleDDeviations: [],
  };
}

/**
 * Evaluates verified IRC:SP:84-2019 technical compliance rules and safely
 * withholds PASS/FAIL verdicts for UNVERIFIED, inapplicable, edition-conflicting,
 * or low-confidence entries.
 */
export function validateStandardsCompliance(
  inputs: ProjectValidationInputs,
  tolerances: ValidationToleranceConfig,
  activeCodeSet?: Set<string>
): ValidationFindingCandidate[] {
  const findings: ValidationFindingCandidate[] = [];
  const ctx = resolveContext(inputs);
  const lengthTolM = 0.05; // 50 mm rounding tolerance for cross-sectional widths

  for (const rule of IRC_MORTH_COMPLIANCE_REGISTER) {
    if (activeCodeSet && !activeCodeSet.has(rule.ruleCode)) continue;

    // 1. Strict UNVERIFIED guard
    if (rule.verificationStatus === "UNVERIFIED") {
      findings.push({
        ruleCode: rule.ruleCode,
        title: `${rule.title} (Verification Pending)`,
        checkCategory: "RULE_CHECK",
        validationStatus: "UNVERIFIED",
        severity: "INFO",
        explanation: `${rule.ruleCode} (${rule.standardName}, ${rule.clauseRef}) is marked UNVERIFIED. No PASS/FAIL verdict is emitted without verified official clause tables.`,
        expectedValue: `Verified source (${rule.sourceReference})`,
        actualValue: "UNVERIFIED",
        differenceValue: null,
        calculationFormula: rule.formulaDescription,
        calculationEvidence: {
          inputs: {
            standardName: rule.standardName,
            standardEdition: rule.standardEdition,
            clauseRef: rule.clauseRef,
            officialSourceUrl: rule.officialSourceUrl,
          },
          notes: ["Compliance verdict withheld pending official standard verification."],
        },
        sourceDocumentId: null,
        sourcePageNumber: null,
        relatedResultIds: [],
        suggestedAction: `Verify official clause text from ${rule.officialSourceUrl} before activating.`,
        dedupKey: `std:${rule.ruleCode}:unverified`,
      });
      continue;
    }

    // 2. Edition / Scope conflict guard
    if (
      ctx.governedStandard &&
      !/irc\s*:\s*sp\s*:\s*84\s*-\s*2019/i.test(ctx.governedStandard)
    ) {
      findings.push({
        ruleCode: rule.ruleCode,
        title: `${rule.title} — Standard Edition / Scope Conflict`,
        checkCategory: "RULE_CHECK",
        validationStatus: "NEEDS_REVIEW",
        severity: "MEDIUM",
        explanation: `Project specifies governing standard "${ctx.governedStandard}", which differs from ${rule.standardName} (${rule.standardEdition}). Automated IRC:SP:84-2019 PASS/FAIL evaluation is withheld to avoid silent edition mismatch.`,
        expectedValue: "IRC:SP:84-2019",
        actualValue: ctx.governedStandard,
        differenceValue: "Edition/standard mismatch",
        calculationFormula: rule.formulaDescription,
        calculationEvidence: {
          inputs: { governedStandard: ctx.governedStandard, ruleEdition: rule.standardEdition },
        },
        sourceDocumentId: null,
        sourcePageNumber: null,
        relatedResultIds: [],
        suggestedAction: "Confirm applicable IRC standard edition in Schedule-D before enforcing thresholds.",
        dedupKey: `std:${rule.ruleCode}:edition-conflict`,
      });
      continue;
    }

    // 3. Applicability guard: IRC:SP:84-2019 applies to 4-Lane highways
    if (ctx.roadCategory === "2-LANE") {
      findings.push({
        ruleCode: rule.ruleCode,
        title: `${rule.title} — Not Applicable (2-Lane Highway)`,
        checkCategory: "RULE_CHECK",
        validationStatus: "NEEDS_REVIEW",
        severity: "INFO",
        explanation: `${rule.ruleCode} (${rule.clauseRef}) applies to 4-lane highways under IRC:SP:84-2019, whereas project road category is 2-LANE (typically governed by IRC:SP:73).`,
        expectedValue: "4-LANE highway applicability",
        actualValue: ctx.roadCategory,
        differenceValue: null,
        calculationFormula: rule.formulaDescription,
        calculationEvidence: {
          inputs: { roadCategory: ctx.roadCategory, governedStandard: ctx.governedStandard },
        },
        sourceDocumentId: null,
        sourcePageNumber: null,
        relatedResultIds: [],
        suggestedAction: "Apply 2-lane highway manual (IRC:SP:73) if project is not 4-laning.",
        dedupKey: `std:${rule.ruleCode}:not-applicable-2lane`,
      });
      continue;
    }

    if (ctx.roadCategory === "UNKNOWN") {
      findings.push({
        ruleCode: rule.ruleCode,
        title: `${rule.title} — Applicability Uncertain`,
        checkCategory: "RULE_CHECK",
        validationStatus: "NEEDS_REVIEW",
        severity: "LOW",
        explanation: `Cannot confirm IRC:SP:84-2019 applicability for ${rule.ruleCode} (${rule.clauseRef}) because road lane configuration (4-LANE vs 2-LANE) is unknown.`,
        expectedValue: "Confirmed 4-LANE road category",
        actualValue: "UNKNOWN",
        differenceValue: null,
        calculationFormula: rule.formulaDescription,
        calculationEvidence: { inputs: { roadCategory: ctx.roadCategory } },
        sourceDocumentId: null,
        sourcePageNumber: null,
        relatedResultIds: [],
        suggestedAction: "Confirm 4-lane highway scope in project metadata or Schedule-D.",
        dedupKey: `std:${rule.ruleCode}:unknown-road-category`,
      });
      continue;
    }

    // 4. Rule-specific deterministic evaluations
    if (rule.ruleCode === "IRC-SP84-2019-2.2") {
      const speedFact = findFactByKeys(inputs.facts, [/designSpeed/i, /design_speed/i]);
      if (!speedFact) {
        findings.push({
          ruleCode: rule.ruleCode,
          title: `${rule.title} — Design Speed Not Extracted`,
          checkCategory: "RULE_CHECK",
          validationStatus: "NEEDS_REVIEW",
          severity: "LOW",
          explanation: `No extracted design speed fact was found to evaluate ${rule.clauseRef}.`,
          expectedValue: "Extracted design speed (km/h)",
          actualValue: "Missing",
          differenceValue: null,
          calculationFormula: rule.formulaDescription,
          calculationEvidence: { inputs: { terrain: ctx.terrain } },
          sourceDocumentId: null,
          sourcePageNumber: null,
          relatedResultIds: [],
          suggestedAction: "Extract design speed from the Main DPR Report or Schedule-B/C.",
          dedupKey: `std:${rule.ruleCode}:missing-speed`,
        });
        continue;
      }

      if (isLowConfidenceOrNeedsReview(speedFact.extractionStatus)) {
        findings.push({
          ruleCode: rule.ruleCode,
          title: `${rule.title} — Low-Confidence Extraction`,
          checkCategory: "RULE_CHECK",
          validationStatus: "NEEDS_REVIEW",
          severity: "MEDIUM",
          explanation: `Extracted design speed ("${speedFact.factValue ?? "null"}") has status ${speedFact.extractionStatus}; withheld from PASS/FAIL.`,
          expectedValue: "Verified design speed extraction",
          actualValue: speedFact.factValue,
          differenceValue: null,
          calculationFormula: rule.formulaDescription,
          calculationEvidence: { inputs: { extractionStatus: speedFact.extractionStatus } },
          sourceDocumentId: speedFact.documentId,
          sourcePageNumber: speedFact.sourcePageNumber,
          relatedResultIds: speedFact.extractionResultId ? [speedFact.extractionResultId] : [],
          suggestedAction: "Verify design speed on the cited PDF page.",
          dedupKey: `std:${rule.ruleCode}:low-conf:${speedFact.id}`,
        });
        continue;
      }

      if (ctx.terrain === "UNKNOWN") {
        findings.push({
          ruleCode: rule.ruleCode,
          title: `${rule.title} — Terrain Classification Unknown`,
          checkCategory: "RULE_CHECK",
          validationStatus: "NEEDS_REVIEW",
          severity: "MEDIUM",
          explanation: `Design speed (${speedFact.factValue} ${speedFact.unit ?? "km/h"}) cannot be evaluated against IRC:SP:84-2019 Table 2.1 without terrain classification (Plain/Rolling vs Mountainous/Steep).`,
          expectedValue: "Terrain: PLAIN_ROLLING or MOUNTAINOUS_STEEP",
          actualValue: "UNKNOWN",
          differenceValue: null,
          calculationFormula: rule.formulaDescription,
          calculationEvidence: { inputs: { speedRaw: speedFact.factValue, terrain: ctx.terrain } },
          sourceDocumentId: speedFact.documentId,
          sourcePageNumber: speedFact.sourcePageNumber,
          relatedResultIds: speedFact.extractionResultId ? [speedFact.extractionResultId] : [],
          suggestedAction: "Specify terrain classification in project metadata or DPR features.",
          dedupKey: `std:${rule.ruleCode}:unknown-terrain`,
        });
        continue;
      }

      const speedKmh =
        speedFact.numericValue !== null && (!speedFact.unit || /km/i.test(speedFact.unit))
          ? speedFact.numericValue
          : parseSpeedKmh(speedFact.factValue, speedFact.unit);
      if (speedKmh === null) {
        findings.push({
          ruleCode: rule.ruleCode,
          title: `${rule.title} — Unparseable Design Speed`,
          checkCategory: "RULE_CHECK",
          validationStatus: "NEEDS_REVIEW",
          severity: "MEDIUM",
          explanation: `Could not parse numeric design speed from "${speedFact.factValue ?? "null"}".`,
          expectedValue: "Numeric speed in km/h",
          actualValue: speedFact.factValue,
          differenceValue: null,
          calculationFormula: rule.formulaDescription,
          calculationEvidence: { inputs: { raw: speedFact.factValue, unit: speedFact.unit } },
          sourceDocumentId: speedFact.documentId,
          sourcePageNumber: speedFact.sourcePageNumber,
          relatedResultIds: speedFact.extractionResultId ? [speedFact.extractionResultId] : [],
          suggestedAction: "Clarify design speed unit and value.",
          dedupKey: `std:${rule.ruleCode}:unparseable`,
        });
        continue;
      }

      const ruling = ctx.terrain === "PLAIN_ROLLING" ? 100 : 60;
      const minimum = ctx.terrain === "PLAIN_ROLLING" ? 80 : 40;
      const status =
        speedKmh >= ruling ? "PASS" : speedKmh >= minimum ? "WARNING" : "FAIL";
      const severity =
        status === "PASS" ? "INFO" : status === "WARNING" ? "MEDIUM" : "HIGH";

      findings.push({
        ruleCode: rule.ruleCode,
        title:
          status === "PASS"
            ? `Design Speed Complies with IRC:SP:84-2019 (${speedKmh} km/h)`
            : status === "WARNING"
              ? `Design Speed Below Ruling Speed (${speedKmh} km/h vs ${ruling} km/h)`
              : `Design Speed Below Minimum IRC:SP:84-2019 Limit (${speedKmh} km/h < ${minimum} km/h)`,
        checkCategory: "RULE_CHECK",
        validationStatus: status,
        severity,
        explanation: `Observed design speed ${speedKmh.toFixed(1)} km/h for ${ctx.terrain} terrain vs IRC:SP:84-2019 Table 2.1 (Ruling: ${ruling} km/h, Minimum: ${minimum} km/h).${status === "WARNING" ? " Per Cl. 2.2.2, minimum design speed is restricted to locations with site/land constraints." : ""}`,
        expectedValue: `>= ${ruling} km/h (Ruling); >= ${minimum} km/h (Min)`,
        actualValue: `${speedKmh.toFixed(1)} km/h`,
        differenceValue: `${(speedKmh - ruling).toFixed(1)} km/h vs Ruling`,
        calculationFormula: rule.formulaDescription,
        calculationEvidence: {
          inputs: { speedKmh, terrain: ctx.terrain, rulingKmh: ruling, minimumKmh: minimum },
          notes: [`Clause: ${rule.clauseRef}`, `Source: ${rule.officialSourceUrl}`],
        },
        sourceDocumentId: speedFact.documentId,
        sourcePageNumber: speedFact.sourcePageNumber,
        relatedResultIds: speedFact.extractionResultId ? [speedFact.extractionResultId] : [],
        suggestedAction:
          status === "PASS"
            ? null
            : status === "WARNING"
              ? "Document site/land constraint justification in Schedule-D / geometric design report per Cl. 2.2.2."
              : "Increase design speed to at least the Table 2.1 minimum or record an approved NHAI/IRC deviation.",
        dedupKey: `std:${rule.ruleCode}:${speedFact.id}`,
      });
    } else if (rule.ruleCode === "IRC-SP84-2019-2.3-ROW") {
      const rowFact = findFactByKeys(inputs.facts, [/proposedRow/i, /rightOfWay/i, /rowWidth/i]);
      if (!rowFact) {
        findings.push({
          ruleCode: rule.ruleCode,
          title: `${rule.title} — ROW Not Extracted`,
          checkCategory: "RULE_CHECK",
          validationStatus: "NEEDS_REVIEW",
          severity: "LOW",
          explanation: `No ROW width fact extracted for ${rule.clauseRef}.`,
          expectedValue: ">= 60 m (proposed open country)",
          actualValue: "Missing",
          differenceValue: null,
          calculationFormula: rule.formulaDescription,
          calculationEvidence: { inputs: {} },
          sourceDocumentId: null,
          sourcePageNumber: null,
          relatedResultIds: [],
          suggestedAction: "Extract proposed ROW width from the DPR or Schedule-A.",
          dedupKey: `std:${rule.ruleCode}:missing`,
        });
        continue;
      }

      const rawVal = rowFact.factValue ?? "";
      if (/existing\s+right\s+of\s+way|erow/i.test(rawVal) && !/proposed\s+row\s*(?:width)?\s*(?:is|=|:)\s*\d+/i.test(rawVal)) {
        findings.push({
          ruleCode: rule.ruleCode,
          title: `${rule.title} — Only Existing ROW Extracted (Proposed ROW Review Needed)`,
          checkCategory: "RULE_CHECK",
          validationStatus: "NEEDS_REVIEW",
          severity: "INFO",
          explanation: `Extracted ROW fact describes Existing ROW ("${rawVal.slice(0, 140)}"), whereas IRC:SP:84-2019 Clause 2.3 (60 m) governs Proposed ROW in open country.`,
          expectedValue: "Proposed ROW >= 60 m",
          actualValue: rawVal.slice(0, 120),
          differenceValue: null,
          calculationFormula: rule.formulaDescription,
          calculationEvidence: { inputs: { rawVal } },
          sourceDocumentId: rowFact.documentId,
          sourcePageNumber: rowFact.sourcePageNumber,
          relatedResultIds: rowFact.extractionResultId ? [rowFact.extractionResultId] : [],
          suggestedAction: "Verify proposed ROW width (PROW) in Schedule-A / Land Acquisition plan.",
          dedupKey: `std:${rule.ruleCode}:erow-only:${rowFact.id}`,
        });
        continue;
      }

      if (isLowConfidenceOrNeedsReview(rowFact.extractionStatus)) {
        findings.push({
          ruleCode: rule.ruleCode,
          title: `${rule.title} — Low-Confidence Extraction`,
          checkCategory: "RULE_CHECK",
          validationStatus: "NEEDS_REVIEW",
          severity: "MEDIUM",
          explanation: `Proposed ROW extraction has status ${rowFact.extractionStatus}; withheld from PASS/FAIL.`,
          expectedValue: ">= 60 m",
          actualValue: rawVal,
          differenceValue: null,
          calculationFormula: rule.formulaDescription,
          calculationEvidence: { inputs: { extractionStatus: rowFact.extractionStatus } },
          sourceDocumentId: rowFact.documentId,
          sourcePageNumber: rowFact.sourcePageNumber,
          relatedResultIds: rowFact.extractionResultId ? [rowFact.extractionResultId] : [],
          suggestedAction: "Verify proposed ROW width on the cited page.",
          dedupKey: `std:${rule.ruleCode}:low-conf:${rowFact.id}`,
        });
        continue;
      }

      const rowM =
        rowFact.numericValue !== null
          ? parseLengthMeters(String(rowFact.numericValue), rowFact.unit ?? "m")
          : parseLengthMeters(rawVal, rowFact.unit);
      if (rowM === null) continue;

      const passed = rowM + lengthTolM >= 60;
      findings.push({
        ruleCode: rule.ruleCode,
        title: passed
          ? `Proposed ROW Complies with IRC:SP:84-2019 (${rowM.toFixed(1)} m >= 60 m)`
          : `Proposed ROW Below IRC:SP:84-2019 Minimum (${rowM.toFixed(1)} m < 60 m)`,
        checkCategory: "RULE_CHECK",
        validationStatus: passed ? "PASS" : "FAIL",
        severity: passed ? "INFO" : "HIGH",
        explanation: `Observed proposed ROW width ${rowM.toFixed(2)} m vs IRC:SP:84-2019 Clause 2.3 open-country minimum of 60.0 m (tolerance ±${lengthTolM} m).`,
        expectedValue: ">= 60.0 m",
        actualValue: `${rowM.toFixed(2)} m`,
        differenceValue: `${(rowM - 60).toFixed(2)} m`,
        calculationFormula: rule.formulaDescription,
        calculationEvidence: {
          inputs: { proposedRowM: rowM, requiredMinM: 60 },
          toleranceApplied: { lengthTolM },
        },
        sourceDocumentId: rowFact.documentId,
        sourcePageNumber: rowFact.sourcePageNumber,
        relatedResultIds: rowFact.extractionResultId ? [rowFact.extractionResultId] : [],
        suggestedAction: passed ? null : "Verify ROW adequacy or document urban/built-up constraint justification.",
        dedupKey: `std:${rule.ruleCode}:${rowFact.id}`,
      });
    } else if (rule.ruleCode === "IRC-SP84-2019-2.4") {
      const cwFact = findFactByKeys(inputs.facts, [/laneWidth/i, /carriagewayWidth/i, /proposedCarriagewayWidth/i]);
      const cwMeters =
        cwFact?.numericValue !== null && cwFact?.numericValue !== undefined
          ? parseLengthMeters(String(cwFact.numericValue), cwFact.unit ?? "m")
          : cwFact?.factValue
            ? parseLengthMeters(cwFact.factValue, cwFact.unit)
            : inputs.carriagewayWidthM;

      if (cwFact && isLowConfidenceOrNeedsReview(cwFact.extractionStatus)) {
        findings.push({
          ruleCode: rule.ruleCode,
          title: `${rule.title} — Low-Confidence Extraction`,
          checkCategory: "RULE_CHECK",
          validationStatus: "NEEDS_REVIEW",
          severity: "MEDIUM",
          explanation: `Carriageway/lane width extraction has status ${cwFact.extractionStatus}; withheld from PASS/FAIL.`,
          expectedValue: "Lane >= 3.5 m / Unidirectional >= 7.0 m",
          actualValue: cwFact.factValue,
          differenceValue: null,
          calculationFormula: rule.formulaDescription,
          calculationEvidence: { inputs: { extractionStatus: cwFact.extractionStatus } },
          sourceDocumentId: cwFact.documentId,
          sourcePageNumber: cwFact.sourcePageNumber,
          relatedResultIds: cwFact.extractionResultId ? [cwFact.extractionResultId] : [],
          suggestedAction: "Verify lane/carriageway width on the cited PDF page.",
          dedupKey: `std:${rule.ruleCode}:low-conf:${cwFact.id}`,
        });
        continue;
      }

      if (cwMeters === null || cwMeters === undefined) {
        findings.push({
          ruleCode: rule.ruleCode,
          title: `${rule.title} — Width Not Extracted`,
          checkCategory: "RULE_CHECK",
          validationStatus: "NEEDS_REVIEW",
          severity: "LOW",
          explanation: `No lane or carriageway width extracted to evaluate ${rule.clauseRef}.`,
          expectedValue: "Lane >= 3.5 m / Unidirectional >= 7.0 m / 4-Lane >= 14.0 m",
          actualValue: "Missing",
          differenceValue: null,
          calculationFormula: rule.formulaDescription,
          calculationEvidence: { inputs: {} },
          sourceDocumentId: null,
          sourcePageNumber: null,
          relatedResultIds: [],
          suggestedAction: "Extract lane or main carriageway width from TCS / Schedule-B.",
          dedupKey: `std:${rule.ruleCode}:missing`,
        });
        continue;
      }

      // Determine whether extracted value represents single-lane (~3.0-4.0m), unidirectional 2-lane (~6.0-9.0m), or total 4-lane (~12.0-16.0m)
      const isExplicitLane = cwFact ? /laneWidth|lane_width/i.test(cwFact.factKey) : false;
      const requiredM = isExplicitLane
        ? 3.5
        : cwMeters <= 4.5
          ? 3.5
          : cwMeters <= 10.5
            ? 7.0
            : 14.0;
      const scopeLabel =
        requiredM === 3.5
          ? "single lane"
          : requiredM === 7.0
            ? "2-lane unidirectional carriageway"
            : "4-lane divided carriageway";

      const passed = cwMeters + lengthTolM >= requiredM;
      findings.push({
        ruleCode: rule.ruleCode,
        title: passed
          ? `Carriageway Width Complies with IRC:SP:84-2019 (${cwMeters.toFixed(2)} m >= ${requiredM.toFixed(1)} m)`
          : `Carriageway Width Below IRC:SP:84-2019 (${cwMeters.toFixed(2)} m < ${requiredM.toFixed(1)} m)`,
        checkCategory: "RULE_CHECK",
        validationStatus: passed ? "PASS" : "FAIL",
        severity: passed ? "INFO" : "CRITICAL",
        explanation: `Observed ${scopeLabel} width ${cwMeters.toFixed(2)} m vs IRC:SP:84-2019 Clause 2.3/2.4 minimum ${requiredM.toFixed(1)} m (3.5 m per lane, tolerance ±${lengthTolM} m).`,
        expectedValue: `>= ${requiredM.toFixed(1)} m (${scopeLabel})`,
        actualValue: `${cwMeters.toFixed(2)} m`,
        differenceValue: `${(cwMeters - requiredM).toFixed(2)} m`,
        calculationFormula: rule.formulaDescription,
        calculationEvidence: {
          inputs: { observedWidthM: cwMeters, requiredMinM: requiredM, scopeLabel },
          toleranceApplied: { lengthTolM },
        },
        sourceDocumentId: cwFact?.documentId ?? null,
        sourcePageNumber: cwFact?.sourcePageNumber ?? null,
        relatedResultIds: cwFact?.extractionResultId ? [cwFact.extractionResultId] : [],
        suggestedAction: passed ? null : `Ensure ${scopeLabel} width meets IRC:SP:84-2019 Cl. 2.4 (${requiredM.toFixed(1)} m).`,
        dedupKey: `std:${rule.ruleCode}:${cwFact?.id ?? "project"}`,
      });
    } else if (rule.ruleCode === "IRC-SP84-2019-2.5") {
      const medianFact = findFactByKeys(inputs.facts, [/medianWidth/i, /median_width/i]);
      const hasDeviation = ctx.scheduleDDeviations.some((d) => /median/i.test(d));
      if (!medianFact) {
        findings.push({
          ruleCode: rule.ruleCode,
          title: `${rule.title} — ${hasDeviation ? "Governed by Schedule-D/B Deviation" : "Median Width Not Extracted"}`,
          checkCategory: "RULE_CHECK",
          validationStatus: hasDeviation ? "WARNING" : "NEEDS_REVIEW",
          severity: hasDeviation ? "LOW" : "LOW",
          explanation: hasDeviation
            ? `Schedule-D documents a deviation for Median width ("The median type & width of median is specified in Schedule B as per TCS"), superseding generic IRC:SP:84-2019 Clause 2.5 open-country defaults.`
            : `No median width extracted to evaluate ${rule.clauseRef}.`,
          expectedValue: hasDeviation ? "Per Schedule-B / TCS (Schedule-D deviation)" : ">= 5.0 m (raised) / >= 2.5 m (built-up)",
          actualValue: hasDeviation ? "Schedule-D Deviation" : "Missing",
          differenceValue: null,
          calculationFormula: rule.formulaDescription,
          calculationEvidence: { inputs: { hasScheduleDDeviation: hasDeviation } },
          sourceDocumentId: null,
          sourcePageNumber: null,
          relatedResultIds: [],
          suggestedAction: hasDeviation
            ? "Verify median widths against Schedule-B TCS drawings."
            : "Extract median width from TCS / Schedule-B.",
          dedupKey: `std:${rule.ruleCode}:${hasDeviation ? "sched-d-dev" : "missing"}`,
        });
        continue;
      }

      const medianM =
        medianFact.numericValue !== null
          ? parseLengthMeters(String(medianFact.numericValue), medianFact.unit ?? "m")
          : parseLengthMeters(medianFact.factValue, medianFact.unit);
      if (medianM === null) continue;

      const isBuiltUp = /built[-\s]?up|urban|town/i.test(medianFact.factKey + " " + (medianFact.sourceQuote ?? ""));
      const isDepressed = /depressed/i.test(medianFact.factKey + " " + (medianFact.sourceQuote ?? ""));
      const requiredM = isBuiltUp ? 2.5 : isDepressed ? 7.0 : 5.0;
      const passed = medianM + lengthTolM >= requiredM;

      findings.push({
        ruleCode: rule.ruleCode,
        title: passed
          ? `Median Width Complies with IRC:SP:84-2019 (${medianM.toFixed(2)} m >= ${requiredM.toFixed(1)} m)`
          : hasDeviation
            ? `Median Width Below Cl. 2.5 Default (${medianM.toFixed(2)} m < ${requiredM.toFixed(1)} m) — Schedule-D Deviation Applies`
            : `Median Width Below IRC:SP:84-2019 Minimum (${medianM.toFixed(2)} m < ${requiredM.toFixed(1)} m)`,
        checkCategory: "RULE_CHECK",
        validationStatus: passed ? "PASS" : hasDeviation ? "WARNING" : "FAIL",
        severity: passed ? "INFO" : "MEDIUM",
        explanation: `Observed median width ${medianM.toFixed(2)} m vs IRC:SP:84-2019 Cl. 2.5 (${requiredM.toFixed(1)} m).${hasDeviation ? " Schedule-D delegates median width to Schedule-B TCS." : ""}`,
        expectedValue: `>= ${requiredM.toFixed(1)} m`,
        actualValue: `${medianM.toFixed(2)} m`,
        differenceValue: `${(medianM - requiredM).toFixed(2)} m`,
        calculationFormula: rule.formulaDescription,
        calculationEvidence: { inputs: { medianM, requiredM, hasDeviation } },
        sourceDocumentId: medianFact.documentId,
        sourcePageNumber: medianFact.sourcePageNumber,
        relatedResultIds: medianFact.extractionResultId ? [medianFact.extractionResultId] : [],
        suggestedAction: passed ? null : "Confirm median width against Schedule-B TCS and Schedule-D.",
        dedupKey: `std:${rule.ruleCode}:${medianFact.id}`,
      });
    } else if (rule.ruleCode === "IRC-SP84-2019-2.6") {
      const shFact = findFactByKeys(inputs.facts, [/pavedShoulder/i, /shoulderWidth/i]);
      if (!shFact) {
        findings.push({
          ruleCode: rule.ruleCode,
          title: `${rule.title} — Paved Shoulder Not Extracted`,
          checkCategory: "RULE_CHECK",
          validationStatus: "NEEDS_REVIEW",
          severity: "LOW",
          explanation: `No paved shoulder width fact extracted to evaluate ${rule.clauseRef}.`,
          expectedValue: "Plain/Rolling: >= 2.5 m; Mountainous: >= 1.5 m",
          actualValue: "Missing",
          differenceValue: null,
          calculationFormula: rule.formulaDescription,
          calculationEvidence: { inputs: { terrain: ctx.terrain } },
          sourceDocumentId: null,
          sourcePageNumber: null,
          relatedResultIds: [],
          suggestedAction: "Extract paved shoulder width from TCS / Schedule-B.",
          dedupKey: `std:${rule.ruleCode}:missing`,
        });
        continue;
      }

      if (ctx.terrain === "UNKNOWN") {
        findings.push({
          ruleCode: rule.ruleCode,
          title: `${rule.title} — Terrain Classification Unknown`,
          checkCategory: "RULE_CHECK",
          validationStatus: "NEEDS_REVIEW",
          severity: "MEDIUM",
          explanation: `Paved shoulder width (${shFact.factValue} ${shFact.unit ?? "m"}) requires terrain classification to select 2.5 m (Plain/Rolling) vs 1.5 m (Mountainous/Steep).`,
          expectedValue: "Known terrain classification",
          actualValue: "UNKNOWN",
          differenceValue: null,
          calculationFormula: rule.formulaDescription,
          calculationEvidence: { inputs: { terrain: ctx.terrain } },
          sourceDocumentId: shFact.documentId,
          sourcePageNumber: shFact.sourcePageNumber,
          relatedResultIds: shFact.extractionResultId ? [shFact.extractionResultId] : [],
          suggestedAction: "Specify terrain classification before enforcing Cl. 2.6.",
          dedupKey: `std:${rule.ruleCode}:unknown-terrain`,
        });
        continue;
      }

      const shM =
        shFact.numericValue !== null
          ? parseLengthMeters(String(shFact.numericValue), shFact.unit ?? "m")
          : parseLengthMeters(shFact.factValue, shFact.unit);
      if (shM === null) continue;

      const requiredM = ctx.terrain === "PLAIN_ROLLING" ? 2.5 : 1.5;
      const passed = shM + lengthTolM >= requiredM;
      findings.push({
        ruleCode: rule.ruleCode,
        title: passed
          ? `Paved Shoulder Width Complies with IRC:SP:84-2019 (${shM.toFixed(2)} m >= ${requiredM.toFixed(1)} m)`
          : `Paved Shoulder Width Below IRC:SP:84-2019 (${shM.toFixed(2)} m < ${requiredM.toFixed(1)} m)`,
        checkCategory: "RULE_CHECK",
        validationStatus: passed ? "PASS" : "FAIL",
        severity: passed ? "INFO" : "MEDIUM",
        explanation: `Observed paved shoulder width ${shM.toFixed(2)} m for ${ctx.terrain} terrain vs IRC:SP:84-2019 Cl. 2.6 minimum ${requiredM.toFixed(1)} m.`,
        expectedValue: `>= ${requiredM.toFixed(1)} m`,
        actualValue: `${shM.toFixed(2)} m`,
        differenceValue: `${(shM - requiredM).toFixed(2)} m`,
        calculationFormula: rule.formulaDescription,
        calculationEvidence: { inputs: { pavedShoulderM: shM, requiredM, terrain: ctx.terrain } },
        sourceDocumentId: shFact.documentId,
        sourcePageNumber: shFact.sourcePageNumber,
        relatedResultIds: shFact.extractionResultId ? [shFact.extractionResultId] : [],
        suggestedAction: passed ? null : "Verify paved shoulder width against TCS and IRC:SP:84-2019 Cl. 2.6.",
        dedupKey: `std:${rule.ruleCode}:${shFact.id}`,
      });
    } else if (rule.ruleCode === "IRC-SP84-2019-7.3") {
      const hasDeviation = ctx.scheduleDDeviations.some((d) => /width\s+of\s+structure|7\.3/i.test(d));
      const structsWithWidth = inputs.structures.filter((s) => s.carriagewayWidth);
      const approachCwM = inputs.carriagewayWidthM;

      if (structsWithWidth.length === 0 || approachCwM === null) {
        findings.push({
          ruleCode: rule.ruleCode,
          title: `${rule.title} — ${hasDeviation ? "Governed by Schedule-D/B GAD" : "Structure/Approach Width Incomplete"}`,
          checkCategory: "RULE_CHECK",
          validationStatus: hasDeviation ? "WARNING" : "NEEDS_REVIEW",
          severity: "LOW",
          explanation: hasDeviation
            ? `Schedule-D Cl. 7.3 specifies that structure widths follow Schedule-B GADs; extracted structure carriageway width or approach width is incomplete.`
            : `Structure width continuity check (${rule.clauseRef}) requires both extracted structure carriagewayWidth and project approach carriagewayWidthM.`,
          expectedValue: "Structure width >= approach carriageway width",
          actualValue: structsWithWidth.length === 0 ? "Missing structure widths" : "Missing approach carriageway width",
          differenceValue: null,
          calculationFormula: rule.formulaDescription,
          calculationEvidence: {
            inputs: { structuresWithWidthCount: structsWithWidth.length, approachCwM, hasDeviation },
          },
          sourceDocumentId: null,
          sourcePageNumber: null,
          relatedResultIds: [],
          suggestedAction: "Ensure structure deck widths and approach carriageway width are extracted and verified against GADs.",
          dedupKey: `std:${rule.ruleCode}:incomplete`,
        });
        continue;
      }

      for (const st of structsWithWidth) {
        if (isLowConfidenceOrNeedsReview(st.extractionStatus)) {
          findings.push({
            ruleCode: rule.ruleCode,
            title: `${rule.title} — Low-Confidence Structure Width (${st.structureIdCode ?? st.id})`,
            checkCategory: "RULE_CHECK",
            validationStatus: "NEEDS_REVIEW",
            severity: "MEDIUM",
            explanation: `Structure "${st.structureIdCode ?? st.structureType ?? st.id}" width ("${st.carriagewayWidth}") has status ${st.extractionStatus}.`,
            expectedValue: `>= ${approachCwM.toFixed(2)} m`,
            actualValue: st.carriagewayWidth,
            differenceValue: null,
            calculationFormula: rule.formulaDescription,
            calculationEvidence: { inputs: { extractionStatus: st.extractionStatus } },
            sourceDocumentId: st.documentId,
            sourcePageNumber: st.sourcePageNumber,
            relatedResultIds: st.extractionResultId ? [st.extractionResultId] : [],
            suggestedAction: "Verify structure deck width on the cited GAD/PDF page.",
            dedupKey: `std:${rule.ruleCode}:low-conf:${st.id}`,
          });
          continue;
        }

        const stWidthM = parseLengthMeters(st.carriagewayWidth, "m");
        if (stWidthM === null) continue;
        // Compare against unidirectional (7.0 m) or full approach width depending on whether deck is single-carriageway or full-width
        const refApproachM =
          approachCwM >= 12 && stWidthM <= 11 ? approachCwM / 2 : approachCwM;
        const passed = stWidthM + lengthTolM >= refApproachM;

        findings.push({
          ruleCode: rule.ruleCode,
          title: passed
            ? `Structure Width Complies (${st.structureIdCode ?? st.structureType ?? "Structure"}: ${stWidthM.toFixed(2)} m)`
            : hasDeviation
              ? `Structure Width Narrower Than Approach (${st.structureIdCode ?? "Structure"}: ${stWidthM.toFixed(2)} m < ${refApproachM.toFixed(2)} m) — Schedule-D Cl. 7.3`
              : `Structure Width Narrower Than Approach (${st.structureIdCode ?? "Structure"}: ${stWidthM.toFixed(2)} m < ${refApproachM.toFixed(2)} m)`,
          checkCategory: "RULE_CHECK",
          validationStatus: passed ? "PASS" : hasDeviation ? "WARNING" : "FAIL",
          severity: passed ? "INFO" : "HIGH",
          explanation: `Structure "${st.structureIdCode ?? st.structureType ?? st.id}" deck/carriageway width ${stWidthM.toFixed(2)} m vs approach width ${refApproachM.toFixed(2)} m (${rule.clauseRef}).`,
          expectedValue: `>= ${refApproachM.toFixed(2)} m`,
          actualValue: `${stWidthM.toFixed(2)} m`,
          differenceValue: `${(stWidthM - refApproachM).toFixed(2)} m`,
          calculationFormula: rule.formulaDescription,
          calculationEvidence: {
            inputs: { structureWidthM: stWidthM, approachRefM: refApproachM, hasDeviation },
            toleranceApplied: { lengthTolM },
          },
          sourceDocumentId: st.documentId,
          sourcePageNumber: st.sourcePageNumber,
          relatedResultIds: st.extractionResultId ? [st.extractionResultId] : [],
          suggestedAction: passed ? null : "Verify structure deck width against Schedule-B GAD to prevent traffic bottleneck.",
          dedupKey: `std:${rule.ruleCode}:${st.id}`,
        });
      }
    }
  }

  // Silence unused parameter lint while keeping signature aligned with other validators
  void tolerances;
  return findings;
}
