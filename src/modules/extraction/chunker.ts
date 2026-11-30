import type { PageRecord } from "@/db/schema/documents";
import type { ExtractedTable } from "@/modules/documents/pdf/table-extractor";

export interface PageChunkSegment {
  pageNumber: number;
  pageId: string;
  text: string;
}

export interface ExtractionChunk {
  chunkIndex: number;
  pageStart: number;
  pageEnd: number;
  charCount: number;
  segments: PageChunkSegment[];
  formattedPromptText: string;
}

export interface ChunkingResult {
  chunks: ExtractionChunk[];
  skippedPageNumbers: number[];
}

function formatTablesText(tablesJson: string | null): string {
  if (!tablesJson) return "";
  try {
    const tables = JSON.parse(tablesJson) as ExtractedTable[];
    if (!Array.isArray(tables) || tables.length === 0) return "";

    return tables
      .map((tbl) => {
        const headerLine = tbl.headers.join(" | ");
        const rowLines = tbl.rows.map((r) => r.join(" | ")).join("\n");
        return `[Table ${tbl.tableIndex}]\n${headerLine}\n${rowLines}`;
      })
      .join("\n\n");
  } catch {
    return "";
  }
}

function buildPagePromptText(page: PageRecord): string {
  const rawText = (page.rawText ?? "").trim();
  const tablesText = formatTablesText(page.tablesJson);
  if (!rawText && !tablesText) return "";

  if (tablesText && rawText) {
    return `${rawText}\n\n${tablesText}`.trim();
  }
  return rawText || tablesText;
}

function splitLongPageText(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) {
    return [text];
  }

  const parts: string[] = [];
  const lines = text.split("\n");
  let current = "";

  for (const line of lines) {
    if (line.length > maxChars) {
      if (current.trim().length > 0) {
        parts.push(current.trim());
        current = "";
      }
      for (let idx = 0; idx < line.length; idx += maxChars) {
        parts.push(line.slice(idx, idx + maxChars));
      }
      continue;
    }

    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length > maxChars) {
      parts.push(current.trim());
      current = line;
    } else {
      current = candidate;
    }
  }

  if (current.trim().length > 0) {
    parts.push(current.trim());
  }

  return parts;
}

export function buildExtractionChunks(
  orderedPages: PageRecord[],
  options: {
    maxPages: number;
    maxChars: number;
  }
): ChunkingResult {
  const skippedPageNumbers: number[] = [];
  const segments: PageChunkSegment[] = [];

  for (const page of orderedPages) {
    const pageText = buildPagePromptText(page);
    if (!pageText) {
      skippedPageNumbers.push(page.pageNumber);
      continue;
    }

    const parts = splitLongPageText(pageText, options.maxChars);
    for (const part of parts) {
      segments.push({
        pageNumber: page.pageNumber,
        pageId: page.id,
        text: part,
      });
    }
  }

  const chunks: ExtractionChunk[] = [];
  let currentSegments: PageChunkSegment[] = [];
  let currentChars = 0;

  const flushChunk = () => {
    if (currentSegments.length === 0) return;

    const distinctPages = new Set(currentSegments.map((s) => s.pageNumber));
    const pageNumbers = Array.from(distinctPages).sort((a, b) => a - b);
    const formattedPromptText = currentSegments
      .map((seg) => `--- PAGE ${seg.pageNumber} ---\n${seg.text}`)
      .join("\n\n");

    chunks.push({
      chunkIndex: chunks.length,
      pageStart: pageNumbers[0],
      pageEnd: pageNumbers[pageNumbers.length - 1],
      charCount: currentChars,
      segments: currentSegments,
      formattedPromptText,
    });

    currentSegments = [];
    currentChars = 0;
  };

  for (const segment of segments) {
    const nextPagesCount = new Set([
      ...currentSegments.map((s) => s.pageNumber),
      segment.pageNumber,
    ]).size;

    const exceedsPages =
      currentSegments.length > 0 && nextPagesCount > options.maxPages;
    const exceedsChars =
      currentSegments.length > 0 &&
      currentChars + segment.text.length > options.maxChars;

    if (exceedsPages || exceedsChars) {
      flushChunk();
    }

    currentSegments.push(segment);
    currentChars += segment.text.length;
  }

  flushChunk();

  return {
    chunks,
    skippedPageNumbers,
  };
}
