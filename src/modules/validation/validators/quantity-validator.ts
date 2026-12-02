import type {
  ProjectValidationInputs,
  ValidationFindingCandidate,
  ValidationToleranceConfig,
} from "@/modules/validation/types";

type ParsedDimension =
  | { status: "MISSING" }
  | { status: "INVALID"; raw: string }
  | { status: "INCOMPATIBLE_UNIT"; raw: string; unit: string }
  | { status: "OK"; value: number; unit: string };

function parseNumberWithUnit(raw: string | null): {
  status: "MISSING" | "INVALID" | "PARSED";
  value?: number;
  unit?: string;
} {
  if (raw === null || raw.trim().length === 0) {
    return { status: "MISSING" };
  }
  const match = raw.trim().match(/^([-+]?\d+(?:,\d+)*(?:\.\d+)?)\s*([a-zA-Z0-9./^]*)\s*$/);
  if (!match) {
    return { status: "INVALID" };
  }
  const val = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(val)) {
    return { status: "INVALID" };
  }
  return { status: "PARSED", value: val, unit: (match[2] ?? "").toLowerCase() };
}

function convertLengthUnitToMeters(value: number, unit: string): number | null {
  switch (unit) {
    case "":
    case "m":
    case "mtr":
    case "mtrs":
    case "meter":
    case "meters":
    case "rm":
    case "rmt":
      return value;
    case "km":
      return value * 1000;
    case "cm":
      return value / 100;
    case "mm":
      return value / 1000;
    default:
      return null;
  }
}

export function parseLengthToMeters(raw: string | number | null | undefined): ParsedDimension {
  if (raw === null || raw === undefined) {
    return { status: "MISSING" };
  }
  if (typeof raw === "number") {
    return Number.isFinite(raw)
      ? { status: "OK", value: raw, unit: "m" }
      : { status: "INVALID", raw: String(raw) };
  }
  const parsed = parseNumberWithUnit(raw);
  if (parsed.status === "MISSING") return { status: "MISSING" };
  if (parsed.status === "INVALID" || parsed.value === undefined) {
    return { status: "INVALID", raw };
  }
  const unit = parsed.unit ?? "";
  const meters = convertLengthUnitToMeters(parsed.value, unit);
  if (meters === null) {
    return { status: "INCOMPATIBLE_UNIT", raw, unit };
  }
  return { status: "OK", value: meters, unit: unit || "m" };
}

export function parseAreaToSqMeters(raw: string | number | null | undefined): ParsedDimension {
  if (raw === null || raw === undefined) {
    return { status: "MISSING" };
  }
  if (typeof raw === "number") {
    return Number.isFinite(raw)
      ? { status: "OK", value: raw, unit: "sqm" }
      : { status: "INVALID", raw: String(raw) };
  }
  const parsed = parseNumberWithUnit(raw);
  if (parsed.status === "MISSING") return { status: "MISSING" };
  if (parsed.status === "INVALID" || parsed.value === undefined) {
    return { status: "INVALID", raw };
  }
  const unit = parsed.unit ?? "";
  switch (unit) {
    case "":
    case "sqm":
    case "sq.m":
    case "m2":
    case "m^2":
      return { status: "OK", value: parsed.value, unit: unit || "sqm" };
    case "ha":
    case "hectare":
    case "hectares":
      return { status: "OK", value: parsed.value * 10_000, unit };
    case "sq.km":
    case "km2":
      return { status: "OK", value: parsed.value * 1_000_000, unit };
    case "sq.cm":
    case "cm2":
      return { status: "OK", value: parsed.value / 10_000, unit };
    case "sq.mm":
    case "mm2":
      return { status: "OK", value: parsed.value / 1_000_000, unit };
    default:
      return { status: "INCOMPATIBLE_UNIT", raw, unit };
  }
}

export function parseVolumeToCubicMeters(
  raw: string | number | null | undefined
): ParsedDimension {
  if (raw === null || raw === undefined) {
    return { status: "MISSING" };
  }
  if (typeof raw === "number") {
    return Number.isFinite(raw)
      ? { status: "OK", value: raw, unit: "cum" }
      : { status: "INVALID", raw: String(raw) };
  }
  const parsed = parseNumberWithUnit(raw);
  if (parsed.status === "MISSING") return { status: "MISSING" };
  if (parsed.status === "INVALID" || parsed.value === undefined) {
    return { status: "INVALID", raw };
  }
  const unit = parsed.unit ?? "";
  switch (unit) {
    case "":
    case "cum":
    case "cu.m":
    case "m3":
    case "m^3":
    case "cbm":
      return { status: "OK", value: parsed.value, unit: unit || "cum" };
    case "lit":
    case "litre":
    case "litres":
    case "ltr":
      return { status: "OK", value: parsed.value / 1000, unit };
    case "cu.cm":
    case "cm3":
      return { status: "OK", value: parsed.value / 1_000_000, unit };
    default:
      return { status: "INCOMPATIBLE_UNIT", raw, unit };
  }
}

function readTypedDimension(
  obj: Record<string, unknown> | null,
  keys: string[],
  parser: (raw: string | number | null | undefined) => ParsedDimension
): ParsedDimension {
  if (!obj) {
    return { status: "MISSING" };
  }
  for (const key of keys) {
    if (!Object.hasOwn(obj, key)) {
      continue;
    }
    const val = obj[key];
    if (typeof val === "number" || typeof val === "string") {
      return parser(val);
    }
  }
  return { status: "MISSING" };
}

export function parseSpanArrangement(
  spanArrangement: string | null
): { totalSpans: number; totalLengthM: number; expression: string; incompatibleUnit?: string } | null {
  if (!spanArrangement || spanArrangement.trim().length === 0) {
    return null;
  }
  // Matches segments like "3 x 25m", "2x15000mm + 1x30m", "2x0.02km".
  // Counts (match[1]) use \d+ so they are always non-negative integers in the
  // regex match, but we guard count === 0 explicitly below.
  // We ALSO guard against leading minus signs that could precede the token.
  const regex = /(-?\d+)\s*[x×*]\s*(-?\d+(?:\.\d+)?)\s*([a-zA-Z.]*)/g;
  let totalSpans = 0;
  let totalLengthM = 0;
  const parts: string[] = [];
  let lastMatchEnd = 0;

  const normalised = spanArrangement.trim();
  for (const match of normalised.matchAll(regex)) {
    const matchStart = match.index ?? 0;

    // Verify that the gap between the previous match end and this match start
    // contains only expected separator characters (+, ,, ;, whitespace).
    // Any other characters mean there is unparsed garbage → reject.
    const gap = normalised.slice(lastMatchEnd, matchStart);
    if (gap.trim().length > 0 && !/^[\s+,;]+$/.test(gap)) {
      return null; // Unparsed garbage tail/prefix → invalid
    }
    lastMatchEnd = matchStart + match[0].length;

    const count = Number(match[1]);
    const spanValue = Number(match[2]);
    const rawUnit = (match[3] ?? "").trim().toLowerCase();

    // Reject negative or zero counts and span lengths — these are physically
    // impossible and must never silently produce a PASS finding.
    if (!Number.isFinite(count) || count <= 0) {
      return null;
    }
    if (!Number.isFinite(spanValue) || spanValue <= 0) {
      return null;
    }

    const convertedM = convertLengthUnitToMeters(spanValue, rawUnit);
    if (convertedM === null) {
      return {
        totalSpans: 0,
        totalLengthM: 0,
        expression: "",
        incompatibleUnit: rawUnit,
      };
    }

    totalSpans += count;
    totalLengthM += count * convertedM;
    parts.push(`${count}×${spanValue}${rawUnit || "m"}`);
  }

  // Verify no unparsed garbage remains after the last match
  const trailing = normalised.slice(lastMatchEnd).trim();
  if (trailing.length > 0 && !/^[\s+,;]+$/.test(trailing)) {
    return null;
  }

  if (totalSpans === 0) {
    return null;
  }
  return {
    totalSpans,
    totalLengthM,
    expression: parts.join(" + "),
  };
}

export function validateProjectQuantities(
  inputs: ProjectValidationInputs,
  tolerances: ValidationToleranceConfig
): ValidationFindingCandidate[] {
  const findings: ValidationFindingCandidate[] = [];

  // 1. Project-level Length vs Chainage Geometry check (DET-QTY-001)
  const chainageFacts = inputs.facts.filter(
    (f) => f.chainageFromKm !== null && f.chainageToKm !== null
  );

  const primaryCorridorFact =
    chainageFacts.find((f) => {
      const key = f.factKey.toLowerCase();
      return (
        key.includes("chainage") ||
        key.includes("project_length") ||
        key.includes("corridor") ||
        key.includes("alignment")
      );
    }) ?? chainageFacts[0];

  if (primaryCorridorFact && inputs.projectLengthKm !== null) {
    const fromKm = primaryCorridorFact.chainageFromKm as number;
    const toKm = primaryCorridorFact.chainageToKm as number;
    const computedLengthKm = Math.abs(toKm - fromKm);
    const reportedLengthKm = inputs.projectLengthKm;
    const diffKm = reportedLengthKm - computedLengthKm;
    const allowedDiffKm = Math.max(0.05, computedLengthKm * tolerances.quantityRelativeTolerance);
    const passed = Math.abs(diffKm) <= allowedDiffKm;

    findings.push({
      ruleCode: "DET-QTY-001",
      title: passed
        ? "Project Length Matches Chainage Span"
        : "Project Length vs Chainage Span Mismatch",
      checkCategory: "QUANTITY",
      validationStatus: passed ? "PASS" : "FAIL",
      severity: passed ? "INFO" : "HIGH",
      explanation: passed
        ? `Reported project length (${reportedLengthKm.toFixed(3)} km) matches chainage span |${toKm} - ${fromKm}| = ${computedLengthKm.toFixed(3)} km within ±${allowedDiffKm.toFixed(3)} km.`
        : `Reported project length is ${reportedLengthKm.toFixed(3)} km, while chainage span |${toKm} - ${fromKm}| gives ${computedLengthKm.toFixed(3)} km (difference ${diffKm.toFixed(3)} km).`,
      expectedValue: `${computedLengthKm.toFixed(3)} km`,
      actualValue: `${reportedLengthKm.toFixed(3)} km`,
      differenceValue: `${diffKm.toFixed(3)} km`,
      calculationFormula: `Length = |Chainage_To - Chainage_From| = |${toKm} - ${fromKm}|`,
      calculationEvidence: {
        inputs: {
          chainageFromKm: fromKm,
          chainageToKm: toKm,
          reportedProjectLengthKm: reportedLengthKm,
        },
        toleranceApplied: {
          quantityRelativeTolerance: tolerances.quantityRelativeTolerance,
          allowedDiffKm,
        },
      },
      sourceDocumentId: primaryCorridorFact.documentId,
      sourcePageNumber: primaryCorridorFact.sourcePageNumber,
      relatedResultIds: [primaryCorridorFact.extractionResultId ?? primaryCorridorFact.id],
      suggestedAction: passed
        ? null
        : "Verify chainage resets, bypasses, or realignment sections in DPR Alignment Plan.",
      dedupKey: `qty:project-length:${primaryCorridorFact.id}`,
    });
  } else if (inputs.projectLengthKm !== null && chainageFacts.length === 0) {
    findings.push({
      ruleCode: "DET-QTY-001",
      title: "Project Chainage Bounds Insufficient for Length Verification",
      checkCategory: "QUANTITY",
      validationStatus: "NEEDS_REVIEW",
      severity: "INFO",
      explanation: `Project length is ${inputs.projectLengthKm} km, but no start/end chainage pair was extracted to verify linear length deterministically.`,
      expectedValue: "Start and end chainage (km) pair",
      actualValue: `Length=${inputs.projectLengthKm} km; Chainage bounds missing`,
      differenceValue: null,
      calculationFormula: "Length = |Chainage_To - Chainage_From|",
      calculationEvidence: {
        inputs: { projectLengthKm: inputs.projectLengthKm },
        notes: ["Dimensions/chainages were not invented."],
      },
      sourceDocumentId: null,
      sourcePageNumber: null,
      relatedResultIds: [],
      suggestedAction: "Extract start and end chainage from Main DPR Report or Alignment Plan.",
      dedupKey: "qty:project-length:insufficient-chainage",
    });
  }

  // 2. Structure checks: Span arrangement, Count, Area, Volume (DET-QTY-002 & DET-QTY-003)
  for (const structure of inputs.structures) {
    const structType = structure.structureType ?? "Structure";
    const label = structure.structureIdCode
      ? `${structType} (${structure.structureIdCode})`
      : structType;
    const relatedIds = [structure.extractionResultId ?? structure.id];
    const parsedSpan = parseSpanArrangement(structure.spanArrangement);
    const totalLenParsed = parseLengthToMeters(structure.totalLength);
    const dims = structure.otherDimensionsJson;

    if (parsedSpan?.incompatibleUnit) {
      findings.push({
        ruleCode: "DET-QTY-002",
        title: `Incompatible Unit in Span Arrangement — ${label}`,
        checkCategory: "QUANTITY",
        validationStatus: "FAIL",
        severity: "HIGH",
        explanation: `Span arrangement "${structure.spanArrangement}" uses non-length unit "${parsedSpan.incompatibleUnit}"; geometric length calculation aborted.`,
        expectedValue: "Linear length unit (m, mm, cm, km)",
        actualValue: parsedSpan.incompatibleUnit,
        differenceValue: null,
        calculationFormula: "Total Length = Σ(Spans × Length[m])",
        calculationEvidence: {
          inputs: { spanArrangement: structure.spanArrangement },
        },
        sourceDocumentId: structure.documentId,
        sourcePageNumber: structure.sourcePageNumber,
        relatedResultIds: relatedIds,
        suggestedAction: "Verify span unit notation in GAD or structure schedule.",
        dedupKey: `qty:structure-span-unit:${structure.id}`,
      });
      continue;
    }

    if (totalLenParsed.status === "INCOMPATIBLE_UNIT") {
      findings.push({
        ruleCode: "DET-QTY-002",
        title: `Incompatible Unit for Structure Total Length — ${label}`,
        checkCategory: "QUANTITY",
        validationStatus: "FAIL",
        severity: "HIGH",
        explanation: `Reported structure total length "${totalLenParsed.raw}" uses non-length unit "${totalLenParsed.unit}"; calculation aborted.`,
        expectedValue: "Length unit (m, mm, cm, km)",
        actualValue: totalLenParsed.raw,
        differenceValue: null,
        calculationFormula: "Total Length in meters",
        calculationEvidence: { inputs: { totalLength: structure.totalLength } },
        sourceDocumentId: structure.documentId,
        sourcePageNumber: structure.sourcePageNumber,
        relatedResultIds: relatedIds,
        suggestedAction: "Correct length unit on source page.",
        dedupKey: `qty:structure-len-unit:${structure.id}`,
      });
    }

    const reportedLengthM = totalLenParsed.status === "OK" ? totalLenParsed.value : null;

    // 2a. Span Count check (Count deterministic validation)
    if (parsedSpan && structure.numberOfSpans !== null) {
      const countDiff = structure.numberOfSpans - parsedSpan.totalSpans;
      const passed = countDiff === 0;
      findings.push({
        ruleCode: "DET-QTY-003",
        title: passed
          ? `Structure Span Count Verified — ${label}`
          : `Structure Span Count Mismatch — ${label}`,
        checkCategory: "QUANTITY",
        validationStatus: passed ? "PASS" : "FAIL",
        severity: passed ? "INFO" : "HIGH",
        explanation: passed
          ? `Reported span count (${structure.numberOfSpans}) matches span arrangement (${parsedSpan.expression} = ${parsedSpan.totalSpans} spans).`
          : `Reported number of spans (${structure.numberOfSpans}) differs from parsed span arrangement (${parsedSpan.expression} = ${parsedSpan.totalSpans} spans).`,
        expectedValue: `${parsedSpan.totalSpans} spans`,
        actualValue: `${structure.numberOfSpans} spans`,
        differenceValue: `${countDiff}`,
        calculationFormula: `Span Count = Σ(spans in "${structure.spanArrangement}")`,
        calculationEvidence: {
          inputs: {
            spanArrangement: structure.spanArrangement,
            reportedNumberOfSpans: structure.numberOfSpans,
          },
        },
        sourceDocumentId: structure.documentId,
        sourcePageNumber: structure.sourcePageNumber,
        relatedResultIds: relatedIds,
        suggestedAction: passed
          ? null
          : "Reconcile General Arrangement Drawing (GAD) span schedule against DPR structure table.",
        dedupKey: `qty:structure-count:${structure.id}`,
      });
    }

    // 2b. Span arrangement vs reported total length
    if (parsedSpan && reportedLengthM !== null) {
      const diffM = reportedLengthM - parsedSpan.totalLengthM;
      const tolM = Math.max(0.5, parsedSpan.totalLengthM * tolerances.quantityRelativeTolerance);
      const passed = Math.abs(diffM) <= tolM;
      findings.push({
        ruleCode: "DET-QTY-002",
        title: passed
          ? `Structure Length Matches Span Arrangement — ${label}`
          : `Structure Length vs Span Arrangement Mismatch — ${label}`,
        checkCategory: "QUANTITY",
        validationStatus: passed ? "PASS" : "FAIL",
        severity: passed ? "INFO" : "HIGH",
        explanation: passed
          ? `Structure total length (${reportedLengthM.toFixed(2)} m) matches span arrangement (${parsedSpan.expression} = ${parsedSpan.totalLengthM.toFixed(2)} m) within ±${tolM.toFixed(2)} m.`
          : `Structure total length is ${reportedLengthM.toFixed(2)} m, whereas span arrangement (${parsedSpan.expression}) equals ${parsedSpan.totalLengthM.toFixed(2)} m (difference ${diffM.toFixed(2)} m).`,
        expectedValue: `${parsedSpan.totalLengthM.toFixed(2)} m`,
        actualValue: `${reportedLengthM.toFixed(2)} m`,
        differenceValue: `${diffM.toFixed(2)} m`,
        calculationFormula: `Total Length = ${parsedSpan.expression}`,
        calculationEvidence: {
          inputs: {
            spanArrangement: structure.spanArrangement,
            reportedTotalLength: structure.totalLength,
            reportedTotalLengthM: reportedLengthM,
          },
          toleranceApplied: { allowedToleranceM: tolM },
        },
        sourceDocumentId: structure.documentId,
        sourcePageNumber: structure.sourcePageNumber,
        relatedResultIds: relatedIds,
        suggestedAction: passed
          ? null
          : "Check whether abutment/approach slab length is included or span arrangement is misread.",
        dedupKey: `qty:structure-length:${structure.id}`,
      });
    } else if (
      (structure.spanArrangement || structure.totalLength) &&
      totalLenParsed.status !== "INCOMPATIBLE_UNIT"
    ) {
      findings.push({
        ruleCode: "DET-QTY-002",
        title: `Structure Dimensions Insufficient — ${label}`,
        checkCategory: "QUANTITY",
        validationStatus: "NEEDS_REVIEW",
        severity: "INFO",
        explanation: `Cannot perform span-length geometric verification for ${label} because either parseable span arrangement or total length is missing.`,
        expectedValue: "Both parseable spanArrangement (e.g., 3x25m) and totalLength",
        actualValue: `spanArrangement=${structure.spanArrangement ?? "missing"}, totalLength=${structure.totalLength ?? "missing"}`,
        differenceValue: null,
        calculationFormula: "Total Length = Σ(numberOfSpans × spanLength)",
        calculationEvidence: {
          inputs: {
            spanArrangement: structure.spanArrangement,
            totalLength: structure.totalLength,
          },
          notes: ["Insufficient dimensions; no geometry was assumed."],
        },
        sourceDocumentId: structure.documentId,
        sourcePageNumber: structure.sourcePageNumber,
        relatedResultIds: relatedIds,
        suggestedAction: "Verify complete dimensions in GAD or Bridge & Structure Drawings.",
        dedupKey: `qty:structure-length-insufficient:${structure.id}`,
      });
    }

    // 2c. Explicit geometric Area & Volume checks with strict domain unit enforcement
    const fallbackLength = readTypedDimension(
      dims,
      ["lengthM", "length_m", "length"],
      parseLengthToMeters
    );
    const widthParsed =
      structure.carriagewayWidth !== null
        ? parseLengthToMeters(structure.carriagewayWidth)
        : readTypedDimension(dims, ["widthM", "width_m", "width"], parseLengthToMeters);
    const heightParsed = readTypedDimension(
      dims,
      ["thicknessM", "depthM", "heightM", "thickness_m", "depth_m", "height_m"],
      parseLengthToMeters
    );
    const areaParsed = readTypedDimension(
      dims,
      ["reportedAreaSqm", "areaSqm", "area_sqm"],
      parseAreaToSqMeters
    );
    const volParsed = readTypedDimension(
      dims,
      ["reportedVolumeCum", "volumeCum", "volume_cum"],
      parseVolumeToCubicMeters
    );

    const incompatibleList: Array<[string, ParsedDimension]> = [
      ["width", widthParsed],
      ["thickness/height", heightParsed],
      ["area", areaParsed],
      ["volume", volParsed],
    ];
    let hasUnitError = false;
    for (const [dimName, p] of incompatibleList) {
      if (p.status === "INCOMPATIBLE_UNIT") {
        hasUnitError = true;
        findings.push({
          ruleCode: "DET-QTY-003",
          title: `Incompatible Unit in Structure ${dimName} — ${label}`,
          checkCategory: "QUANTITY",
          validationStatus: "FAIL",
          severity: "HIGH",
          explanation: `Dimension "${dimName}" (${p.raw}) has incompatible unit "${p.unit}"; geometric calculation halted.`,
          expectedValue: `Compatible unit for ${dimName}`,
          actualValue: p.raw,
          differenceValue: null,
          calculationFormula: "Dimensional homogeneity check",
          calculationEvidence: { inputs: { dimension: dimName, rawValue: p.raw } },
          sourceDocumentId: structure.documentId,
          sourcePageNumber: structure.sourcePageNumber,
          relatedResultIds: relatedIds,
          suggestedAction: `Verify ${dimName} unit on structural drawing.`,
          dedupKey: `qty:structure-dim-unit:${structure.id}:${dimName}`,
        });
      }
    }
    if (hasUnitError) {
      continue;
    }

    const lengthM =
      reportedLengthM ?? (fallbackLength.status === "OK" ? fallbackLength.value : null);
    const widthM = widthParsed.status === "OK" ? widthParsed.value : null;
    const heightOrDepthM = heightParsed.status === "OK" ? heightParsed.value : null;
    const reportedAreaSqm = areaParsed.status === "OK" ? areaParsed.value : null;
    const reportedVolumeCum = volParsed.status === "OK" ? volParsed.value : null;

    // Reject non-positive parsed dimensions explicitly.  A value of 0 or below
    // is physically impossible for a structure dimension — emit FAIL rather than
    // silently skipping the geometric check.
    const negativeDims: Array<[string, number, string]> = [];
    if (lengthM !== null && lengthM <= 0) negativeDims.push(["length", lengthM, "DET-QTY-002"]);
    if (widthM !== null && widthM <= 0) negativeDims.push(["width", widthM, "DET-QTY-003"]);
    if (heightOrDepthM !== null && heightOrDepthM <= 0)
      negativeDims.push(["thickness/height", heightOrDepthM, "DET-QTY-003"]);
    if (reportedAreaSqm !== null && reportedAreaSqm < 0)
      negativeDims.push(["area", reportedAreaSqm, "DET-QTY-003"]);
    if (reportedVolumeCum !== null && reportedVolumeCum < 0)
      negativeDims.push(["volume", reportedVolumeCum, "DET-QTY-003"]);

    for (const [dimName, dimVal, ruleCode] of negativeDims) {
      findings.push({
        ruleCode,
        title: `Non-Positive Dimension Value — ${label} (${dimName})`,
        checkCategory: "QUANTITY",
        validationStatus: "FAIL",
        severity: "HIGH",
        explanation: `${label} has a non-positive ${dimName} value (${dimVal}), which is physically impossible for a structure dimension.`,
        expectedValue: `${dimName} > 0`,
        actualValue: String(dimVal),
        differenceValue: null,
        calculationFormula: `${dimName} > 0`,
        calculationEvidence: { inputs: { [dimName]: dimVal } },
        sourceDocumentId: structure.documentId,
        sourcePageNumber: structure.sourcePageNumber,
        relatedResultIds: relatedIds,
        suggestedAction: `Verify ${dimName} from GAD or structure drawing — negative/zero values indicate a data extraction or entry error.`,
        dedupKey: `qty:structure-neg-dim:${structure.id}:${dimName}`,
      });
    }

    // Skip geometric checks if any dimension is non-positive
    const positiveLength = lengthM !== null && lengthM > 0;
    const positiveWidth = widthM !== null && widthM > 0;
    const positiveHeight = heightOrDepthM !== null && heightOrDepthM > 0;
    const nonNegativeArea = reportedAreaSqm !== null && reportedAreaSqm >= 0;
    const nonNegativeVol = reportedVolumeCum !== null && reportedVolumeCum >= 0;

    if (
      positiveLength &&
      positiveWidth &&
      nonNegativeArea
    ) {
      const lengthMv = lengthM as number;
      const widthMv = widthM as number;
      const areaSqmv = reportedAreaSqm as number;
      const expectedArea = lengthMv * widthMv;
      const diffArea = areaSqmv - expectedArea;
      const tolArea = Math.max(0.5, expectedArea * tolerances.quantityRelativeTolerance);
      const passed = Math.abs(diffArea) <= tolArea;
      findings.push({
        ruleCode: "DET-QTY-003",
        title: passed
          ? `Geometric Area Verified — ${label}`
          : `Geometric Area Mismatch — ${label}`,
        checkCategory: "QUANTITY",
        validationStatus: passed ? "PASS" : "FAIL",
        severity: passed ? "INFO" : "MEDIUM",
        explanation: passed
          ? `Area ${lengthMv}m × ${widthMv}m = ${expectedArea.toFixed(2)} sqm matches reported area ${areaSqmv.toFixed(2)} sqm.`
          : `Area mismatch: ${lengthMv}m × ${widthMv}m = ${expectedArea.toFixed(2)} sqm vs reported ${areaSqmv.toFixed(2)} sqm (difference ${diffArea.toFixed(2)} sqm).`,
        expectedValue: `${expectedArea.toFixed(2)} sqm`,
        actualValue: `${areaSqmv.toFixed(2)} sqm`,
        differenceValue: `${diffArea.toFixed(2)} sqm`,
        calculationFormula: `Area = Length × Width = ${lengthMv} × ${widthMv}`,
        calculationEvidence: {
          inputs: { lengthM: lengthMv, widthM: widthMv, reportedAreaSqm: areaSqmv },
          toleranceApplied: { tolArea },
        },
        sourceDocumentId: structure.documentId,
        sourcePageNumber: structure.sourcePageNumber,
        relatedResultIds: relatedIds,
        suggestedAction: passed ? null : "Check structure deck/slab dimensions against reported area.",
        dedupKey: `qty:structure-area:${structure.id}`,
      });
    }

    if (
      positiveLength &&
      positiveWidth &&
      positiveHeight &&
      nonNegativeVol
    ) {
      const lengthMv = lengthM as number;
      const widthMv = widthM as number;
      const hv = heightOrDepthM as number;
      const volv = reportedVolumeCum as number;
      const expectedVol = lengthMv * widthMv * hv;
      const diffVol = volv - expectedVol;
      const tolVol = Math.max(0.5, expectedVol * tolerances.quantityRelativeTolerance);
      const passed = Math.abs(diffVol) <= tolVol;
      findings.push({
        ruleCode: "DET-QTY-003",
        title: passed
          ? `Geometric Volume Verified — ${label}`
          : `Geometric Volume Mismatch — ${label}`,
        checkCategory: "QUANTITY",
        validationStatus: passed ? "PASS" : "FAIL",
        severity: passed ? "INFO" : "MEDIUM",
        explanation: passed
          ? `Volume ${lengthMv}m × ${widthMv}m × ${hv}m = ${expectedVol.toFixed(2)} cum matches reported volume ${volv.toFixed(2)} cum.`
          : `Volume mismatch: ${lengthMv}m × ${widthMv}m × ${hv}m = ${expectedVol.toFixed(2)} cum vs reported ${volv.toFixed(2)} cum (difference ${diffVol.toFixed(2)} cum).`,
        expectedValue: `${expectedVol.toFixed(2)} cum`,
        actualValue: `${volv.toFixed(2)} cum`,
        differenceValue: `${diffVol.toFixed(2)} cum`,
        calculationFormula: `Volume = L × W × H = ${lengthMv} × ${widthMv} × ${hv}`,
        calculationEvidence: {
          inputs: { lengthM: lengthMv, widthM: widthMv, heightOrDepthM: hv, reportedVolumeCum: volv },
          toleranceApplied: { tolVol },
        },
        sourceDocumentId: structure.documentId,
        sourcePageNumber: structure.sourcePageNumber,
        relatedResultIds: relatedIds,
        suggestedAction: passed ? null : "Recompute structural/pavement volume from exact drawing dimensions.",
        dedupKey: `qty:structure-volume:${structure.id}`,
      });
    }
  }

  // 3. Linear / Geometric Area Facts check with strict unit conversion & complete null guards
  const explicitAreaFacts = inputs.facts.filter(
    (f) => f.unit && f.numericValue !== null && parseAreaToSqMeters(`${f.numericValue} ${f.unit}`).status === "OK"
  );
  for (const areaFact of explicitAreaFacts) {
    const areaSqmParsed = parseAreaToSqMeters(`${areaFact.numericValue} ${areaFact.unit ?? ""}`);
    const actualArea = areaSqmParsed.status === "OK" ? areaSqmParsed.value : null;

    if (
      actualArea !== null &&
      areaFact.chainageFromKm !== null &&
      areaFact.chainageToKm !== null &&
      inputs.carriagewayWidthM !== null &&
      inputs.carriagewayWidthM > 0
    ) {
      const lengthM = Math.abs(areaFact.chainageToKm - areaFact.chainageFromKm) * 1000;
      const expectedArea = lengthM * inputs.carriagewayWidthM;
      const diff = actualArea - expectedArea;
      const tol = Math.max(10, expectedArea * tolerances.quantityRelativeTolerance);
      const passed = Math.abs(diff) <= tol;

      findings.push({
        ruleCode: "DET-QTY-003",
        title: passed
          ? `Pavement Area Verified — ${areaFact.factKey}`
          : `Pavement Area Mismatch — ${areaFact.factKey}`,
        checkCategory: "QUANTITY",
        validationStatus: passed ? "PASS" : "FAIL",
        severity: passed ? "INFO" : "MEDIUM",
        explanation: passed
          ? `Length (${lengthM.toFixed(1)} m) × Width (${inputs.carriagewayWidthM} m) = ${expectedArea.toFixed(2)} sqm aligns with reported ${actualArea.toFixed(2)} sqm.`
          : `Area discrepancy: Length (${lengthM.toFixed(1)} m) × Width (${inputs.carriagewayWidthM} m) = ${expectedArea.toFixed(2)} sqm vs reported ${actualArea.toFixed(2)} sqm (difference ${diff.toFixed(2)} sqm).`,
        expectedValue: `${expectedArea.toFixed(2)} sqm`,
        actualValue: `${actualArea.toFixed(2)} sqm`,
        differenceValue: `${diff.toFixed(2)} sqm`,
        calculationFormula: `Area = ((|To_km - From_km|) × 1000) × CarriagewayWidth`,
        calculationEvidence: {
          inputs: {
            chainageFromKm: areaFact.chainageFromKm,
            chainageToKm: areaFact.chainageToKm,
            carriagewayWidthM: inputs.carriagewayWidthM,
            reportedAreaSqm: actualArea,
          },
          toleranceApplied: { tol },
        },
        sourceDocumentId: areaFact.documentId,
        sourcePageNumber: areaFact.sourcePageNumber,
        relatedResultIds: [areaFact.extractionResultId ?? areaFact.id],
        suggestedAction: passed
          ? null
          : "Verify carriageway width transitions, paved shoulders, or service road inclusion.",
        dedupKey: `qty:fact-area:${areaFact.id}`,
      });
    } else if (
      inputs.carriagewayWidthM === null ||
      areaFact.chainageFromKm === null ||
      areaFact.chainageToKm === null
    ) {
      findings.push({
        ruleCode: "DET-QTY-003",
        title: `Insufficient Dimensions for Geometric Area Check — ${areaFact.factKey}`,
        checkCategory: "QUANTITY",
        validationStatus: "NEEDS_REVIEW",
        severity: "INFO",
        explanation: `Reported area (${areaFact.numericValue} ${areaFact.unit}) cannot be deterministically checked without both chainage boundaries and carriageway width.`,
        expectedValue: "Explicit start/end chainage and carriageway width dimensions",
        actualValue: `${areaFact.numericValue} ${areaFact.unit} (dimensions incomplete)`,
        differenceValue: null,
        calculationFormula: "Area = Length × Width",
        calculationEvidence: {
          inputs: {
            factKey: areaFact.factKey,
            numericValue: areaFact.numericValue,
            chainageFromKm: areaFact.chainageFromKm,
            chainageToKm: areaFact.chainageToKm,
            carriagewayWidthM: inputs.carriagewayWidthM,
          },
          notes: ["Skipped estimation because missing dimensions are never assumed."],
        },
        sourceDocumentId: areaFact.documentId,
        sourcePageNumber: areaFact.sourcePageNumber,
        relatedResultIds: [areaFact.extractionResultId ?? areaFact.id],
        suggestedAction: "Provide complete cross-section width and chainage span in DPR facts.",
        dedupKey: `qty:fact-area-insufficient:${areaFact.id}`,
      });
    }
  }

  // 4. Generic fallback NEEDS_REVIEW notice when BOQ has Volume/Area items but zero dimension facts exist
  // (Exclude abstract XLSX BOQ rows, which are not paired with dimensional take-off data.)
  if (
    findings.length === 0 &&
    inputs.boqItems.some((b) => {
      if (b.xlsxSource) return false;
      const u = (b.unit ?? "").toLowerCase();
      return u === "cum" || u === "sqm" || u === "m3" || u === "m2";
    })
  ) {
    const sampleItem = inputs.boqItems.find((b) => !b.xlsxSource);
    findings.push({
      ruleCode: "DET-QTY-003",
      title: "BOQ Quantity Take-Off Verification Needs Dimensional Data",
      checkCategory: "QUANTITY",
      validationStatus: "NEEDS_REVIEW",
      severity: "INFO",
      explanation:
        "BOQ contains dimensional quantity items (volume/area), but insufficient explicit geometric dimensions (length, width, thickness/chainage) were extracted to verify BOQ quantities independently.",
      expectedValue: "Extracted dimensional take-off inputs (L, W, H, or span geometry)",
      actualValue: "No matching dimension records found",
      differenceValue: null,
      calculationFormula: "Area = L × W; Volume = L × W × H",
      calculationEvidence: {
        inputs: { boqCount: inputs.boqItems.length, structureCount: inputs.structures.length },
        notes: ["No missing dimensions were invented or assumed."],
      },
      sourceDocumentId: sampleItem?.documentId ?? null,
      sourcePageNumber: sampleItem?.sourcePageNumber ?? null,
      relatedResultIds: [],
      suggestedAction: "Upload Pavement Design Report, Alignment Plan, or GAD sheets with dimensions.",
      dedupKey: "qty:boq-takeoff:insufficient-dimensions",
    });
  }

  return findings;
}
