import type {
  ExtractedBoqValidationRow,
  ExtractedFactValidationRow,
  ValidationFindingCandidate,
  ValidationToleranceConfig,
} from "@/modules/validation/types";

const UNIT_CANONICAL_MAP: Record<string, { canonical: string; dimension: string }> = {
  cum: { canonical: "cum", dimension: "VOLUME" },
  "cu.m": { canonical: "cum", dimension: "VOLUME" },
  m3: { canonical: "cum", dimension: "VOLUME" },
  "m^3": { canonical: "cum", dimension: "VOLUME" },
  cbm: { canonical: "cum", dimension: "VOLUME" },
  sqm: { canonical: "sqm", dimension: "AREA" },
  "sq.m": { canonical: "sqm", dimension: "AREA" },
  m2: { canonical: "sqm", dimension: "AREA" },
  "m^2": { canonical: "sqm", dimension: "AREA" },
  ha: { canonical: "ha", dimension: "AREA" },
  hectare: { canonical: "ha", dimension: "AREA" },
  hectares: { canonical: "ha", dimension: "AREA" },
  rmt: { canonical: "rmt", dimension: "LENGTH" },
  rm: { canonical: "rmt", dimension: "LENGTH" },
  "r.m": { canonical: "rmt", dimension: "LENGTH" },
  m: { canonical: "m", dimension: "LENGTH" },
  mtr: { canonical: "m", dimension: "LENGTH" },
  mtrs: { canonical: "m", dimension: "LENGTH" },
  meter: { canonical: "m", dimension: "LENGTH" },
  meters: { canonical: "m", dimension: "LENGTH" },
  km: { canonical: "km", dimension: "LENGTH" },
  mt: { canonical: "MT", dimension: "MASS" },
  t: { canonical: "MT", dimension: "MASS" },
  ton: { canonical: "MT", dimension: "MASS" },
  tons: { canonical: "MT", dimension: "MASS" },
  tonne: { canonical: "MT", dimension: "MASS" },
  tonnes: { canonical: "MT", dimension: "MASS" },
  kg: { canonical: "kg", dimension: "MASS" },
  kgs: { canonical: "kg", dimension: "MASS" },
  nos: { canonical: "Nos", dimension: "COUNT" },
  "no.": { canonical: "Nos", dimension: "COUNT" },
  no: { canonical: "Nos", dimension: "COUNT" },
  each: { canonical: "Nos", dimension: "COUNT" },
  ea: { canonical: "Nos", dimension: "COUNT" },
  unit: { canonical: "Nos", dimension: "COUNT" },
  units: { canonical: "Nos", dimension: "COUNT" },
  set: { canonical: "Set", dimension: "COUNT" },
  sets: { canonical: "Set", dimension: "COUNT" },
  ls: { canonical: "LS", dimension: "LUMP_SUM" },
  "l.s": { canonical: "LS", dimension: "LUMP_SUM" },
  "l.s.": { canonical: "LS", dimension: "LUMP_SUM" },
  lumpsum: { canonical: "LS", dimension: "LUMP_SUM" },
  "lump sum": { canonical: "LS", dimension: "LUMP_SUM" },
  month: { canonical: "Month", dimension: "TIME" },
  months: { canonical: "Month", dimension: "TIME" },
  day: { canonical: "Day", dimension: "TIME" },
  days: { canonical: "Day", dimension: "TIME" },
  lit: { canonical: "Litre", dimension: "VOLUME" },
  litre: { canonical: "Litre", dimension: "VOLUME" },
  litres: { canonical: "Litre", dimension: "VOLUME" },
  ltr: { canonical: "Litre", dimension: "VOLUME" },
};

function roundInr(value: number): number {
  return Math.round(value * 100) / 100;
}

function formatInr(value: number): string {
  return value.toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function convertCostFactToInr(numericValue: number, unit: string | null): number | null {
  if (!unit || unit.trim().length === 0) {
    return numericValue;
  }
  const u = unit.trim().toLowerCase();
  if (u === "inr" || u === "rs" || u === "rs." || u === "₹" || u === "rupees") {
    return numericValue;
  }
  if (u === "cr" || u === "cr." || u === "crore" || u === "crores" || u === "rs. cr") {
    return numericValue * 10_000_000;
  }
  if (u === "lakh" || u === "lakhs" || u === "lac" || u === "lacs") {
    return numericValue * 100_000;
  }
  if (u === "thousand" || u === "k") {
    return numericValue * 1_000;
  }
  // Incompatible non-currency unit (e.g., km, cum, days) — do not compare against INR BOQ total
  return null;
}

function parseNumericToken(raw: string | null): { valid: boolean; value: number | null } {
  if (raw === null || raw.trim().length === 0) {
    return { valid: true, value: null };
  }
  const cleaned = raw
    .replace(/,/g, "")
    .replace(/\/-\s*$/g, "")
    .replace(/₹|rs\.?|inr/gi, "")
    .trim();
  if (!/^[-+]?\d+(\.\d+)?$/.test(cleaned)) {
    return { valid: false, value: null };
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num)) {
    return { valid: false, value: null };
  }
  return { valid: true, value: num };
}

function isGrandTotalRow(item: ExtractedBoqValidationRow): boolean {
  const desc = item.description.toLowerCase();
  const num = (item.itemNumber ?? "").toLowerCase();
  return (
    /\bgrand\s*total\b|\btotal\s*(civil|project|boq|contract)\s*(cost|amount|value)\b|\babstract\s*total\b/.test(
      desc
    ) ||
    num === "grand total" ||
    num === "total"
  );
}

function isSubtotalRow(item: ExtractedBoqValidationRow): boolean {
  if (isGrandTotalRow(item)) {
    return false;
  }
  const desc = item.description.toLowerCase();
  return /\bsub[\s-]*total\b|\bsection\s*total\b|\btotal\s*of\s*(bill|section|part)\b/.test(
    desc
  );
}

function isLumpSumUnit(unit: string | null): boolean {
  if (!unit) {
    return false;
  }
  const key = unit.trim().toLowerCase();
  return UNIT_CANONICAL_MAP[key]?.canonical === "LS";
}

function itemDisplayLabel(item: ExtractedBoqValidationRow): string {
  const prefix = item.itemNumber ? `Item ${item.itemNumber}` : "BOQ Item";
  const snippet = item.description.length > 65 ? `${item.description.slice(0, 62)}...` : item.description;
  return `${prefix}: ${snippet}`;
}

function withXlsxSourceInputs(
  inputs: Record<string, unknown>,
  item: ExtractedBoqValidationRow | undefined
): Record<string, unknown> {
  if (!item?.xlsxSource) {
    return inputs;
  }
  return {
    ...inputs,
    workbookId: item.xlsxSource.workbookId,
    fileName: item.xlsxSource.fileName,
    worksheetId: item.xlsxSource.worksheetId,
    sheetName: item.xlsxSource.sheetName,
    rowNumber: item.xlsxSource.rowNumber,
  };
}

/**
 * Partitions BOQ line items into valid contributors and invalid/incomplete items
 * so neither Section Subtotals nor Grand Totals can silently skip corrupted or
 * missing items and emit a misleading PASS.
 */
function partitionBoqItemsForTotal(items: ExtractedBoqValidationRow[]): {
  validItems: ExtractedBoqValidationRow[];
  invalidItems: Array<{
    item: ExtractedBoqValidationRow;
    reason: string;
    isHardInvalid: boolean;
  }>;
  validSum: number;
} {
  const validItems: ExtractedBoqValidationRow[] = [];
  const invalidItems: Array<{
    item: ExtractedBoqValidationRow;
    reason: string;
    isHardInvalid: boolean;
  }> = [];
  let validSum = 0;

  for (const item of items) {
    const rawQtyParsed = parseNumericToken(item.rawQuantity);
    const rawRateParsed = parseNumericToken(item.rawRate);
    const rawAmtParsed = parseNumericToken(item.rawAmount);

    const qty = item.normalizedQuantity ?? rawQtyParsed.value;
    const rate = item.normalizedRateInr ?? rawRateParsed.value;
    const effectiveAmt = item.normalizedAmountInr ?? rawAmtParsed.value;

    if (!rawQtyParsed.valid || (qty !== null && (!Number.isFinite(qty) || qty < 0))) {
      invalidItems.push({
        item,
        reason: `invalid/negative quantity (${item.rawQuantity ?? String(qty)})`,
        isHardInvalid: true,
      });
      continue;
    }

    if (!rawRateParsed.valid || (rate !== null && (!Number.isFinite(rate) || rate < 0))) {
      invalidItems.push({
        item,
        reason: `invalid/negative rate (${item.rawRate ?? String(rate)})`,
        isHardInvalid: true,
      });
      continue;
    }

    if (effectiveAmt === null || !Number.isFinite(effectiveAmt)) {
      const isHardInvalid =
        (item.normalizedAmountInr !== null && !Number.isFinite(item.normalizedAmountInr)) ||
        !rawAmtParsed.valid;
      invalidItems.push({
        item,
        reason: isHardInvalid
          ? `invalid numeric amount (${item.rawAmount ?? String(item.normalizedAmountInr)})`
          : "missing/null amount",
        isHardInvalid,
      });
      continue;
    }

    if (effectiveAmt < 0) {
      invalidItems.push({
        item,
        reason: `negative amount (${effectiveAmt})`,
        isHardInvalid: true,
      });
      continue;
    }

    if (!isLumpSumUnit(item.unit) && ((qty !== null && rate === null) || (qty === null && rate !== null))) {
      invalidItems.push({
        item,
        reason: `incomplete quantity/rate (${qty === null ? "missing quantity" : "missing rate"})`,
        isHardInvalid: false,
      });
      continue;
    }

    validItems.push(item);
    validSum += effectiveAmt;
  }

  return { validItems, invalidItems, validSum };
}

export function normalizeBoqUnit(unit: string | null): {
  raw: string | null;
  canonical: string | null;
  dimension: string | null;
  recognized: boolean;
} {
  if (!unit || unit.trim().length === 0) {
    return { raw: unit, canonical: null, dimension: null, recognized: false };
  }
  const normalizedKey = unit.trim().toLowerCase().replace(/\s+/g, " ");
  const direct = UNIT_CANONICAL_MAP[normalizedKey];
  if (direct) {
    return {
      raw: unit,
      canonical: direct.canonical,
      dimension: direct.dimension,
      recognized: true,
    };
  }
  return { raw: unit, canonical: unit.trim(), dimension: null, recognized: false };
}

export function validateBoqItems(
  items: ExtractedBoqValidationRow[],
  facts: ExtractedFactValidationRow[],
  tolerances: ValidationToleranceConfig
): ValidationFindingCandidate[] {
  if (items.length === 0) {
    return [];
  }

  const findings: ValidationFindingCandidate[] = [];
  const regularLineItems: ExtractedBoqValidationRow[] = [];
  let currentSectionItems: ExtractedBoqValidationRow[] = [];

  // 1. Classify rows and run line-item checks cleanly without modifying raw inputs.
  for (const item of items) {
    const label = itemDisplayLabel(item);
    const resultIds = [item.extractionResultId ?? item.id];

    const rawQtyParsed = parseNumericToken(item.rawQuantity);
    const rawRateParsed = parseNumericToken(item.rawRate);
    const rawAmtParsed = parseNumericToken(item.rawAmount);

    const qty = item.normalizedQuantity ?? rawQtyParsed.value;
    const rate = item.normalizedRateInr ?? rawRateParsed.value;
    const amount = item.normalizedAmountInr ?? rawAmtParsed.value;

    const isGrand = isGrandTotalRow(item);
    const isSub = isSubtotalRow(item);

    // Check negative or invalid numeric values across ALL rows (including summary rows).
    const invalidTokens: string[] = [];
    const negativeFields: string[] = [];

    if (!rawQtyParsed.valid) invalidTokens.push(`quantity="${item.rawQuantity}"`);
    if (!rawRateParsed.valid) invalidTokens.push(`rate="${item.rawRate}"`);
    if (!rawAmtParsed.valid) invalidTokens.push(`amount="${item.rawAmount}"`);

    if (qty !== null && qty < 0) negativeFields.push(`quantity=${qty}`);
    if (rate !== null && rate < 0) negativeFields.push(`rate=${rate}`);
    if (amount !== null && amount < 0) negativeFields.push(`amount=${amount}`);

    if (invalidTokens.length > 0 || negativeFields.length > 0) {
      findings.push({
        ruleCode: "DET-BOQ-003",
        title: `Invalid or Negative BOQ Numeric Value — ${label}`,
        checkCategory: "BOQ",
        validationStatus: "FAIL",
        severity: "CRITICAL",
        explanation:
          `BOQ line item has invalid or negative numerical values: ` +
          `${[...negativeFields, ...invalidTokens].join(", ")}. Source values were preserved without alteration.`,
        expectedValue: "Non-negative finite numeric values (>= 0)",
        actualValue: [...negativeFields, ...invalidTokens].join("; "),
        differenceValue: null,
        calculationFormula: "Quantity >= 0, Rate >= 0, Amount >= 0",
        calculationEvidence: {
          inputs: withXlsxSourceInputs(
            {
              itemNumber: item.itemNumber,
              rawQuantity: item.rawQuantity,
              rawRate: item.rawRate,
              rawAmount: item.rawAmount,
              normalizedQuantity: qty,
              normalizedRateInr: rate,
              normalizedAmountInr: amount,
            },
            item
          ),
        },
        sourceDocumentId: item.documentId,
        sourcePageNumber: item.sourcePageNumber,
        relatedResultIds: resultIds,
        suggestedAction:
          "Inspect source PDF table cell for OCR/extraction noise or negative sign error in DPR BOQ.",
        dedupKey: `boq:numeric-validity:${item.id}`,
      });
    }

    // Subtotal row verification against accumulated section items.
    if (isSub) {
      const {
        validItems: validSectionItems,
        invalidItems: invalidSectionItems,
        validSum: expectedSub,
      } = partitionBoqItemsForTotal(currentSectionItems);

      if (invalidSectionItems.length > 0) {
        const hasHardInvalid = invalidSectionItems.some((e) => e.isHardInvalid);
        const hasArithmeticMismatch =
          amount !== null &&
          Math.abs(amount - expectedSub) > tolerances.totalAbsoluteToleranceInr;
        const shouldFail = hasHardInvalid || hasArithmeticMismatch;
        const affectedRefs = invalidSectionItems.map(
          (e) => `${itemDisplayLabel(e.item)} [${e.reason}]`
        );
        findings.push({
          ruleCode: "DET-BOQ-005",
          title: shouldFail
            ? `BOQ Subtotal Invalid — ${label}`
            : `BOQ Subtotal Incomplete Due to Missing Section Amounts — ${label}`,
          checkCategory: "BOQ",
          validationStatus: shouldFail ? "FAIL" : "NEEDS_REVIEW",
          severity: shouldFail ? "HIGH" : "MEDIUM",
          explanation: `Subtotal row (${label}) cannot be verified as PASS because ${invalidSectionItems.length} contributing section item(s) have invalid or missing amounts: ${affectedRefs.join("; ")}.`,
          expectedValue: "All section line items must have valid non-negative amounts",
          actualValue:
            amount !== null
              ? `Reported ₹${formatInr(amount)}; ${invalidSectionItems.length} invalid/missing item(s)`
              : `Reported Missing; ${invalidSectionItems.length} invalid/missing item(s)`,
          differenceValue: null,
          calculationFormula: "Subtotal = Σ(All Section Line Item Amounts, all items valid >= 0)",
          calculationEvidence: {
            inputs: {
              precedingLineCount: currentSectionItems.length,
              validSectionItemCount: validSectionItems.length,
              reportedSubtotal: amount,
              partialValidSum: expectedSub,
              invalidItems: invalidSectionItems.map((e) => ({
                id: e.item.id,
                itemNumber: e.item.itemNumber,
                description: e.item.description,
                rawAmount: e.item.rawAmount,
                normalizedAmountInr: e.item.normalizedAmountInr,
                reason: e.reason,
              })),
            },
          },
          sourceDocumentId: item.documentId,
          sourcePageNumber: item.sourcePageNumber,
          relatedResultIds: [
            ...resultIds,
            ...invalidSectionItems.map((e) => e.item.extractionResultId ?? e.item.id),
          ],
          suggestedAction:
            "Resolve missing, negative, or non-numeric line-item amounts before accepting the section subtotal.",
          dedupKey: `boq:subtotal:${item.id}`,
        });
      } else if (amount === null || validSectionItems.length === 0) {
        findings.push({
          ruleCode: "DET-BOQ-005",
          title: `BOQ Subtotal Needs Review — ${label}`,
          checkCategory: "BOQ",
          validationStatus: "NEEDS_REVIEW",
          severity: "MEDIUM",
          explanation: `Subtotal row found (${label}), but ${amount === null ? "reported subtotal amount is missing" : "no preceding section line items with amounts were found"}.`,
          expectedValue: validSectionItems.length > 0 ? formatInr(expectedSub) : "Preceding section line items",
          actualValue: amount !== null ? formatInr(amount) : "Missing",
          differenceValue: null,
          calculationFormula: "Subtotal = Σ(Section Line Item Amounts)",
          calculationEvidence: {
            inputs: {
              precedingLineCount: currentSectionItems.length,
              reportedSubtotal: amount,
            },
          },
          sourceDocumentId: item.documentId,
          sourcePageNumber: item.sourcePageNumber,
          relatedResultIds: resultIds,
          suggestedAction: "Verify section boundaries and subtotal extraction from BOQ pages.",
          dedupKey: `boq:subtotal:${item.id}`,
        });
      } else {
        const diff = amount - expectedSub;
        const absDiff = Math.abs(diff);
        const passed = absDiff <= tolerances.totalAbsoluteToleranceInr;
        findings.push({
          ruleCode: "DET-BOQ-005",
          title: `BOQ Subtotal Verification — ${label}`,
          checkCategory: "BOQ",
          validationStatus: passed ? "PASS" : "FAIL",
          severity: passed ? "INFO" : "HIGH",
          explanation: passed
            ? `Subtotal matches sum of ${validSectionItems.length} section items (${formatInr(expectedSub)}) within ±₹${tolerances.totalAbsoluteToleranceInr}.`
            : `Subtotal mismatch: reported ${formatInr(amount)} vs sum of ${validSectionItems.length} section items ${formatInr(expectedSub)} (difference ₹${formatInr(diff)}).`,
          expectedValue: `₹${formatInr(expectedSub)}`,
          actualValue: `₹${formatInr(amount)}`,
          differenceValue: `₹${formatInr(diff)}`,
          calculationFormula: "Subtotal = Σ(Section Line Item Amounts)",
          calculationEvidence: {
            inputs: {
              sectionItemCount: validSectionItems.length,
              reportedSubtotal: amount,
              computedSubtotal: expectedSub,
            },
            toleranceApplied: {
              totalAbsoluteToleranceInr: tolerances.totalAbsoluteToleranceInr,
            },
          },
          sourceDocumentId: item.documentId,
          sourcePageNumber: item.sourcePageNumber,
          relatedResultIds: [
            ...resultIds,
            ...validSectionItems.map((s) => s.extractionResultId ?? s.id),
          ],
          suggestedAction: passed
            ? null
            : "Recalculate section BOQ items and check for omitted pages or summation error in DPR.",
          dedupKey: `boq:subtotal:${item.id}`,
        });
      }
      currentSectionItems = [];
      continue;
    }

    // Grand total row verification handled after iterating all regular line items.
    if (isGrand) {
      continue;
    }

    regularLineItems.push(item);
    currentSectionItems.push(item);

    // 2. Missing quantity / rate / unit / amount detection.
    const isLs = isLumpSumUnit(item.unit);
    const missingFields: string[] = [];
    if (!item.unit || item.unit.trim().length === 0) missingFields.push("unit");
    if (!isLs && qty === null) missingFields.push("quantity");
    if (!isLs && rate === null) missingFields.push("rate");
    if (amount === null) missingFields.push("amount");

    if (missingFields.length > 0) {
      findings.push({
        ruleCode: "DET-BOQ-002",
        title: `Missing BOQ Field(s) [${missingFields.join(", ")}] — ${label}`,
        checkCategory: "BOQ",
        validationStatus: missingFields.includes("amount") || !isLs ? "WARNING" : "NEEDS_REVIEW",
        severity: missingFields.includes("amount") ? "HIGH" : "MEDIUM",
        explanation: `BOQ item is missing required field(s): ${missingFields.join(", ")}. Quantity × Rate verification cannot complete without all numeric fields.`,
        expectedValue: "Complete Unit, Quantity, Rate, and Amount",
        actualValue: `Missing: ${missingFields.join(", ")}`,
        differenceValue: null,
        calculationFormula: "Required fields: Unit, Quantity, Rate, Amount",
        calculationEvidence: {
          inputs: withXlsxSourceInputs(
            {
              unit: item.unit,
              rawQuantity: item.rawQuantity,
              rawRate: item.rawRate,
              rawAmount: item.rawAmount,
            },
            item
          ),
        },
        sourceDocumentId: item.documentId,
        sourcePageNumber: item.sourcePageNumber,
        relatedResultIds: resultIds,
        suggestedAction: item.xlsxSource
          ? `Verify missing ${missingFields.join(", ")} in ${item.xlsxSource.fileName} (${item.xlsxSource.sheetName} row ${item.xlsxSource.rowNumber}).`
          : `Extract or verify missing ${missingFields.join(", ")} from source page ${item.sourcePageNumber}.`,
        dedupKey: `boq:missing:${item.id}`,
      });
    }

    // 3. Quantity × Rate = Amount arithmetic verification.
    if (qty !== null && rate !== null && amount !== null && qty >= 0 && rate >= 0 && amount >= 0) {
      const expectedAmount = roundInr(qty * rate);
      const diff = roundInr(amount - expectedAmount);
      const absDiff = Math.abs(diff);
      const allowedTolerance = Math.max(
        tolerances.amountAbsoluteToleranceInr,
        roundInr(expectedAmount * tolerances.amountPercentTolerance)
      );

      const passed = absDiff <= allowedTolerance;
      findings.push({
        ruleCode: "DET-BOQ-001",
        title: passed
          ? `BOQ Arithmetic Verified — ${label}`
          : `BOQ Arithmetic Mismatch — ${label}`,
        checkCategory: "BOQ",
        validationStatus: passed ? "PASS" : "FAIL",
        severity: passed ? "INFO" : absDiff > Math.max(1000, allowedTolerance * 10) ? "CRITICAL" : "HIGH",
        explanation: passed
          ? `Quantity (${qty}) × Rate (₹${formatInr(rate)}) = ₹${formatInr(expectedAmount)} matches reported Amount (₹${formatInr(amount)}) within rounding tolerance (±₹${formatInr(allowedTolerance)}).`
          : `Arithmetic discrepancy: Quantity (${qty}) × Rate (₹${formatInr(rate)}) = ₹${formatInr(expectedAmount)}, but reported Amount is ₹${formatInr(amount)} (difference ₹${formatInr(diff)}, tolerance ±₹${formatInr(allowedTolerance)}).`,
        expectedValue: `₹${formatInr(expectedAmount)}`,
        actualValue: `₹${formatInr(amount)}`,
        differenceValue: `₹${formatInr(diff)}`,
        calculationFormula: `Amount = Quantity × Rate = ${qty} × ${rate}`,
        calculationEvidence: {
          inputs: withXlsxSourceInputs(
            {
              quantity: qty,
              rateInr: rate,
              reportedAmountInr: amount,
            },
            item
          ),
          intermediateValues: {
            computedExpectedAmountInr: expectedAmount,
            absoluteDifferenceInr: absDiff,
            allowedToleranceInr: allowedTolerance,
          },
          toleranceApplied: {
            amountAbsoluteToleranceInr: tolerances.amountAbsoluteToleranceInr,
            amountPercentTolerance: tolerances.amountPercentTolerance,
          },
        },
        sourceDocumentId: item.documentId,
        sourcePageNumber: item.sourcePageNumber,
        relatedResultIds: resultIds,
        suggestedAction: passed
          ? null
          : "Verify Quantity, Rate, and Amount on the source BOQ page; do not auto-correct without DPR addendum.",
        dedupKey: `boq:arithmetic:${item.id}`,
      });
    }

    // 4. Unit standardization check.
    if (item.unit && item.unit.trim().length > 0) {
      const unitInfo = normalizeBoqUnit(item.unit);
      if (!unitInfo.recognized) {
        findings.push({
          ruleCode: "DET-BOQ-004",
          title: `Unrecognized BOQ Unit "${item.unit}" — ${label}`,
          checkCategory: "BOQ",
          validationStatus: "WARNING",
          severity: "MEDIUM",
          explanation: `Unit "${item.unit}" is not in the standard civil BOQ unit catalog (cum, sqm, rmt, m, MT, kg, Nos, LS).`,
          expectedValue: "Standardized civil unit (e.g., cum, sqm, rmt, m, MT, kg, Nos, LS)",
          actualValue: item.unit,
          differenceValue: null,
          calculationFormula: "Unit token lookup in standard engineering unit taxonomy",
          calculationEvidence: {
            inputs: withXlsxSourceInputs({ rawUnit: item.unit, description: item.description }, item),
          },
          sourceDocumentId: item.documentId,
          sourcePageNumber: item.sourcePageNumber,
          relatedResultIds: resultIds,
          suggestedAction: "Confirm whether unit abbreviation reflects a typo or specialized item unit.",
          dedupKey: `boq:unit-unrecognized:${item.id}`,
        });
      }
    }
  }

  // 4b. Duplicate BOQ item number detection across regular line items.
  const itemsByNumber = new Map<string, ExtractedBoqValidationRow[]>();
  for (const item of regularLineItems) {
    const numKey = item.itemNumber?.trim();
    if (numKey && numKey.length > 0) {
      const list = itemsByNumber.get(numKey) ?? [];
      list.push(item);
      itemsByNumber.set(numKey, list);
    }
  }
  for (const [itemNo, group] of itemsByNumber.entries()) {
    if (group.length > 1) {
      findings.push({
        ruleCode: "DET-BOQ-006",
        title: `Duplicate BOQ Item Number "${itemNo}" (${group.length} entries)`,
        checkCategory: "BOQ",
        validationStatus: "WARNING",
        severity: "MEDIUM",
        explanation: `BOQ item number "${itemNo}" appears ${group.length} times across regular BOQ rows, which may reflect repeated extraction, split schedules, or double-counted items.`,
        expectedValue: `Unique item number "${itemNo}"`,
        actualValue: `${group.length} entries`,
        differenceValue: `${group.length - 1} duplicate(s)`,
        calculationFormula: "Count(BOQ Item Number) == 1",
        calculationEvidence: {
          inputs: withXlsxSourceInputs(
            {
              itemNumber: itemNo,
              occurrenceCount: group.length,
              descriptions: group.map((g) => g.description),
            },
            group[0]
          ),
        },
        sourceDocumentId: group[0]?.documentId ?? null,
        sourcePageNumber: group[0]?.sourcePageNumber ?? null,
        relatedResultIds: group.map((g) => g.extractionResultId ?? g.id),
        suggestedAction: "Inspect whether item is duplicated in BOQ summary or spans multiple bill parts.",
        dedupKey: `boq:duplicate-item-no:${itemNo}`,
      });
    }
  }

  // 5. Cross-item unit consistency checks across same item series or normalized keyword families.
  const unitAliasVariants = new Map<string, Set<string>>();
  for (const item of regularLineItems) {
    const norm = normalizeBoqUnit(item.unit);
    if (norm.recognized && norm.canonical && item.unit) {
      const existing = unitAliasVariants.get(norm.canonical) ?? new Set<string>();
      existing.add(item.unit.trim());
      unitAliasVariants.set(norm.canonical, existing);
    }
  }

  const mixedAliasFamilies = Array.from(unitAliasVariants.entries()).filter(
    ([, rawForms]) => rawForms.size > 1
  );
  if (mixedAliasFamilies.length > 0) {
    for (const [canonical, rawForms] of mixedAliasFamilies) {
      const affected = regularLineItems.filter(
        (i) => normalizeBoqUnit(i.unit).canonical === canonical
      );
      findings.push({
        ruleCode: "DET-BOQ-004",
        title: `Inconsistent Unit Formatting for "${canonical}"`,
        checkCategory: "BOQ",
        validationStatus: "WARNING",
        severity: "LOW",
        explanation: `Multiple unit representations found for ${canonical}: ${Array.from(rawForms).join(", ")} across ${affected.length} BOQ items.`,
        expectedValue: `Consistent unit label (${canonical})`,
        actualValue: Array.from(rawForms).join(" / "),
        differenceValue: null,
        calculationFormula: "Unique raw unit labels per canonical dimension <= 1",
        calculationEvidence: {
          inputs: withXlsxSourceInputs(
            {
              canonicalUnit: canonical,
              observedLabels: Array.from(rawForms),
              affectedItemCount: affected.length,
            },
            affected[0]
          ),
        },
        sourceDocumentId: affected[0]?.documentId ?? null,
        sourcePageNumber: affected[0]?.sourcePageNumber ?? null,
        relatedResultIds: affected.map((i) => i.extractionResultId ?? i.id),
        suggestedAction: `Standardize unit notation to "${canonical}" during DPR review.`,
        dedupKey: `boq:unit-alias:${canonical}`,
      });
    }
  } else if (regularLineItems.some((i) => normalizeBoqUnit(i.unit).recognized)) {
    const recognizedCount = regularLineItems.filter((i) => normalizeBoqUnit(i.unit).recognized).length;
    if (recognizedCount === regularLineItems.length) {
      findings.push({
        ruleCode: "DET-BOQ-004",
        title: "BOQ Unit Consistency Verified",
        checkCategory: "BOQ",
        validationStatus: "PASS",
        severity: "INFO",
        explanation: `All ${recognizedCount} BOQ line items use recognized and consistently formatted engineering units.`,
        expectedValue: "Recognized & consistent units",
        actualValue: `${recognizedCount}/${regularLineItems.length} recognized`,
        differenceValue: "0",
        calculationFormula: "All BOQ items belong to recognized canonical unit notations",
        calculationEvidence: {
          inputs: withXlsxSourceInputs(
            {
              lineItemCount: regularLineItems.length,
              recognizedUnitsCount: recognizedCount,
            },
            regularLineItems[0]
          ),
        },
        sourceDocumentId: regularLineItems[0]?.documentId ?? null,
        sourcePageNumber: regularLineItems[0]?.sourcePageNumber ?? null,
        relatedResultIds: regularLineItems.slice(0, 10).map((i) => i.extractionResultId ?? i.id),
        suggestedAction: null,
        dedupKey: "boq:unit-consistency:all",
      });
    }
  }

  // 6. Grand total verification against extracted Grand Total rows or project cost facts.
  const {
    validItems: lineItemsWithAmounts,
    invalidItems: invalidRegularItems,
    validSum: computedGrandTotal,
  } = partitionBoqItemsForTotal(regularLineItems);

  if (regularLineItems.length > 0) {
    const grandTotalRows = items.filter(isGrandTotalRow);
    const costFacts = facts
      .map((f) => ({
        fact: f,
        amountInr:
          f.numericValue !== null &&
          f.numericValue > 0 &&
          (f.factKey.toLowerCase().includes("total_cost") ||
            f.factKey.toLowerCase().includes("civil_cost") ||
            f.factKey.toLowerCase().includes("boq_total"))
            ? convertCostFactToInr(f.numericValue, f.unit)
            : null,
      }))
      .filter((entry): entry is { fact: ExtractedFactValidationRow; amountInr: number } =>
        entry.amountInr !== null
      );

    if (grandTotalRows.length > 0) {
      for (const row of grandTotalRows) {
        const rawGrandParsed = parseNumericToken(row.rawAmount);
        const reportedTotal = row.normalizedAmountInr ?? rawGrandParsed.value;
        if (
          reportedTotal === null ||
          !Number.isFinite(reportedTotal) ||
          !rawGrandParsed.valid ||
          reportedTotal < 0
        ) {
          const hardBadGrand =
            !rawGrandParsed.valid ||
            (reportedTotal !== null && (!Number.isFinite(reportedTotal) || reportedTotal < 0));
          findings.push({
            ruleCode: "DET-BOQ-005",
            title: hardBadGrand
              ? `BOQ Grand Total Invalid — ${itemDisplayLabel(row)}`
              : `BOQ Grand Total Needs Review — ${itemDisplayLabel(row)}`,
            checkCategory: "BOQ",
            validationStatus: hardBadGrand ? "FAIL" : "NEEDS_REVIEW",
            severity: hardBadGrand ? "HIGH" : "MEDIUM",
            explanation: hardBadGrand
              ? `Grand total row "${row.description}" has an invalid or negative total amount (${row.rawAmount ?? String(reportedTotal)}).`
              : `Grand total row "${row.description}" has no parseable numeric total amount.`,
            expectedValue: `₹${formatInr(computedGrandTotal)}`,
            actualValue: row.rawAmount ?? "Missing",
            differenceValue: null,
            calculationFormula: "Grand Total = Σ(All Regular BOQ Line Item Amounts)",
            calculationEvidence: {
              inputs: { lineItemCount: lineItemsWithAmounts.length, computedGrandTotal },
            },
            sourceDocumentId: row.documentId,
            sourcePageNumber: row.sourcePageNumber,
            relatedResultIds: [row.extractionResultId ?? row.id],
            suggestedAction: "Inspect grand total cell on the BOQ summary page.",
            dedupKey: `boq:grand-total:${row.id}`,
          });
          continue;
        }

        if (invalidRegularItems.length > 0) {
          const hasHardInvalid = invalidRegularItems.some((e) => e.isHardInvalid);
          const hasArithmeticMismatch =
            Math.abs(reportedTotal - computedGrandTotal) > tolerances.totalAbsoluteToleranceInr;
          const shouldFail = hasHardInvalid || hasArithmeticMismatch;
          const affectedRefs = invalidRegularItems.map(
            (e) => `${itemDisplayLabel(e.item)} [${e.reason}]`
          );

          findings.push({
            ruleCode: "DET-BOQ-005",
            title: shouldFail
              ? "BOQ Grand Total Invalid Due to Invalid Line Items"
              : "BOQ Grand Total Incomplete Due to Missing Line Item Amounts",
            checkCategory: "BOQ",
            validationStatus: shouldFail ? "FAIL" : "NEEDS_REVIEW",
            severity: shouldFail ? "CRITICAL" : "MEDIUM",
            explanation: `Grand total (₹${formatInr(reportedTotal)}) cannot be verified as PASS because ${invalidRegularItems.length} contributing regular BOQ item(s) have invalid, negative, or missing amounts: ${affectedRefs.join("; ")}.`,
            expectedValue: "All contributing BOQ line items must have valid non-negative amounts",
            actualValue: `Reported ₹${formatInr(reportedTotal)}; ${invalidRegularItems.length} invalid/missing item(s)`,
            differenceValue: null,
            calculationFormula: "Grand Total = Σ(All Regular BOQ Line Item Amounts, all items valid >= 0)",
            calculationEvidence: {
              inputs: {
                totalRegularLineItems: regularLineItems.length,
                validLineItemCount: lineItemsWithAmounts.length,
                partialValidSumInr: computedGrandTotal,
                reportedGrandTotalInr: reportedTotal,
                invalidItems: invalidRegularItems.map((e) => ({
                  id: e.item.id,
                  itemNumber: e.item.itemNumber,
                  description: e.item.description,
                  rawAmount: e.item.rawAmount,
                  normalizedAmountInr: e.item.normalizedAmountInr,
                  reason: e.reason,
                })),
              },
            },
            sourceDocumentId: row.documentId,
            sourcePageNumber: row.sourcePageNumber,
            relatedResultIds: [
              row.extractionResultId ?? row.id,
              ...invalidRegularItems.slice(0, 20).map((e) => e.item.extractionResultId ?? e.item.id),
            ],
            suggestedAction:
              "Resolve missing, negative, or non-numeric BOQ line items before accepting the Grand Total.",
            dedupKey: `boq:grand-total:${row.id}`,
          });
          continue;
        }

        const diff = reportedTotal - computedGrandTotal;
        const passed = Math.abs(diff) <= tolerances.totalAbsoluteToleranceInr;
        findings.push({
          ruleCode: "DET-BOQ-005",
          title: passed ? "BOQ Grand Total Verified" : "BOQ Grand Total Mismatch",
          checkCategory: "BOQ",
          validationStatus: passed ? "PASS" : "FAIL",
          severity: passed ? "INFO" : "CRITICAL",
          explanation: passed
            ? `Grand total (₹${formatInr(reportedTotal)}) matches sum of ${lineItemsWithAmounts.length} line items (₹${formatInr(computedGrandTotal)}) within ±₹${tolerances.totalAbsoluteToleranceInr}.`
            : `Grand total mismatch: reported ₹${formatInr(reportedTotal)} vs computed sum ₹${formatInr(computedGrandTotal)} (difference ₹${formatInr(diff)}).`,
          expectedValue: `₹${formatInr(computedGrandTotal)}`,
          actualValue: `₹${formatInr(reportedTotal)}`,
          differenceValue: `₹${formatInr(diff)}`,
          calculationFormula: `Grand Total = Σ(${lineItemsWithAmounts.length} BOQ line amounts)`,
          calculationEvidence: {
            inputs: {
              lineItemCount: lineItemsWithAmounts.length,
              computedGrandTotalInr: computedGrandTotal,
              reportedGrandTotalInr: reportedTotal,
            },
            toleranceApplied: {
              totalAbsoluteToleranceInr: tolerances.totalAbsoluteToleranceInr,
            },
          },
          sourceDocumentId: row.documentId,
          sourcePageNumber: row.sourcePageNumber,
          relatedResultIds: [
            row.extractionResultId ?? row.id,
            ...lineItemsWithAmounts.slice(0, 20).map((i) => i.extractionResultId ?? i.id),
          ],
          suggestedAction: passed
            ? null
            : "Verify whether BOQ pages are missing, double-counted, or contain summation errors.",
          dedupKey: `boq:grand-total:${row.id}`,
        });
      }
    } else if (costFacts.length > 0) {
      const { fact: costFact, amountInr: reportedFactCost } = costFacts[0];
      if (invalidRegularItems.length > 0) {
        const hasHardInvalid = invalidRegularItems.some((e) => e.isHardInvalid);
        const affectedRefs = invalidRegularItems.map(
          (e) => `${itemDisplayLabel(e.item)} [${e.reason}]`
        );
        findings.push({
          ruleCode: "DET-BOQ-005",
          title: hasHardInvalid
            ? "BOQ Line Sum Invalid Against Extracted Cost Fact"
            : "BOQ Line Sum Incomplete Against Extracted Cost Fact",
          checkCategory: "BOQ",
          validationStatus: hasHardInvalid ? "FAIL" : "NEEDS_REVIEW",
          severity: hasHardInvalid ? "HIGH" : "MEDIUM",
          explanation: `BOQ sum cannot be verified against ${costFact.factKey} (₹${formatInr(reportedFactCost)}) because ${invalidRegularItems.length} regular BOQ item(s) have invalid or missing amounts: ${affectedRefs.join("; ")}.`,
          expectedValue: "All contributing BOQ line items must have valid non-negative amounts",
          actualValue: `Cost fact ₹${formatInr(reportedFactCost)}; ${invalidRegularItems.length} invalid/missing item(s)`,
          differenceValue: null,
          calculationFormula: "BOQ Sum = Σ(All Regular BOQ Line Item Amounts, all items valid >= 0)",
          calculationEvidence: {
            inputs: {
              partialValidSumInr: computedGrandTotal,
              costFactKey: costFact.factKey,
              costFactValueInr: reportedFactCost,
              invalidItems: invalidRegularItems.map((e) => ({
                id: e.item.id,
                itemNumber: e.item.itemNumber,
                description: e.item.description,
                reason: e.reason,
              })),
            },
          },
          sourceDocumentId: costFact.documentId,
          sourcePageNumber: costFact.sourcePageNumber,
          relatedResultIds: [
            costFact.extractionResultId ?? costFact.id,
            ...invalidRegularItems.slice(0, 15).map((e) => e.item.extractionResultId ?? e.item.id),
          ],
          suggestedAction:
            "Resolve missing, negative, or non-numeric BOQ line items before comparing against project cost facts.",
          dedupKey: `boq:grand-total:fact:${costFact.id}`,
        });
      } else {
        const diff = roundInr(reportedFactCost - computedGrandTotal);
        const absDiff = Math.abs(diff);
        const passed = absDiff <= tolerances.totalAbsoluteToleranceInr;
        findings.push({
          ruleCode: "DET-BOQ-005",
          title: passed
            ? "BOQ Line Sum Matches Extracted Cost Fact"
            : "BOQ Line Sum Differs from Extracted Cost Fact",
          checkCategory: "BOQ",
          validationStatus: passed ? "PASS" : "WARNING",
          severity: passed ? "INFO" : "HIGH",
          explanation: passed
            ? `Sum of ${lineItemsWithAmounts.length} extracted BOQ items (₹${formatInr(computedGrandTotal)}) aligns with extracted ${costFact.factKey} (₹${formatInr(reportedFactCost)}).`
            : `Sum of ${lineItemsWithAmounts.length} extracted BOQ items is ₹${formatInr(computedGrandTotal)}, whereas extracted ${costFact.factKey} is ₹${formatInr(reportedFactCost)} (difference ₹${formatInr(diff)}). May indicate partial BOQ upload or GST/contingency inclusion.`,
          expectedValue: `₹${formatInr(computedGrandTotal)}`,
          actualValue: `₹${formatInr(reportedFactCost)}`,
          differenceValue: `₹${formatInr(diff)}`,
          calculationFormula: `BOQ Sum = Σ(${lineItemsWithAmounts.length} line amounts)`,
          calculationEvidence: {
            inputs: {
              computedBoqSumInr: computedGrandTotal,
              costFactKey: costFact.factKey,
              costFactValueInr: reportedFactCost,
            },
          },
          sourceDocumentId: costFact.documentId,
          sourcePageNumber: costFact.sourcePageNumber,
          relatedResultIds: [
            costFact.extractionResultId ?? costFact.id,
            ...lineItemsWithAmounts.slice(0, 15).map((i) => i.extractionResultId ?? i.id),
          ],
          suggestedAction: passed
            ? null
            : "Check if extracted project cost includes contingencies, GST, or additional BOQ bills not yet uploaded.",
          dedupKey: `boq:grand-total:fact:${costFact.id}`,
        });
      }
    } else if (lineItemsWithAmounts.length > 0) {
      findings.push({
        ruleCode: "DET-BOQ-005",
        title: "BOQ Grand Total Row Not Found (Needs Review)",
        checkCategory: "BOQ",
        validationStatus: "NEEDS_REVIEW",
        severity: "INFO",
        explanation: `Computed sum of ${lineItemsWithAmounts.length} BOQ line items is ₹${formatInr(computedGrandTotal)}, but no extracted Grand Total row or total cost fact was found to compare against.`,
        expectedValue: "Extracted BOQ Grand Total row or project total cost fact",
        actualValue: `Computed sum ₹${formatInr(computedGrandTotal)} (no comparison target)`,
        differenceValue: null,
        calculationFormula: `Σ(${lineItemsWithAmounts.length} line items) = ₹${formatInr(computedGrandTotal)}`,
        calculationEvidence: {
          inputs: withXlsxSourceInputs(
            {
              lineItemCount: lineItemsWithAmounts.length,
              computedBoqSumInr: computedGrandTotal,
            },
            lineItemsWithAmounts[0]
          ),
        },
        sourceDocumentId: lineItemsWithAmounts[0]?.documentId ?? null,
        sourcePageNumber: lineItemsWithAmounts[0]?.sourcePageNumber ?? null,
        relatedResultIds: lineItemsWithAmounts.slice(0, 10).map((i) => i.extractionResultId ?? i.id),
        suggestedAction: "Upload or extract the BOQ Grand Summary page to verify total summation.",
        dedupKey: "boq:grand-total:missing-reference",
      });
    }
  }

  return findings;
}
