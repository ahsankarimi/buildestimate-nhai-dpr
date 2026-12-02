import { createHash } from "node:crypto";
import { and, asc, eq, gt } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import {
  xlsxSheetRows,
  xlsxWorkbooks,
  xlsxWorksheets,
} from "@/db/schema/xlsx";
import { extractHighwayCodes, extractStateNames } from "../identity-guard";
import {
  CROSS_DOC_MAX_ROWS_PER_SHEET,
  CROSS_DOC_XLSX_BATCH_SIZE,
  type CrossDocEvidenceCandidate,
  type CrossDocIdentitySignal,
  type CrossDocSheetCoverage,
  type CrossDocSourceLocation,
} from "../types";

export interface XlsxParsedCell {
  address?: string;
  rowNumber?: number;
  colIndex?: number;
  colLetter?: string;
  valueType?: string;
  rawValue?: unknown;
  formattedText?: string | null;
  formula?: string | null;
  cachedValue?: unknown;
  cachedValueState?: string | null;
  isFormulaError?: boolean;
}

export interface XlsxRecapRowEvidence {
  rowNumber: number;
  description: string;
  amountRs: number;
  amountCr: number;
  candidateKey: string;
}

export interface XlsxStructureRowEvidence {
  candidateKey: string;
  fileName: string;
  sheetName: string;
  rowNumber: number;
  structureIdCode: string | null;
  structureType: string | null;
  chainageRaw: string | null;
  chainageMeters: number | null;
  spanArrangement: string | null;
  numberOfSpans: number | null;
  totalLengthM: number | null;
  widthM: number | null;
  proposal: string | null;
  rawSummary: string;
}

export interface XlsxTechnicalParamEvidence {
  candidateKey: string;
  fileName: string;
  sheetName: string;
  rowNumber: number;
  cellAddress: string | null;
  paramKey: string;
  qualifier: "EXISTING" | "PROPOSED" | "UNKNOWN";
  numericValue: number | null;
  unit: string | null;
  rawValue: string;
}

export interface XlsxAdapterResult {
  evidence: CrossDocEvidenceCandidate[];
  identitySignals: CrossDocIdentitySignal[];
  sheetCoverages: CrossDocSheetCoverage[];
  totalFormulaErrorCells: number;
  hiddenSheetCount: number;
  recapHamRows: XlsxRecapRowEvidence[];
  structureRows?: XlsxStructureRowEvidence[];
  technicalParams?: XlsxTechnicalParamEvidence[];
  hcrChainage: {
    startStationRaw: string | null;
    startStationMeters: number | null;
    endStationObservedRaw: string | null;
    endStationObservedMeters: number | null;
    observedLastGeometryRow: number | null;
    coverageStatus: "PARTIAL" | "COMPLETE" | null;
    laneCount: number | null;
  };
}

function hashProvenance(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function buildXlsxEvidence(params: {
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
    sourceKind: "XLSX",
    provenanceHash: hashProvenance({
      sourceKind: "XLSX",
      sourceRecordId: params.sourceRecordId,
      sourceRevision: params.sourceRevision,
      sourceLocation: params.sourceLocation,
      scopeKey: params.scopeKey,
      originalValue: params.originalValue,
    }),
  };
}

function cellText(cell: XlsxParsedCell | undefined): string | null {
  if (!cell) return null;
  if (typeof cell.formattedText === "string" && cell.formattedText.trim()) {
    return cell.formattedText.trim();
  }
  if (cell.cachedValue !== undefined && cell.cachedValue !== null) {
    const s = String(cell.cachedValue).trim();
    if (s) return s;
  }
  if (cell.rawValue !== undefined && cell.rawValue !== null) {
    const s = String(cell.rawValue).trim();
    if (s) return s;
  }
  return null;
}

function cellNumericValue(cell: XlsxParsedCell | undefined): number | null {
  if (!cell) return null;
  const candidate =
    typeof cell.cachedValue === "number"
      ? cell.cachedValue
      : typeof cell.rawValue === "number"
        ? cell.rawValue
        : Number(
            String(cell.cachedValue ?? cell.rawValue ?? cell.formattedText ?? "")
              .replace(/,/g, "")
              .trim()
          );
  return Number.isFinite(candidate) ? candidate : null;
}

/**
 * Parses NHAI chainage strings like "116+670.00m" or "172+898.01" into meters.
 */
export function parseChainageMeters(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const match = raw.match(/(\d+)\s*\+\s*(\d+(?:\.\d+)?)\s*m?/i);
  if (!match) return null;
  const km = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isFinite(km) || !Number.isFinite(m)) return null;
  return km * 1000 + m;
}

/**
 * Reads persisted XLSX workbooks/worksheets/rows in read-only mode using bounded
 * keyset pagination (`WHERE worksheet_id = ? AND row_number > ? ORDER BY row_number ASC LIMIT 250`)
 * with `MAX_ROWS_PER_SHEET = 2000`.
 *
 * Explicitly reads `RECAP (HAM)` only for BOQ comparisons and excludes `RECAP (EPC)`.
 */
export async function collectXlsxEvidence(
  db: AppDatabase,
  projectId: string,
  options?: { maxRowsPerSheet?: number; batchSize?: number }
): Promise<XlsxAdapterResult> {
  const maxRowsPerSheet =
    options?.maxRowsPerSheet ?? CROSS_DOC_MAX_ROWS_PER_SHEET;
  const batchSize = options?.batchSize ?? CROSS_DOC_XLSX_BATCH_SIZE;

  const workbooks = await db
    .select()
    .from(xlsxWorkbooks)
    .where(eq(xlsxWorkbooks.projectId, projectId))
    .orderBy(asc(xlsxWorkbooks.fileName), asc(xlsxWorkbooks.id));

  const evidence: CrossDocEvidenceCandidate[] = [];
  const identitySignals: CrossDocIdentitySignal[] = [];
  const sheetCoverages: CrossDocSheetCoverage[] = [];
  const recapHamRows: XlsxRecapRowEvidence[] = [];
  const structureRows: XlsxStructureRowEvidence[] = [];
  const technicalParams: XlsxTechnicalParamEvidence[] = [];

  let totalFormulaErrorCells = 0;
  let hiddenSheetCount = 0;

  let startStationRaw: string | null = null;
  let startStationMeters: number | null = null;
  let endStationObservedRaw: string | null = null;
  let endStationObservedMeters: number | null = null;
  let observedLastGeometryRow: number | null = null;
  let hcrCoverageStatus: "PARTIAL" | "COMPLETE" | null = null;
  let laneCount: number | null = null;

  for (const wb of workbooks) {
    totalFormulaErrorCells += wb.totalErrorCells;
    hiddenSheetCount += wb.hiddenSheetCount + wb.veryHiddenSheetCount;

    if (wb.totalErrorCells > 0 || wb.hiddenSheetCount > 0 || wb.veryHiddenSheetCount > 0) {
      evidence.push(
        buildXlsxEvidence({
          candidateKey: `xlsx:wb:${wb.id}:quality`,
          sourceRecordId: wb.id,
          sourceRevision: wb.ingestedAt ?? wb.updatedAt,
          sourceLocation: {
            sourceType: "XLSX",
            table: "xlsx_workbooks",
            recordId: wb.id,
            manifestFileId: wb.manifestFileId,
            fileName: wb.fileName,
            relativePath: wb.relativePath,
            note: `totalErrorCells=${wb.totalErrorCells}, hiddenSheets=${wb.hiddenSheetCount}, veryHiddenSheets=${wb.veryHiddenSheetCount}`,
          },
          domainCategory: "SOURCE_QUALITY",
          scopeKey: "xlsx_workbook_quality",
          originalValue: `${wb.fileName}: errors=${wb.totalErrorCells}, hidden=${wb.hiddenSheetCount + wb.veryHiddenSheetCount}`,
          normalizedValue: String(wb.totalErrorCells),
          normalizedUnit: "error_cells",
          extractionStatus: "EXTRACTED",
        })
      );
    }

    const worksheets = await db
      .select()
      .from(xlsxWorksheets)
      .where(eq(xlsxWorksheets.workbookId, wb.id))
      .orderBy(asc(xlsxWorksheets.sheetIndex), asc(xlsxWorksheets.id));

    for (const ws of worksheets) {
      const trimmedName = ws.sheetName.trim();
      const isHcrSheet = trimmedName === "HCR";
      const isVcrSheet = trimmedName === "VCR";
      const isRecapHamSheet = trimmedName === "RECAP (HAM)";
      const isRecapEpcSheet = trimmedName === "RECAP (EPC)";
      const isStructureSheet =
        /^(?:summary\s*str\.?|major\s*bridge|minor\s*bridge(?:\s*\(\d+\))?|culvert|grade\s*sep[ae]rator|railway\s*structures|bridge)$/i.test(
          trimmedName
        );
      const isLaneConfigSheet = /^lane\s*configuration$/i.test(trimmedName);
      let structureHeaderMap: {
        chainageCol?: number;
        designChainageCol?: number;
        typeCol?: number;
        spanCol?: number;
        lengthCol?: number;
        widthCol?: number;
        proposalCol?: number;
      } | null = null;

      let scannedRows = 0;
      let lastRowNumber = 0;

      // Keyset pagination bounded by MAX_ROWS_PER_SHEET
      while (scannedRows < maxRowsPerSheet) {
        const remaining = maxRowsPerSheet - scannedRows;
        const limit = Math.min(batchSize, remaining);
        const batch = await db
          .select()
          .from(xlsxSheetRows)
          .where(
            and(
              eq(xlsxSheetRows.worksheetId, ws.id),
              gt(xlsxSheetRows.rowNumber, lastRowNumber)
            )
          )
          .orderBy(asc(xlsxSheetRows.rowNumber))
          .limit(limit);

        if (batch.length === 0) {
          break;
        }

        scannedRows += batch.length;
        lastRowNumber = batch[batch.length - 1].rowNumber;

        // Explicitly skip RECAP (EPC) content extraction for Phase 2B BOQ comparison.
        if (isRecapEpcSheet) {
          if (batch.length < limit) break;
          continue;
        }

        for (const row of batch) {
          let cells: XlsxParsedCell[] = [];
          try {
            const parsed = JSON.parse(row.cellsJson);
            if (Array.isArray(parsed)) {
              cells = parsed as XlsxParsedCell[];
            }
          } catch {
            cells = [];
          }

          if (isHcrSheet) {
            for (const cell of cells) {
              const addr = (cell.address ?? "").toUpperCase();
              const col = (cell.colLetter ?? "").toUpperCase();
              const txt = cellText(cell);

              if (addr === "B1" && txt) {
                const candidateKey = `xlsx:${ws.id}:B1`;
                evidence.push(
                  buildXlsxEvidence({
                    candidateKey,
                    sourceRecordId: row.id,
                    sourceRevision: wb.ingestedAt ?? wb.updatedAt,
                    sourceLocation: {
                      sourceType: "XLSX",
                      table: "xlsx_sheet_rows",
                      recordId: row.id,
                      fileName: wb.fileName,
                      worksheetId: ws.id,
                      sheetName: ws.sheetName,
                      rowNumber: row.rowNumber,
                      cellAddress: "B1",
                    },
                    domainCategory: "PROJECT_METADATA",
                    scopeKey: "xlsx_hcr_title",
                    originalValue: txt,
                    normalizedValue: txt,
                    normalizedUnit: null,
                    extractionStatus: "EXTRACTED",
                  })
                );

                identitySignals.push({
                  sourceKind: "XLSX",
                  sourceLabel: `${wb.fileName} (${ws.sheetName}!B1)`,
                  sourceRecordId: row.id,
                  candidateKey,
                  highwayCodes: extractHighwayCodes(txt),
                  rawHighwayText: txt,
                  states: extractStateNames(txt),
                  rawStateText: txt,
                  isCorroboratingGeographyOnly: false,
                  isTemplateArtifactSuspect: false,
                  lineageNote: "Consultant DPR Curve Reports workbook",
                });
              }

              if (addr === "J5" && txt) {
                const meters = parseChainageMeters(txt);
                startStationRaw = txt;
                startStationMeters = meters;
                evidence.push(
                  buildXlsxEvidence({
                    candidateKey: `xlsx:${ws.id}:J5`,
                    sourceRecordId: row.id,
                    sourceRevision: wb.ingestedAt ?? wb.updatedAt,
                    sourceLocation: {
                      sourceType: "XLSX",
                      table: "xlsx_sheet_rows",
                      recordId: row.id,
                      fileName: wb.fileName,
                      worksheetId: ws.id,
                      sheetName: ws.sheetName,
                      rowNumber: row.rowNumber,
                      cellAddress: "J5",
                    },
                    domainCategory: "ALIGNMENT_CHAINAGE",
                    scopeKey: "xlsx_hcr_start_station",
                    originalValue: txt,
                    normalizedValue: meters !== null ? String(meters) : null,
                    normalizedUnit: meters !== null ? "m" : null,
                    extractionStatus: "PARTIAL",
                  })
                );
              }

              if (addr === "U2") {
                const lanes = cellNumericValue(cell);
                if (lanes !== null) {
                  laneCount = lanes;
                  const candKey = `xlsx:${ws.id}:U2`;
                  technicalParams.push({
                    candidateKey: candKey,
                    fileName: wb.fileName,
                    sheetName: ws.sheetName,
                    rowNumber: row.rowNumber,
                    cellAddress: "U2",
                    paramKey: "lane_count",
                    qualifier: "UNKNOWN",
                    numericValue: lanes,
                    unit: "lanes",
                    rawValue: txt ?? String(lanes),
                  });
                  evidence.push(
                    buildXlsxEvidence({
                      candidateKey: candKey,
                      sourceRecordId: row.id,
                      sourceRevision: wb.ingestedAt ?? wb.updatedAt,
                      sourceLocation: {
                        sourceType: "XLSX",
                        table: "xlsx_sheet_rows",
                        recordId: row.id,
                        fileName: wb.fileName,
                        worksheetId: ws.id,
                        sheetName: ws.sheetName,
                        rowNumber: row.rowNumber,
                        cellAddress: "U2",
                      },
                      domainCategory: "TECHNICAL_PARAMETER",
                      scopeKey: "xlsx_hcr_lane_count",
                      originalValue: txt ?? String(lanes),
                      normalizedValue: String(lanes),
                      normalizedUnit: "lanes",
                      extractionStatus: "PARTIAL",
                    })
                  );
                }
              }

              if (col === "K" && row.rowNumber >= 5 && txt) {
                const meters = parseChainageMeters(txt);
                if (meters !== null) {
                  endStationObservedRaw = txt;
                  endStationObservedMeters = meters;
                  observedLastGeometryRow = row.rowNumber;
                }
              }
            }
          } else if (isVcrSheet && row.rowNumber <= 5) {
            for (const cell of cells) {
              const addr = (cell.address ?? "").toUpperCase();
              const txt = cellText(cell);
              if (addr === "B1" && txt) {
                const candidateKey = `xlsx:${ws.id}:B1`;
                evidence.push(
                  buildXlsxEvidence({
                    candidateKey,
                    sourceRecordId: row.id,
                    sourceRevision: wb.ingestedAt ?? wb.updatedAt,
                    sourceLocation: {
                      sourceType: "XLSX",
                      table: "xlsx_sheet_rows",
                      recordId: row.id,
                      fileName: wb.fileName,
                      worksheetId: ws.id,
                      sheetName: ws.sheetName,
                      rowNumber: row.rowNumber,
                      cellAddress: "B1",
                    },
                    domainCategory: "PROJECT_METADATA",
                    scopeKey: "xlsx_vcr_title",
                    originalValue: txt,
                    normalizedValue: txt,
                    normalizedUnit: null,
                    extractionStatus: "EXTRACTED",
                  })
                );
              }
            }
          } else if (isRecapHamSheet) {
            const byCol = new Map<string, XlsxParsedCell>();
            for (const cell of cells) {
              if (cell.colLetter) {
                byCol.set(cell.colLetter.toUpperCase(), cell);
              }
            }

            if (row.rowNumber === 1) {
              const titleText = cellText(byCol.get("A")) ?? cellText(byCol.get("B"));
              if (titleText) {
                const candidateKey = `xlsx:${ws.id}:A1`;
                evidence.push(
                  buildXlsxEvidence({
                    candidateKey,
                    sourceRecordId: row.id,
                    sourceRevision: wb.ingestedAt ?? wb.updatedAt,
                    sourceLocation: {
                      sourceType: "XLSX",
                      table: "xlsx_sheet_rows",
                      recordId: row.id,
                      fileName: wb.fileName,
                      worksheetId: ws.id,
                      sheetName: ws.sheetName,
                      rowNumber: row.rowNumber,
                      cellAddress: "A1",
                    },
                    domainCategory: "PROJECT_METADATA",
                    scopeKey: "xlsx_recap_ham_title",
                    originalValue: titleText,
                    normalizedValue: titleText,
                    normalizedUnit: null,
                    extractionStatus: "EXTRACTED",
                  })
                );

                const hw = extractHighwayCodes(titleText);
                const st = extractStateNames(titleText);
                if (hw.length > 0 || st.length > 0) {
                  identitySignals.push({
                    sourceKind: "XLSX",
                    sourceLabel: `${wb.fileName} (${ws.sheetName}!A1)`,
                    sourceRecordId: row.id,
                    candidateKey,
                    highwayCodes: hw,
                    rawHighwayText: titleText,
                    states: st,
                    rawStateText: titleText,
                    isCorroboratingGeographyOnly: false,
                    isTemplateArtifactSuspect: false,
                    lineageNote: "Consultant DPR Cost Estimate workbook",
                  });
                }
              }
            }

            if (row.rowNumber >= 4 && row.rowNumber <= 45) {
              const desc = cellText(byCol.get("B"));
              const amountRsCell = byCol.get("C");
              const amountCrCell = byCol.get("D");
              const amountRsVal = cellNumericValue(amountRsCell);
              const amountCrVal = cellNumericValue(amountCrCell);

              if (desc && (amountCrVal !== null || amountRsVal !== null)) {
                // Column D in RECAP (HAM) is already in Crores (`Amount (Rs. Cr.)`);
                // Column C is in Rupees (`Amount (Rs.)`). Never divide Column D by 1e7.
                const amountCr =
                  amountCrVal !== null
                    ? amountCrVal
                    : (amountRsVal as number) / 10_000_000;
                const amountRs =
                  amountRsVal !== null
                    ? amountRsVal
                    : amountCr * 10_000_000;
                const sourceCell = amountCrVal !== null ? amountCrCell : amountRsCell;
                const sourceColLetter = amountCrVal !== null ? "D" : "C";
                const candidateKey = `xlsx:recap_ham:row:${row.rowNumber}`;
                recapHamRows.push({
                  rowNumber: row.rowNumber,
                  description: desc,
                  amountRs,
                  amountCr,
                  candidateKey,
                });

                evidence.push(
                  buildXlsxEvidence({
                    candidateKey,
                    sourceRecordId: row.id,
                    sourceRevision: wb.ingestedAt ?? wb.updatedAt,
                    sourceLocation: {
                      sourceType: "XLSX",
                      table: "xlsx_sheet_rows",
                      recordId: row.id,
                      fileName: wb.fileName,
                      worksheetId: ws.id,
                      sheetName: ws.sheetName,
                      rowNumber: row.rowNumber,
                      cellAddress: `${sourceColLetter}${row.rowNumber}`,
                      note: desc,
                    },
                    domainCategory: "BOQ_QUANTITY",
                    scopeKey: `recap_ham_row_${row.rowNumber}`,
                    originalValue: `${desc}: ${cellText(sourceCell) ?? String(amountCr)}`,
                    normalizedValue: amountCr.toFixed(8),
                    normalizedUnit: "Cr.",
                    extractionStatus: "EXTRACTED",
                  })
                );
              }
            }
          } else if (isStructureSheet) {
            const orderedCells = [...cells].sort(
              (a, b) => (a.colIndex ?? 0) - (b.colIndex ?? 0)
            );
            const texts = orderedCells.map((c) => cellText(c) ?? "");
            if (row.rowNumber <= 6 && !structureHeaderMap) {
              const headerJoined = texts.join(" ").toLowerCase();
              if (
                headerJoined.includes("chainage") ||
                headerJoined.includes("type of structure") ||
                headerJoined.includes("span")
              ) {
                structureHeaderMap = {};
                for (let idx = 0; idx < texts.length; idx += 1) {
                  const h = texts[idx].toLowerCase();
                  if (!h) continue;
                  if (h.includes("design chainage") || h.includes("proposed chainage")) {
                    structureHeaderMap.designChainageCol = idx;
                  } else if (h.includes("chainage") && structureHeaderMap.chainageCol === undefined) {
                    structureHeaderMap.chainageCol = idx;
                  } else if (h.includes("type of structure") || h.includes("structure type")) {
                    structureHeaderMap.typeCol = idx;
                  } else if (h.includes("span") && structureHeaderMap.spanCol === undefined) {
                    structureHeaderMap.spanCol = idx;
                  } else if (h.includes("total length") || (h.includes("length") && structureHeaderMap.lengthCol === undefined)) {
                    structureHeaderMap.lengthCol = idx;
                  } else if ((h.includes("width") || h.includes("road top")) && structureHeaderMap.widthCol === undefined) {
                    structureHeaderMap.widthCol = idx;
                  } else if (h.includes("proposal") || h.includes("remarks")) {
                    structureHeaderMap.proposalCol = idx;
                  }
                }
                continue;
              }
            }

            const nonEmpty = texts.filter(Boolean);
            if (nonEmpty.length < 2) continue;
            const joined = nonEmpty.join(" | ");
            if (/^(?:summary|sub estimate|structure summary|total|sr\.?\s*no|#ref)/i.test(joined)) {
              continue;
            }

            const typeMatch =
              (structureHeaderMap?.typeCol !== undefined ? texts[structureHeaderMap.typeCol] : "") ||
              nonEmpty.find((t) =>
                /\b(major\s*bridge|minor\s*bridge|box\s*culvert|pipe\s*culvert|culvert|viaduct|vup|lvup|pup|rob|rub|underpass|grade\s*sep[ae]rator)\b/i.test(t)
              ) ||
              null;
            if (!typeMatch) continue;

            const chCol = structureHeaderMap?.designChainageCol ?? structureHeaderMap?.chainageCol;
            const chainageCandidate =
              (chCol !== undefined ? texts[chCol] : "") ||
              nonEmpty.find((t) => /\d+\s*\+\s*\d+/.test(t)) ||
              nonEmpty.find((t, i) => i > 0 && /^\d{4,6}(?:\.\d+)?$/.test(t.replace(/,/g, ""))) ||
              null;

            let chainageMeters: number | null = null;
            if (chainageCandidate) {
              chainageMeters = parseChainageMeters(chainageCandidate);
              if (chainageMeters === null) {
                const numCh = Number(chainageCandidate.replace(/,/g, ""));
                if (Number.isFinite(numCh) && numCh >= 1000) {
                  chainageMeters = numCh;
                }
              }
            }

            const spanText =
              (structureHeaderMap?.spanCol !== undefined ? texts[structureHeaderMap.spanCol] : "") ||
              nonEmpty.find((t) => /\d+\s*[xX×]\s*\d+(?:\.\d+)?/.test(t)) ||
              (() => {
                const xIdx = nonEmpty.findIndex((t) => /^[xX×]$/.test(t));
                if (xIdx > 0 && xIdx + 1 < nonEmpty.length) {
                  return `${nonEmpty[xIdx - 1]} x ${nonEmpty[xIdx + 1]}`;
                }
                return null;
              })();

            let numberOfSpans: number | null = null;
            let spanDerivedLengthM: number | null = null;
            if (spanText) {
              const sm = spanText.match(/(\d+)\s*[xX×]\s*(\d+(?:\.\d+)?)/);
              if (sm) {
                numberOfSpans = Number(sm[1]);
                spanDerivedLengthM = Number(sm[1]) * Number(sm[2]);
              }
            }

            const lengthCellVal =
              structureHeaderMap?.lengthCol !== undefined
                ? Number((texts[structureHeaderMap.lengthCol] ?? "").replace(/,/g, ""))
                : NaN;
            const totalLengthM =
              Number.isFinite(lengthCellVal) && lengthCellVal > 0
                ? lengthCellVal
                : spanDerivedLengthM;

            const widthCellVal =
              structureHeaderMap?.widthCol !== undefined
                ? Number((texts[structureHeaderMap.widthCol] ?? "").replace(/,/g, ""))
                : NaN;
            const widthM = Number.isFinite(widthCellVal) && widthCellVal > 0 ? widthCellVal : null;

            const proposal =
              (structureHeaderMap?.proposalCol !== undefined ? texts[structureHeaderMap.proposalCol] : "") ||
              nonEmpty.find((t) => /\b(retained|reconstruction|new\s*construction|widening)\b/i.test(t)) ||
              null;

            const candidateKey = `xlsx:${ws.id}:str:r${row.rowNumber}`;
            structureRows.push({
              candidateKey,
              fileName: wb.fileName,
              sheetName: ws.sheetName,
              rowNumber: row.rowNumber,
              structureIdCode: nonEmpty[0] && !/^\d+$/.test(nonEmpty[0]) ? nonEmpty[0] : null,
              structureType: typeMatch,
              chainageRaw: chainageCandidate,
              chainageMeters,
              spanArrangement: spanText,
              numberOfSpans,
              totalLengthM,
              widthM,
              proposal,
              rawSummary: joined.slice(0, 200),
            });

            evidence.push(
              buildXlsxEvidence({
                candidateKey,
                sourceRecordId: row.id,
                sourceRevision: wb.ingestedAt ?? wb.updatedAt,
                sourceLocation: {
                  sourceType: "XLSX",
                  table: "xlsx_sheet_rows",
                  recordId: row.id,
                  fileName: wb.fileName,
                  worksheetId: ws.id,
                  sheetName: ws.sheetName,
                  rowNumber: row.rowNumber,
                  note: typeMatch,
                },
                domainCategory: "STRUCTURE_ASSET",
                scopeKey: `xlsx_struct_${ws.sheetName}_r${row.rowNumber}`,
                originalValue: joined.slice(0, 200),
                normalizedValue: totalLengthM !== null ? totalLengthM.toFixed(2) : null,
                normalizedUnit: totalLengthM !== null ? "m" : null,
                extractionStatus: "EXTRACTED",
              })
            );
          } else if (isLaneConfigSheet) {
            const orderedCells = [...cells].sort(
              (a, b) => (a.colIndex ?? 0) - (b.colIndex ?? 0)
            );
            const texts = orderedCells.map((c) => cellText(c) ?? "");
            const joined = texts.filter(Boolean).join(" | ");
            const widthMatch = joined.match(
              /\b(?:proposed\s*mcw|carriageway\s*width|formation\s*width|design\s*speed)\b[^0-9]*(\d+(?:\.\d+)?)/i
            );
            if (widthMatch) {
              const val = Number(widthMatch[1]);
              if (Number.isFinite(val) && val > 0) {
                const isSpeed = /design\s*speed/i.test(widthMatch[0]);
                const isFormation = /formation/i.test(widthMatch[0]);
                const paramKey = isSpeed
                  ? "design_speed"
                  : isFormation
                    ? "formation_width"
                    : "carriageway_width";
                const candKey = `xlsx:${ws.id}:param:r${row.rowNumber}`;
                technicalParams.push({
                  candidateKey: candKey,
                  fileName: wb.fileName,
                  sheetName: ws.sheetName,
                  rowNumber: row.rowNumber,
                  cellAddress: null,
                  paramKey,
                  qualifier: /existing/i.test(joined) ? "EXISTING" : "PROPOSED",
                  numericValue: val,
                  unit: isSpeed ? "km/h" : "m",
                  rawValue: joined.slice(0, 160),
                });
              }
            }
          }
        }

        if (batch.length < limit) {
          break;
        }
      }

      const omittedRows = Math.max(0, ws.rowCount - scannedRows);
      const coverageStatus: "PARTIAL" | "COMPLETE" =
        scannedRows < ws.rowCount ? "PARTIAL" : "COMPLETE";

      sheetCoverages.push({
        worksheetId: ws.id,
        workbookId: wb.id,
        fileName: wb.fileName,
        sheetName: ws.sheetName,
        totalRows: ws.rowCount,
        scannedRows,
        omittedRows,
        coverageStatus,
      });

      if (coverageStatus === "PARTIAL") {
        evidence.push(
          buildXlsxEvidence({
            candidateKey: `xlsx:${ws.id}:partial_coverage`,
            sourceRecordId: ws.id,
            sourceRevision: wb.ingestedAt ?? wb.updatedAt,
            sourceLocation: {
              sourceType: "XLSX",
              table: "xlsx_worksheets",
              recordId: ws.id,
              fileName: wb.fileName,
              worksheetId: ws.id,
              sheetName: ws.sheetName,
              note: `Scanned ${scannedRows} of ${ws.rowCount} rows (${omittedRows} omitted)`,
            },
            domainCategory: "SOURCE_QUALITY",
            scopeKey: "xlsx_sheet_partial_coverage",
            originalValue: `${ws.sheetName}: ${scannedRows}/${ws.rowCount} rows`,
            normalizedValue: String(scannedRows),
            normalizedUnit: "rows",
            extractionStatus: "PARTIAL",
          })
        );
      }

      if (isHcrSheet) {
        hcrCoverageStatus = coverageStatus;
        if (endStationObservedRaw && observedLastGeometryRow !== null) {
          evidence.push(
            buildXlsxEvidence({
              candidateKey: `xlsx:${ws.id}:observed_end_station`,
              sourceRecordId: ws.id,
              sourceRevision: wb.ingestedAt ?? wb.updatedAt,
              sourceLocation: {
                sourceType: "XLSX",
                table: "xlsx_sheet_rows",
                recordId: ws.id,
                fileName: wb.fileName,
                worksheetId: ws.id,
                sheetName: ws.sheetName,
                rowNumber: observedLastGeometryRow,
                cellAddress: `K${observedLastGeometryRow}`,
                note: `coverageStatus=${coverageStatus} (${scannedRows}/${ws.rowCount} rows scanned)`,
              },
              domainCategory: "ALIGNMENT_CHAINAGE",
              scopeKey: "xlsx_hcr_observed_end_station",
              originalValue: endStationObservedRaw,
              normalizedValue:
                endStationObservedMeters !== null
                  ? String(endStationObservedMeters)
                  : null,
              normalizedUnit: endStationObservedMeters !== null ? "m" : null,
              extractionStatus: coverageStatus,
            })
          );
        }
      }
    }
  }

  return {
    evidence,
    identitySignals,
    sheetCoverages,
    totalFormulaErrorCells,
    hiddenSheetCount,
    recapHamRows,
    structureRows,
    technicalParams,
    hcrChainage: {
      startStationRaw,
      startStationMeters,
      endStationObservedRaw,
      endStationObservedMeters,
      observedLastGeometryRow,
      coverageStatus: hcrCoverageStatus,
      laneCount,
    },
  };
}
