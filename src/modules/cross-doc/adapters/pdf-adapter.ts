import { createHash } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { documents, pages } from "@/db/schema/documents";
import {
  extractedBoqItems,
  extractedFacts,
  extractedSchedules,
  extractedStructures,
  extractionResults,
} from "@/db/schema/extraction";
import { extractHighwayCodes, extractStateNames } from "../identity-guard";
import type {
  CrossDocEvidenceCandidate,
  CrossDocIdentitySignal,
  CrossDocSourceLocation,
} from "../types";

const MAX_IDENTITY_PAGES_PER_PDF = 12;
const LOW_CONFIDENCE_THRESHOLD = 0.7;

export interface PdfCorridorFactEvidence {
  candidateKey: string;
  documentId: string;
  fileName: string;
  pageNumber: number | null;
  sourceQuote: string | null;
  lengthKm: number | null;
  chainageFromKm: number | null;
  chainageToKm: number | null;
  reliable: boolean;
  uncertaintyReason: string | null;
}

export interface PdfCostFactEvidence {
  candidateKey: string;
  documentId: string;
  fileName: string;
  pageNumber: number | null;
  sourceQuote: string | null;
  factKey: string;
  amountCr: number | null;
  rawValue: string;
  rawUnit: string | null;
  reliable: boolean;
  uncertaintyReason: string | null;
}

export interface PdfBoqItemEvidence {
  candidateKey: string;
  documentId: string;
  fileName: string;
  pageNumber: number | null;
  itemNumber: string | null;
  description: string;
  unit: string | null;
  quantity: number | null;
  rateInr: number | null;
  amountInr: number | null;
  reliable: boolean;
  uncertaintyReason: string | null;
}

export interface PdfStructureEvidence {
  candidateKey: string;
  documentId: string;
  fileName: string;
  pageNumber: number | null;
  structureIdCode: string | null;
  chainageRaw: string | null;
  chainageMeters: number | null;
  structureType: string | null;
  spanArrangement: string | null;
  numberOfSpans: number | null;
  totalLengthM: number | null;
  carriagewayWidthM: number | null;
  reliable: boolean;
  uncertaintyReason: string | null;
}

export interface PdfTechnicalParamEvidence {
  candidateKey: string;
  documentId: string;
  fileName: string;
  pageNumber: number | null;
  paramKey: string;
  qualifier: "EXISTING" | "PROPOSED" | "UNKNOWN";
  numericValue: number | null;
  unit: string | null;
  rawValue: string;
  reliable: boolean;
  uncertaintyReason: string | null;
}

export interface PdfScheduleEvidence {
  candidateKey: string;
  documentId: string;
  fileName: string;
  pageNumber: number | null;
  activityName: string;
  milestoneName: string | null;
  startInfo: string | null;
  endInfo: string | null;
  durationDays: number | null;
  durationText: string | null;
  reliable: boolean;
  uncertaintyReason: string | null;
}

export interface PdfAdapterResult {
  evidence: CrossDocEvidenceCandidate[];
  identitySignals: CrossDocIdentitySignal[];
  corridorFacts: PdfCorridorFactEvidence[];
  costFacts: PdfCostFactEvidence[];
  boqItems: PdfBoqItemEvidence[];
  structures: PdfStructureEvidence[];
  schedules: PdfScheduleEvidence[];
  technicalParams: PdfTechnicalParamEvidence[];
  summary: {
    parsedPdfCount: number;
    totalPageCount: number;
    extractionResultCount: number;
    factCount: number;
    boqItemCount: number;
    structureCount: number;
    scheduleCount: number;
  };
}

function hashProvenance(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function buildPdfEvidence(params: {
  candidateKey: string;
  sourceRecordId: string;
  sourceLocation: CrossDocSourceLocation;
  domainCategory: CrossDocEvidenceCandidate["domainCategory"];
  scopeKey: string;
  originalValue: string | null;
  normalizedValue: string | null;
  normalizedUnit: string | null;
  extractionStatus: string;
}): CrossDocEvidenceCandidate {
  return {
    candidateKey: params.candidateKey,
    sourceKind: "PDF",
    sourceRecordId: params.sourceRecordId,
    sourceRevision: null,
    sourceLocation: params.sourceLocation,
    domainCategory: params.domainCategory,
    scopeKey: params.scopeKey,
    originalValue: params.originalValue,
    normalizedValue: params.normalizedValue,
    normalizedUnit: params.normalizedUnit,
    extractionStatus: params.extractionStatus,
    provenanceHash: hashProvenance({
      sourceKind: "PDF",
      sourceRecordId: params.sourceRecordId,
      sourceLocation: params.sourceLocation,
      scopeKey: params.scopeKey,
      originalValue: params.originalValue,
    }),
  };
}

export function parseLengthToMeters(rawText: string | null | undefined): number | null {
  if (!rawText) return null;
  const cleaned = rawText.replace(/,/g, "").trim();
  const match = /^([+-]?\d+(?:\.\d+)?)\s*(km|kilometres?|kilometers?|m|metres?|meters?|cm|mm)?$/i.exec(
    cleaned
  );
  if (!match) return null;
  const val = Number(match[1]);
  if (!Number.isFinite(val) || val < 0) return null;
  const unit = (match[2] ?? "m").toLowerCase();
  if (unit.startsWith("km") || unit.startsWith("kilometer") || unit.startsWith("kilometre")) {
    return val * 1000;
  }
  if (unit === "cm") return val * 0.01;
  if (unit === "mm") return val * 0.001;
  return val;
}

export function parseCostToCrores(
  numericValue: number | null,
  unit: string | null | undefined
): number | null {
  if (numericValue === null || !Number.isFinite(numericValue) || numericValue < 0) {
    return null;
  }
  if (!unit) return null;
  const u = unit.trim().toLowerCase();
  if (u === "cr" || u === "cr." || u.includes("crore")) {
    return numericValue;
  }
  if (u.includes("lakh") || u.includes("lac")) {
    return numericValue / 100;
  }
  if (u === "inr" || u === "rs" || u === "rs." || u.includes("rupee") || u === "₹") {
    return numericValue / 1e7;
  }
  return null;
}

export function parseDurationToDays(rawText: string | null | undefined): number | null {
  if (!rawText) return null;
  const cleaned = rawText.trim().toLowerCase();
  const match = /^(\d+(?:\.\d+)?)\s*(d|day|days|w|wk|week|weeks|m|mo|month|months|y|yr|year|years)$/i.exec(
    cleaned
  );
  if (!match) return null;
  const val = Number(match[1]);
  if (!Number.isFinite(val) || val < 0) return null;
  const u = match[2]!;
  if (u.startsWith("y")) return val * 365;
  if (u === "m" || u.startsWith("mo")) return val * 30;
  if (u.startsWith("w")) return val * 7;
  return val;
}

function evaluateReliability(params: {
  confidence: number;
  extractionStatus: string | null;
  verificationStatus?: string | null;
}): { reliable: boolean; reason: string | null } {
  const reasons: string[] = [];
  if (params.confidence < LOW_CONFIDENCE_THRESHOLD) {
    reasons.push(`low confidence (${params.confidence.toFixed(2)} < ${LOW_CONFIDENCE_THRESHOLD})`);
  }
  if (
    params.extractionStatus === "LOW_CONFIDENCE" ||
    params.extractionStatus === "NEEDS_REVIEW"
  ) {
    reasons.push(`extractionStatus=${params.extractionStatus}`);
  }
  if (
    params.verificationStatus &&
    params.verificationStatus !== "VERIFIED" &&
    params.verificationStatus !== "NOT_APPLICABLE"
  ) {
    reasons.push(`verificationStatus=${params.verificationStatus}`);
  }
  return {
    reliable: reasons.length === 0,
    reason: reasons.length > 0 ? reasons.join("; ") : null,
  };
}

/**
 * Strictly read-only PDF evidence adapter.
 * Queries existing `documents`, `pages`, `extraction_results`, `extracted_facts`,
 * `extracted_boq_items`, `extracted_structures`, and `extracted_schedules`
 * without modifying or reprocessing source PDFs.
 */
export async function collectPdfEvidence(
  db: AppDatabase,
  projectId: string
): Promise<PdfAdapterResult> {
  const parsedDocs = await db
    .select({
      id: documents.id,
      fileName: documents.fileName,
      documentType: documents.documentType,
      pageCount: documents.pageCount,
    })
    .from(documents)
    .where(
      and(
        eq(documents.projectId, projectId),
        eq(documents.ingestionStatus, "PARSED")
      )
    )
    .orderBy(asc(documents.id));

  if (parsedDocs.length === 0) {
    return {
      evidence: [],
      identitySignals: [],
      corridorFacts: [],
      costFacts: [],
      boqItems: [],
      structures: [],
      schedules: [],
      technicalParams: [],
      summary: {
        parsedPdfCount: 0,
        totalPageCount: 0,
        extractionResultCount: 0,
        factCount: 0,
        boqItemCount: 0,
        structureCount: 0,
        scheduleCount: 0,
      },
    };
  }

  const docById = new Map(parsedDocs.map((d) => [d.id, d]));
  const docIds = parsedDocs.map((d) => d.id);

  const [pageRows, extResults, factRows, boqRows, structRows, schedRows] =
    await Promise.all([
      db
        .select({
          id: pages.id,
          documentId: pages.documentId,
          pageNumber: pages.pageNumber,
          rawText: pages.rawText,
        })
        .from(pages)
        .where(inArray(pages.documentId, docIds))
        .orderBy(asc(pages.documentId), asc(pages.pageNumber)),
      db
        .select({
          id: extractionResults.id,
          documentId: extractionResults.documentId,
          category: extractionResults.category,
          fieldKey: extractionResults.fieldKey,
          confidence: extractionResults.confidence,
          extractionStatus: extractionResults.extractionStatus,
          verificationStatus: extractionResults.verificationStatus,
          reviewStatus: extractionResults.reviewStatus,
          sourcePageNumber: extractionResults.sourcePageNumber,
          evidenceSnippet: extractionResults.evidenceSnippet,
        })
        .from(extractionResults)
        .where(eq(extractionResults.projectId, projectId))
        .orderBy(asc(extractionResults.id)),
      db
        .select()
        .from(extractedFacts)
        .where(eq(extractedFacts.projectId, projectId))
        .orderBy(asc(extractedFacts.id)),
      db
        .select()
        .from(extractedBoqItems)
        .where(eq(extractedBoqItems.projectId, projectId))
        .orderBy(asc(extractedBoqItems.id)),
      db
        .select()
        .from(extractedStructures)
        .where(eq(extractedStructures.projectId, projectId))
        .orderBy(asc(extractedStructures.id)),
      db
        .select()
        .from(extractedSchedules)
        .where(eq(extractedSchedules.projectId, projectId))
        .orderBy(asc(extractedSchedules.id)),
    ]);

  const extResultById = new Map(extResults.map((r) => [r.id, r]));
  const evidence: CrossDocEvidenceCandidate[] = [];
  const identitySignals: CrossDocIdentitySignal[] = [];

  // 1. Identity signals from first pages of parsed PDFs (non-REJECTED)
  const pagesSeenPerDoc = new Map<string, number>();
  for (const page of pageRows) {
    const doc = docById.get(page.documentId);
    if (!doc) continue;
    const seen = pagesSeenPerDoc.get(page.documentId) ?? 0;
    if (seen >= MAX_IDENTITY_PAGES_PER_PDF) continue;
    pagesSeenPerDoc.set(page.documentId, seen + 1);

    const text = page.rawText ?? "";
    if (!text.trim()) continue;

    const highwayCodes = extractHighwayCodes(text);
    const states = extractStateNames(text);
    if (highwayCodes.length === 0 && states.length === 0) continue;

    const snippet = text.replace(/\s+/g, " ").trim().slice(0, 220);
    const candidateKey = `pdf:page:${page.id}:identity`;
    evidence.push(
      buildPdfEvidence({
        candidateKey,
        sourceRecordId: page.id,
        sourceLocation: {
          sourceType: "PDF",
          table: "pages",
          recordId: page.id,
          documentId: doc.id,
          fileName: doc.fileName,
          pageNumber: page.pageNumber,
          evidenceSnippet: snippet,
        },
        domainCategory: "PROJECT_METADATA",
        scopeKey: "pdf_page_identity",
        originalValue: snippet,
        normalizedValue: highwayCodes[0] ?? states[0] ?? null,
        normalizedUnit: null,
        extractionStatus: "PARSED",
      })
    );

    identitySignals.push({
      sourceKind: "PDF",
      sourceLabel: `${doc.fileName} (Page ${page.pageNumber})`,
      sourceRecordId: page.id,
      candidateKey,
      highwayCodes,
      rawHighwayText: snippet,
      states,
      rawStateText: snippet,
      isCorroboratingGeographyOnly: false,
      isTemplateArtifactSuspect: false,
      lineageNote: `Parsed PDF page ${page.pageNumber} of ${doc.fileName}`,
    });
  }

  // 2. Corridor, Cost, and Technical Parameter facts from extracted_facts
  const corridorFacts: PdfCorridorFactEvidence[] = [];
  const costFacts: PdfCostFactEvidence[] = [];
  const technicalParams: PdfTechnicalParamEvidence[] = [];
  const chainagePairByDoc = new Map<
    string,
    {
      fileName: string;
      startMeters?: number;
      startPage?: number | null;
      startReliable?: boolean;
      startCandidateKey?: string;
      endMeters?: number;
      endPage?: number | null;
      endReliable?: boolean;
      endCandidateKey?: string;
    }
  >();

  const parseChainageStrMeters = (raw: string | null | undefined): number | null => {
    if (!raw) return null;
    const plusMatch = raw.match(/(\d+)\s*\+\s*(\d+(?:\.\d+)?)/);
    if (plusMatch) {
      const km = Number(plusMatch[1]);
      const m = Number(plusMatch[2]);
      if (Number.isFinite(km) && Number.isFinite(m)) return km * 1000 + m;
    }
    return parseLengthToMeters(raw);
  };

  for (const fact of factRows) {
    if (fact.reviewStatus === "REJECTED") continue;
    const doc = docById.get(fact.documentId);
    if (!doc) continue;

    const parentRes = fact.extractionResultId
      ? extResultById.get(fact.extractionResultId)
      : undefined;
    if (parentRes?.reviewStatus === "REJECTED") continue;

    const rel = evaluateReliability({
      confidence: fact.confidence,
      extractionStatus: fact.extractionStatus ?? parentRes?.extractionStatus ?? "EXTRACTED",
      verificationStatus: parentRes?.verificationStatus ?? "VERIFIED",
    });

    const keyLower = fact.factKey.toLowerCase();
    const isChainageEndpoint =
      keyLower === "chainagestart" ||
      keyLower === "chainageend" ||
      keyLower === "chainage_start" ||
      keyLower === "chainage_end";
    const isCorridorFact =
      !isChainageEndpoint &&
      (keyLower.includes("corridor_length") ||
        keyLower.includes("project_length") ||
        keyLower.includes("total_length") ||
        (fact.factCategory === "ALIGNMENT" &&
          (fact.numericValue !== null ||
            (fact.chainageFromKm !== null && fact.chainageToKm !== null))));
    const isCostFact =
      keyLower.includes("cost") ||
      keyLower.includes("boq_total") ||
      keyLower.includes("project_cost");

    if (isChainageEndpoint) {
      const meters =
        parseChainageStrMeters(fact.factValue) ??
        (fact.numericValue !== null
          ? parseLengthToMeters(`${fact.numericValue} ${fact.unit ?? "km"}`)
          : null);
      const entry = chainagePairByDoc.get(doc.id) ?? { fileName: doc.fileName };
      const candidateKey = `pdf:fact:${fact.id}`;
      evidence.push(
        buildPdfEvidence({
          candidateKey,
          sourceRecordId: fact.id,
          sourceLocation: {
            sourceType: "PDF",
            table: "extracted_facts",
            recordId: fact.id,
            documentId: doc.id,
            fileName: doc.fileName,
            pageNumber: fact.sourcePageNumber ?? undefined,
            evidenceSnippet: fact.sourceQuote ?? fact.factValue,
          },
          domainCategory: "ALIGNMENT_CHAINAGE",
          scopeKey: `pdf_${fact.factKey}`,
          originalValue: fact.factValue,
          normalizedValue: meters !== null ? (meters / 1000).toFixed(4) : null,
          normalizedUnit: meters !== null ? "km" : null,
          extractionStatus: rel.reliable && meters !== null ? "EXTRACTED" : "NEEDS_REVIEW",
        })
      );
      if (keyLower.includes("start") && meters !== null) {
        entry.startMeters = meters;
        entry.startPage = fact.sourcePageNumber;
        entry.startReliable = rel.reliable;
        entry.startCandidateKey = candidateKey;
      } else if (keyLower.includes("end") && meters !== null) {
        entry.endMeters = meters;
        entry.endPage = fact.sourcePageNumber;
        entry.endReliable = rel.reliable;
        entry.endCandidateKey = candidateKey;
      }
      chainagePairByDoc.set(doc.id, entry);
      continue;
    }

    if (
      keyLower.includes("lane") ||
      keyLower.includes("carriageway") ||
      keyLower.includes("formation") ||
      keyLower.includes("designspeed") ||
      keyLower.includes("design_speed") ||
      keyLower.includes("rightofway") ||
      keyLower.includes("right_of_way") ||
      keyLower.includes("row_width")
    ) {
      const candidateKey = `pdf:param:${fact.id}`;
      const valText = `${fact.factValue} ${fact.unit ?? ""}`.trim();
      const qualifier: PdfTechnicalParamEvidence["qualifier"] =
        /existing/i.test(keyLower) || /existing/i.test(fact.factValue)
          ? "EXISTING"
          : /proposed|upgradation|4-lane|four/i.test(keyLower + " " + fact.factValue)
            ? "PROPOSED"
            : "UNKNOWN";

      if (keyLower.includes("lane")) {
        const upgradeMatch = fact.factValue.match(/(\d+)\s*-?\s*lane\s*to\s*(\d+)\s*-?\s*lane/i);
        if (upgradeMatch) {
          technicalParams.push({
            candidateKey: `${candidateKey}:existing`,
            documentId: doc.id,
            fileName: doc.fileName,
            pageNumber: fact.sourcePageNumber,
            paramKey: "lane_count",
            qualifier: "EXISTING",
            numericValue: Number(upgradeMatch[1]),
            unit: "lanes",
            rawValue: valText,
            reliable: rel.reliable,
            uncertaintyReason: rel.reason,
          });
          technicalParams.push({
            candidateKey: `${candidateKey}:proposed`,
            documentId: doc.id,
            fileName: doc.fileName,
            pageNumber: fact.sourcePageNumber,
            paramKey: "lane_count",
            qualifier: "PROPOSED",
            numericValue: Number(upgradeMatch[2]),
            unit: "lanes",
            rawValue: valText,
            reliable: rel.reliable,
            uncertaintyReason: rel.reason,
          });
        } else {
          const singleLane = fact.numericValue ?? Number(fact.factValue.match(/(\d+)/)?.[1] ?? NaN);
          technicalParams.push({
            candidateKey,
            documentId: doc.id,
            fileName: doc.fileName,
            pageNumber: fact.sourcePageNumber,
            paramKey: "lane_count",
            qualifier,
            numericValue: Number.isFinite(singleLane) ? singleLane : null,
            unit: "lanes",
            rawValue: valText,
            reliable: rel.reliable && Number.isFinite(singleLane),
            uncertaintyReason: rel.reason,
          });
        }
      } else if (keyLower.includes("speed")) {
        const spd = fact.numericValue ?? Number(fact.factValue.match(/(\d+(?:\.\d+)?)/)?.[1] ?? NaN);
        technicalParams.push({
          candidateKey,
          documentId: doc.id,
          fileName: doc.fileName,
          pageNumber: fact.sourcePageNumber,
          paramKey: "design_speed",
          qualifier,
          numericValue: Number.isFinite(spd) ? spd : null,
          unit: "km/h",
          rawValue: valText,
          reliable: rel.reliable && Number.isFinite(spd),
          uncertaintyReason: rel.reason,
        });
      } else if (keyLower.includes("carriageway") || keyLower.includes("formation")) {
        const meters =
          fact.numericValue !== null
            ? parseLengthToMeters(`${fact.numericValue} ${fact.unit ?? "m"}`)
            : parseLengthToMeters(fact.factValue);
        technicalParams.push({
          candidateKey,
          documentId: doc.id,
          fileName: doc.fileName,
          pageNumber: fact.sourcePageNumber,
          paramKey: keyLower.includes("carriageway") ? "carriageway_width" : "formation_width",
          qualifier,
          numericValue: meters,
          unit: meters !== null ? "m" : fact.unit,
          rawValue: valText,
          reliable: rel.reliable && meters !== null,
          uncertaintyReason: rel.reason,
        });
      }
    }

    if (isCorridorFact) {
      let lengthKm: number | null = null;
      if (fact.chainageFromKm !== null && fact.chainageToKm !== null) {
        lengthKm = Math.abs(fact.chainageToKm - fact.chainageFromKm);
      } else if (fact.numericValue !== null && Number.isFinite(fact.numericValue)) {
        const meters = parseLengthToMeters(
          `${fact.numericValue} ${fact.unit ?? "km"}`
        );
        if (meters !== null) {
          lengthKm = meters / 1000;
        }
      }

      const candidateKey = `pdf:fact:${fact.id}`;
      evidence.push(
        buildPdfEvidence({
          candidateKey,
          sourceRecordId: fact.id,
          sourceLocation: {
            sourceType: "PDF",
            table: "extracted_facts",
            recordId: fact.id,
            documentId: doc.id,
            fileName: doc.fileName,
            pageNumber: fact.sourcePageNumber ?? undefined,
            evidenceSnippet: fact.sourceQuote ?? undefined,
          },
          domainCategory: "ALIGNMENT_CHAINAGE",
          scopeKey: `pdf_${fact.factKey}`,
          originalValue: fact.sourceQuote ?? `${fact.factValue} ${fact.unit ?? ""}`.trim(),
          normalizedValue: lengthKm !== null ? lengthKm.toFixed(4) : null,
          normalizedUnit: lengthKm !== null ? "km" : null,
          extractionStatus: rel.reliable ? "EXTRACTED" : "NEEDS_REVIEW",
        })
      );

      corridorFacts.push({
        candidateKey,
        documentId: doc.id,
        fileName: doc.fileName,
        pageNumber: fact.sourcePageNumber,
        sourceQuote: fact.sourceQuote,
        lengthKm,
        chainageFromKm: fact.chainageFromKm,
        chainageToKm: fact.chainageToKm,
        reliable: rel.reliable && lengthKm !== null,
        uncertaintyReason:
          rel.reason ?? (lengthKm === null ? "missing numeric corridor length" : null),
      });
    } else if (isCostFact) {
      const amountCr = parseCostToCrores(fact.numericValue, fact.unit);
      const candidateKey = `pdf:fact:${fact.id}`;
      evidence.push(
        buildPdfEvidence({
          candidateKey,
          sourceRecordId: fact.id,
          sourceLocation: {
            sourceType: "PDF",
            table: "extracted_facts",
            recordId: fact.id,
            documentId: doc.id,
            fileName: doc.fileName,
            pageNumber: fact.sourcePageNumber ?? undefined,
            evidenceSnippet: fact.sourceQuote ?? undefined,
          },
          domainCategory: "BOQ_QUANTITY",
          scopeKey: `pdf_${fact.factKey}`,
          originalValue: fact.sourceQuote ?? `${fact.factValue} ${fact.unit ?? ""}`.trim(),
          normalizedValue: amountCr !== null ? amountCr.toFixed(4) : null,
          normalizedUnit: amountCr !== null ? "Cr." : fact.unit,
          extractionStatus: rel.reliable && amountCr !== null ? "EXTRACTED" : "NEEDS_REVIEW",
        })
      );

      costFacts.push({
        candidateKey,
        documentId: doc.id,
        fileName: doc.fileName,
        pageNumber: fact.sourcePageNumber,
        sourceQuote: fact.sourceQuote,
        factKey: fact.factKey,
        amountCr,
        rawValue: fact.factValue,
        rawUnit: fact.unit,
        reliable: rel.reliable && amountCr !== null,
        uncertaintyReason:
          rel.reason ?? (amountCr === null ? `ambiguous or missing cost unit (${fact.unit ?? "null"})` : null),
      });
    }
  }

  // 3. BOQ line items from extracted_boq_items
  const boqItems: PdfBoqItemEvidence[] = [];
  for (const item of boqRows) {
    const doc = docById.get(item.documentId);
    if (!doc) continue;
    const parentRes = extResultById.get(item.extractionResultId);
    if (parentRes?.reviewStatus === "REJECTED") continue;

    const rel = evaluateReliability({
      confidence: item.confidence,
      extractionStatus: item.extractionStatus,
      verificationStatus: parentRes?.verificationStatus ?? "VERIFIED",
    });

    const candidateKey = `pdf:boq:${item.id}`;
    evidence.push(
      buildPdfEvidence({
        candidateKey,
        sourceRecordId: item.id,
        sourceLocation: {
          sourceType: "PDF",
          table: "extracted_boq_items",
          recordId: item.id,
          documentId: doc.id,
          fileName: doc.fileName,
          pageNumber: item.sourcePageNumber ?? undefined,
          evidenceSnippet: item.description.slice(0, 200),
        },
        domainCategory: "BOQ_QUANTITY",
        scopeKey: `pdf_boq_${item.itemNumber ?? item.id}`,
        originalValue: `${item.itemNumber ?? ""} ${item.description}: qty=${item.rawQuantity ?? "null"} ${item.unit ?? ""} amt=${item.rawAmount ?? "null"}`.trim(),
        normalizedValue:
          item.normalizedAmountInr !== null
            ? (item.normalizedAmountInr / 1e7).toFixed(4)
            : null,
        normalizedUnit: item.normalizedAmountInr !== null ? "Cr." : item.unit,
        extractionStatus: rel.reliable ? "EXTRACTED" : "NEEDS_REVIEW",
      })
    );

    boqItems.push({
      candidateKey,
      documentId: doc.id,
      fileName: doc.fileName,
      pageNumber: item.sourcePageNumber,
      itemNumber: item.itemNumber,
      description: item.description,
      unit: item.unit,
      quantity: item.normalizedQuantity,
      rateInr: item.normalizedRateInr,
      amountInr: item.normalizedAmountInr,
      reliable: rel.reliable,
      uncertaintyReason: rel.reason,
    });
  }

  // 4. Structures from extracted_structures
  const structures: PdfStructureEvidence[] = [];
  for (const st of structRows) {
    const doc = docById.get(st.documentId);
    if (!doc) continue;
    const parentRes = extResultById.get(st.extractionResultId);
    if (parentRes?.reviewStatus === "REJECTED") continue;

    const rel = evaluateReliability({
      confidence: st.confidence,
      extractionStatus: st.extractionStatus,
      verificationStatus: parentRes?.verificationStatus ?? "VERIFIED",
    });

    const chainageMeters = parseLengthToMeters(st.chainage) ?? (() => {
      if (!st.chainage) return null;
      const m = st.chainage.match(/(\d+)\s*\+\s*(\d+(?:\.\d+)?)/);
      return m ? Number(m[1]) * 1000 + Number(m[2]) : null;
    })();
    const totalLengthM = parseLengthToMeters(st.totalLength);
    const carriagewayWidthM = parseLengthToMeters(st.carriagewayWidth);
    const candidateKey = `pdf:struct:${st.id}`;

    evidence.push(
      buildPdfEvidence({
        candidateKey,
        sourceRecordId: st.id,
        sourceLocation: {
          sourceType: "PDF",
          table: "extracted_structures",
          recordId: st.id,
          documentId: doc.id,
          fileName: doc.fileName,
          pageNumber: st.sourcePageNumber ?? undefined,
          evidenceSnippet: `${st.structureIdCode ?? st.structureType ?? "Structure"} ch=${st.chainage ?? "null"} span=${st.spanArrangement ?? "null"} len=${st.totalLength ?? "null"}`,
        },
        domainCategory: "STRUCTURE_ASSET",
        scopeKey: `pdf_structure_${st.structureIdCode ?? st.id}`,
        originalValue: `type=${st.structureType ?? "null"} ch=${st.chainage ?? "null"} span=${st.spanArrangement ?? "null"} len=${st.totalLength ?? "null"} width=${st.carriagewayWidth ?? "null"}`,
        normalizedValue: totalLengthM !== null ? totalLengthM.toFixed(2) : null,
        normalizedUnit: totalLengthM !== null ? "m" : null,
        extractionStatus: rel.reliable ? "EXTRACTED" : "NEEDS_REVIEW",
      })
    );

    structures.push({
      candidateKey,
      documentId: doc.id,
      fileName: doc.fileName,
      pageNumber: st.sourcePageNumber,
      structureIdCode: st.structureIdCode,
      chainageRaw: st.chainage,
      chainageMeters,
      structureType: st.structureType,
      spanArrangement: st.spanArrangement,
      numberOfSpans: st.numberOfSpans,
      totalLengthM,
      carriagewayWidthM,
      reliable: rel.reliable,
      uncertaintyReason: rel.reason,
    });
  }

  // 5. Schedules from extracted_schedules
  const schedules: PdfScheduleEvidence[] = [];
  for (const sch of schedRows) {
    const doc = docById.get(sch.documentId);
    if (!doc) continue;
    const parentRes = extResultById.get(sch.extractionResultId);
    if (parentRes?.reviewStatus === "REJECTED") continue;

    const rel = evaluateReliability({
      confidence: sch.confidence,
      extractionStatus: sch.extractionStatus,
      verificationStatus: parentRes?.verificationStatus ?? "VERIFIED",
    });

    const durationDays = parseDurationToDays(sch.durationText);
    const candidateKey = `pdf:sched:${sch.id}`;

    evidence.push(
      buildPdfEvidence({
        candidateKey,
        sourceRecordId: sch.id,
        sourceLocation: {
          sourceType: "PDF",
          table: "extracted_schedules",
          recordId: sch.id,
          documentId: doc.id,
          fileName: doc.fileName,
          pageNumber: sch.sourcePageNumber ?? undefined,
          evidenceSnippet: `${sch.activityName}: ${sch.startInfo ?? "?"} -> ${sch.endInfo ?? "?"} (${sch.durationText ?? "?"})`,
        },
        domainCategory: "TECHNICAL_PARAMETER",
        scopeKey: `pdf_schedule_${sch.id}`,
        originalValue: `${sch.activityName} | ${sch.durationText ?? "null"}`,
        normalizedValue: durationDays !== null ? String(durationDays) : null,
        normalizedUnit: durationDays !== null ? "days" : null,
        extractionStatus: rel.reliable ? "EXTRACTED" : "NEEDS_REVIEW",
      })
    );

    schedules.push({
      candidateKey,
      documentId: doc.id,
      fileName: doc.fileName,
      pageNumber: sch.sourcePageNumber,
      activityName: sch.activityName,
      milestoneName: sch.milestoneName,
      startInfo: sch.startInfo,
      endInfo: sch.endInfo,
      durationDays,
      durationText: sch.durationText,
      reliable: rel.reliable,
      uncertaintyReason: rel.reason,
    });
  }

  for (const [docId, pair] of chainagePairByDoc.entries()) {
    if (pair.startMeters !== undefined && pair.endMeters !== undefined) {
      const fromKm = pair.startMeters / 1000;
      const toKm = pair.endMeters / 1000;
      const spanKm = Math.abs(toKm - fromKm);
      corridorFacts.push({
        candidateKey: pair.startCandidateKey ?? `pdf:chainage_pair:${docId}`,
        documentId: docId,
        fileName: pair.fileName,
        pageNumber: pair.startPage ?? pair.endPage ?? null,
        sourceQuote: `Km ${fromKm.toFixed(3)} to Km ${toKm.toFixed(3)}`,
        lengthKm: spanKm,
        chainageFromKm: fromKm,
        chainageToKm: toKm,
        reliable: Boolean(pair.startReliable && pair.endReliable),
        uncertaintyReason:
          pair.startReliable && pair.endReliable ? null : "unverified chainage endpoint",
      });
    }
  }

  return {
    evidence,
    identitySignals,
    corridorFacts,
    costFacts,
    boqItems,
    structures,
    schedules,
    technicalParams,
    summary: {
      parsedPdfCount: parsedDocs.length,
      totalPageCount: pageRows.length,
      extractionResultCount: extResults.length,
      factCount: factRows.length,
      boqItemCount: boqRows.length,
      structureCount: structRows.length,
      scheduleCount: schedRows.length,
    },
  };
}
