import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { Transform } from "node:stream";
import sax from "sax";
import yauzl from "yauzl";
import {
  KMZ_SECURITY_LIMITS,
  KmzParseError,
  type KmzPreflightResult,
  type KmzSecurityLimits,
  type KmzZipEntryMeta,
} from "./types";

export interface KmzZipEntryIndex {
  zipFile: yauzl.ZipFile;
  entries: Map<string, yauzl.Entry>;
  kmlEntryPaths: string[];
  nonKmlEntryPaths: string[];
  entryMeta: KmzZipEntryMeta[];
  entryCount: number;
  totalCompressedBytes: number;
  totalUncompressedBytes: number;
  compressionRatio: number;
}

export interface SaxStreamHandlers {
  onOpenTag?: (
    tag: sax.QualifiedTag | sax.Tag,
    line: number,
    depth: number
  ) => void;
  onText?: (text: string) => void;
  onCloseTag?: (tagName: string, line: number) => void;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * Normalizes a raw ZIP entry name and rejects path traversal, drive letters,
 * absolute paths, and null bytes.
 */
export function normalizeValidatedZipEntryName(rawName: string): string {
  if (!rawName || rawName.includes("\0")) {
    throw new KmzParseError(
      "ZIP entry name is empty or contains null bytes.",
      "ZIP_PATH_TRAVERSAL_REJECTED"
    );
  }

  const slashNormalized = rawName.replaceAll("\\", "/");
  if (
    slashNormalized.startsWith("/") ||
    /^[a-zA-Z]:/.test(slashNormalized)
  ) {
    throw new KmzParseError(
      `Absolute or drive-letter ZIP entry path '${rawName}' is prohibited.`,
      "ZIP_PATH_TRAVERSAL_REJECTED"
    );
  }

  const segments = slashNormalized.split("/");
  const cleanSegments: string[] = [];
  for (const seg of segments) {
    if (seg === "" || seg === ".") {
      continue;
    }
    if (seg === "..") {
      throw new KmzParseError(
        `Path traversal segment '..' in ZIP entry '${rawName}' is prohibited.`,
        "ZIP_PATH_TRAVERSAL_REJECTED"
      );
    }
    cleanSegments.push(seg);
  }

  if (cleanSegments.length === 0) {
    throw new KmzParseError(
      `ZIP entry '${rawName}' normalized to an empty path.`,
      "ZIP_PATH_TRAVERSAL_REJECTED"
    );
  }

  return cleanSegments.join("/");
}

/**
 * Detects whether a source file is a PKZIP-based KMZ or standalone XML/KML
 * using actual magic bytes rather than trusting the file extension alone.
 */
export async function detectKmzOrKmlFormat(
  filePath: string,
  limits: KmzSecurityLimits = KMZ_SECURITY_LIMITS
): Promise<{ format: "KMZ" | "KML"; fileSizeBytes: number }> {
  let fileStat: Awaited<ReturnType<typeof stat>>;
  try {
    fileStat = await stat(filePath);
  } catch {
    throw new KmzParseError(
      `KMZ/KML file was not found: ${filePath}`,
      "FILE_NOT_FOUND"
    );
  }

  if (!fileStat.isFile()) {
    throw new KmzParseError(
      "Source path is not a regular file.",
      "FILE_NOT_FOUND"
    );
  }

  if (fileStat.size === 0) {
    throw new KmzParseError("Source KMZ/KML file is empty.", "FILE_EMPTY");
  }

  if (fileStat.size > limits.maxFileSizeBytes) {
    throw new KmzParseError(
      `Source file size (${fileStat.size} bytes) exceeds limit (${limits.maxFileSizeBytes} bytes).`,
      "FILE_TOO_LARGE"
    );
  }

  const handle = await open(filePath, "r");
  try {
    const buf = Buffer.alloc(64);
    const { bytesRead } = await handle.read(buf, 0, 64, 0);
    const header = buf.subarray(0, bytesRead);

    if (
      bytesRead >= 4 &&
      header[0] === 0x50 &&
      header[1] === 0x4b &&
      ((header[2] === 0x03 && header[3] === 0x04) ||
        (header[2] === 0x05 && header[3] === 0x06))
    ) {
      return { format: "KMZ", fileSizeBytes: fileStat.size };
    }

    const textStart = header
      .toString("utf8")
      .replace(/^\uFEFF/, "")
      .trimStart();
    if (textStart.startsWith("<?xml") || textStart.startsWith("<kml")) {
      return { format: "KML", fileSizeBytes: fileStat.size };
    }

    throw new KmzParseError(
      "Source file is neither a valid PKZIP (.kmz) archive nor an XML/KML document.",
      "UNSUPPORTED_FORMAT"
    );
  } finally {
    await handle.close();
  }
}

export async function openValidatedKmzArchive(
  filePath: string,
  fileSizeBytes: number,
  limits: KmzSecurityLimits = KMZ_SECURITY_LIMITS
): Promise<KmzZipEntryIndex> {
  const zipFile = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    yauzl.open(
      filePath,
      { lazyEntries: true, autoClose: false },
      (err, opened) => {
        if (err || !opened) {
          reject(
            new KmzParseError(
              `Failed to open KMZ archive: ${err?.message ?? "invalid ZIP"}`,
              "MALFORMED_KMZ"
            )
          );
          return;
        }
        resolve(opened);
      }
    );
  });

  const entries = new Map<string, yauzl.Entry>();
  const kmlEntryPaths: string[] = [];
  const nonKmlEntryPaths: string[] = [];
  const entryMeta: KmzZipEntryMeta[] = [];

  let entryCount = 0;
  let totalCompressedBytes = 0;
  let totalUncompressedBytes = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      zipFile.on("error", (err) => {
        fail(
          new KmzParseError(
            `Corrupted KMZ central directory: ${err.message}`,
            "MALFORMED_KMZ"
          )
        );
      });

      zipFile.on("end", () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      zipFile.on("entry", (entry: yauzl.Entry) => {
        try {
          entryCount += 1;
          if (entryCount > limits.maxZipEntries) {
            throw new KmzParseError(
              `KMZ archive exceeds maximum ZIP entry count (${limits.maxZipEntries}).`,
              "TOO_MANY_ZIP_ENTRIES"
            );
          }

          if ((entry.generalPurposeBitFlag & 0x01) !== 0) {
            throw new KmzParseError(
              `Encrypted ZIP entry '${entry.fileName}' is not permitted.`,
              "ENCRYPTED_ENTRY_REJECTED"
            );
          }

          const unixMode = (entry.externalFileAttributes >>> 16) & 0o170000;
          if (unixMode === 0o120000) {
            throw new KmzParseError(
              `Symlink ZIP entry '${entry.fileName}' is not permitted.`,
              "SYMLINK_ENTRY_REJECTED"
            );
          }

          const normalizedName = normalizeValidatedZipEntryName(entry.fileName);
          if (entries.has(normalizedName)) {
            throw new KmzParseError(
              `Duplicate ZIP entry '${normalizedName}' detected.`,
              "DUPLICATE_ZIP_ENTRY"
            );
          }

          if (entry.uncompressedSize > limits.maxSingleEntryUncompressedBytes) {
            throw new KmzParseError(
              `ZIP entry '${normalizedName}' exceeds maximum single-entry size (${limits.maxSingleEntryUncompressedBytes} bytes).`,
              "ENTRY_TOO_LARGE"
            );
          }

          totalCompressedBytes += entry.compressedSize;
          totalUncompressedBytes += entry.uncompressedSize;

          if (totalUncompressedBytes > limits.maxTotalUncompressedBytes) {
            throw new KmzParseError(
              `KMZ archive exceeds maximum total uncompressed size (${limits.maxTotalUncompressedBytes} bytes).`,
              "TOTAL_UNCOMPRESSED_TOO_LARGE"
            );
          }

          const entryRatio =
            entry.compressedSize > 0
              ? entry.uncompressedSize / entry.compressedSize
              : entry.uncompressedSize > 0
                ? Infinity
                : 1;
          if (entryRatio > limits.maxCompressionRatio) {
            throw new KmzParseError(
              `ZIP entry '${normalizedName}' compression ratio (${entryRatio.toFixed(1)}x) exceeds limit (${limits.maxCompressionRatio}x).`,
              "COMPRESSION_RATIO_EXCEEDED"
            );
          }

          entries.set(normalizedName, entry);
          const isDirectory = entry.fileName.endsWith("/");
          const isKml =
            !isDirectory && normalizedName.toLowerCase().endsWith(".kml");
          if (!isDirectory) {
            entryMeta.push({
              entryPath: normalizedName,
              compressedSizeBytes: entry.compressedSize,
              uncompressedSizeBytes: entry.uncompressedSize,
              compressionMethod: entry.compressionMethod,
              isKmlEntry: isKml,
            });
            if (isKml) {
              kmlEntryPaths.push(normalizedName);
            } else {
              nonKmlEntryPaths.push(normalizedName);
            }
          }

          zipFile.readEntry();
        } catch (err) {
          fail(err instanceof Error ? err : new Error(String(err)));
        }
      });

      zipFile.readEntry();
    });

    if (kmlEntryPaths.length === 0) {
      throw new KmzParseError(
        "KMZ archive does not contain any .kml entries.",
        "NO_KML_ENTRY_FOUND"
      );
    }

    const compressionRatio =
      totalCompressedBytes > 0
        ? Number((totalUncompressedBytes / totalCompressedBytes).toFixed(2))
        : 1;

    if (compressionRatio > limits.maxCompressionRatio) {
      throw new KmzParseError(
        `Aggregate KMZ compression ratio (${compressionRatio}x) exceeds limit (${limits.maxCompressionRatio}x).`,
        "COMPRESSION_RATIO_EXCEEDED"
      );
    }

    return {
      zipFile,
      entries,
      kmlEntryPaths,
      nonKmlEntryPaths,
      entryMeta,
      entryCount,
      totalCompressedBytes: totalCompressedBytes || fileSizeBytes,
      totalUncompressedBytes,
      compressionRatio,
    };
  } catch (err) {
    zipFile.close();
    throw err;
  }
}

async function streamXmlReadableWithSax(
  readStream: NodeJS.ReadableStream,
  entryLabel: string,
  expectedCrc32: number | null,
  compressedSize: number | null,
  handlers: SaxStreamHandlers,
  limits: KmzSecurityLimits
): Promise<number> {
  let bytesRead = 0;
  let crc = 0xffffffff;
  let headWindow = "";

  const byteGuard = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytesRead += chunk.byteLength;
      if (bytesRead > limits.maxSingleEntryUncompressedBytes) {
        callback(
          new KmzParseError(
            `KML entry '${entryLabel}' exceeded uncompressed byte limit during streaming.`,
            "ENTRY_TOO_LARGE"
          )
        );
        return;
      }

      if (compressedSize !== null && compressedSize > 0) {
        const liveRatio = bytesRead / compressedSize;
        if (liveRatio > limits.maxCompressionRatio) {
          callback(
            new KmzParseError(
              `KML entry '${entryLabel}' exceeded compression ratio limit during streaming.`,
              "COMPRESSION_RATIO_EXCEEDED"
            )
          );
          return;
        }
      }

      if (headWindow.length < 4096) {
        headWindow += chunk.toString("utf8", 0, Math.min(chunk.length, 4096));
        if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(headWindow)) {
          callback(
            new KmzParseError(
              `DTD or ENTITY declaration rejected in '${entryLabel}'.`,
              "DTD_OR_ENTITY_REJECTED"
            )
          );
          return;
        }
      }

      if (expectedCrc32 !== null) {
        for (let i = 0; i < chunk.length; i++) {
          crc = CRC32_TABLE[(crc ^ chunk[i]) & 0xff] ^ (crc >>> 8);
        }
      }
      callback(null, chunk);
    },
    flush(callback) {
      if (expectedCrc32 !== null) {
        const actualCrc32 = (crc ^ 0xffffffff) >>> 0;
        if (actualCrc32 !== expectedCrc32) {
          callback(
            new KmzParseError(
              `CRC-32 mismatch in ZIP entry '${entryLabel}' (expected ${expectedCrc32}, computed ${actualCrc32}).`,
              "MALFORMED_KMZ"
            )
          );
          return;
        }
      }
      callback();
    },
  });

  const saxStream = sax.createStream(true, {
    trim: false,
    normalize: false,
    xmlns: true,
  });

  let xmlDepth = 0;
  let currentTextBytes = 0;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      saxStream.removeAllListeners();
      if ("destroy" in readStream && typeof readStream.destroy === "function") {
        readStream.destroy();
      }
      byteGuard.destroy();
      reject(err);
    };

    saxStream.on("ondoctype", () => {
      fail(
        new KmzParseError(
          `DOCTYPE declaration rejected in '${entryLabel}'.`,
          "DTD_OR_ENTITY_REJECTED"
        )
      );
    });

    saxStream.on("opentag", (node) => {
      try {
        xmlDepth += 1;
        currentTextBytes = 0;
        if (xmlDepth > limits.maxXmlDepth) {
          throw new KmzParseError(
            `XML nesting depth exceeded ${limits.maxXmlDepth} in '${entryLabel}'.`,
            "XML_DEPTH_EXCEEDED"
          );
        }
        handlers.onOpenTag?.(
          node,
          saxStream._parser.line + 1,
          xmlDepth
        );
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    });

    const handleTextChunk = (text: string) => {
      try {
        currentTextBytes += Buffer.byteLength(text, "utf8");
        if (currentTextBytes > limits.maxTextNodeBytes) {
          throw new KmzParseError(
            `XML text node exceeded ${limits.maxTextNodeBytes} bytes in '${entryLabel}'.`,
            "TEXT_NODE_TOO_LARGE"
          );
        }
        handlers.onText?.(text);
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    };

    saxStream.on("text", handleTextChunk);
    saxStream.on("cdata", handleTextChunk);

    saxStream.on("closetag", (tagName) => {
      try {
        currentTextBytes = 0;
        handlers.onCloseTag?.(tagName, saxStream._parser.line + 1);
        xmlDepth = Math.max(0, xmlDepth - 1);
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    });

    saxStream.on("error", (err) => {
      fail(
        new KmzParseError(
          `Malformed XML in '${entryLabel}': ${err.message}`,
          "MALFORMED_KML"
        )
      );
    });

    saxStream.on("end", () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    });

    readStream.on("error", (err) => fail(err));
    byteGuard.on("error", (err) => fail(err));

    readStream.pipe(byteGuard).pipe(saxStream);
  });

  return bytesRead;
}

export async function streamKmzEntryWithSax(
  zipFile: yauzl.ZipFile,
  entry: yauzl.Entry,
  entryLabel: string,
  handlers: SaxStreamHandlers,
  limits: KmzSecurityLimits = KMZ_SECURITY_LIMITS
): Promise<number> {
  const readStream = await new Promise<NodeJS.ReadableStream>(
    (resolve, reject) => {
      zipFile.openReadStream(entry, (err, stream) => {
        if (err || !stream) {
          reject(
            new KmzParseError(
              `Failed to open ZIP entry '${entryLabel}': ${err?.message ?? "unknown error"}`,
              "MALFORMED_KMZ"
            )
          );
          return;
        }
        resolve(stream);
      });
    }
  );

  return streamXmlReadableWithSax(
    readStream,
    entryLabel,
    entry.crc32,
    entry.compressedSize,
    handlers,
    limits
  );
}

export async function streamStandaloneKmlWithSax(
  filePath: string,
  handlers: SaxStreamHandlers,
  limits: KmzSecurityLimits = KMZ_SECURITY_LIMITS
): Promise<number> {
  const readStream = createReadStream(filePath);
  return streamXmlReadableWithSax(
    readStream,
    filePath,
    null,
    null,
    handlers,
    limits
  );
}

export function buildPreflightResultFromIndex(
  fileSizeBytes: number,
  index: KmzZipEntryIndex
): KmzPreflightResult {
  const warnings: string[] = [];
  if (index.kmlEntryPaths.length > 1) {
    warnings.push(
      `KMZ archive contains ${index.kmlEntryPaths.length} KML files; all will be parsed in archive order.`
    );
  }
  if (index.nonKmlEntryPaths.length > 0) {
    warnings.push(
      `KMZ archive contains ${index.nonKmlEntryPaths.length} non-KML asset(s) (inventoried, not executed).`
    );
  }

  return {
    sourceFormat: "KMZ",
    fileSizeBytes,
    zipEntryCount: index.entryCount,
    totalCompressedBytes: index.totalCompressedBytes,
    totalUncompressedBytes: index.totalUncompressedBytes,
    compressionRatio: index.compressionRatio,
    kmlEntryPaths: [...index.kmlEntryPaths],
    nonKmlEntryPaths: [...index.nonKmlEntryPaths],
    entries: [...index.entryMeta],
    warnings,
  };
}
