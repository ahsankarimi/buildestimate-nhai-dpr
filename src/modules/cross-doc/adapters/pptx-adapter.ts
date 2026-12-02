import { createHash } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import {
  pptxExtractedItems,
  pptxPresentations,
  pptxSlides,
  pptxTables,
} from "@/db/schema/pptx";
import { extractHighwayCodes, extractStateNames } from "../identity-guard";
import type {
  CrossDocEvidenceCandidate,
  CrossDocIdentitySignal,
  CrossDocSourceLocation,
} from "../types";

export interface PptxBoqRowEvidence {
  slideNumber: number;
  tableIndex: number;
  rowIndex: number;
  cells: string[];
  candidateKey: string;
}

export interface PptxStructureRowEvidence {
  candidateKey: string;
  fileName: string;
  slideNumber: number;
  tableIndex: number;
  rowIndex: number;
  chainageRaw: string | null;
  chainageMeters: number | null;
  spanArrangement: string | null;
  numberOfSpans: number | null;
  totalLengthM: number | null;
  structureType: string | null;
  rawSummary: string;
}

export interface PptxFeatureCountEvidence {
  candidateKey: string;
  fileName: string;
  slideNumber: number;
  tableIndex: number;
  rowIndex: number;
  category: string;
  count: number | null;
  lengthKm: number | null;
  rawValue: string;
}

export interface PptxTechnicalParamEvidence {
  candidateKey: string;
  fileName: string;
  slideNumber: number;
  tableIndex: number;
  rowIndex: number;
  paramKey: string;
  qualifier: "EXISTING" | "PROPOSED" | "UNKNOWN";
  numericValue: number | null;
  unit: string | null;
  rawValue: string;
}

export interface PptxAdapterResult {
  evidence: CrossDocEvidenceCandidate[];
  identitySignals: CrossDocIdentitySignal[];
  corridorLengthsKm: Array<{
    slideNumber: number;
    tableIndex: number;
    rowIndex: number;
    label: string;
    lengthKm: number;
    candidateKey: string;
  }>;
  slideChainageRange: {
    rawText: string | null;
    startMeters: number | null;
    endMeters: number | null;
    candidateKey: string | null;
  };
  boqTableRows: PptxBoqRowEvidence[];
  structureRowCount: number;
  structureRows?: PptxStructureRowEvidence[];
  featureCounts?: PptxFeatureCountEvidence[];
  technicalParams?: PptxTechnicalParamEvidence[];
}

function hashProvenance(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function buildPptxEvidence(params: {
  candidateKey: string;
  sourceRecordId: string;
  sourceRevision: string | null;
  sourceLocation: CrossDocSourceLocation;
  domainCategory: CrossDocEvidenceCandidate["domainCategory"];
  scopeKey: string;
  originalValue: string | null;
  normalizedValue: string | null;
  normalizedUnit: string | null;
  extractionStatus: string;
}): CrossDocEvidenceCandidate {
  return {
    ...params,
    sourceKind: "PPTX",
    provenanceHash: hashProvenance({
      sourceKind: "PPTX",
      sourceRecordId: params.sourceRecordId,
      sourceRevision: params.sourceRevision,
      sourceLocation: params.sourceLocation,
      scopeKey: params.scopeKey,
      originalValue: params.originalValue,
    }),
  };
}

interface StructuredPptxCell {
  colIndex?: unknown;
  cellText?: unknown;
}

interface StructuredPptxRow {
  rowIndex?: unknown;
  cells?: unknown;
}

function parseRowsJson(raw: string): string[][] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    // Support both legacy `string[][]` and persisted `{ rowIndex, cells: [{ colIndex, cellText }] }[]`
    const hasStructuredRows = parsed.some(
      (row) => row !== null && typeof row === "object" && !Array.isArray(row)
    );
    const orderedRows = hasStructuredRows
      ? [...parsed].sort((a, b) => {
          const aIdx =
            a && typeof a === "object" && typeof (a as StructuredPptxRow).rowIndex === "number"
              ? ((a as StructuredPptxRow).rowIndex as number)
              : Number.MAX_SAFE_INTEGER;
          const bIdx =
            b && typeof b === "object" && typeof (b as StructuredPptxRow).rowIndex === "number"
              ? ((b as StructuredPptxRow).rowIndex as number)
              : Number.MAX_SAFE_INTEGER;
          return aIdx - bIdx;
        })
      : parsed;

    return orderedRows.map((row) => {
      if (Array.isArray(row)) {
        return row.map((cell) => String(cell ?? "").trim());
      }
      if (row && typeof row === "object" && Array.isArray((row as StructuredPptxRow).cells)) {
        const rawCells = (row as StructuredPptxRow).cells as StructuredPptxCell[];
        const indexed = rawCells.filter(
          (c) => c && typeof c === "object"
        );
        if (indexed.length === 0) return [];

        const hasColIndices = indexed.every(
          (c) => typeof c.colIndex === "number" && Number.isInteger(c.colIndex) && (c.colIndex as number) >= 0
        );
        if (hasColIndices) {
          const maxCol = Math.max(...indexed.map((c) => c.colIndex as number));
          const rowCells = new Array<string>(maxCol + 1).fill("");
          for (const cell of indexed) {
            rowCells[cell.colIndex as number] = String(cell.cellText ?? "").trim();
          }
          return rowCells;
        }
        return indexed.map((cell) => String(cell.cellText ?? "").trim());
      }
      return [];
    });
  } catch {
    return [];
  }
}

function parseChainagePairMeters(
  raw: string
): { startMeters: number; endMeters: number } | null {
  const match = raw.match(
    /Ch\.?\s*(\d+)\s*\+\s*(\d+(?:\.\d+)?)\s*(?:to|-|–)\s*(\d+)\s*\+\s*(\d+(?:\.\d+)?)/i
  );
  if (!match) return null;
  const startMeters = Number(match[1]) * 1000 + Number(match[2]);
  const endMeters = Number(match[3]) * 1000 + Number(match[4]);
  if (!Number.isFinite(startMeters) || !Number.isFinite(endMeters)) return null;
  return { startMeters, endMeters };
}

/**
 * Collects read-only evidence from persisted `pptx_presentations`, `pptx_slides`,
 * `pptx_extracted_items`, and `pptx_tables`, preserving `slideNumber`, `tableIndex`,
 * `rowIndex` (0-based), `shapeName`, and `hasMergedCells`.
 */
export async function collectPptxEvidence(
  db: AppDatabase,
  projectId: string
): Promise<PptxAdapterResult> {
  const presentations = await db
    .select()
    .from(pptxPresentations)
    .where(eq(pptxPresentations.projectId, projectId))
    .orderBy(asc(pptxPresentations.fileName), asc(pptxPresentations.id));

  const evidence: CrossDocEvidenceCandidate[] = [];
  const identitySignals: CrossDocIdentitySignal[] = [];
  const corridorLengthsKm: PptxAdapterResult["corridorLengthsKm"] = [];
  const boqTableRows: PptxBoqRowEvidence[] = [];
  const structureRows: PptxStructureRowEvidence[] = [];
  const featureCounts: PptxFeatureCountEvidence[] = [];
  const technicalParams: PptxTechnicalParamEvidence[] = [];
  let slideChainageRange: PptxAdapterResult["slideChainageRange"] = {
    rawText: null,
    startMeters: null,
    endMeters: null,
    candidateKey: null,
  };
  let structureRowCount = 0;

  for (const pres of presentations) {
    const revision = pres.ingestedAt ?? pres.updatedAt;

    const slides = await db
      .select()
      .from(pptxSlides)
      .where(eq(pptxSlides.presentationId, pres.id))
      .orderBy(asc(pptxSlides.slideNumber), asc(pptxSlides.id));

    const slideById = new Map(slides.map((s) => [s.id, s]));

    const items = await db
      .select()
      .from(pptxExtractedItems)
      .where(eq(pptxExtractedItems.presentationId, pres.id))
      .orderBy(
        asc(pptxExtractedItems.slideNumber),
        asc(pptxExtractedItems.itemIndex),
        asc(pptxExtractedItems.id)
      );

    for (const item of items) {
      if (item.slideNumber !== 1) continue;

      const highwayCodes = extractHighwayCodes(item.text);
      const states = extractStateNames(item.text);
      const isRectangle3Suspect =
        (item.shapeName ?? "").trim().toLowerCase() === "rectangle 3" ||
        (highwayCodes.includes("NH-20") && highwayCodes.includes("NH-154"));

      if (highwayCodes.length > 0 || states.length > 0) {
        const candidateKey = `pptx:${pres.id}:s1:${item.id}`;
        evidence.push(
          buildPptxEvidence({
            candidateKey,
            sourceRecordId: item.id,
            sourceRevision: revision,
            sourceLocation: {
              sourceType: "PPTX",
              table: "pptx_extracted_items",
              recordId: item.id,
              presentationId: pres.id,
              fileName: pres.fileName,
              slideNumber: item.slideNumber,
              shapeName: item.shapeName ?? undefined,
            },
            domainCategory: "PROJECT_METADATA",
            scopeKey: isRectangle3Suspect
              ? "pptx_slide1_template_suspect"
              : "pptx_slide1_identity",
            originalValue: item.text,
            normalizedValue: highwayCodes.join(", ") || states.join(", "),
            normalizedUnit: null,
            extractionStatus: item.extractionStatus,
          })
        );

        identitySignals.push({
          sourceKind: "PPTX",
          sourceLabel: `${pres.fileName} Slide 1 (${item.shapeName ?? item.contentType})`,
          sourceRecordId: item.id,
          candidateKey,
          highwayCodes,
          rawHighwayText: item.text,
          states,
          rawStateText: item.text,
          isCorroboratingGeographyOnly: false,
          isTemplateArtifactSuspect: isRectangle3Suspect,
          lineageNote: isRectangle3Suspect
            ? "Suspected stray slide template artifact"
            : "Consultant DPR presentation",
        });
      }

      const chainagePair = parseChainagePairMeters(item.text);
      if (chainagePair && !isRectangle3Suspect) {
        const candidateKey = `pptx:${pres.id}:s1:chainage:${item.id}`;
        slideChainageRange = {
          rawText: item.text,
          startMeters: chainagePair.startMeters,
          endMeters: chainagePair.endMeters,
          candidateKey,
        };
        evidence.push(
          buildPptxEvidence({
            candidateKey,
            sourceRecordId: item.id,
            sourceRevision: revision,
            sourceLocation: {
              sourceType: "PPTX",
              table: "pptx_extracted_items",
              recordId: item.id,
              presentationId: pres.id,
              fileName: pres.fileName,
              slideNumber: item.slideNumber,
              shapeName: item.shapeName ?? undefined,
            },
            domainCategory: "ALIGNMENT_CHAINAGE",
            scopeKey: "pptx_slide1_chainage_range",
            originalValue: item.text,
            normalizedValue: String(
              (chainagePair.endMeters - chainagePair.startMeters) / 1000
            ),
            normalizedUnit: "km",
            extractionStatus: item.extractionStatus,
          })
        );
      }
    }

    const tables = await db
      .select()
      .from(pptxTables)
      .where(eq(pptxTables.presentationId, pres.id))
      .orderBy(
        asc(pptxTables.slideId),
        asc(pptxTables.tableIndex),
        asc(pptxTables.id)
      );

    for (const tbl of tables) {
      const slide = slideById.get(tbl.slideId);
      const slideNumber = slide?.slideNumber ?? 0;
      const rows = parseRowsJson(tbl.rowsJson);

      if (slideNumber === 3) {
        for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
          const row = rows[rowIndex];
          const joined = row.join(" | ");
          const lengthMatch = joined.match(/(\d+(?:\.\d+)?)\s*km\b/i);
          if (lengthMatch && rowIndex > 0) {
            const lengthKm = Number(lengthMatch[1]);
            if (Number.isFinite(lengthKm)) {
              const candidateKey = `pptx:${pres.id}:s3:t${tbl.tableIndex}:r${rowIndex}`;
              corridorLengthsKm.push({
                slideNumber,
                tableIndex: tbl.tableIndex,
                rowIndex,
                label: row[0] ?? joined,
                lengthKm,
                candidateKey,
              });
              evidence.push(
                buildPptxEvidence({
                  candidateKey,
                  sourceRecordId: tbl.id,
                  sourceRevision: revision,
                  sourceLocation: {
                    sourceType: "PPTX",
                    table: "pptx_tables",
                    recordId: tbl.id,
                    presentationId: pres.id,
                    fileName: pres.fileName,
                    slideNumber,
                    tableIndex: tbl.tableIndex,
                    rowIndex,
                    shapeName: tbl.shapeName ?? undefined,
                    note: `hasMergedCells=${String(tbl.hasMergedCells)}`,
                  },
                  domainCategory: "ALIGNMENT_CHAINAGE",
                  scopeKey: "pptx_slide3_corridor_length",
                  originalValue: joined,
                  normalizedValue: String(lengthKm),
                  normalizedUnit: "km",
                  extractionStatus: tbl.extractionStatus,
                })
              );
            }
          }
        }
      } else if (slideNumber === 18) {
        for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
          const row = rows[rowIndex];
          if (row.every((c) => !c)) continue;
          structureRowCount += 1;
          const candidateKey = `pptx:${pres.id}:s18:t${tbl.tableIndex}:r${rowIndex}`;
          const joined = row.join(" | ");
          const chRaw = row.find((c) => /\d+\s*\+\s*\d+/.test(c)) ?? null;
          const chMatch = chRaw?.match(/(\d+)\s*\+\s*(\d+(?:\.\d+)?)/);
          const chainageMeters = chMatch
            ? Number(chMatch[1]) * 1000 + Number(chMatch[2])
            : null;
          const spanRaw = row.find((c) => /\d+\s*[xX×]\s*\d+(?:\.\d+)?/.test(c)) ?? null;
          const spanMatch = spanRaw?.match(/(\d+)\s*[xX×]\s*(\d+(?:\.\d+)?)/);
          const numberOfSpans = spanMatch ? Number(spanMatch[1]) : null;
          const lengthCandidate =
            row.length >= 4 && /^\d+(?:\.\d+)?$/.test(row[3].trim())
              ? Number(row[3].trim())
              : spanMatch
                ? Number(spanMatch[1]) * Number(spanMatch[2])
                : null;
          structureRows.push({
            candidateKey,
            fileName: pres.fileName,
            slideNumber,
            tableIndex: tbl.tableIndex,
            rowIndex,
            chainageRaw: chRaw,
            chainageMeters,
            spanArrangement: spanRaw,
            numberOfSpans,
            totalLengthM: lengthCandidate !== null && Number.isFinite(lengthCandidate) ? lengthCandidate : null,
            structureType: tbl.tableIndex === 0 ? "Major Bridge" : "Viaduct",
            rawSummary: joined,
          });
          evidence.push(
            buildPptxEvidence({
              candidateKey,
              sourceRecordId: tbl.id,
              sourceRevision: revision,
              sourceLocation: {
                sourceType: "PPTX",
                table: "pptx_tables",
                recordId: tbl.id,
                presentationId: pres.id,
                fileName: pres.fileName,
                slideNumber,
                tableIndex: tbl.tableIndex,
                rowIndex,
                shapeName: tbl.shapeName ?? undefined,
                note: `hasMergedCells=${String(tbl.hasMergedCells)}`,
              },
              domainCategory: "STRUCTURE_ASSET",
              scopeKey: `pptx_slide18_structure_r${rowIndex}`,
              originalValue: row.join(" | "),
              normalizedValue: row.join(" | "),
              normalizedUnit: null,
              extractionStatus: tbl.extractionStatus,
            })
          );
        }
      } else if (slideNumber >= 25 && slideNumber <= 27) {
        for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
          const row = rows[rowIndex];
          if (row.every((c) => !c)) continue;
          const candidateKey = `pptx:${pres.id}:s${slideNumber}:t${tbl.tableIndex}:r${rowIndex}`;
          boqTableRows.push({
            slideNumber,
            tableIndex: tbl.tableIndex,
            rowIndex,
            cells: row,
            candidateKey,
          });
          evidence.push(
            buildPptxEvidence({
              candidateKey,
              sourceRecordId: tbl.id,
              sourceRevision: revision,
              sourceLocation: {
                sourceType: "PPTX",
                table: "pptx_tables",
                recordId: tbl.id,
                presentationId: pres.id,
                fileName: pres.fileName,
                slideNumber,
                tableIndex: tbl.tableIndex,
                rowIndex,
                shapeName: tbl.shapeName ?? undefined,
                note: `hasMergedCells=${String(tbl.hasMergedCells)}`,
              },
              domainCategory: "BOQ_QUANTITY",
              scopeKey: `pptx_s${slideNumber}_t${tbl.tableIndex}_r${rowIndex}`,
              originalValue: row.join(" | "),
              normalizedValue: row[row.length - 1] ?? null,
              normalizedUnit: "Cr.",
              extractionStatus: tbl.extractionStatus,
            })
          );
        }
      } else if (slideNumber >= 15 && slideNumber <= 17) {
        for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
          const row = rows[rowIndex];
          if (row.every((c) => !c)) continue;
          const joined = row.join(" | ");
          const desc = row[1] || row[0] || "";
          const feat = row.slice(1).join(" ");
          const candidateKey = `pptx:${pres.id}:s${slideNumber}:t${tbl.tableIndex}:r${rowIndex}`;
          const totalNosMatch = feat.match(/total\s*=?\s*(\d+)\s*nos?/i) ?? feat.match(/(\d+)\s*nos?/i);
          const lenKmMatch = feat.match(/(\d+(?:\.\d+)?)\s*km\b/i);
          if (totalNosMatch || lenKmMatch) {
            featureCounts.push({
              candidateKey,
              fileName: pres.fileName,
              slideNumber,
              tableIndex: tbl.tableIndex,
              rowIndex,
              category: desc.trim(),
              count: totalNosMatch ? Number(totalNosMatch[1]) : null,
              lengthKm: lenKmMatch ? Number(lenKmMatch[1]) : null,
              rawValue: joined,
            });
            evidence.push(
              buildPptxEvidence({
                candidateKey,
                sourceRecordId: tbl.id,
                sourceRevision: revision,
                sourceLocation: {
                  sourceType: "PPTX",
                  table: "pptx_tables",
                  recordId: tbl.id,
                  presentationId: pres.id,
                  fileName: pres.fileName,
                  slideNumber,
                  tableIndex: tbl.tableIndex,
                  rowIndex,
                },
                domainCategory: "STRUCTURE_ASSET",
                scopeKey: `pptx_s${slideNumber}_feature_r${rowIndex}`,
                originalValue: joined,
                normalizedValue: totalNosMatch
                  ? totalNosMatch[1]
                  : lenKmMatch
                    ? lenKmMatch[1]
                    : null,
                normalizedUnit: totalNosMatch ? "nos" : lenKmMatch ? "km" : null,
                extractionStatus: tbl.extractionStatus,
              })
            );
          }
        }
      } else if (slideNumber >= 38 && slideNumber <= 39) {
        for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
          const row = rows[rowIndex];
          if (row.every((c) => !c)) continue;
          const attr = (row[0] ?? "").toLowerCase();
          const valText = row.slice(1).filter(Boolean).join(" | ");
          if (!attr || !valText) continue;
          const candidateKey = `pptx:${pres.id}:s${slideNumber}:t${tbl.tableIndex}:r${rowIndex}`;
          const qualifier: PptxTechnicalParamEvidence["qualifier"] = /existing/i.test(attr)
            ? "EXISTING"
            : /proposed/i.test(attr)
              ? "PROPOSED"
              : "UNKNOWN";

          if (attr.includes("carriageway") && /(\d+)\s*lane/i.test(valText)) {
            const laneNum = Number(valText.match(/(\d+)\s*lane/i)![1]);
            technicalParams.push({
              candidateKey,
              fileName: pres.fileName,
              slideNumber,
              tableIndex: tbl.tableIndex,
              rowIndex,
              paramKey: "lane_count",
              qualifier,
              numericValue: laneNum,
              unit: "lanes",
              rawValue: `${row[0]}: ${valText}`,
            });
          } else if (attr.includes("design speed") && /(\d+(?:\.\d+)?)/.test(valText)) {
            technicalParams.push({
              candidateKey,
              fileName: pres.fileName,
              slideNumber,
              tableIndex: tbl.tableIndex,
              rowIndex,
              paramKey: "design_speed",
              qualifier,
              numericValue: Number(valText.match(/(\d+(?:\.\d+)?)/)![1]),
              unit: "km/h",
              rawValue: `${row[0]}: ${valText}`,
            });
          } else if (attr.includes("formation") && /(\d+(?:\.\d+)?)/.test(valText)) {
            technicalParams.push({
              candidateKey,
              fileName: pres.fileName,
              slideNumber,
              tableIndex: tbl.tableIndex,
              rowIndex,
              paramKey: "formation_width",
              qualifier,
              numericValue: Number(valText.match(/(\d+(?:\.\d+)?)/)![1]),
              unit: "m",
              rawValue: `${row[0]}: ${valText}`,
            });
          }
        }
      }
    }
  }

  return {
    evidence,
    identitySignals,
    corridorLengthsKm,
    slideChainageRange,
    boqTableRows,
    structureRowCount,
    structureRows,
    featureCounts,
    technicalParams,
  };
}
