export interface PositionedTextRun {
  str: string;
  x: number;
  y: number;
  width: number;
}

export interface ExtractedTable {
  tableIndex: number;
  rowCount: number;
  columnCount: number;
  headers: string[];
  rows: string[][];
}

interface TextCell {
  xStart: number;
  xEnd: number;
  xCenter: number;
  text: string;
}

interface TextLine {
  y: number;
  cells: TextCell[];
  fullText: string;
}

const Y_LINE_TOLERANCE = 3.5;
const CELL_GAP_THRESHOLD = 11;
const COLUMN_ALIGN_TOLERANCE = 28;

export function buildLinesAndText(runs: PositionedTextRun[]): {
  lines: TextLine[];
  text: string;
} {
  const nonEmpty = runs
    .filter((run) => run.str.trim().length > 0)
    .sort((a, b) => {
      const yBucketA = Math.round(a.y / Y_LINE_TOLERANCE);
      const yBucketB = Math.round(b.y / Y_LINE_TOLERANCE);
      if (yBucketA !== yBucketB) {
        return yBucketB - yBucketA;
      }
      if (a.y !== b.y) {
        return b.y - a.y;
      }
      return a.x - b.x;
    });

  if (nonEmpty.length === 0) {
    return { lines: [], text: "" };
  }

  const rawGroups: PositionedTextRun[][] = [];
  for (const run of nonEmpty) {
    const lastGroup = rawGroups[rawGroups.length - 1];
    if (lastGroup && Math.abs(lastGroup[0].y - run.y) <= Y_LINE_TOLERANCE) {
      lastGroup.push(run);
    } else {
      rawGroups.push([run]);
    }
  }

  const lines: TextLine[] = rawGroups.map((group) => {
    const sorted = [...group].sort((a, b) => a.x - b.x);
    const cellBuilders: Array<{
      xStart: number;
      xEnd: number;
      xCenter: number;
      textParts: string[];
    }> = [];

    for (const run of sorted) {
      const cleaned = run.str.replace(/\s+/g, " ").trim();
      if (!cleaned) continue;

      const runWidth = Math.max(run.width, cleaned.length * 3);
      const prev = cellBuilders[cellBuilders.length - 1];

      if (prev && run.x - prev.xEnd <= CELL_GAP_THRESHOLD) {
        prev.textParts.push(cleaned);
        prev.xEnd = Math.max(prev.xEnd, run.x + runWidth);
        prev.xCenter = (prev.xStart + prev.xEnd) / 2;
      } else {
        const xEnd = run.x + runWidth;
        cellBuilders.push({
          xStart: run.x,
          xEnd,
          xCenter: (run.x + xEnd) / 2,
          textParts: [cleaned],
        });
      }
    }

    const cells: TextCell[] = cellBuilders.map((cell) => ({
      xStart: cell.xStart,
      xEnd: cell.xEnd,
      xCenter: cell.xCenter,
      text: cell.textParts.join(" "),
    }));

    const avgY =
      sorted.reduce((sum, item) => sum + item.y, 0) / sorted.length;

    return {
      y: avgY,
      cells,
      fullText: cells.map((c) => c.text).join("  ").trim(),
    };
  });

  const text = lines
    .map((line) => line.fullText)
    .filter((line) => line.length > 0)
    .join("\n")
    .trim();

  return { lines, text };
}

function findColumnAnchors(lines: TextLine[]): number[] {
  const anchors: number[] = [];

  for (const line of lines) {
    for (const cell of line.cells) {
      const existingIndex = anchors.findIndex(
        (anchor) => Math.abs(anchor - cell.xStart) <= COLUMN_ALIGN_TOLERANCE
      );
      if (existingIndex === -1) {
        anchors.push(cell.xStart);
      }
    }
  }

  return anchors.sort((a, b) => a - b);
}

function mapLineToColumns(cells: TextCell[], anchors: number[]): string[] {
  const row = new Array<string>(anchors.length).fill("");

  for (const cell of cells) {
    let bestIdx = 0;
    let bestDist = Infinity;

    for (let i = 0; i < anchors.length; i++) {
      const dist = Math.abs(anchors[i] - cell.xStart);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }

    row[bestIdx] = row[bestIdx]
      ? `${row[bestIdx]} ${cell.text}`.trim()
      : cell.text;
  }

  return row;
}

export function extractTablesFromLines(lines: TextLine[]): ExtractedTable[] {
  const tables: ExtractedTable[] = [];
  let cursor = 0;

  while (cursor < lines.length) {
    if (lines[cursor].cells.length < 2) {
      cursor += 1;
      continue;
    }

    const blockStart = cursor;
    while (cursor < lines.length && lines[cursor].cells.length >= 2) {
      cursor += 1;
    }

    const candidateBlock = lines.slice(blockStart, cursor);
    if (candidateBlock.length < 2) {
      continue;
    }

    const anchors = findColumnAnchors(candidateBlock);
    if (anchors.length < 2 || anchors.length > 15) {
      continue;
    }

    const mappedRows = candidateBlock.map((line) =>
      mapLineToColumns(line.cells, anchors)
    );

    const nonEmptyColIndices = anchors
      .map((_, colIdx) => colIdx)
      .filter((colIdx) =>
        mappedRows.some((row) => row[colIdx].trim().length > 0)
      );

    if (nonEmptyColIndices.length < 2) {
      continue;
    }

    const compacted = mappedRows.map((row) =>
      nonEmptyColIndices.map((idx) => row[idx])
    );

    const [headers, ...dataRows] = compacted;
    if (dataRows.length === 0) {
      continue;
    }

    tables.push({
      tableIndex: tables.length + 1,
      rowCount: dataRows.length,
      columnCount: headers.length,
      headers,
      rows: dataRows,
    });
  }

  return tables;
}

export function extractSectionHeading(lines: TextLine[]): string | null {
  for (const line of lines.slice(0, 5)) {
    const candidate = line.fullText.trim();
    if (candidate.length < 3 || candidate.length > 140) {
      continue;
    }
    if (
      /^(chapter|section|annexure|appendix|volume|part|boq|table)\b/i.test(
        candidate
      ) ||
      /^\d+(\.\d+){0,2}\s+[A-Z]/.test(candidate) ||
      line.cells.length === 1
    ) {
      return candidate;
    }
  }
  return null;
}
