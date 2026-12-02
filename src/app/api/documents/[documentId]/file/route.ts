import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { formatZodErrors, jsonError } from "@/lib/api-response";
import { handleDocumentApiError } from "@/modules/documents/http-errors";
import { documentOwnershipQuerySchema } from "@/modules/documents/schemas";
import { openDocumentFileAccess } from "@/modules/documents/service";
import type { StorageRangeReader } from "@/modules/documents/storage/types";

const STREAM_CHUNK_BYTES = 256 * 1024;

type ParsedByteRange =
  | { kind: "valid"; start: number; end: number }
  | { kind: "invalid" };

function parseSingleByteRange(
  rangeHeader: string,
  totalBytes: number
): ParsedByteRange {
  if (!Number.isInteger(totalBytes) || totalBytes <= 0) {
    return { kind: "invalid" };
  }

  const trimmed = rangeHeader.trim();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) {
    return { kind: "invalid" };
  }

  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") {
    return { kind: "invalid" };
  }

  if (rawStart === "") {
    const suffixLength = Number(rawEnd);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return { kind: "invalid" };
    }
    const start = Math.max(0, totalBytes - suffixLength);
    return { kind: "valid", start, end: totalBytes - 1 };
  }

  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalBytes) {
    return { kind: "invalid" };
  }

  if (rawEnd === "") {
    return { kind: "valid", start, end: totalBytes - 1 };
  }

  const requestedEnd = Number(rawEnd);
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) {
    return { kind: "invalid" };
  }

  return {
    kind: "valid",
    start,
    end: Math.min(requestedEnd, totalBytes - 1),
  };
}

function createRangeReaderStream(
  rangeReader: StorageRangeReader,
  start: number,
  endInclusive: number
): ReadableStream<Uint8Array> {
  let cursor = start;
  let closed = false;

  const closeOnce = async () => {
    if (!closed) {
      closed = true;
      await rangeReader.close().catch(() => {});
    }
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (cursor > endInclusive) {
        await closeOnce();
        controller.close();
        return;
      }

      const nextEnd = Math.min(cursor + STREAM_CHUNK_BYTES, endInclusive + 1);
      try {
        const chunk = await rangeReader.readRange(cursor, nextEnd);
        cursor = nextEnd;
        if (chunk.byteLength > 0) {
          controller.enqueue(new Uint8Array(chunk));
        }
        if (cursor > endInclusive) {
          await closeOnce();
          controller.close();
        }
      } catch (error) {
        await closeOnce();
        controller.error(error);
      }
    },
    async cancel() {
      await closeOnce();
    },
  });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ documentId: string }> }
) {
  const { documentId } = await context.params;
  const url = new URL(request.url);
  const parsedQuery = documentOwnershipQuerySchema.safeParse({
    projectId: url.searchParams.get("projectId") ?? undefined,
  });

  if (!parsedQuery.success) {
    return jsonError(
      "Invalid query parameters.",
      400,
      formatZodErrors(parsedQuery.error)
    );
  }

  const download = url.searchParams.get("download") === "1";

  try {
    const access = await openDocumentFileAccess(documentId, {
      ...parsedQuery.data,
      download,
    });

    if (access.mode === "presigned-redirect") {
      return NextResponse.redirect(access.url, {
        status: 307,
        headers: {
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, no-store",
        },
      });
    }

    const { document, rangeReader } = access;
    const totalBytes = rangeReader.sizeBytes;
    const safeDispositionName = document.fileName.replace(/["\\\r\n]/g, "_");
    const dispositionType = download ? "attachment" : "inline";
    const rangeHeader = request.headers.get("range");

    if (rangeHeader !== null) {
      const parsedRange = parseSingleByteRange(rangeHeader, totalBytes);
      if (parsedRange.kind === "invalid") {
        await rangeReader.close().catch(() => {});
        return new NextResponse(null, {
          status: 416,
          headers: {
            "Content-Range": `bytes */${totalBytes}`,
            "Accept-Ranges": "bytes",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, no-store",
          },
        });
      }

      const contentLength = parsedRange.end - parsedRange.start + 1;
      const stream = createRangeReaderStream(
        rangeReader,
        parsedRange.start,
        parsedRange.end
      );

      return new NextResponse(stream, {
        status: 206,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Length": String(contentLength),
          "Content-Range": `bytes ${parsedRange.start}-${parsedRange.end}/${totalBytes}`,
          "Accept-Ranges": "bytes",
          "Content-Disposition": `${dispositionType}; filename="${safeDispositionName}"`,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, no-store",
        },
      });
    }

    if (totalBytes === 0) {
      await rangeReader.close().catch(() => {});
      return new NextResponse(new Uint8Array(0), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Length": "0",
          "Accept-Ranges": "bytes",
          "Content-Disposition": `${dispositionType}; filename="${safeDispositionName}"`,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, no-store",
        },
      });
    }

    const stream = createRangeReaderStream(rangeReader, 0, totalBytes - 1);
    return new NextResponse(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(totalBytes),
        "Accept-Ranges": "bytes",
        "Content-Disposition": `${dispositionType}; filename="${safeDispositionName}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    return handleDocumentApiError(error, "Failed to stream PDF document.");
  }
}
