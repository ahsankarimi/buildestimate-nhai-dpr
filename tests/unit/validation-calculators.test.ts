import { describe, expect, it } from "vitest";
import {
  BUILTIN_ENGINEERING_RULES,
  evaluateRuleDefinition,
} from "@/modules/validation/rules/registry";
import type { EngineeringRuleDefinition } from "@/modules/validation/rules/types";
import {
  DEFAULT_VALIDATION_TOLERANCE,
  type ExtractedBoqValidationRow,
  type ExtractedFactValidationRow,
  type ExtractedScheduleValidationRow,
  type ProjectValidationInputs,
} from "@/modules/validation/types";
import { validateBoqItems } from "@/modules/validation/validators/boq-validator";
import {
  parseSpanArrangement,
  validateProjectQuantities,
} from "@/modules/validation/validators/quantity-validator";
import {
  parseDurationDays,
  parseScheduleTimePoint,
  validateProjectSchedules,
} from "@/modules/validation/validators/schedule-validator";

function makeBoqItem(
  overrides: Partial<ExtractedBoqValidationRow>
): ExtractedBoqValidationRow {
  return {
    id: overrides.id ?? "boq-1",
    extractionResultId: overrides.extractionResultId ?? "res-boq-1",
    documentId: overrides.documentId ?? "doc-1",
    sourcePageNumber: overrides.sourcePageNumber ?? 3,
    itemNumber: overrides.itemNumber ?? "1.1",
    morthSpecRef: overrides.morthSpecRef ?? "301",
    description: overrides.description ?? "Excavation in soil",
    unit: overrides.unit === undefined ? "cum" : overrides.unit,
    rawQuantity: overrides.rawQuantity === undefined ? "100" : overrides.rawQuantity,
    rawRate: overrides.rawRate === undefined ? "250" : overrides.rawRate,
    rawAmount: overrides.rawAmount === undefined ? "25000" : overrides.rawAmount,
    normalizedQuantity:
      overrides.normalizedQuantity === undefined ? 100 : overrides.normalizedQuantity,
    normalizedRateInr:
      overrides.normalizedRateInr === undefined ? 250 : overrides.normalizedRateInr,
    normalizedAmountInr:
      overrides.normalizedAmountInr === undefined ? 25000 : overrides.normalizedAmountInr,
    extractionStatus: overrides.extractionStatus ?? "EXTRACTED",
  };
}

describe("Module 4 Validators — BOQ Arithmetic (Unit)", () => {
  it("passes exact Quantity × Rate = Amount and rounding within configured tolerance", () => {
    const items: ExtractedBoqValidationRow[] = [
      makeBoqItem({ id: "b1", normalizedQuantity: 100, normalizedRateInr: 250, normalizedAmountInr: 25000 }),
      makeBoqItem({
        id: "b2",
        itemNumber: "1.2",
        normalizedQuantity: 12.3,
        normalizedRateInr: 41.15,
        normalizedAmountInr: 506.9, // 506.145 -> diff ~0.755 within default ±1 INR tolerance
      }),
      makeBoqItem({
        id: "b-gt",
        itemNumber: "Total",
        unit: null,
        rawQuantity: null,
        rawRate: null,
        normalizedQuantity: null,
        normalizedRateInr: null,
        rawAmount: "25506.90",
        normalizedAmountInr: 25506.9,
        description: "Grand Total of BOQ",
      }),
    ];

    const findings = validateBoqItems(items, [], DEFAULT_VALIDATION_TOLERANCE);
    const arithFindings = findings.filter((f) => f.ruleCode === "DET-BOQ-001");
    expect(arithFindings).toHaveLength(2);
    expect(arithFindings.every((f) => f.validationStatus === "PASS")).toBe(true);

    const gtFinding = findings.find((f) => f.dedupKey.startsWith("boq:grand-total:"));
    expect(gtFinding?.validationStatus).toBe("PASS");
  });

  it("detects arithmetic mismatch, subtotal mismatch, negative values, missing fields, and unit inconsistency without altering source items", () => {
    const itemMismatch = makeBoqItem({
      id: "b-bad-math",
      itemNumber: "2.1",
      unit: "cum",
      normalizedQuantity: 100,
      normalizedRateInr: 500,
      normalizedAmountInr: 55000, // expected 50,000 -> +5,000 diff
      sourcePageNumber: 7,
    });
    const itemNegative = makeBoqItem({
      id: "b-neg",
      itemNumber: "2.2",
      unit: "m3", // inconsistent alias vs cum
      rawQuantity: "-10",
      normalizedQuantity: -10,
      normalizedRateInr: 200,
      normalizedAmountInr: 2000,
    });
    const itemMissing = makeBoqItem({
      id: "b-missing",
      itemNumber: "2.3",
      unit: "custom_weird_unit",
      rawQuantity: null,
      rawRate: null,
      rawAmount: null,
      normalizedQuantity: null,
      normalizedRateInr: null,
      normalizedAmountInr: null,
    });
    const subRow = makeBoqItem({
      id: "b-sub",
      itemNumber: "",
      unit: null,
      rawQuantity: null,
      rawRate: null,
      normalizedQuantity: null,
      normalizedRateInr: null,
      rawAmount: "60000",
      normalizedAmountInr: 60000, // section regular items = 55000 + 2000 = 57000 -> mismatch
      description: "Sub Total Section 2",
    });

    const findings = validateBoqItems(
      [itemMismatch, itemNegative, itemMissing, subRow],
      [],
      DEFAULT_VALIDATION_TOLERANCE
    );

    // Ensure raw input was never silently corrected
    expect(itemMismatch.normalizedAmountInr).toBe(55000);

    const mathFail = findings.find((f) => f.dedupKey === "boq:arithmetic:b-bad-math");
    expect(mathFail?.validationStatus).toBe("FAIL");
    expect(mathFail?.sourcePageNumber).toBe(7);
    expect(mathFail?.calculationFormula).toContain("100 × 500");

    const negFail = findings.find((f) => f.dedupKey === "boq:numeric-validity:b-neg");
    expect(negFail?.validationStatus).toBe("FAIL");
    expect(negFail?.severity).toBe("CRITICAL");

    const missingWarn = findings.find((f) => f.dedupKey === "boq:missing:b-missing");
    expect(missingWarn?.validationStatus).toBe("WARNING");

    const unitUnrec = findings.find((f) => f.dedupKey === "boq:unit-unrecognized:b-missing");
    expect(unitUnrec?.validationStatus).toBe("WARNING");

    const unitAlias = findings.find((f) => f.dedupKey === "boq:unit-alias:cum");
    expect(unitAlias?.validationStatus).toBe("WARNING");

    const subFail = findings.find((f) => f.dedupKey === "boq:subtotal:b-sub");
    expect(subFail?.validationStatus).toBe("FAIL");
  });
});

describe("Module 4 Validators — Quantity Geometry (Unit)", () => {
  it("parses span arrangements and validates Length, Area, Volume, Count deterministically", () => {
    const parsedSpan = parseSpanArrangement("2 x 15m + 1 x 30m");
    expect(parsedSpan).toEqual({
      totalSpans: 3,
      totalLengthM: 60,
      expression: "2×15m + 1×30m",
    });

    const facts: ExtractedFactValidationRow[] = [
      {
        id: "f-chainage",
        extractionResultId: "res-f1",
        documentId: "doc-1",
        sourcePageNumber: 2,
        factCategory: "PROJECT_META",
        factKey: "project_chainage_span",
        factValue: "Km 10+000 to Km 50+000",
        numericValue: 40,
        unit: "km",
        chainageFromKm: 10,
        chainageToKm: 50,
        sourceQuote: "Chainage Km 10.000 to Km 50.000",
        extractionStatus: "EXTRACTED",
      },
      {
        id: "f-area",
        extractionResultId: "res-f2",
        documentId: "doc-1",
        sourcePageNumber: 5,
        factCategory: "PAVEMENT",
        factKey: "pavement_surface_area",
        factValue: "140000 sqm",
        numericValue: 150000, // Expected: 10km * 1000 * 14m = 140,000 -> Mismatch!
        unit: "sqm",
        chainageFromKm: 10,
        chainageToKm: 20,
        sourceQuote: "Surface area 150000 sqm",
        extractionStatus: "EXTRACTED",
      },
    ];

    const inputs: ProjectValidationInputs = {
      projectId: "proj-1",
      projectLengthKm: 40, // Matches 50 - 10 = 40
      carriagewayWidthM: 14,
      boqItems: [],
      structures: [
        {
          id: "st-1",
          extractionResultId: "res-s1",
          documentId: "doc-1",
          sourcePageNumber: 9,
          structureIdCode: "MJB-1",
          chainage: "Km 22+400",
          structureType: "MAJOR_BRIDGE",
          spanArrangement: "3 x 25m",
          totalLength: "90 m", // Expected 75m -> FAIL
          carriagewayWidth: "12 m",
          numberOfSpans: 3, // Matches 3 -> PASS
          foundationType: "Pile",
          otherDimensionsJson: {
            thicknessM: 0.5,
            reportedAreaSqm: 1080, // 90 * 12 = 1080 -> PASS
            reportedVolumeCum: 600, // 90 * 12 * 0.5 = 540 -> FAIL
          },
          extractionStatus: "EXTRACTED",
        },
      ],
      schedules: [],
      facts,
    };

    const findings = validateProjectQuantities(inputs, DEFAULT_VALIDATION_TOLERANCE);

    expect(findings.find((f) => f.dedupKey === "qty:project-length:f-chainage")?.validationStatus).toBe("PASS");
    expect(findings.find((f) => f.dedupKey === "qty:structure-count:st-1")?.validationStatus).toBe("PASS");
    expect(findings.find((f) => f.dedupKey === "qty:structure-length:st-1")?.validationStatus).toBe("FAIL");
    expect(findings.find((f) => f.dedupKey === "qty:structure-area:st-1")?.validationStatus).toBe("PASS");
    expect(findings.find((f) => f.dedupKey === "qty:structure-volume:st-1")?.validationStatus).toBe("FAIL");
    expect(findings.find((f) => f.dedupKey === "qty:fact-area:f-area")?.validationStatus).toBe("FAIL");
  });

  it("never invents missing dimensions and emits NEEDS_REVIEW when dimensions are insufficient", () => {
    const inputs: ProjectValidationInputs = {
      projectId: "proj-2",
      projectLengthKm: 25,
      carriagewayWidthM: null,
      boqItems: [makeBoqItem({ id: "b-vol", unit: "cum" })],
      structures: [
        {
          id: "st-incomplete",
          extractionResultId: null,
          documentId: "doc-1",
          sourcePageNumber: 4,
          structureIdCode: "ROB-2",
          chainage: "Km 5+000",
          structureType: "ROB",
          spanArrangement: "1 x 36m",
          totalLength: null,
          carriagewayWidth: null,
          numberOfSpans: null,
          foundationType: null,
          otherDimensionsJson: null,
          extractionStatus: "PARTIAL",
        },
      ],
      schedules: [],
      facts: [],
    };

    const findings = validateProjectQuantities(inputs, DEFAULT_VALIDATION_TOLERANCE);
    expect(findings.some((f) => f.validationStatus === "PASS" || f.validationStatus === "FAIL")).toBe(false);
    expect(findings.every((f) => f.validationStatus === "NEEDS_REVIEW")).toBe(true);
  });
});

describe("Module 4 Validators — Schedule Logic (Unit)", () => {
  it("parses ISO dates, relative months, and durations cleanly", () => {
    expect(parseScheduleTimePoint("2026-03-01").status).toBe("VALID");
    expect(parseScheduleTimePoint("Month 6").point?.comparableDay).toBe(180);
    expect(parseScheduleTimePoint("invalid-date").status).toBe("INVALID");
    expect(parseDurationDays("90 days").days).toBe(90);
    expect(parseDurationDays("-15 days").days).toBe(-15);
  });

  it("detects start > end, negative durations, cyclic dependencies, dependency inversion, and milestone inversion", () => {
    const schedules: ExtractedScheduleValidationRow[] = [
      {
        id: "sch-1",
        extractionResultId: "res-1",
        documentId: "doc-1",
        sourcePageNumber: 12,
        activityName: "Clearing & Grubbing",
        durationText: "30 days",
        startInfo: "2026-01-01",
        endInfo: "2026-01-31",
        dependenciesText: "Foundation Works", // creates cycle sch-1 <-> sch-2
        milestoneName: "M1 Site Prep",
        extractionStatus: "EXTRACTED",
      },
      {
        id: "sch-2",
        extractionResultId: "res-2",
        documentId: "doc-1",
        sourcePageNumber: 12,
        activityName: "Foundation Works",
        durationText: "60 days",
        startInfo: "2026-01-15", // starts BEFORE sch-1 ends (2026-01-31)!
        endInfo: "2026-03-15",
        dependenciesText: "Clearing & Grubbing",
        milestoneName: "M2 Substructure",
        extractionStatus: "EXTRACTED",
      },
      {
        id: "sch-3",
        extractionResultId: "res-3",
        documentId: "doc-1",
        sourcePageNumber: 13,
        activityName: "Pier Cap Casting",
        durationText: "-10 days",
        startInfo: "2026-05-01",
        endInfo: "2026-04-01", // Start > End
        dependenciesText: null,
        milestoneName: "M3 Superstructure", // earlier than M2 (2026-03-15 vs 2026-04-01 no, wait: 2026-03-01 would invert)
        extractionStatus: "EXTRACTED",
      },
      {
        id: "sch-4",
        extractionResultId: "res-4",
        documentId: "doc-1",
        sourcePageNumber: 13,
        activityName: "Wearing Coat",
        durationText: "20 days",
        startInfo: "2026-02-01",
        endInfo: "2026-02-20", // earlier than M2/M3 milestone
        dependenciesText: null,
        milestoneName: "M4 Completion",
        extractionStatus: "EXTRACTED",
      },
    ];

    const findings = validateProjectSchedules(schedules, DEFAULT_VALIDATION_TOLERANCE);

    expect(findings.find((f) => f.dedupKey === "sch:neg-duration:sch-3")?.validationStatus).toBe("FAIL");
    expect(findings.find((f) => f.dedupKey === "sch:date-order:sch-3")?.validationStatus).toBe("FAIL");
    expect(findings.some((f) => f.dedupKey.startsWith("sch:cycle:") && f.validationStatus === "FAIL")).toBe(true);
    expect(findings.find((f) => f.dedupKey === "sch:dep-order:sch-2:sch-1")?.validationStatus).toBe("FAIL");
    expect(findings.find((f) => f.dedupKey === "sch:milestone-order:sch-3:sch-4")?.validationStatus).toBe("WARNING");
  });

  it("does not fail schedule activities when optional dependencies or dates are omitted", () => {
    const schedules: ExtractedScheduleValidationRow[] = [
      {
        id: "sch-clean",
        extractionResultId: "res-c",
        documentId: "doc-1",
        sourcePageNumber: 5,
        activityName: "Earthwork Embankment",
        durationText: "180 days",
        startInfo: null,
        endInfo: null,
        dependenciesText: null,
        milestoneName: null,
        extractionStatus: "EXTRACTED",
      },
    ];

    const findings = validateProjectSchedules(schedules, DEFAULT_VALIDATION_TOLERANCE);
    expect(findings.some((f) => f.validationStatus === "FAIL")).toBe(false);
    expect(findings.find((f) => f.dedupKey === "sch:duration-only:sch-clean")?.validationStatus).toBe("PASS");
    expect(findings.find((f) => f.dedupKey === "sch:deps-omitted")?.validationStatus).toBe("NEEDS_REVIEW");
  });
});

describe("Module 4 Rules Library — Verification Integrity (Unit)", () => {
  it("never emits PASS or FAIL for UNVERIFIED engineering standard rules", () => {
    const unverifiedRules = BUILTIN_ENGINEERING_RULES.filter(
      (r) => r.verificationStatus === "UNVERIFIED"
    );
    expect(unverifiedRules.length).toBeGreaterThanOrEqual(2);

    const dummyInputs: ProjectValidationInputs = {
      projectId: "proj-1",
      projectLengthKm: 30,
      carriagewayWidthM: 14,
      boqItems: [makeBoqItem({})],
      structures: [],
      schedules: [],
      facts: [],
    };

    for (const rule of unverifiedRules) {
      const results = evaluateRuleDefinition(rule, dummyInputs);
      expect(results).toHaveLength(1);
      expect(results[0].validationStatus).toBe("UNVERIFIED");
      expect(results[0].validationStatus).not.toBe("PASS");
      expect(results[0].validationStatus).not.toBe("FAIL");
    }
  });

  it("evaluates custom VERIFIED declarative rules dynamically without core engine changes", () => {
    const customRule: EngineeringRuleDefinition = {
      ruleCode: "CUSTOM-CW-MIN",
      standardBody: "NHAI",
      standardName: "Project Specific Technical Schedule",
      standardEdition: "2026",
      clauseRef: "Schedule B Sec 2.1",
      title: "Minimum Carriageway Width Verification",
      description: "Checks extracted project carriageway width meets contract minimum.",
      checkCategory: "RULE_CHECK",
      severity: "HIGH",
      applicability: ["Project"],
      requiredFields: ["carriagewayWidthM"],
      formulaDescription: "carriagewayWidthM >= 14",
      sourceReference: "Concession Agreement Schedule B (Verified)",
      verificationStatus: "VERIFIED",
      isBuiltin: false,
      isActive: true,
      declarativeExpression: {
        targetScope: "PROJECT",
        requiredFields: ["carriagewayWidthM"],
        check: {
          leftField: "carriagewayWidthM",
          operator: "GTE",
          rightValue: 14,
          formulaLabel: "carriagewayWidthM >= 14",
        },
      },
    };

    const failResults = evaluateRuleDefinition(customRule, {
      projectId: "p1",
      projectLengthKm: 20,
      carriagewayWidthM: 10,
      boqItems: [],
      structures: [],
      schedules: [],
      facts: [],
    });
    expect(failResults[0].validationStatus).toBe("FAIL");

    const passResults = evaluateRuleDefinition(customRule, {
      projectId: "p1",
      projectLengthKm: 20,
      carriagewayWidthM: 14.5,
      boqItems: [],
      structures: [],
      schedules: [],
      facts: [],
    });
    expect(passResults[0].validationStatus).toBe("PASS");
  });

  it("handles BOQ duplicate item numbers, INR '/-' suffixes, Cr-to-INR conversion, span unit conversions (mm/km), incompatible unit rejection, and inclusive Month 1-12 schedules", () => {
    // 1. BOQ edge cases: "/-" suffix, duplicate item number, Cr cost fact
    const boqEdgeItems: ExtractedBoqValidationRow[] = [
      makeBoqItem({
        id: "dup-1",
        itemNumber: "4.1",
        rawQuantity: "100",
        rawRate: "10000/-",
        rawAmount: "1000000/-",
        normalizedQuantity: null,
        normalizedRateInr: null,
        normalizedAmountInr: null,
      }),
      makeBoqItem({
        id: "dup-2",
        itemNumber: "4.1",
        normalizedQuantity: 50,
        normalizedRateInr: 180000,
        normalizedAmountInr: 9000000,
      }),
    ];
    const crCostFact: ExtractedFactValidationRow = {
      id: "fact-cr",
      extractionResultId: "res-cr",
      documentId: "doc-1",
      sourcePageNumber: 1,
      factCategory: "COST",
      factKey: "total_civil_cost",
      factValue: "1 Cr",
      numericValue: 1,
      unit: "Cr", // 1 Cr = 1,00,00,000 INR == 10,00,000 + 90,00,000
      chainageFromKm: null,
      chainageToKm: null,
      sourceQuote: null,
      extractionStatus: "EXTRACTED",
    };

    const boqFindings = validateBoqItems(boqEdgeItems, [crCostFact], DEFAULT_VALIDATION_TOLERANCE);
    expect(boqFindings.find((f) => f.dedupKey === "boq:duplicate-item-no:4.1")?.ruleCode).toBe("DET-BOQ-006");
    expect(boqFindings.find((f) => f.dedupKey === "boq:duplicate-item-no:4.1")?.validationStatus).toBe("WARNING");
    expect(boqFindings.find((f) => f.dedupKey === "boq:grand-total:fact:fact-cr")?.validationStatus).toBe("PASS");

    // 1b. Verify all 13 built-in rule IDs are unique with no collisions
    const ruleCodes = BUILTIN_ENGINEERING_RULES.map((r) => r.ruleCode);
    expect(ruleCodes).toHaveLength(13);
    expect(new Set(ruleCodes).size).toBe(13);
    expect(BUILTIN_ENGINEERING_RULES.find((r) => r.ruleCode === "DET-BOQ-002")?.title).toContain("Missing");
    expect(BUILTIN_ENGINEERING_RULES.find((r) => r.ruleCode === "DET-BOQ-006")?.title).toContain("Duplicate Item Number");

    // 2. Span unit conversion (mm & km) + incompatible unit rejection in Quantity validator
    const convertedSpan = parseSpanArrangement("2 x 25000mm + 1 x 0.03km");
    expect(convertedSpan?.totalLengthM).toBeCloseTo(80, 4);

    const qtyBadUnit = validateProjectQuantities(
      {
        projectId: "p-unit",
        projectLengthKm: null,
        carriagewayWidthM: null,
        boqItems: [],
        structures: [
          {
            id: "st-incompat",
            extractionResultId: null,
            documentId: "doc-1",
            sourcePageNumber: 3,
            structureIdCode: "BR-BAD",
            chainage: null,
            structureType: "BRIDGE",
            spanArrangement: "2 x 20m",
            totalLength: "40 m",
            carriagewayWidth: "50 kg", // Incompatible mass unit!
            numberOfSpans: 2,
            foundationType: null,
            otherDimensionsJson: {
              thicknessM: 0.5,
              reportedVolumeCum: "100 sqm", // Incompatible area unit!
            },
            extractionStatus: "EXTRACTED",
          },
        ],
        schedules: [],
        facts: [],
      },
      DEFAULT_VALIDATION_TOLERANCE
    );
    expect(qtyBadUnit.find((f) => f.dedupKey === "qty:structure-dim-unit:st-incompat:width")?.validationStatus).toBe("FAIL");
    expect(qtyBadUnit.find((f) => f.dedupKey === "qty:structure-dim-unit:st-incompat:volume")?.validationStatus).toBe("FAIL");
    expect(qtyBadUnit.some((f) => f.dedupKey.startsWith("qty:structure-volume:"))).toBe(false);

    // 3. Schedule tolerance safety, inclusive vs exclusive, & unsupported assumption review
    const schFindings = validateProjectSchedules(
      [
        {
          id: "sch-m12-1yr",
          extractionResultId: null,
          documentId: "doc-1",
          sourcePageNumber: 6,
          activityName: "Annual Maintenance",
          durationText: "1 year", // 365d vs 360d (12*30d) requires unsupported 365 vs 360 conversion assumption -> NEEDS_REVIEW
          startInfo: "Month 1",
          endInfo: "Month 12",
          dependenciesText: null,
          milestoneName: null,
          extractionStatus: "EXTRACTED",
        },
        {
          id: "sch-m12-6m",
          extractionResultId: null,
          documentId: "doc-1",
          sourcePageNumber: 6,
          activityName: "False Short Estimate",
          durationText: "6 months", // 180d vs Month 1..12 (330/360d) -> clearly wrong -> FAIL!
          startInfo: "Month 1",
          endInfo: "Month 12",
          dependenciesText: null,
          milestoneName: null,
          extractionStatus: "EXTRACTED",
        },
        {
          id: "sch-m12-12m",
          extractionResultId: null,
          documentId: "doc-1",
          sourcePageNumber: 6,
          activityName: "Relative 12 Months Exact",
          durationText: "12 months", // 360d inclusive == 12*30d -> PASS!
          startInfo: "Month 1",
          endInfo: "Month 12",
          dependenciesText: null,
          milestoneName: null,
          extractionStatus: "EXTRACTED",
        },
        {
          id: "sch-cal-bad-2m",
          extractionResultId: null,
          documentId: "doc-1",
          sourcePageNumber: 6,
          activityName: "One Month Window Labeled Two Months",
          durationText: "2 months", // 60d vs Jan 1..Jan 31 (30/31d) -> MUST NOT hide behind blanket 31d tolerance -> FAIL!
          startInfo: "2026-01-01",
          endInfo: "2026-01-31",
          dependenciesText: null,
          milestoneName: null,
          extractionStatus: "EXTRACTED",
        },
        {
          id: "sch-cal-excl-30d",
          extractionResultId: null,
          documentId: "doc-1",
          sourcePageNumber: 6,
          activityName: "Exclusive Calendar Days",
          durationText: "30 days", // Excl Jan 1..Jan 31 = 30d -> PASS
          startInfo: "2026-01-01",
          endInfo: "2026-01-31",
          dependenciesText: null,
          milestoneName: null,
          extractionStatus: "EXTRACTED",
        },
        {
          id: "sch-cal-incl-31d",
          extractionResultId: null,
          documentId: "doc-1",
          sourcePageNumber: 6,
          activityName: "Inclusive Calendar Days",
          durationText: "31 days", // Incl Jan 1..Jan 31 = 31d -> PASS
          startInfo: "2026-01-01",
          endInfo: "2026-01-31",
          dependenciesText: null,
          milestoneName: null,
          extractionStatus: "EXTRACTED",
        },
        {
          id: "sch-cal-1yr",
          extractionResultId: null,
          documentId: "doc-1",
          sourcePageNumber: 6,
          activityName: "Calendar Year Exact",
          durationText: "1 year", // Incl 2026-01-01..2026-12-31 = 365d -> PASS
          startInfo: "2026-01-01",
          endInfo: "2026-12-31",
          dependenciesText: null,
          milestoneName: null,
          extractionStatus: "EXTRACTED",
        },
        {
          id: "sch-mixed",
          extractionResultId: null,
          documentId: "doc-1",
          sourcePageNumber: 6,
          activityName: "Pavement Overlay",
          durationText: "90 days",
          startInfo: "2026-01-01",
          endInfo: "Month 6",
          dependenciesText: null,
          milestoneName: null,
          extractionStatus: "EXTRACTED",
        },
      ],
      DEFAULT_VALIDATION_TOLERANCE
    );
    expect(schFindings.find((f) => f.dedupKey === "sch:duration-span:sch-m12-1yr")?.validationStatus).toBe("NEEDS_REVIEW");
    expect(schFindings.find((f) => f.dedupKey === "sch:duration-span:sch-m12-6m")?.validationStatus).toBe("FAIL");
    expect(schFindings.find((f) => f.dedupKey === "sch:duration-span:sch-m12-12m")?.validationStatus).toBe("PASS");
    expect(schFindings.find((f) => f.dedupKey === "sch:duration-span:sch-cal-bad-2m")?.validationStatus).toBe("FAIL");
    expect(schFindings.find((f) => f.dedupKey === "sch:duration-span:sch-cal-excl-30d")?.validationStatus).toBe("PASS");
    expect(schFindings.find((f) => f.dedupKey === "sch:duration-span:sch-cal-incl-31d")?.validationStatus).toBe("PASS");
    expect(schFindings.find((f) => f.dedupKey === "sch:duration-span:sch-cal-1yr")?.validationStatus).toBe("PASS");
    expect(schFindings.find((f) => f.dedupKey === "sch:mixed-format:sch-mixed")?.validationStatus).toBe("NEEDS_REVIEW");
  });
});
