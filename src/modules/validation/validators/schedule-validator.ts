import type {
  ExtractedScheduleValidationRow,
  ValidationFindingCandidate,
  ValidationToleranceConfig,
} from "@/modules/validation/types";

interface ParsedTimePoint {
  kind: "ISO_DATE" | "RELATIVE_DAY";
  /** Epoch days for ISO_DATE, or days from Day 0 for RELATIVE_DAY. */
  comparableDay: number;
  /** Granularity increment in days when interpreted inclusively (1 for day, 7 for week, 30 for month). */
  unitIncrementDays: number;
  /** True when parsed from a month-level "Month YYYY" token (inclusive calendar month convention). */
  isMonthYear?: boolean;
  /** Zero-based month index (`year * 12 + monthIdx`) when `isMonthYear` is true. */
  monthIndex?: number;
  /** Calendar year and 0-based month when `isMonthYear` is true. */
  calendarYear?: number;
  calendarMonth?: number;
  display: string;
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

export function parseScheduleTimePoint(
  raw: string | null
): { status: "EMPTY" | "VALID" | "INVALID"; point: ParsedTimePoint | null } {
  if (!raw || raw.trim().length === 0) {
    return { status: "EMPTY", point: null };
  }
  const text = raw.trim();

  // 1. ISO date YYYY-MM-DD
  const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]) - 1;
    const day = Number(isoMatch[3]);
    const dt = new Date(Date.UTC(year, month, day));
    if (
      dt.getUTCFullYear() === year &&
      dt.getUTCMonth() === month &&
      dt.getUTCDate() === day
    ) {
      return {
        status: "VALID",
        point: {
          kind: "ISO_DATE",
          comparableDay: Math.floor(dt.getTime() / 86_400_000),
          unitIncrementDays: 1,
          display: text,
        },
      };
    }
    return { status: "INVALID", point: null };
  }

  // 2. DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]) - 1;
    const year = Number(dmyMatch[3]);
    const dt = new Date(Date.UTC(year, month, day));
    if (
      dt.getUTCFullYear() === year &&
      dt.getUTCMonth() === month &&
      dt.getUTCDate() === day
    ) {
      return {
        status: "VALID",
        point: {
          kind: "ISO_DATE",
          comparableDay: Math.floor(dt.getTime() / 86_400_000),
          unitIncrementDays: 1,
          display: dt.toISOString().slice(0, 10),
        },
      };
    }
    return { status: "INVALID", point: null };
  }

  // 3. Month Year (e.g., "Jan 2026", "March 2027")
  // Convention: "Month YYYY" denotes an inclusive calendar-month period rather than
  // a single day (e.g., "Jan 2026" to "Dec 2026" = 12 inclusive calendar months).
  const monthYearMatch = text.match(/^([a-zA-Z]+)\s+(\d{4})$/);
  if (monthYearMatch) {
    const mIdx = MONTH_NAME_MAP[monthYearMatch[1].toLowerCase()];
    const year = Number(monthYearMatch[2]);
    if (mIdx !== undefined && year >= 1990 && year <= 2100) {
      const dt = new Date(Date.UTC(year, mIdx, 1));
      return {
        status: "VALID",
        point: {
          kind: "ISO_DATE",
          comparableDay: Math.floor(dt.getTime() / 86_400_000),
          unitIncrementDays: 30,
          isMonthYear: true,
          monthIndex: year * 12 + mIdx,
          calendarYear: year,
          calendarMonth: mIdx,
          display: `${monthYearMatch[1]} ${year}`,
        },
      };
    }
  }

  // 4. Relative Month / Week / Day (e.g., "Month 1", "M12", "Week 4", "Day 90")
  const relMonth = text.match(/^(?:month|m)\s*([-+]?\d+(?:\.\d+)?)$/i);
  if (relMonth) {
    const num = Number(relMonth[1]);
    if (Number.isFinite(num) && num >= 0) {
      return {
        status: "VALID",
        point: {
          kind: "RELATIVE_DAY",
          comparableDay: Math.round(num * 30),
          unitIncrementDays: 30,
          display: `Month ${num}`,
        },
      };
    }
    return { status: "INVALID", point: null };
  }

  const relWeek = text.match(/^(?:week|w)\s*([-+]?\d+(?:\.\d+)?)$/i);
  if (relWeek) {
    const num = Number(relWeek[1]);
    if (Number.isFinite(num) && num >= 0) {
      return {
        status: "VALID",
        point: {
          kind: "RELATIVE_DAY",
          comparableDay: Math.round(num * 7),
          unitIncrementDays: 7,
          display: `Week ${num}`,
        },
      };
    }
    return { status: "INVALID", point: null };
  }

  const relDay = text.match(/^(?:day|d)\s*([-+]?\d+(?:\.\d+)?)$/i);
  if (relDay) {
    const num = Number(relDay[1]);
    if (Number.isFinite(num) && num >= 0) {
      return {
        status: "VALID",
        point: {
          kind: "RELATIVE_DAY",
          comparableDay: Math.round(num),
          unitIncrementDays: 1,
          display: `Day ${num}`,
        },
      };
    }
    return { status: "INVALID", point: null };
  }

  return { status: "INVALID", point: null };
}

export function parseDurationDays(
  raw: string | null
): {
  status: "EMPTY" | "VALID" | "INVALID";
  days: number | null;
  unit: string | null;
  rawAmount?: number | null;
} {
  if (!raw || raw.trim().length === 0) {
    return { status: "EMPTY", days: null, unit: null, rawAmount: null };
  }
  const match = raw
    .trim()
    .match(/^([-+]?\d+(?:\.\d+)?)\s*(day|days|d|week|weeks|wks|w|month|months|mos|m|year|years|yrs|y)?$/i);
  if (!match) {
    return { status: "INVALID", days: null, unit: null, rawAmount: null };
  }
  const num = Number(match[1]);
  if (!Number.isFinite(num)) {
    return { status: "INVALID", days: null, unit: null, rawAmount: null };
  }
  const rawUnit = (match[2] ?? "days").toLowerCase();
  if (rawUnit.startsWith("y")) {
    return { status: "VALID", days: Math.round(num * 365), unit: "years", rawAmount: num };
  }
  if (rawUnit.startsWith("m")) {
    return { status: "VALID", days: Math.round(num * 30), unit: "months", rawAmount: num };
  }
  if (rawUnit.startsWith("w")) {
    return { status: "VALID", days: Math.round(num * 7), unit: "weeks", rawAmount: num };
  }
  return { status: "VALID", days: Math.round(num), unit: "days", rawAmount: num };
}

function splitDependencies(raw: string | null): string[] {
  if (!raw || raw.trim().length === 0) {
    return [];
  }
  const lowered = raw.trim().toLowerCase();
  if (lowered === "none" || lowered === "n/a" || lowered === "-" || lowered === "nil") {
    return [];
  }
  return raw
    .split(/[,;|]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

export function validateProjectSchedules(
  schedules: ExtractedScheduleValidationRow[],
  tolerances: ValidationToleranceConfig
): ValidationFindingCandidate[] {
  if (schedules.length === 0) {
    return [];
  }

  const findings: ValidationFindingCandidate[] = [];
  const parsedByActivity = new Map<
    string,
    {
      row: ExtractedScheduleValidationRow;
      start: ParsedTimePoint | null;
      end: ParsedTimePoint | null;
      durationDays: number | null;
    }
  >();

  for (const row of schedules) {
    const resultIds = [row.extractionResultId ?? row.id];
    const startParsed = parseScheduleTimePoint(row.startInfo);
    const endParsed = parseScheduleTimePoint(row.endInfo);
    const durationParsed = parseDurationDays(row.durationText);

    const normActivityName = normalizeName(row.activityName);
    if (parsedByActivity.has(normActivityName)) {
      findings.push({
        ruleCode: "DET-SCH-002",
        title: `Duplicate Activity Name Detected — ${row.activityName}`,
        checkCategory: "SCHEDULE",
        validationStatus: "WARNING",
        severity: "MEDIUM",
        explanation: `Schedule activity "${row.activityName}" appears more than once; dependency graph references may be ambiguous.`,
        expectedValue: "Unique activity names in technical schedule",
        actualValue: `Duplicate entry: ${row.activityName}`,
        differenceValue: null,
        calculationFormula: "Unique Activity Identifiers",
        calculationEvidence: { inputs: { activityName: row.activityName } },
        sourceDocumentId: row.documentId,
        sourcePageNumber: row.sourcePageNumber,
        relatedResultIds: resultIds,
        suggestedAction: "Disambiguate phase/section prefixes for repeated activity titles.",
        dedupKey: `sch:dup-activity:${row.id}`,
      });
    } else {
      parsedByActivity.set(normActivityName, {
        row,
        start: startParsed.point,
        end: endParsed.point,
        durationDays: durationParsed.days,
      });
    }

    // 1. Invalid date / duration syntax detection
    const invalidFields: string[] = [];
    if (startParsed.status === "INVALID") invalidFields.push(`startInfo="${row.startInfo}"`);
    if (endParsed.status === "INVALID") invalidFields.push(`endInfo="${row.endInfo}"`);
    if (durationParsed.status === "INVALID") invalidFields.push(`duration="${row.durationText}"`);

    if (invalidFields.length > 0) {
      findings.push({
        ruleCode: "DET-SCH-001",
        title: `Invalid Schedule Date/Duration Format — ${row.activityName}`,
        checkCategory: "SCHEDULE",
        validationStatus: "FAIL",
        severity: "HIGH",
        explanation: `Schedule activity "${row.activityName}" contains invalid or unparseable schedule expression(s): ${invalidFields.join(", ")}.`,
        expectedValue: "Valid calendar date (YYYY-MM-DD / Month YYYY / Month N) or duration (e.g., 90 days / 6 months)",
        actualValue: invalidFields.join("; "),
        differenceValue: null,
        calculationFormula: "Date/Duration format validation",
        calculationEvidence: {
          inputs: {
            activityName: row.activityName,
            startInfo: row.startInfo,
            endInfo: row.endInfo,
            durationText: row.durationText,
          },
        },
        sourceDocumentId: row.documentId,
        sourcePageNumber: row.sourcePageNumber,
        relatedResultIds: resultIds,
        suggestedAction: "Inspect source Technical Schedule page for OCR/formatting distortion.",
        dedupKey: `sch:format:${row.id}`,
      });
    }

    // 2. Negative or zero duration check
    if (durationParsed.status === "VALID" && durationParsed.days !== null) {
      if (durationParsed.days < 0) {
        findings.push({
          ruleCode: "DET-SCH-001",
          title: `Negative Duration Detected — ${row.activityName}`,
          checkCategory: "SCHEDULE",
          validationStatus: "FAIL",
          severity: "CRITICAL",
          explanation: `Activity "${row.activityName}" specifies a negative duration (${row.durationText} = ${durationParsed.days} days).`,
          expectedValue: "Duration > 0 days",
          actualValue: `${durationParsed.days} days (${row.durationText})`,
          differenceValue: `${durationParsed.days} days`,
          calculationFormula: "Duration > 0",
          calculationEvidence: {
            inputs: { activityName: row.activityName, durationText: row.durationText },
          },
          sourceDocumentId: row.documentId,
          sourcePageNumber: row.sourcePageNumber,
          relatedResultIds: resultIds,
          suggestedAction: "Correct activity duration or swapped start/end bounds in DPR schedule.",
          dedupKey: `sch:neg-duration:${row.id}`,
        });
      } else if (durationParsed.days === 0 && !row.milestoneName) {
        findings.push({
          ruleCode: "DET-SCH-001",
          title: `Zero Duration Non-Milestone Activity — ${row.activityName}`,
          checkCategory: "SCHEDULE",
          validationStatus: "WARNING",
          severity: "MEDIUM",
          explanation: `Activity "${row.activityName}" has 0 duration without being tagged as a milestone.`,
          expectedValue: "Duration > 0 days (unless zero-day milestone)",
          actualValue: `${durationParsed.days} days`,
          differenceValue: "0 days",
          calculationFormula: "Duration > 0 for execution activities",
          calculationEvidence: {
            inputs: { activityName: row.activityName, durationText: row.durationText },
          },
          sourceDocumentId: row.documentId,
          sourcePageNumber: row.sourcePageNumber,
          relatedResultIds: resultIds,
          suggestedAction: "Verify whether activity is a milestone or requires an execution duration.",
          dedupKey: `sch:zero-duration:${row.id}`,
        });
      }
    }

    // 3. Start vs End ordering and Duration consistency
    if (
      startParsed.point &&
      endParsed.point &&
      startParsed.point.kind === endParsed.point.kind
    ) {
      const spanDays = endParsed.point.comparableDay - startParsed.point.comparableDay;
      if (spanDays < 0) {
        findings.push({
          ruleCode: "DET-SCH-001",
          title: `Start Date After End Date — ${row.activityName}`,
          checkCategory: "SCHEDULE",
          validationStatus: "FAIL",
          severity: "CRITICAL",
          explanation: `Activity "${row.activityName}" starts (${startParsed.point.display}) after it ends (${endParsed.point.display}), giving ${spanDays} days.`,
          expectedValue: "End >= Start",
          actualValue: `Start=${startParsed.point.display}, End=${endParsed.point.display}`,
          differenceValue: `${spanDays} days`,
          calculationFormula: "Span = End - Start >= 0",
          calculationEvidence: {
            inputs: {
              startInfo: row.startInfo,
              endInfo: row.endInfo,
              computedSpanDays: spanDays,
            },
          },
          sourceDocumentId: row.documentId,
          sourcePageNumber: row.sourcePageNumber,
          relatedResultIds: resultIds,
          suggestedAction: "Verify start and finish dates on the DPR construction schedule.",
          dedupKey: `sch:date-order:${row.id}`,
        });
      } else if (
        Boolean(startParsed.point.isMonthYear) !== Boolean(endParsed.point.isMonthYear)
      ) {
        // Avoid silently mixing month-level inclusive conventions ("Month YYYY") with
        // day-level exact calendar dates ("YYYY-MM-DD").
        findings.push({
          ruleCode: "DET-SCH-001",
          title: `Mixed Schedule Date Precision — ${row.activityName}`,
          checkCategory: "SCHEDULE",
          validationStatus: "NEEDS_REVIEW",
          severity: "INFO",
          explanation: `Activity "${row.activityName}" mixes month-level notation (${startParsed.point.isMonthYear ? startParsed.point.display : endParsed.point.display}) with an exact calendar date (${startParsed.point.isMonthYear ? endParsed.point.display : startParsed.point.display}); deterministic duration comparison avoids assuming day-of-month boundaries.`,
          expectedValue: "Consistent date precision (both Month YYYY or both YYYY-MM-DD)",
          actualValue: `Start=${startParsed.point.display}, End=${endParsed.point.display}`,
          differenceValue: null,
          calculationFormula: "Uniform date precision required",
          calculationEvidence: {
            inputs: { startInfo: row.startInfo, endInfo: row.endInfo },
            notes: ["Month YYYY inclusive-month and YYYY-MM-DD elapsed-day conventions are not silently mixed."],
          },
          sourceDocumentId: row.documentId,
          sourcePageNumber: row.sourcePageNumber,
          relatedResultIds: resultIds,
          suggestedAction: "Confirm exact start/end dates on the DPR Technical Schedule.",
          dedupKey: `sch:mixed-precision:${row.id}`,
        });
      } else if (
        startParsed.point.isMonthYear &&
        endParsed.point.isMonthYear &&
        startParsed.point.monthIndex !== undefined &&
        endParsed.point.monthIndex !== undefined &&
        durationParsed.days !== null &&
        durationParsed.days >= 0
      ) {
        // Inclusive calendar-month convention: Jan 2026..Dec 2026 = 12 months,
        // Jan 2026..Jan 2026 = 1 month, Jan 2026..Feb 2026 = 2 months.
        const inclusiveMonths = endParsed.point.monthIndex - startParsed.point.monthIndex + 1;

        if (durationParsed.unit === "months" || durationParsed.unit === "years") {
          const statedMonths =
            durationParsed.unit === "years"
              ? (durationParsed.rawAmount ?? durationParsed.days / 365) * 12
              : (durationParsed.rawAmount ?? durationParsed.days / 30);
          const diffMonths = statedMonths - inclusiveMonths;
          const absDiffMonths = Math.abs(diffMonths);
          const passed = absDiffMonths === 0;
          const outcomeStatus = passed
            ? ("PASS" as const)
            : absDiffMonths > 1
              ? ("FAIL" as const)
              : ("WARNING" as const);
          const outcomeSeverity =
            outcomeStatus === "PASS"
              ? ("INFO" as const)
              : outcomeStatus === "FAIL"
                ? ("HIGH" as const)
                : ("MEDIUM" as const);

          findings.push({
            ruleCode: "DET-SCH-001",
            title: passed
              ? `Schedule Dates & Duration Verified — ${row.activityName}`
              : `Schedule Duration vs Date Span Mismatch — ${row.activityName}`,
            checkCategory: "SCHEDULE",
            validationStatus: outcomeStatus,
            severity: outcomeSeverity,
            explanation: passed
              ? `Activity "${row.activityName}" duration (${row.durationText} = ${statedMonths} months) matches inclusive calendar-month span ${startParsed.point.display} to ${endParsed.point.display} (${inclusiveMonths} inclusive months).`
              : `Activity "${row.activityName}" reports duration "${row.durationText}" (${statedMonths} months), whereas ${startParsed.point.display} to ${endParsed.point.display} spans ${inclusiveMonths} inclusive calendar months (difference ${diffMonths} months).`,
            expectedValue: `${inclusiveMonths} inclusive calendar months`,
            actualValue: `${statedMonths} months (${row.durationText})`,
            differenceValue: `${diffMonths} months`,
            calculationFormula: `Inclusive Calendar Months = (EndMonth - StartMonth) + 1 = ${inclusiveMonths}`,
            calculationEvidence: {
              inputs: {
                startInfo: startParsed.point.display,
                endInfo: endParsed.point.display,
                durationText: row.durationText,
                statedMonths,
              },
              intermediateValues: {
                inclusiveCalendarMonths: inclusiveMonths,
                diffMonths,
                convention: "Month YYYY inclusive calendar months",
              },
            },
            sourceDocumentId: row.documentId,
            sourcePageNumber: row.sourcePageNumber,
            relatedResultIds: resultIds,
            suggestedAction: passed
              ? null
              : "Correct schedule start/end months or stated duration on the DPR Technical Schedule.",
            dedupKey: `sch:duration-span:${row.id}`,
          });
        } else {
          // Day/week duration against Month YYYY endpoints: compare against actual
          // inclusive calendar days from 1st of startMonth through last day of endMonth.
          const startDt = Date.UTC(
            startParsed.point.calendarYear!,
            startParsed.point.calendarMonth!,
            1
          );
          const endLastDayDt = Date.UTC(
            endParsed.point.calendarYear!,
            endParsed.point.calendarMonth! + 1,
            0
          );
          const inclusiveCalendarDays = Math.floor((endLastDayDt - startDt) / 86_400_000) + 1;
          const diffDays = durationParsed.days - inclusiveCalendarDays;
          const absDiff = Math.abs(diffDays);
          const baseTol = tolerances.scheduleDurationToleranceDays;
          const outcomeStatus =
            absDiff <= baseTol
              ? ("PASS" as const)
              : absDiff > Math.max(14, baseTol * 2)
                ? ("FAIL" as const)
                : ("WARNING" as const);
          const outcomeSeverity =
            outcomeStatus === "PASS"
              ? ("INFO" as const)
              : outcomeStatus === "FAIL"
                ? ("HIGH" as const)
                : ("MEDIUM" as const);

          findings.push({
            ruleCode: "DET-SCH-001",
            title:
              outcomeStatus === "PASS"
                ? `Schedule Dates & Duration Verified — ${row.activityName}`
                : `Schedule Duration vs Date Span Mismatch — ${row.activityName}`,
            checkCategory: "SCHEDULE",
            validationStatus: outcomeStatus,
            severity: outcomeSeverity,
            explanation:
              outcomeStatus === "PASS"
                ? `Activity "${row.activityName}" duration (${durationParsed.days} days) aligns with inclusive calendar-month span ${startParsed.point.display} to ${endParsed.point.display} (${inclusiveCalendarDays} calendar days) within ±${baseTol} days.`
                : `Activity "${row.activityName}" reports duration "${row.durationText}" (${durationParsed.days} days), whereas ${startParsed.point.display} to ${endParsed.point.display} spans ${inclusiveCalendarDays} inclusive calendar days (difference ${diffDays} days, tolerance ±${baseTol} days).`,
            expectedValue: `${inclusiveCalendarDays} calendar days (${inclusiveMonths} inclusive months)`,
            actualValue: `${durationParsed.days} days (${row.durationText})`,
            differenceValue: `${diffDays} days`,
            calculationFormula: `Inclusive Calendar Days (${startParsed.point.display}..${endParsed.point.display}) = ${inclusiveCalendarDays}d`,
            calculationEvidence: {
              inputs: {
                startInfo: startParsed.point.display,
                endInfo: endParsed.point.display,
                durationText: row.durationText,
                parsedDurationDays: durationParsed.days,
              },
              intermediateValues: {
                inclusiveCalendarMonths: inclusiveMonths,
                inclusiveCalendarDays,
                diffDays,
              },
              toleranceApplied: { effectiveToleranceDays: baseTol },
            },
            sourceDocumentId: row.documentId,
            sourcePageNumber: row.sourcePageNumber,
            relatedResultIds: resultIds,
            suggestedAction:
              outcomeStatus === "PASS"
                ? null
                : "Correct schedule start/end months or stated duration on the DPR Technical Schedule.",
            dedupKey: `sch:duration-span:${row.id}`,
          });
        }
      } else if (durationParsed.days !== null && durationParsed.days >= 0) {
        const inclusiveSpanDays =
          spanDays +
          Math.max(startParsed.point.unitIncrementDays, endParsed.point.unitIncrementDays);

        const baseTol = tolerances.scheduleDurationToleranceDays;
        let effectiveTolerance = baseTol;
        let requiresNominalAssumptionReview = false;
        let toleranceReasoning = `Base duration tolerance ±${baseTol} days`;

        if (
          startParsed.point.kind === "ISO_DATE" &&
          (durationParsed.unit === "months" || durationParsed.unit === "years")
        ) {
          // Real Gregorian months vary 28..31 days vs nominal 30d/mo; bound cumulative drift strictly.
          const nominalMonths = durationParsed.days / 30;
          const calendarDrift = Math.ceil(nominalMonths * 0.5) + 1;
          effectiveTolerance = Math.max(baseTol, calendarDrift);
          toleranceReasoning = `Calendar month length variance vs nominal 30d/mo bounded at ±${effectiveTolerance} days`;
        } else if (
          startParsed.point.kind === "RELATIVE_DAY" &&
          durationParsed.unit === "years"
        ) {
          // Converting 365-day year against 12×30=360-day relative months introduces 5.25d/year nominal gap.
          // Do NOT emit a definitive PASS solely on nominal year conversion; mark NEEDS_REVIEW when within conversion drift.
          const yearsCount = durationParsed.days / 365;
          const nominalYearGapTol = Math.max(baseTol, Math.ceil(yearsCount * 6));
          requiresNominalAssumptionReview =
            Math.min(
              Math.abs(durationParsed.days - spanDays),
              Math.abs(durationParsed.days - inclusiveSpanDays)
            ) <= nominalYearGapTol &&
            Math.min(
              Math.abs(durationParsed.days - spanDays),
              Math.abs(durationParsed.days - inclusiveSpanDays)
            ) > baseTol;
          toleranceReasoning = `Strict base tolerance ±${baseTol} days (relative 30d/mo vs 365d/yr 6d/yr assumption triggers NEEDS_REVIEW)`;
        }

        const exclDiff = durationParsed.days - spanDays;
        const inclDiff = durationParsed.days - inclusiveSpanDays;
        const useIncl = Math.abs(inclDiff) < Math.abs(exclDiff);
        const diffDays = useIncl ? inclDiff : exclDiff;
        const matchedSpan = useIncl ? inclusiveSpanDays : spanDays;
        const absDiff = Math.abs(diffDays);
        const passedWithinTol = absDiff <= effectiveTolerance;

        const outcomeStatus = requiresNominalAssumptionReview
          ? ("NEEDS_REVIEW" as const)
          : passedWithinTol
            ? ("PASS" as const)
            : absDiff > Math.max(14, effectiveTolerance * 2)
              ? ("FAIL" as const)
              : ("WARNING" as const);

        const outcomeSeverity =
          outcomeStatus === "PASS"
            ? ("INFO" as const)
            : outcomeStatus === "NEEDS_REVIEW"
              ? ("LOW" as const)
              : outcomeStatus === "FAIL"
                ? ("HIGH" as const)
                : ("MEDIUM" as const);

        findings.push({
          ruleCode: "DET-SCH-001",
          title:
            outcomeStatus === "PASS"
              ? `Schedule Dates & Duration Verified — ${row.activityName}`
              : outcomeStatus === "NEEDS_REVIEW"
                ? `Schedule Duration Needs Assumption Review — ${row.activityName}`
                : `Schedule Duration vs Date Span Mismatch — ${row.activityName}`,
          checkCategory: "SCHEDULE",
          validationStatus: outcomeStatus,
          severity: outcomeSeverity,
          explanation:
            outcomeStatus === "PASS"
              ? `Activity "${row.activityName}" duration (~${durationParsed.days} days) aligns with Start-to-End span (exclusive ${spanDays} days / inclusive ${inclusiveSpanDays} days) within ±${effectiveTolerance} days (${toleranceReasoning}).`
              : outcomeStatus === "NEEDS_REVIEW"
                ? `Activity "${row.activityName}" reports "${row.durationText}" (${durationParsed.days} days) across relative periods spanning ${spanDays} exclusive / ${inclusiveSpanDays} inclusive days (diff ${diffDays} days). Matching depends on nominal 365d/yr vs 360d (12×30d) conversion assumption.`
                : `Activity "${row.activityName}" reports duration "${row.durationText}" (~${durationParsed.days} days), whereas Start (${startParsed.point.display}) to End (${endParsed.point.display}) spans ${spanDays} exclusive / ${inclusiveSpanDays} inclusive days (closest difference ${diffDays} days, tolerance ±${effectiveTolerance} days).`,
          expectedValue: `${matchedSpan} days (excl=${spanDays}d, incl=${inclusiveSpanDays}d)`,
          actualValue: `${durationParsed.days} days (${row.durationText})`,
          differenceValue: `${diffDays} days`,
          calculationFormula: `Span: Excl=(End-Start)=${spanDays}d; Incl=${inclusiveSpanDays}d`,
          calculationEvidence: {
            inputs: {
              startInfo: startParsed.point.display,
              endInfo: endParsed.point.display,
              durationText: row.durationText,
              parsedDurationDays: durationParsed.days,
            },
            intermediateValues: {
              exclusiveSpanDays: spanDays,
              inclusiveSpanDays,
              closestDiffDays: diffDays,
              toleranceReasoning,
            },
            toleranceApplied: { effectiveToleranceDays: effectiveTolerance },
          },
          sourceDocumentId: row.documentId,
          sourcePageNumber: row.sourcePageNumber,
          relatedResultIds: resultIds,
          suggestedAction:
            outcomeStatus === "PASS"
              ? null
              : outcomeStatus === "NEEDS_REVIEW"
                ? "Confirm whether nominal 30-day schedule months correspond to a 365-day contract year."
                : "Correct schedule start/end dates or stated duration on the DPR Technical Schedule.",
          dedupKey: `sch:duration-span:${row.id}`,
        });
      } else {
        findings.push({
          ruleCode: "DET-SCH-001",
          title: `Schedule Start/End Ordering Verified — ${row.activityName}`,
          checkCategory: "SCHEDULE",
          validationStatus: "PASS",
          severity: "INFO",
          explanation: `Activity "${row.activityName}" has valid chronological dates (${startParsed.point.display} → ${endParsed.point.display}, ${spanDays} days). Duration field was omitted.`,
          expectedValue: "End >= Start",
          actualValue: `${startParsed.point.display} → ${endParsed.point.display}`,
          differenceValue: "0",
          calculationFormula: "Span = End - Start >= 0",
          calculationEvidence: {
            inputs: {
              startInfo: startParsed.point.display,
              endInfo: endParsed.point.display,
              spanDays,
            },
          },
          sourceDocumentId: row.documentId,
          sourcePageNumber: row.sourcePageNumber,
          relatedResultIds: resultIds,
          suggestedAction: null,
          dedupKey: `sch:date-valid:${row.id}`,
        });
      }
    } else if (
      startParsed.status === "EMPTY" &&
      endParsed.status === "EMPTY" &&
      durationParsed.status === "VALID" &&
      durationParsed.days !== null &&
      durationParsed.days > 0
    ) {
      // Valid standalone duration; optional start/end bounds absent — do NOT fail!
      findings.push({
        ruleCode: "DET-SCH-001",
        title: `Schedule Duration Valid (Dates Optional/Omitted) — ${row.activityName}`,
        checkCategory: "SCHEDULE",
        validationStatus: "PASS",
        severity: "INFO",
        explanation: `Activity "${row.activityName}" has valid positive duration (${row.durationText}); explicit calendar start/end dates were not provided.`,
        expectedValue: "Duration > 0",
        actualValue: row.durationText,
        differenceValue: "0",
        calculationFormula: "Duration > 0",
        calculationEvidence: {
          inputs: { durationText: row.durationText, parsedDays: durationParsed.days },
        },
        sourceDocumentId: row.documentId,
        sourcePageNumber: row.sourcePageNumber,
        relatedResultIds: resultIds,
        suggestedAction: null,
        dedupKey: `sch:duration-only:${row.id}`,
      });
    } else if (
      startParsed.status === "EMPTY" &&
      endParsed.status === "EMPTY" &&
      durationParsed.status === "EMPTY"
    ) {
      findings.push({
        ruleCode: "DET-SCH-001",
        title: `Schedule Timing Fields Missing — ${row.activityName}`,
        checkCategory: "SCHEDULE",
        validationStatus: "NEEDS_REVIEW",
        severity: "LOW",
        explanation: `Activity "${row.activityName}" lacks start date, end date, and duration; cannot perform timing validation.`,
        expectedValue: "At least duration or start/end dates",
        actualValue: "No timing data extracted",
        differenceValue: null,
        calculationFormula: "Timing bounds check",
        calculationEvidence: {
          inputs: { activityName: row.activityName },
        },
        sourceDocumentId: row.documentId,
        sourcePageNumber: row.sourcePageNumber,
        relatedResultIds: resultIds,
        suggestedAction: "Review Technical Schedule table on source page for activity dates/duration.",
        dedupKey: `sch:no-timing:${row.id}`,
      });
    } else if (
      startParsed.point &&
      endParsed.point &&
      startParsed.point.kind !== endParsed.point.kind
    ) {
      findings.push({
        ruleCode: "DET-SCH-001",
        title: `Mixed Schedule Time Formats — ${row.activityName}`,
        checkCategory: "SCHEDULE",
        validationStatus: "NEEDS_REVIEW",
        severity: "INFO",
        explanation: `Activity "${row.activityName}" mixes calendar date (${startParsed.point.kind === "ISO_DATE" ? startParsed.point.display : endParsed.point.display}) with relative project period (${startParsed.point.kind === "RELATIVE_DAY" ? startParsed.point.display : endParsed.point.display}); deterministic duration comparison requires uniform dates or relative periods.`,
        expectedValue: "Uniform date format for startInfo and endInfo",
        actualValue: `Start=${startParsed.point.display}, End=${endParsed.point.display}`,
        differenceValue: null,
        calculationFormula: "End - Start requires common time frame",
        calculationEvidence: {
          inputs: { startInfo: row.startInfo, endInfo: row.endInfo },
          notes: ["Unsupported cross-format assumptions do not emit PASS or FAIL."],
        },
        sourceDocumentId: row.documentId,
        sourcePageNumber: row.sourcePageNumber,
        relatedResultIds: resultIds,
        suggestedAction: "Clarify Notice to Proceed (NTP) anchor date on Technical Schedule.",
        dedupKey: `sch:mixed-format:${row.id}`,
      });
    }
  }

  // 4. Dependency Graph, Cycle Detection, Predecessor Timing, and Milestone Consistency (DET-SCH-002)
  //
  // The adjacency map is keyed by RECORD ID (not normalized activity name) so that
  // duplicate activity names cannot silently overwrite each other's edges.
  //
  // Supporting lookup structures:
  //   idToEntry  : record-id  → parsed schedule entry
  //   nameToIds  : normalizedName → list of record IDs (for dep resolution)
  const idToEntry = new Map<string, (typeof parsedByActivity extends Map<string, infer V> ? V : never)>();
  const nameToIds = new Map<string, string[]>();
  for (const row of schedules) {
    const nk = normalizeName(row.activityName);
    idToEntry.set(row.id, parsedByActivity.get(nk)!);
    const existing = nameToIds.get(nk) ?? [];
    existing.push(row.id);
    nameToIds.set(nk, existing);
  }

  // adjacency: record-id → list of predecessor record-ids
  const adjacency = new Map<string, string[]>();
  let activitiesWithDeps = 0;
  // Track whether any NEEDS_REVIEW was emitted due to ambiguous/unresolved deps;
  // if so, suppress the final "acyclic verified" PASS to avoid false confidence.
  let hasAmbiguousDeps = false;

  for (const row of schedules) {
    const deps = splitDependencies(row.dependenciesText);
    const depIds: string[] = [];

    if (deps.length === 0) {
      adjacency.set(row.id, []);
      continue;
    }

    activitiesWithDeps += 1;
    const currentEntry = idToEntry.get(row.id);

    for (const depRaw of deps) {
      const depNk = normalizeName(depRaw);
      const predIds = nameToIds.get(depNk);

      if (!predIds || predIds.length === 0) {
        // Predecessor name not found in extracted schedule
        hasAmbiguousDeps = true;
        findings.push({
          ruleCode: "DET-SCH-002",
          title: `Unresolved Activity Dependency "${depRaw}" — ${row.activityName}`,
          checkCategory: "SCHEDULE",
          validationStatus: "NEEDS_REVIEW",
          severity: "MEDIUM",
          explanation: `Activity "${row.activityName}" lists predecessor "${depRaw}", which was not matched among extracted schedule activities.`,
          expectedValue: `Matching activity "${depRaw}" in extracted schedule`,
          actualValue: "Predecessor not found",
          differenceValue: null,
          calculationFormula: "Predecessor ∈ Extracted Schedule Activities",
          calculationEvidence: {
            inputs: {
              activityName: row.activityName,
              referencedPredecessor: depRaw,
              knownActivityCount: schedules.length,
            },
          },
          sourceDocumentId: row.documentId,
          sourcePageNumber: row.sourcePageNumber,
          relatedResultIds: [row.extractionResultId ?? row.id],
          suggestedAction: "Confirm predecessor naming consistency or upload full schedule table.",
          dedupKey: `sch:dep-missing:${row.id}:${depNk}`,
        });
        continue;
      }

      if (predIds.length > 1) {
        // Duplicate activity name — cannot deterministically resolve which instance
        // is the intended predecessor; flag as NEEDS_REVIEW.
        hasAmbiguousDeps = true;
        findings.push({
          ruleCode: "DET-SCH-002",
          title: `Ambiguous Predecessor Name "${depRaw}" — ${row.activityName}`,
          checkCategory: "SCHEDULE",
          validationStatus: "NEEDS_REVIEW",
          severity: "MEDIUM",
          explanation: `Activity "${row.activityName}" references predecessor "${depRaw}", but ${predIds.length} activities share that name in the extracted schedule. Cycle detection for this dependency is unreliable.`,
          expectedValue: `Unique activity name "${depRaw}"`,
          actualValue: `${predIds.length} activities with name "${depRaw}"`,
          differenceValue: null,
          calculationFormula: "Activity names must be unique for unambiguous predecessor resolution",
          calculationEvidence: {
            inputs: {
              activityName: row.activityName,
              referencedPredecessor: depRaw,
              duplicateCount: predIds.length,
            },
          },
          sourceDocumentId: row.documentId,
          sourcePageNumber: row.sourcePageNumber,
          relatedResultIds: [row.extractionResultId ?? row.id],
          suggestedAction: "Ensure each activity in the schedule has a unique name to enable unambiguous predecessor resolution.",
          dedupKey: `sch:dep-ambiguous:${row.id}:${depNk}`,
        });
        // Still add ALL matching predecessor IDs to the graph so cycle detection
        // is at least partially conservative (may detect some cycles).
        for (const pid of predIds) {
          if (!depIds.includes(pid)) depIds.push(pid);
        }
        continue;
      }

      // Exactly one predecessor matched
      const predId = predIds[0];
      depIds.push(predId);
      const predEntry = idToEntry.get(predId);

      // Check finish-to-start ordering if both predecessor end and successor start are comparable
      if (
        predEntry?.end &&
        currentEntry?.start &&
        predEntry.end.kind === currentEntry.start.kind
      ) {
        const lagDays = currentEntry.start.comparableDay - predEntry.end.comparableDay;
        if (lagDays < 0) {
          findings.push({
            ruleCode: "DET-SCH-002",
            title: `Dependency Logic Inversion — ${row.activityName}`,
            checkCategory: "SCHEDULE",
            validationStatus: "FAIL",
            severity: "HIGH",
            explanation: `Activity "${row.activityName}" starts (${currentEntry.start.display}) before its predecessor "${predEntry.row.activityName}" ends (${predEntry.end.display}) by ${Math.abs(lagDays)} days.`,
            expectedValue: `Start >= Predecessor End (${predEntry.end.display})`,
            actualValue: currentEntry.start.display,
            differenceValue: `${lagDays} days`,
            calculationFormula: "Successor Start - Predecessor End >= 0",
            calculationEvidence: {
              inputs: {
                activity: row.activityName,
                activityStart: currentEntry.start.display,
                predecessor: predEntry.row.activityName,
                predecessorEnd: predEntry.end.display,
              },
            },
            sourceDocumentId: row.documentId,
            sourcePageNumber: row.sourcePageNumber,
            relatedResultIds: [
              row.extractionResultId ?? row.id,
              predEntry.row.extractionResultId ?? predEntry.row.id,
            ],
            suggestedAction: "Check whether a Finish-to-Start overlap/lead was intended or dates are inverted.",
            dedupKey: `sch:dep-order:${row.id}:${predId}`,
          });
        }
      }
    }

    adjacency.set(row.id, depIds);
  }

  // Cycle detection via DFS — nodes are record IDs
  const visitState = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const cycleReported = new Set<string>();

  function dfs(node: string, path: string[]): void {
    visitState.set(node, 1);
    const neighbors = adjacency.get(node) ?? [];
    for (const next of neighbors) {
      const state = visitState.get(next) ?? 0;
      if (state === 1) {
        const cycleStart = path.indexOf(next);
        const cycleNodes = [...path.slice(cycleStart), next];
        // Signature uses sorted IDs for stable dedup
        const sig = [...cycleNodes].sort().join("|");
        if (!cycleReported.has(sig)) {
          cycleReported.add(sig);
          const entry = idToEntry.get(next);
          // Display uses activity names, not raw IDs
          const cycleNames = cycleNodes.map(
            (id) => idToEntry.get(id)?.row.activityName ?? id
          );
          findings.push({
            ruleCode: "DET-SCH-002",
            title: `Circular Schedule Dependency Detected`,
            checkCategory: "SCHEDULE",
            validationStatus: "FAIL",
            severity: "CRITICAL",
            explanation: `Cyclic dependency loop detected in schedule network: ${cycleNames.join(" → ")}.`,
            expectedValue: "Acyclic schedule dependency graph (DAG)",
            actualValue: cycleNames.join(" -> "),
            differenceValue: null,
            calculationFormula: "CPM Dependency Graph contains no directed cycles",
            calculationEvidence: {
              inputs: { cyclePath: cycleNames },
            },
            sourceDocumentId: entry?.row.documentId ?? null,
            sourcePageNumber: entry?.row.sourcePageNumber ?? null,
            relatedResultIds: cycleNodes
              .map((id) => idToEntry.get(id))
              .filter((e): e is NonNullable<typeof e> => Boolean(e))
              .map((e) => e.row.extractionResultId ?? e.row.id),
            suggestedAction: "Break circular predecessor references in the DPR construction schedule.",
            dedupKey: `sch:cycle:${sig}`,
          });
        }
      } else if (state === 0) {
        dfs(next, [...path, next]);
      }
    }
    visitState.set(node, 2);
  }

  for (const id of adjacency.keys()) {
    if ((visitState.get(id) ?? 0) === 0) {
      dfs(id, [id]);
    }
  }

  // Milestone consistency: verify consecutive milestone timestamps don't move backwards
  const milestoneRows = schedules
    .map((row) => {
      // Use idToEntry (keyed by record ID) instead of parsedByActivity (keyed by name)
      // so duplicate activity names don't map to the wrong entry.
      const entry = idToEntry.get(row.id);
      return {
        row,
        milestone: row.milestoneName?.trim() ?? null,
        point: entry?.end ?? entry?.start ?? null,
      };
    })
    .filter((m) => m.milestone && m.milestone.length > 0);

  if (milestoneRows.length >= 2) {
    for (let i = 1; i < milestoneRows.length; i++) {
      const prev = milestoneRows[i - 1];
      const curr = milestoneRows[i];
      if (prev.point && curr.point && prev.point.kind === curr.point.kind) {
        const diffDays = curr.point.comparableDay - prev.point.comparableDay;
        if (diffDays < 0) {
          findings.push({
            ruleCode: "DET-SCH-002",
            title: `Milestone Sequence Inversion — ${curr.milestone}`,
            checkCategory: "SCHEDULE",
            validationStatus: "WARNING",
            severity: "HIGH",
            explanation: `Milestone "${curr.milestone}" (${curr.point.display}) appears earlier than preceding milestone "${prev.milestone}" (${prev.point.display}).`,
            expectedValue: `>= ${prev.point.display}`,
            actualValue: curr.point.display,
            differenceValue: `${diffDays} days`,
            calculationFormula: "Milestone(i) >= Milestone(i-1)",
            calculationEvidence: {
              inputs: {
                previousMilestone: prev.milestone,
                previousDate: prev.point.display,
                currentMilestone: curr.milestone,
                currentDate: curr.point.display,
              },
            },
            sourceDocumentId: curr.row.documentId,
            sourcePageNumber: curr.row.sourcePageNumber,
            relatedResultIds: [
              curr.row.extractionResultId ?? curr.row.id,
              prev.row.extractionResultId ?? prev.row.id,
            ],
            suggestedAction: "Confirm milestone numbering/dates in Technical Schedule.",
            dedupKey: `sch:milestone-order:${prev.row.id}:${curr.row.id}`,
          });
        }
      }
    }
  }

  // If no dependencies were specified at all across activities, record a non-fatal INFO/NEEDS_REVIEW
  // notice rather than falsely failing the schedule for missing optional dependency data.
  if (activitiesWithDeps === 0 && schedules.length > 0) {
    findings.push({
      ruleCode: "DET-SCH-002",
      title: "Optional Schedule Dependency Data Omitted",
      checkCategory: "SCHEDULE",
      validationStatus: "NEEDS_REVIEW",
      severity: "INFO",
      explanation: `None of the ${schedules.length} extracted schedule activities specified predecessor dependencies. Schedule is not treated as invalid solely because optional dependency information is missing.`,
      expectedValue: "Optional predecessor dependencies if CPM network verification is required",
      actualValue: "0 activities with dependencies",
      differenceValue: null,
      calculationFormula: "Optional CPM predecessor graph check",
      calculationEvidence: {
        inputs: { totalActivities: schedules.length },
        notes: ["Missing optional dependency fields do not fail the schedule."],
      },
      sourceDocumentId: schedules[0]?.documentId ?? null,
      sourcePageNumber: schedules[0]?.sourcePageNumber ?? null,
      relatedResultIds: [],
      suggestedAction: "Provide predecessor columns if full critical-path dependency checking is needed.",
      dedupKey: "sch:deps-omitted",
    });
  } else if (activitiesWithDeps > 0 && cycleReported.size === 0 && !hasAmbiguousDeps && !findings.some((f) => f.ruleCode === "DET-SCH-002" && f.validationStatus === "FAIL")) {
    findings.push({
      ruleCode: "DET-SCH-002",
      title: "Schedule Dependency Network Verified (Acyclic)",
      checkCategory: "SCHEDULE",
      validationStatus: "PASS",
      severity: "INFO",
      explanation: `Verified ${activitiesWithDeps} schedule activities with predecessor links; dependency graph is acyclic with valid ordering.`,
      expectedValue: "Acyclic valid dependency graph",
      actualValue: `${activitiesWithDeps} linked activities, 0 cycles`,
      differenceValue: "0",
      calculationFormula: "DAG cycle check & Predecessor End <= Successor Start",
      calculationEvidence: {
        inputs: { activitiesWithDependencies: activitiesWithDeps, totalActivities: schedules.length },
      },
      sourceDocumentId: schedules[0]?.documentId ?? null,
      sourcePageNumber: schedules[0]?.sourcePageNumber ?? null,
      relatedResultIds: [],
      suggestedAction: null,
      dedupKey: "sch:deps-verified",
    });
  }

  return findings;
}
