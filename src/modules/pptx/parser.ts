import path from "node:path";
import type sax from "sax";
import type {
  PptxChartReference,
  PptxExtractedItem,
  PptxExtractedTable,
  PptxExtractionStatus,
  PptxMediaReference,
  PptxParsedPresentation,
  PptxPresentationMetadata,
  PptxSlideExtractionResult,
  PptxTableCell,
  PptxTableRow,
} from "./extraction-types";
import {
  openValidatedPptxArchive,
  runPptxPreflightFromIndex,
  streamPptxEntryWithSax,
  type PptxZipEntryIndex,
} from "./preflight";
import {
  PPTX_SECURITY_LIMITS,
  type PptxPreflightSlideInfo,
  type PptxSecurityLimits,
} from "./types";

function getAttr(
  attrs: Record<string, string | sax.QualifiedAttribute>,
  key: string
): string | undefined {
  const val = attrs[key];
  if (typeof val === "string") return val;
  if (val && typeof val === "object" && "value" in val) return val.value;
  return undefined;
}

function getLocalTagName(rawName: string): string {
  const idx = rawName.indexOf(":");
  return idx >= 0 ? rawName.slice(idx + 1) : rawName;
}

function inferMediaType(
  partPath: string
): "IMAGE" | "VIDEO" | "AUDIO" | "UNKNOWN" {
  const ext = path.posix.extname(partPath).toLowerCase();
  if (
    [".png", ".jpg", ".jpeg", ".gif", ".bmp", ".svg", ".webp", ".tif", ".tiff", ".emf", ".wmf"].includes(
      ext
    )
  ) {
    return "IMAGE";
  }
  if ([".mp4", ".mov", ".avi", ".wmv", ".mkv", ".webm"].includes(ext)) {
    return "VIDEO";
  }
  if ([".mp3", ".wav", ".m4a", ".ogg", ".wma"].includes(ext)) {
    return "AUDIO";
  }
  return "UNKNOWN";
}

async function parsePresentationMetadata(
  index: PptxZipEntryIndex,
  limits: PptxSecurityLimits
): Promise<PptxPresentationMetadata> {
  const metadata: PptxPresentationMetadata = {
    title: null,
    creator: null,
    lastModifiedBy: null,
    createdAt: null,
    modifiedAt: null,
    slideWidthEmu: null,
    slideHeightEmu: null,
  };

  const presEntry = index.entries.get("ppt/presentation.xml");
  if (presEntry) {
    await streamPptxEntryWithSax(
      index.zipFile,
      presEntry,
      {
        onOpenTag(tag) {
          if (getLocalTagName(tag.name) !== "sldSz") return;
          const attrs = tag.attributes as Record<
            string,
            string | sax.QualifiedAttribute
          >;
          const cx = Number(getAttr(attrs, "cx"));
          const cy = Number(getAttr(attrs, "cy"));
          if (Number.isFinite(cx) && cx > 0) metadata.slideWidthEmu = cx;
          if (Number.isFinite(cy) && cy > 0) metadata.slideHeightEmu = cy;
        },
      },
      limits
    );
  }

  const coreEntry = index.entries.get("docProps/core.xml");
  if (coreEntry) {
    let activeTag: string | null = null;
    let textBuf = "";
    await streamPptxEntryWithSax(
      index.zipFile,
      coreEntry,
      {
        onOpenTag(tag) {
          const local = getLocalTagName(tag.name);
          if (
            local === "title" ||
            local === "creator" ||
            local === "lastModifiedBy" ||
            local === "created" ||
            local === "modified"
          ) {
            activeTag = local;
            textBuf = "";
          }
        },
        onText(t) {
          if (activeTag) textBuf += t;
        },
        onCloseTag(tagName) {
          const local = getLocalTagName(tagName);
          if (activeTag && local === activeTag) {
            const val = textBuf.trim() || null;
            if (local === "title") metadata.title = val;
            else if (local === "creator") metadata.creator = val;
            else if (local === "lastModifiedBy") metadata.lastModifiedBy = val;
            else if (local === "created") metadata.createdAt = val;
            else if (local === "modified") metadata.modifiedAt = val;
            activeTag = null;
            textBuf = "";
          }
        },
      },
      limits
    );
  }

  return metadata;
}

async function parseChartPart(
  index: PptxZipEntryIndex,
  slideInfo: PptxPreflightSlideInfo,
  chartRel: {
    relationshipId: string;
    chartPartPath: string;
    shapeId: string | null;
    shapeName: string | null;
  },
  limits: PptxSecurityLimits
): Promise<PptxChartReference> {
  const { chartPartPath, relationshipId, shapeId, shapeName } = chartRel;
  const entry = index.entries.get(chartPartPath);
  if (!entry) {
    return {
      slideNumber: slideInfo.slideNumber,
      slideOrder: slideInfo.slideOrder,
      sourcePartPath: slideInfo.slidePartPath,
      relationshipId,
      chartPartPath,
      shapeId,
      shapeName,
      chartTitle: null,
      seriesNames: [],
      extractionStatus: "ERROR",
      warnings: [`Referenced chart part '${chartPartPath}' is missing.`],
    };
  }

  let inTitle = false;
  let inSer = false;
  let inCat = false;
  let inVal = false;
  let inTx = false;
  let inTextNode = false;
  let textBuf = "";
  const titleParts: string[] = [];
  const seriesNames: string[] = [];

  await streamPptxEntryWithSax(
    index.zipFile,
    entry,
    {
      onOpenTag(tag) {
        const local = getLocalTagName(tag.name);
        if (local === "title") inTitle = true;
        else if (local === "ser") inSer = true;
        else if (inSer && local === "cat") inCat = true;
        else if (inSer && local === "val") inVal = true;
        else if ((inTitle || (inSer && !inCat && !inVal)) && local === "tx") {
          inTx = true;
        } else if (
          ((inTitle && inTx) || (inSer && !inCat && !inVal && inTx)) &&
          (local === "t" || local === "v")
        ) {
          inTextNode = true;
          textBuf = "";
        }
      },
      onText(t) {
        if (inTextNode) textBuf += t;
      },
      onCloseTag(tagName) {
        const local = getLocalTagName(tagName);
        if (inTextNode && (local === "t" || local === "v")) {
          const val = textBuf.trim();
          if (val.length > 0) {
            if (inTitle && inTx) titleParts.push(val);
            else if (inSer && !inCat && !inVal && inTx) seriesNames.push(val);
          }
          inTextNode = false;
          textBuf = "";
        } else if (local === "tx") inTx = false;
        else if (local === "cat") inCat = false;
        else if (local === "val") inVal = false;
        else if (local === "ser") {
          inSer = false;
          inCat = false;
          inVal = false;
          inTx = false;
        } else if (local === "title") {
          inTitle = false;
          inTx = false;
        }
      },
    },
    limits
  );

  return {
    slideNumber: slideInfo.slideNumber,
    slideOrder: slideInfo.slideOrder,
    sourcePartPath: slideInfo.slidePartPath,
    relationshipId,
    chartPartPath,
    shapeId,
    shapeName,
    chartTitle: titleParts.length > 0 ? titleParts.join(" ") : null,
    seriesNames,
    extractionStatus: "EXTRACTED",
    warnings: [],
  };
}

async function parseNotesPart(
  index: PptxZipEntryIndex,
  notesPartPath: string,
  limits: PptxSecurityLimits
): Promise<string | null> {
  const entry = index.entries.get(notesPartPath);
  if (!entry) return null;

  const paragraphs: string[] = [];
  let inTxBody = false;
  let inParagraph = false;
  let inText = false;
  let currentParagraph = "";
  let currentText = "";

  await streamPptxEntryWithSax(
    index.zipFile,
    entry,
    {
      onOpenTag(tag) {
        const local = getLocalTagName(tag.name);
        if (local === "txBody") {
          inTxBody = true;
        } else if (inTxBody && local === "p") {
          inParagraph = true;
          currentParagraph = "";
        } else if (inParagraph && local === "t") {
          inText = true;
          currentText = "";
        } else if (inParagraph && local === "br") {
          currentParagraph += "\n";
        }
      },
      onText(t) {
        if (inText) currentText += t;
      },
      onCloseTag(tagName) {
        const local = getLocalTagName(tagName);
        if (inText && local === "t") {
          currentParagraph += currentText;
          inText = false;
          currentText = "";
        } else if (inParagraph && local === "p") {
          const trimmed = currentParagraph.trim();
          if (trimmed.length > 0) paragraphs.push(trimmed);
          inParagraph = false;
        } else if (local === "txBody") {
          inTxBody = false;
        }
      },
    },
    limits
  );

  const joined = paragraphs.join("\n").trim();
  return joined.length > 0 ? joined : null;
}

async function parseSingleSlide(
  index: PptxZipEntryIndex,
  slideInfo: PptxPreflightSlideInfo,
  options: {
    sourceDocumentId?: string;
    sourceFileHash?: string;
    limits: PptxSecurityLimits;
  }
): Promise<PptxSlideExtractionResult> {
  const slideEntry = index.entries.get(slideInfo.slidePartPath)!;
  const warnings: string[] = [];
  const items: PptxExtractedItem[] = [];
  const tables: PptxExtractedTable[] = [];
  const mediaReferences: PptxMediaReference[] = [];
  const unsupportedObjects: string[] = [];

  let isHidden = false;
  let slideTitle: string | null = null;

  // Shape context stack (handles grouped shapes <p:grpSp> cleanly)
  interface ShapeFrame {
    kind: "sp" | "pic" | "graphicFrame" | "grpSp";
    shapeId: string | null;
    shapeName: string | null;
    isTitlePlaceholder: boolean;
    paragraphs: string[];
  }
  const shapeStack: ShapeFrame[] = [];
  const shapeRefByRelId = new Map<
    string,
    { shapeId: string | null; shapeName: string | null }
  >();

  // Paragraph state inside <p:sp> (outside tables)
  let inTxBody = false;
  let inParagraph = false;
  let inTextRun = false;
  let currentParagraph = "";
  let currentRunText = "";

  // Table state inside <a:tbl>
  let inTable = false;
  let tableIndexCounter = 0;
  let currentTableRows: PptxTableRow[] = [];
  let currentRowCells: PptxTableCell[] = [];
  let inTableRow = false;
  let inTableCell = false;
  let cellParagraphs: string[] = [];
  let cellGridSpan = 1;
  let cellRowSpan = 1;
  let cellHMerge = false;
  let cellVMerge = false;
  let tableHasMergedCells = false;
  let tableShapeId: string | null = null;
  let tableShapeName: string | null = null;

  await streamPptxEntryWithSax(
    index.zipFile,
    slideEntry,
    {
      onOpenTag(tag) {
        const local = getLocalTagName(tag.name);
        const attrs = tag.attributes as Record<
          string,
          string | sax.QualifiedAttribute
        >;

        if (local === "sld") {
          const showAttr = getAttr(attrs, "show");
          if (showAttr === "0" || showAttr === "false") {
            isHidden = true;
          }
          return;
        }

        if (
          local === "sp" ||
          local === "pic" ||
          local === "graphicFrame" ||
          local === "grpSp"
        ) {
          shapeStack.push({
            kind: local,
            shapeId: null,
            shapeName: null,
            isTitlePlaceholder: false,
            paragraphs: [],
          });
          return;
        }

        const currentShape = shapeStack[shapeStack.length - 1];
        if (!currentShape) return;

        if (local === "cNvPr" && currentShape.shapeId === null) {
          currentShape.shapeId = getAttr(attrs, "id") ?? null;
          currentShape.shapeName = getAttr(attrs, "name") ?? null;
          return;
        }

        if (
          local === "blip" ||
          local === "chart" ||
          local === "videoFile" ||
          local === "audioFile"
        ) {
          const relId =
            getAttr(attrs, "r:embed") ??
            getAttr(attrs, "r:id") ??
            getAttr(attrs, "r:link");
          if (relId && !shapeRefByRelId.has(relId)) {
            shapeRefByRelId.set(relId, {
              shapeId: currentShape.shapeId,
              shapeName: currentShape.shapeName,
            });
          }
          return;
        }

        if (local === "ph") {
          const phType = (getAttr(attrs, "type") ?? "").toLowerCase();
          if (phType === "title" || phType === "ctrtitle") {
            currentShape.isTitlePlaceholder = true;
          }
          return;
        }

        if (local === "tbl") {
          inTable = true;
          currentTableRows = [];
          tableHasMergedCells = false;
          tableShapeId = currentShape.shapeId;
          tableShapeName = currentShape.shapeName;
          return;
        }

        if (inTable) {
          if (local === "tr") {
            inTableRow = true;
            currentRowCells = [];
          } else if (inTableRow && local === "tc") {
            inTableCell = true;
            cellParagraphs = [];
            cellGridSpan = Number(getAttr(attrs, "gridSpan") ?? "1") || 1;
            cellRowSpan = Number(getAttr(attrs, "rowSpan") ?? "1") || 1;
            const hMergeAttr = getAttr(attrs, "hMerge");
            const vMergeAttr = getAttr(attrs, "vMerge");
            cellHMerge = hMergeAttr === "1" || hMergeAttr === "true";
            cellVMerge = vMergeAttr === "1" || vMergeAttr === "true";
            if (cellGridSpan > 1 || cellRowSpan > 1 || cellHMerge || cellVMerge) {
              tableHasMergedCells = true;
            }
          } else if (inTableCell && local === "p") {
            inParagraph = true;
            currentParagraph = "";
          } else if (inTableCell && inParagraph && local === "t") {
            inTextRun = true;
            currentRunText = "";
          } else if (inTableCell && inParagraph && local === "br") {
            currentParagraph += "\n";
          }
          return;
        }

        if (local === "txBody") {
          inTxBody = true;
        } else if (inTxBody && local === "p") {
          inParagraph = true;
          currentParagraph = "";
        } else if (inTxBody && inParagraph && local === "t") {
          inTextRun = true;
          currentRunText = "";
        } else if (inTxBody && inParagraph && local === "br") {
          currentParagraph += "\n";
        }
      },

      onText(t) {
        if (inTextRun) {
          currentRunText += t;
        }
      },

      onCloseTag(tagName) {
        const local = getLocalTagName(tagName);

        if (inTable) {
          if (inTextRun && local === "t") {
            currentParagraph += currentRunText;
            inTextRun = false;
            currentRunText = "";
          } else if (inParagraph && local === "p") {
            cellParagraphs.push(currentParagraph.trim());
            inParagraph = false;
            currentParagraph = "";
          } else if (inTableCell && local === "tc") {
            const cellText = cellParagraphs.filter((p) => p.length > 0).join("\n");
            currentRowCells.push({
              rowIndex: currentTableRows.length,
              colIndex: currentRowCells.length,
              cellText,
              isEmpty: cellText.length === 0,
              gridSpan: cellGridSpan,
              rowSpan: cellRowSpan,
              hMerge: cellHMerge,
              vMerge: cellVMerge,
            });
            inTableCell = false;
          } else if (inTableRow && local === "tr") {
            currentTableRows.push({
              rowIndex: currentTableRows.length,
              cells: currentRowCells,
            });
            inTableRow = false;
          } else if (local === "tbl") {
            const colCounts = new Set(currentTableRows.map((r) => r.cells.length));
            const hasUnreconstructableMerge =
              tableHasMergedCells &&
              (colCounts.size > 1 ||
                currentTableRows.some((r) =>
                  r.cells.some(
                    (c) => (c.hMerge || c.vMerge) && c.gridSpan === 1 && c.rowSpan === 1
                  )
                ));
            const tableWarnings: string[] = [];
            let tableStatus: PptxExtractionStatus = "EXTRACTED";
            if (currentTableRows.length === 0) {
              tableStatus = "EMPTY";
            } else if (hasUnreconstructableMerge) {
              tableStatus = "NEEDS_REVIEW";
              tableWarnings.push(
                "Merged cells contain continuation/unreconciled spans; raw structural cells retained for review."
              );
            }

            const maxCols = currentTableRows.reduce(
              (m, r) => Math.max(m, r.cells.length),
              0
            );
            const tableIdx = tableIndexCounter++;
            tables.push({
              sourceDocumentId: options.sourceDocumentId,
              sourceFileHash: options.sourceFileHash,
              slideNumber: slideInfo.slideNumber,
              slideOrder: slideInfo.slideOrder,
              sourcePartPath: slideInfo.slidePartPath,
              tableIndex: tableIdx,
              shapeId: tableShapeId,
              shapeName: tableShapeName,
              rowCount: currentTableRows.length,
              colCount: maxCols,
              hasMergedCells: tableHasMergedCells,
              extractionStatus: tableStatus,
              warnings: tableWarnings,
              rows: currentTableRows,
            });

            items.push({
              sourceDocumentId: options.sourceDocumentId,
              sourceFileHash: options.sourceFileHash,
              slideNumber: slideInfo.slideNumber,
              slideOrder: slideInfo.slideOrder,
              sourcePartPath: slideInfo.slidePartPath,
              shapeId: tableShapeId,
              shapeName: tableShapeName,
              text: `[Table #${tableIdx + 1}: ${currentTableRows.length} rows x ${maxCols} cols]`,
              contentType: "TABLE",
              extractionStatus: tableStatus,
              warnings: tableWarnings,
            });

            inTable = false;
            inTableRow = false;
            inTableCell = false;
            inParagraph = false;
            inTextRun = false;
            currentParagraph = "";
            currentRunText = "";
          }
          return;
        }

        if (inTextRun && local === "t") {
          currentParagraph += currentRunText;
          inTextRun = false;
          currentRunText = "";
          return;
        }

        if (inParagraph && local === "p") {
          const currentShape = shapeStack[shapeStack.length - 1];
          const trimmed = currentParagraph.trim();
          if (currentShape && trimmed.length > 0) {
            currentShape.paragraphs.push(trimmed);
          }
          inParagraph = false;
          currentParagraph = "";
          return;
        }

        if (local === "txBody") {
          inTxBody = false;
          inParagraph = false;
          inTextRun = false;
          currentParagraph = "";
          currentRunText = "";
          return;
        }

        if (
          local === "sp" ||
          local === "pic" ||
          local === "graphicFrame" ||
          local === "grpSp"
        ) {
          const popped = shapeStack.pop();
          if (popped && popped.kind === "sp" && popped.paragraphs.length > 0) {
            const joinedText = popped.paragraphs.join("\n");
            if (popped.isTitlePlaceholder && slideTitle === null) {
              slideTitle = joinedText;
            }
            items.push({
              sourceDocumentId: options.sourceDocumentId,
              sourceFileHash: options.sourceFileHash,
              slideNumber: slideInfo.slideNumber,
              slideOrder: slideInfo.slideOrder,
              sourcePartPath: slideInfo.slidePartPath,
              shapeId: popped.shapeId,
              shapeName: popped.shapeName,
              text: joinedText,
              contentType: popped.isTitlePlaceholder
                ? "SLIDE_TITLE"
                : "SLIDE_TEXT",
              extractionStatus: "EXTRACTED",
              warnings: [],
            });
          }
        }
      },
    },
    options.limits
  );

  // Speaker notes (kept strictly separate from slide content)
  let notesText: string | null = null;
  if (slideInfo.notesPartPath) {
    notesText = await parseNotesPart(
      index,
      slideInfo.notesPartPath,
      options.limits
    );
    if (notesText) {
      items.push({
        sourceDocumentId: options.sourceDocumentId,
        sourceFileHash: options.sourceFileHash,
        slideNumber: slideInfo.slideNumber,
        slideOrder: slideInfo.slideOrder,
        sourcePartPath: slideInfo.notesPartPath,
        shapeId: null,
        shapeName: null,
        text: notesText,
        contentType: "SPEAKER_NOTE",
        extractionStatus: "EXTRACTED",
        warnings: [],
      });
    }
  }

  // Media references (metadata only; never claims OCR)
  const mediaRels =
    slideInfo.mediaRelationships.length > 0
      ? slideInfo.mediaRelationships
      : slideInfo.mediaPartPaths.map((p) => ({
          relationshipId: "",
          targetPartPath: p,
          mediaKind: inferMediaType(p) as "IMAGE" | "VIDEO" | "AUDIO",
        }));

  for (const mediaRel of mediaRels) {
    const shapeMeta = mediaRel.relationshipId
      ? shapeRefByRelId.get(mediaRel.relationshipId)
      : undefined;
    const mediaType = inferMediaType(mediaRel.targetPartPath);
    mediaReferences.push({
      slideNumber: slideInfo.slideNumber,
      slideOrder: slideInfo.slideOrder,
      sourcePartPath: slideInfo.slidePartPath,
      relationshipId: mediaRel.relationshipId,
      targetPartPath: mediaRel.targetPartPath,
      shapeId: shapeMeta?.shapeId ?? null,
      shapeName: shapeMeta?.shapeName ?? null,
      mediaType,
    });
    items.push({
      sourceDocumentId: options.sourceDocumentId,
      sourceFileHash: options.sourceFileHash,
      slideNumber: slideInfo.slideNumber,
      slideOrder: slideInfo.slideOrder,
      sourcePartPath: slideInfo.slidePartPath,
      shapeId: shapeMeta?.shapeId ?? null,
      shapeName: shapeMeta?.shapeName ?? null,
      text: mediaRel.targetPartPath,
      contentType: "MEDIA_REFERENCE",
      extractionStatus: "EXTRACTED",
      warnings: [],
    });
  }

  // Charts
  const chartReferences: PptxChartReference[] = [];
  const chartRels =
    slideInfo.chartRelationships.length > 0
      ? slideInfo.chartRelationships
      : slideInfo.chartPartPaths.map((p) => ({
          relationshipId: "",
          chartPartPath: p,
        }));

  for (const chartRel of chartRels) {
    const shapeMeta = chartRel.relationshipId
      ? shapeRefByRelId.get(chartRel.relationshipId)
      : undefined;
    const chartRef = await parseChartPart(
      index,
      slideInfo,
      {
        relationshipId: chartRel.relationshipId,
        chartPartPath: chartRel.chartPartPath,
        shapeId: shapeMeta?.shapeId ?? null,
        shapeName: shapeMeta?.shapeName ?? null,
      },
      options.limits
    );
    chartReferences.push(chartRef);
    items.push({
      sourceDocumentId: options.sourceDocumentId,
      sourceFileHash: options.sourceFileHash,
      slideNumber: slideInfo.slideNumber,
      slideOrder: slideInfo.slideOrder,
      sourcePartPath: chartRel.chartPartPath,
      shapeId: chartRef.shapeId,
      shapeName: chartRef.shapeName,
      text:
        chartRef.chartTitle ??
        (chartRef.seriesNames.length > 0
          ? `Chart series: ${chartRef.seriesNames.join(", ")}`
          : chartRel.chartPartPath),
      contentType: "CHART_REFERENCE",
      extractionStatus: chartRef.extractionStatus,
      warnings: chartRef.warnings,
    });
  }

  // Embedded OLE objects & SmartArt diagrams (unsupported / non-executable)
  for (const olePath of slideInfo.oleObjectTargets) {
    const msg = `Unsupported embedded OLE object (${olePath}); not executed.`;
    unsupportedObjects.push(olePath);
    warnings.push(msg);
    items.push({
      sourceDocumentId: options.sourceDocumentId,
      sourceFileHash: options.sourceFileHash,
      slideNumber: slideInfo.slideNumber,
      slideOrder: slideInfo.slideOrder,
      sourcePartPath: slideInfo.slidePartPath,
      shapeId: null,
      shapeName: null,
      text: olePath,
      contentType: "UNSUPPORTED_OBJECT",
      extractionStatus: "UNSUPPORTED",
      warnings: [msg],
    });
  }

  for (const diagramPath of slideInfo.diagramPartPaths) {
    const msg = `SmartArt/diagram part (${diagramPath}) detected; structured diagram layout requires manual review.`;
    unsupportedObjects.push(diagramPath);
    warnings.push(msg);
    items.push({
      sourceDocumentId: options.sourceDocumentId,
      sourceFileHash: options.sourceFileHash,
      slideNumber: slideInfo.slideNumber,
      slideOrder: slideInfo.slideOrder,
      sourcePartPath: slideInfo.slidePartPath,
      shapeId: null,
      shapeName: null,
      text: diagramPath,
      contentType: "UNSUPPORTED_OBJECT",
      extractionStatus: "NEEDS_REVIEW",
      warnings: [msg],
    });
  }

  let extractionStatus: PptxExtractionStatus = "EXTRACTED";
  if (items.length === 0 && tables.length === 0) {
    extractionStatus = "EMPTY";
  } else if (
    warnings.length > 0 ||
    tables.some((t) => t.extractionStatus === "NEEDS_REVIEW")
  ) {
    extractionStatus = "NEEDS_REVIEW";
  }

  return {
    slideNumber: slideInfo.slideNumber,
    slideOrder: slideInfo.slideOrder,
    slideId: slideInfo.slideId,
    sourcePartPath: slideInfo.slidePartPath,
    notesPartPath: slideInfo.notesPartPath,
    slideTitle,
    isHidden,
    extractionStatus,
    warnings,
    items,
    tables,
    notesText,
    mediaReferences,
    chartReferences,
    unsupportedObjects,
  };
}

export async function parsePptxPresentationStreaming(
  filePath: string,
  options?: {
    sourceDocumentId?: string;
    sourceFileHash?: string;
    limits?: PptxSecurityLimits;
    collectSlidesInMemory?: boolean;
    onSlide?: (slide: PptxSlideExtractionResult) => Promise<void> | void;
  }
): Promise<PptxParsedPresentation> {
  const limits = options?.limits ?? PPTX_SECURITY_LIMITS;
  const collectSlidesInMemory = options?.collectSlidesInMemory !== false;

  const { fileSizeBytes, index } = await openValidatedPptxArchive(
    filePath,
    limits
  );

  try {
    const preflight = await runPptxPreflightFromIndex(
      fileSizeBytes,
      index,
      limits
    );
    const metadata = await parsePresentationMetadata(index, limits);

    const slides: PptxSlideExtractionResult[] = [];
    let hiddenSlideCount = 0;
    let totalTables = 0;
    let totalExtractedItems = 0;
    const presentationWarnings = [...preflight.warnings];

    for (const slideInfo of preflight.slides) {
      const slideResult = await parseSingleSlide(index, slideInfo, {
        sourceDocumentId: options?.sourceDocumentId,
        sourceFileHash: options?.sourceFileHash,
        limits,
      });

      if (slideResult.isHidden) hiddenSlideCount += 1;
      totalTables += slideResult.tables.length;
      totalExtractedItems += slideResult.items.length;
      presentationWarnings.push(...slideResult.warnings);

      if (options?.onSlide) {
        await options.onSlide(slideResult);
      }
      if (collectSlidesInMemory) {
        slides.push(slideResult);
      }
    }

    preflight.hiddenSlidesDetected = hiddenSlideCount;

    return {
      preflight,
      metadata,
      totalSlides: preflight.totalSlides,
      hiddenSlideCount,
      totalTables,
      totalExtractedItems,
      slides,
      warnings: presentationWarnings,
    };
  } finally {
    index.zipFile.close();
  }
}
