import type { PageRecord } from "@/db/schema/documents";
import type {
  ExtractionCategory,
  ExtractionFieldStatus,
  VerificationStatus,
} from "@/db/schema/extraction";
import type { ExtractedTable } from "@/modules/documents/pdf/table-extractor";
import { computeDeterministicNormalization } from "./schemas";

export interface CandidateExtractionItem {
  category: ExtractionCategory;
  fieldKey: string;
  itemLabel: string;
  extractedValue: unknown;
  sourceDocumentId: string;
  sourcePageNumber: number | null;
  evidenceSnippet: string | null;
  confidence: number;
  extractionStatus: ExtractionFieldStatus;
  rawModelOutput: unknown;
  dedupKey: string;
}

export interface VerifiedExtractionItem {
  category: ExtractionCategory;
  fieldKey: string;
  itemLabel: string;
  extractedValue: unknown;
  normalizedValue: Record<string, unknown> | null;
  rawModelOutput: unknown;
  sourcePageNumber: number | null;
  pageId: string | null;
  evidenceSnippet: string | null;
  confidence: number;
  extractionStatus: ExtractionFieldStatus;
  verificationStatus: VerificationStatus;
  verificationMethod:
    | "EXACT"
    | "WHITESPACE_NORMALIZED"
    | "NOT_FOUND"
    | "PAGE_MISSING"
    | "UNVERIFIED";
  verificationNote: string | null;
  matchOffset: number | null;
  verified: boolean;
  dedupKey: string;
}

export function normalizeTextForEvidence(input: string): string {
  return input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function buildSearchablePageCorpus(page: PageRecord): string {
  const parts: string[] = [];
  if (page.rawText) {
    parts.push(page.rawText);
  }
  if (page.tablesJson) {
    try {
      const tables = JSON.parse(page.tablesJson) as ExtractedTable[];
      for (const tbl of tables) {
        parts.push(tbl.headers.join(" | "));
        parts.push(tbl.headers.join(" "));
        for (const row of tbl.rows) {
          parts.push(row.join(" | "));
          parts.push(row.join(" "));
        }
      }
    } catch {
      // Ignore malformed table JSON defensively.
    }
  }
  return parts.join("\n");
}

function isMissingExtractedValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") {
    return Object.values(value as Record<string, unknown>).every(
      (v) => v === null || v === undefined || String(v).trim() === ""
    );
  }
  return false;
}

export function verifyExtractionCandidate(
  candidate: CandidateExtractionItem,
  options: {
    actualDocumentId: string;
    pagesByNumber: Map<number, PageRecord>;
    lowConfidenceThreshold: number;
  }
): VerifiedExtractionItem {
  const clampedConfidence = Number.isFinite(candidate.confidence)
    ? Math.max(0, Math.min(1, candidate.confidence))
    : 0;

  const normalizedValue = computeDeterministicNormalization(
    candidate.extractedValue
  );

  if (
    candidate.extractionStatus === "NOT_FOUND" ||
    isMissingExtractedValue(candidate.extractedValue)
  ) {
    return {
      category: candidate.category,
      fieldKey: candidate.fieldKey,
      itemLabel: candidate.itemLabel,
      extractedValue: null,
      normalizedValue: null,
      rawModelOutput: candidate.rawModelOutput,
      sourcePageNumber: null,
      pageId: null,
      evidenceSnippet: null,
      confidence: 0,
      extractionStatus: "NOT_FOUND",
      verificationStatus: "NOT_APPLICABLE",
      verificationMethod: "NOT_FOUND",
      verificationNote: "Value not present in processed pages.",
      matchOffset: null,
      verified: false,
      dedupKey: candidate.dedupKey,
    };
  }

  if (candidate.sourceDocumentId !== options.actualDocumentId) {
    return {
      category: candidate.category,
      fieldKey: candidate.fieldKey,
      itemLabel: candidate.itemLabel,
      extractedValue: candidate.extractedValue,
      normalizedValue,
      rawModelOutput: candidate.rawModelOutput,
      sourcePageNumber: candidate.sourcePageNumber,
      pageId: null,
      evidenceSnippet: candidate.evidenceSnippet,
      confidence: clampedConfidence,
      extractionStatus: "NEEDS_REVIEW",
      verificationStatus: "UNVERIFIED",
      verificationMethod: "UNVERIFIED",
      verificationNote: `Model returned mismatched sourceDocumentId "${candidate.sourceDocumentId}".`,
      matchOffset: null,
      verified: false,
      dedupKey: candidate.dedupKey,
    };
  }

  if (
    candidate.sourcePageNumber === null ||
    !options.pagesByNumber.has(candidate.sourcePageNumber)
  ) {
    return {
      category: candidate.category,
      fieldKey: candidate.fieldKey,
      itemLabel: candidate.itemLabel,
      extractedValue: candidate.extractedValue,
      normalizedValue,
      rawModelOutput: candidate.rawModelOutput,
      sourcePageNumber: candidate.sourcePageNumber,
      pageId: null,
      evidenceSnippet: candidate.evidenceSnippet,
      confidence: clampedConfidence,
      extractionStatus: "NEEDS_REVIEW",
      verificationStatus: "PAGE_NOT_FOUND",
      verificationMethod: "PAGE_MISSING",
      verificationNote: `Referenced page ${candidate.sourcePageNumber ?? "null"} does not exist in document.`,
      matchOffset: null,
      verified: false,
      dedupKey: candidate.dedupKey,
    };
  }

  const page = options.pagesByNumber.get(candidate.sourcePageNumber)!;
  const snippet = candidate.evidenceSnippet?.trim() ?? "";

  if (snippet.length < 3) {
    return {
      category: candidate.category,
      fieldKey: candidate.fieldKey,
      itemLabel: candidate.itemLabel,
      extractedValue: candidate.extractedValue,
      normalizedValue,
      rawModelOutput: candidate.rawModelOutput,
      sourcePageNumber: page.pageNumber,
      pageId: page.id,
      evidenceSnippet: candidate.evidenceSnippet,
      confidence: clampedConfidence,
      extractionStatus: "NEEDS_REVIEW",
      verificationStatus: "SNIPPET_MISMATCH",
      verificationMethod: "UNVERIFIED",
      verificationNote: "Missing or insufficient evidence snippet on referenced page.",
      matchOffset: null,
      verified: false,
      dedupKey: candidate.dedupKey,
    };
  }

  const pageCorpus = buildSearchablePageCorpus(page);
  const exactOffset = pageCorpus.indexOf(snippet);

  let verified = false;
  let verificationMethod: VerifiedExtractionItem["verificationMethod"] =
    "UNVERIFIED";
  let matchOffset: number | null = null;

  if (exactOffset !== -1) {
    verified = true;
    verificationMethod = "EXACT";
    matchOffset = exactOffset;
  } else {
    const normalizedCorpus = normalizeTextForEvidence(pageCorpus);
    const normalizedSnippet = normalizeTextForEvidence(snippet);
    const normOffset =
      normalizedSnippet.length >= 3
        ? normalizedCorpus.indexOf(normalizedSnippet)
        : -1;

    if (normOffset !== -1) {
      verified = true;
      verificationMethod = "WHITESPACE_NORMALIZED";
      matchOffset = normOffset;
    }
  }

  if (!verified) {
    return {
      category: candidate.category,
      fieldKey: candidate.fieldKey,
      itemLabel: candidate.itemLabel,
      extractedValue: candidate.extractedValue,
      normalizedValue,
      rawModelOutput: candidate.rawModelOutput,
      sourcePageNumber: page.pageNumber,
      pageId: page.id,
      evidenceSnippet: candidate.evidenceSnippet,
      confidence: clampedConfidence,
      extractionStatus: "NEEDS_REVIEW",
      verificationStatus: "SNIPPET_MISMATCH",
      verificationMethod: "UNVERIFIED",
      verificationNote: `Evidence snippet could not be matched on page ${page.pageNumber}.`,
      matchOffset: null,
      verified: false,
      dedupKey: candidate.dedupKey,
    };
  }

  let finalStatus: ExtractionFieldStatus = "EXTRACTED";
  let verificationNote: string | null = null;

  if (clampedConfidence < options.lowConfidenceThreshold) {
    finalStatus = "LOW_CONFIDENCE";
    verificationNote = `Evidence verified, but confidence (${clampedConfidence.toFixed(
      2
    )}) is below threshold (${options.lowConfidenceThreshold}).`;
  } else if (candidate.extractionStatus === "NEEDS_REVIEW") {
    finalStatus = "NEEDS_REVIEW";
    verificationNote = "Model flagged item for human review.";
  }

  return {
    category: candidate.category,
    fieldKey: candidate.fieldKey,
    itemLabel: candidate.itemLabel,
    extractedValue: candidate.extractedValue,
    normalizedValue,
    rawModelOutput: candidate.rawModelOutput,
    sourcePageNumber: page.pageNumber,
    pageId: page.id,
    evidenceSnippet: snippet,
    confidence: clampedConfidence,
    extractionStatus: finalStatus,
    verificationStatus: "VERIFIED",
    verificationMethod,
    verificationNote,
    matchOffset,
    verified: true,
    dedupKey: candidate.dedupKey,
  };
}
