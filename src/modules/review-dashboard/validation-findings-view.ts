export interface XlsxEvidenceSourceInfo {
  workbookId: string | null;
  fileName: string | null;
  worksheetId: string | null;
  sheetName: string | null;
  rowNumber: number | null;
}

export interface FilterableValidationFinding {
  id: string;
  ruleCode: string;
  title: string;
  explanation: string;
  severity: string;
  checkCategory: string;
  validationStatus: string;
  ruleVerificationStatus: string | null;
  sourceReference: string | null;
  documentFileName: string | null;
  sourcePageNumber: number | null;
  expectedValue?: string | null;
  actualValue?: string | null;
  differenceValue?: string | null;
  calculationFormula?: string | null;
  calculationEvidence?: Record<string, unknown> | null;
}

export interface ValidationFindingsFilterState {
  search: string;
  status: string;
  severity: string;
  ruleCode: string;
}

export const DEFAULT_VALIDATION_FINDINGS_FILTER: ValidationFindingsFilterState = {
  search: "",
  status: "ALL",
  severity: "ALL",
  ruleCode: "ALL",
};

export const VALIDATION_FINDINGS_PAGE_SIZE = 25;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Safely extracts XLSX workbook/worksheet/row metadata from `calculationEvidence.inputs`
 * without fabricating missing values or throwing on null/malformed payloads.
 */
export function extractXlsxSourceInfo(
  calculationEvidence: Record<string, unknown> | null | undefined
): XlsxEvidenceSourceInfo | null {
  if (!isPlainRecord(calculationEvidence)) {
    return null;
  }
  const inputs = calculationEvidence.inputs;
  if (!isPlainRecord(inputs)) {
    return null;
  }

  const workbookId =
    typeof inputs.workbookId === "string" && inputs.workbookId.trim().length > 0
      ? inputs.workbookId.trim()
      : null;
  const fileName =
    typeof inputs.fileName === "string" && inputs.fileName.trim().length > 0
      ? inputs.fileName.trim()
      : null;
  const worksheetId =
    typeof inputs.worksheetId === "string" && inputs.worksheetId.trim().length > 0
      ? inputs.worksheetId.trim()
      : null;
  const sheetName =
    typeof inputs.sheetName === "string" && inputs.sheetName.trim().length > 0
      ? inputs.sheetName.trim()
      : null;
  const rowNumber =
    typeof inputs.rowNumber === "number" && Number.isFinite(inputs.rowNumber)
      ? inputs.rowNumber
      : null;

  if (!fileName && !sheetName && rowNumber === null) {
    return null;
  }

  return {
    workbookId,
    fileName,
    worksheetId,
    sheetName,
    rowNumber,
  };
}

export function formatXlsxSourceLabel(info: XlsxEvidenceSourceInfo): string {
  const parts: string[] = [];
  if (info.fileName) parts.push(info.fileName);
  if (info.sheetName) parts.push(info.sheetName);
  if (info.rowNumber !== null) parts.push(`Row ${info.rowNumber}`);
  return parts.join(" · ");
}

export function filterValidationFindings<T extends FilterableValidationFinding>(
  findings: readonly T[],
  filters: ValidationFindingsFilterState
): T[] {
  const needle = filters.search.trim().toLowerCase();

  return findings.filter((vf) => {
    if (filters.status !== "ALL" && vf.validationStatus !== filters.status) {
      return false;
    }
    if (filters.severity !== "ALL" && vf.severity !== filters.severity) {
      return false;
    }
    if (filters.ruleCode !== "ALL" && vf.ruleCode !== filters.ruleCode) {
      return false;
    }
    if (needle.length > 0) {
      const xlsx = extractXlsxSourceInfo(vf.calculationEvidence);
      const haystack = [
        vf.ruleCode,
        vf.title,
        vf.explanation,
        vf.documentFileName ?? "",
        xlsx?.fileName ?? "",
        xlsx?.sheetName ?? "",
        xlsx?.rowNumber !== null && xlsx?.rowNumber !== undefined ? String(xlsx.rowNumber) : "",
        xlsx?.rowNumber !== null && xlsx?.rowNumber !== undefined ? `row ${xlsx.rowNumber}` : "",
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(needle)) {
        return false;
      }
    }
    return true;
  });
}

export function paginateValidationFindings<T>(
  findings: readonly T[],
  requestedPage: number,
  pageSize = VALIDATION_FINDINGS_PAGE_SIZE
): {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
} {
  const safePageSize = Math.max(1, pageSize);
  const totalItems = findings.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
  const page = Math.min(Math.max(1, Math.floor(requestedPage)), totalPages);
  const startOffset = (page - 1) * safePageSize;
  const items = findings.slice(startOffset, startOffset + safePageSize);
  return {
    items,
    page,
    pageSize: safePageSize,
    totalItems,
    totalPages,
    startIndex: totalItems === 0 ? 0 : startOffset + 1,
    endIndex: startOffset + items.length,
  };
}
