import { stat } from "node:fs/promises";
import { Transform } from "node:stream";
import sax from "sax";
import yauzl from "yauzl";
import type { XlsxSheetVisibilityState } from "@/db/schema/xlsx";
import {
  XLSX_SECURITY_LIMITS,
  XlsxParseError,
  type PreflightWorksheetInfo,
  type XlsxPreflightResult,
} from "./types";

export interface ZipEntryIndex {
  zipFile: yauzl.ZipFile;
  entries: Map<string, yauzl.Entry>;
  entryCount: number;
  totalCompressedBytes: number;
  totalUncompressedBytes: number;
  compressionRatio: number;
  unsupportedFeatures: string[];
}

export function resolvePackageRelationshipTarget(
  baseDir: string,
  target: string,
  targetMode: string | undefined,
  relId: string
): string {
  if (targetMode && targetMode.toLowerCase() === "external") {
    throw new XlsxParseError(
      `External relationship '${relId}' ('${target}') is not permitted inside workbook relationships.`,
      "EXTERNAL_RELATIONSHIP_REJECTED"
    );
  }

  if (!target || target.trim().length === 0) {
    throw new XlsxParseError(
      `Empty relationship target for '${relId}'.`,
      "MALFORMED_XLSX"
    );
  }

  const norm = target.trim().replaceAll("\\", "/");
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(norm) || norm.startsWith("//")) {
    throw new XlsxParseError(
      `External or URI relationship target '${target}' is not permitted for '${relId}'.`,
      "EXTERNAL_RELATIONSHIP_REJECTED"
    );
  }

  const combined = norm.startsWith("/")
    ? norm.replace(/^\/+/, "")
    : baseDir
      ? `${baseDir}/${norm}`
      : norm;

  const stack: string[] = [];
  for (const seg of combined.split("/")) {
    if (seg === "" || seg === ".") {
      continue;
    }
    if (seg === "..") {
      if (stack.length === 0) {
        throw new XlsxParseError(
          `Relationship target '${target}' ('${relId}') escapes the ZIP package root.`,
          "RELATIONSHIP_TRAVERSAL_REJECTED"
        );
      }
      stack.pop();
    } else {
      stack.push(seg);
    }
  }

  if (stack.length === 0) {
    throw new XlsxParseError(
      `Relationship target '${target}' ('${relId}') resolved to an empty package path.`,
      "MALFORMED_XLSX"
    );
  }

  return stack.join("/");
}

/**
 * Opens a ZIP archive using yauzl (lazy central-directory scan) and enforces
 * entry count, single-entry size, total uncompressed size, and compression ratio.
 */
export async function openValidatedZipArchive(
  filePath: string
): Promise<{ fileSizeBytes: number; index: ZipEntryIndex }> {
  let fileStat: Awaited<ReturnType<typeof stat>>;
  try {
    fileStat = await stat(filePath);
  } catch {
    throw new XlsxParseError(
      `XLSX file not found: ${filePath}`,
      "FILE_NOT_FOUND"
    );
  }

  if (!fileStat.isFile()) {
    throw new XlsxParseError(
      `XLSX path is not a regular file: ${filePath}`,
      "MALFORMED_XLSX"
    );
  }
  if (fileStat.size === 0) {
    throw new XlsxParseError("XLSX file is empty (0 bytes).", "FILE_EMPTY");
  }
  if (fileStat.size > XLSX_SECURITY_LIMITS.maxFileSizeBytes) {
    throw new XlsxParseError(
      `XLSX file exceeds maximum allowed size of 50 MB (${fileStat.size} bytes).`,
      "FILE_TOO_LARGE"
    );
  }

  const zipFile = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    yauzl.open(
      filePath,
      { lazyEntries: true, autoClose: false, validateEntrySizes: true },
      (err, zf) => {
        if (err || !zf) {
          reject(
            new XlsxParseError(
              `Malformed XLSX/ZIP archive: ${err?.message ?? "unknown error"}`,
              "MALFORMED_XLSX"
            )
          );
          return;
        }
        resolve(zf);
      }
    );
  });

  const entries = new Map<string, yauzl.Entry>();
  let entryCount = 0;
  let totalCompressedBytes = 0;
  let totalUncompressedBytes = 0;
  const unsupportedSet = new Set<string>();

  try {
    await new Promise<void>((resolve, reject) => {
      zipFile.on("entry", (entry: yauzl.Entry) => {
        entryCount += 1;
        if (entryCount > XLSX_SECURITY_LIMITS.maxZipEntries) {
          reject(
            new XlsxParseError(
              `ZIP entry count (${entryCount}) exceeds limit of ${XLSX_SECURITY_LIMITS.maxZipEntries}.`,
              "TOO_MANY_ZIP_ENTRIES"
            )
          );
          return;
        }

        if (
          entry.uncompressedSize >
          XLSX_SECURITY_LIMITS.maxSingleEntryUncompressedBytes
        ) {
          reject(
            new XlsxParseError(
              `ZIP entry '${entry.fileName}' exceeds 100 MB uncompressed limit (${entry.uncompressedSize} bytes).`,
              "ENTRY_TOO_LARGE"
            )
          );
          return;
        }

        if (entry.compressedSize > 0) {
          const ratio = entry.uncompressedSize / entry.compressedSize;
          if (ratio > XLSX_SECURITY_LIMITS.maxCompressionRatio) {
            reject(
              new XlsxParseError(
                `ZIP entry '${entry.fileName}' compression ratio (${ratio.toFixed(1)}x) exceeds ${XLSX_SECURITY_LIMITS.maxCompressionRatio}x limit.`,
                "COMPRESSION_RATIO_EXCEEDED"
              )
            );
            return;
          }
        } else if (entry.uncompressedSize > 0) {
          reject(
            new XlsxParseError(
              `ZIP entry '${entry.fileName}' has 0 compressed bytes with non-zero uncompressed size.`,
              "COMPRESSION_RATIO_EXCEEDED"
            )
          );
          return;
        }

        totalCompressedBytes += entry.compressedSize;
        totalUncompressedBytes += entry.uncompressedSize;
        if (
          totalUncompressedBytes >
          XLSX_SECURITY_LIMITS.maxTotalUncompressedBytes
        ) {
          reject(
            new XlsxParseError(
              `Total uncompressed ZIP size exceeds 500 MB limit (${totalUncompressedBytes} bytes).`,
              "TOTAL_UNCOMPRESSED_TOO_LARGE"
            )
          );
          return;
        }

        const normName = entry.fileName.replaceAll("\\", "/");
        if (normName === "EncryptedPackage" || normName === "EncryptionInfo") {
          reject(
            new XlsxParseError(
              "Encrypted/password-protected Excel workbooks are not supported.",
              "UNSUPPORTED_XLSX"
            )
          );
          return;
        }
        if (normName.includes("vbaProject.bin")) {
          unsupportedSet.add("VBA_MACROS_IGNORED");
        } else if (normName.startsWith("xl/externalLinks/")) {
          unsupportedSet.add("EXTERNAL_WORKBOOK_LINKS_NOT_EVALUATED");
        } else if (normName.startsWith("xl/pivotTables/")) {
          unsupportedSet.add("PIVOT_TABLES_NOT_PARSED");
        }

        entries.set(normName, entry);
        zipFile.readEntry();
      });

      zipFile.on("end", () => resolve());
      zipFile.on("error", (err) =>
        reject(
          new XlsxParseError(
            `Malformed XLSX/ZIP archive: ${err.message}`,
            "MALFORMED_XLSX"
          )
        )
      );

      zipFile.readEntry();
    });
  } catch (error) {
    zipFile.close();
    throw error;
  }

  const compressionRatio =
    totalCompressedBytes > 0
      ? Number((totalUncompressedBytes / totalCompressedBytes).toFixed(2))
      : 0;
  if (compressionRatio > XLSX_SECURITY_LIMITS.maxCompressionRatio) {
    zipFile.close();
    throw new XlsxParseError(
      `Overall ZIP compression ratio (${compressionRatio}x) exceeds ${XLSX_SECURITY_LIMITS.maxCompressionRatio}x limit.`,
      "COMPRESSION_RATIO_EXCEEDED"
    );
  }

  return {
    fileSizeBytes: fileStat.size,
    index: {
      zipFile,
      entries,
      entryCount,
      totalCompressedBytes,
      totalUncompressedBytes,
      compressionRatio,
      unsupportedFeatures: [...unsupportedSet],
    },
  };
}

/**
 * Streams a single ZIP entry through a byte-limit guard and strict SAX parser,
 * immediately rejecting any DTD (`<!DOCTYPE`) or `<!ENTITY` declaration.
 */
export async function streamEntryWithSax(
  zipFile: yauzl.ZipFile,
  entry: yauzl.Entry,
  handlers: {
    onOpenTag?: (tag: sax.QualifiedTag | sax.Tag) => void;
    onText?: (text: string) => void;
    onCloseTag?: (tagName: string) => void;
  }
): Promise<void> {
  const readStream = await new Promise<NodeJS.ReadableStream>(
    (resolve, reject) => {
      zipFile.openReadStream(entry, (err, stream) => {
        if (err || !stream) {
          reject(
            new XlsxParseError(
              `Failed to open ZIP entry '${entry.fileName}': ${err?.message ?? "unknown error"}`,
              "MALFORMED_XLSX"
            )
          );
          return;
        }
        resolve(stream);
      });
    }
  );

  let bytesRead = 0;
  const byteGuard = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytesRead += chunk.byteLength;
      if (bytesRead > XLSX_SECURITY_LIMITS.maxSingleEntryUncompressedBytes) {
        callback(
          new XlsxParseError(
            `ZIP entry '${entry.fileName}' exceeded 100 MB decompressed byte limit during streaming.`,
            "ENTRY_TOO_LARGE"
          )
        );
        return;
      }
      callback(null, chunk);
    },
  });

  const saxStream = sax.createStream(true, {
    trim: false,
    normalize: false,
    lowercase: false,
  });

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      if ("destroy" in readStream && typeof readStream.destroy === "function") {
        readStream.destroy();
      }
      byteGuard.destroy();
      reject(err);
    };

    saxStream.on("doctype", () => {
      fail(
        new XlsxParseError(
          `DTD declaration detected in '${entry.fileName}'; DTD/XXE is prohibited.`,
          "DTD_OR_ENTITY_REJECTED"
        )
      );
    });

    saxStream.on("processinginstruction", (pi) => {
      if (pi.name.toLowerCase() === "entity" || /<!ENTITY/i.test(pi.body)) {
        fail(
          new XlsxParseError(
            `Entity declaration detected in '${entry.fileName}'; prohibited.`,
            "DTD_OR_ENTITY_REJECTED"
          )
        );
      }
    });

    if (handlers.onOpenTag) {
      saxStream.on("opentag", handlers.onOpenTag);
    }
    if (handlers.onText) {
      saxStream.on("text", handlers.onText);
    }
    if (handlers.onCloseTag) {
      saxStream.on("closetag", handlers.onCloseTag);
    }

    saxStream.on("error", (err) => {
      fail(
        new XlsxParseError(
          `Malformed XML in '${entry.fileName}': ${err.message}`,
          "MALFORMED_XLSX"
        )
      );
    });

    byteGuard.on("error", (err) => fail(err));
    readStream.on("error", (err) =>
      fail(
        new XlsxParseError(
          `ZIP stream error in '${entry.fileName}': ${err.message}`,
          "MALFORMED_XLSX"
        )
      )
    );

    saxStream.on("end", () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    });

    byteGuard.on("data", (chunk: Buffer) => {
      if (!settled) {
        saxStream.write(chunk);
      }
    });
    byteGuard.on("end", () => {
      if (!settled) {
        saxStream.end();
      }
    });

    readStream.pipe(byteGuard);
  });
}

function getAttr(
  attrs: Record<string, string | sax.QualifiedAttribute>,
  key: string
): string | undefined {
  const val = attrs[key];
  if (typeof val === "string") return val;
  if (val && typeof val === "object" && "value" in val) return val.value;
  return undefined;
}

export async function runXlsxPreflightFromIndex(
  fileSizeBytes: number,
  index: ZipEntryIndex
): Promise<XlsxPreflightResult> {
  const workbookEntry = index.entries.get("xl/workbook.xml");
  const relsEntry = index.entries.get("xl/_rels/workbook.xml.rels");

  if (!workbookEntry || !relsEntry) {
    throw new XlsxParseError(
      "Missing required OpenXML workbook structure (xl/workbook.xml or xl/_rels/workbook.xml.rels).",
      "MALFORMED_XLSX"
    );
  }

  // Validate ALL relationship entries in xl/_rels/workbook.xml.rels
  const relMap = new Map<
    string,
    { target: string; targetMode: string | undefined }
  >();
  await streamEntryWithSax(index.zipFile, relsEntry, {
    onOpenTag: (tag) => {
      if (tag.name === "Relationship" || tag.name.endsWith(":Relationship")) {
        const id = getAttr(tag.attributes, "Id");
        const target = getAttr(tag.attributes, "Target");
        const targetMode = getAttr(tag.attributes, "TargetMode");
        if (id && target !== undefined) {
          // Validate every relationship target for external/traversal violations
          const resolved = resolvePackageRelationshipTarget(
            "xl",
            target,
            targetMode,
            id
          );
          relMap.set(id, { target: resolved, targetMode });
        } else if (targetMode?.toLowerCase() === "external") {
          throw new XlsxParseError(
            `External relationship '${id ?? "unknown"}' is not permitted.`,
            "EXTERNAL_RELATIONSHIP_REJECTED"
          );
        }
      }
    },
  });

  const worksheets: PreflightWorksheetInfo[] = [];
  let hiddenSheetCount = 0;
  let veryHiddenSheetCount = 0;

  await streamEntryWithSax(index.zipFile, workbookEntry, {
    onOpenTag: (tag) => {
      if (tag.name === "sheet" || tag.name.endsWith(":sheet")) {
        const sheetName = getAttr(tag.attributes, "name");
        const rId =
          getAttr(tag.attributes, "r:id") ?? getAttr(tag.attributes, "id");
        const rawState = getAttr(tag.attributes, "state");

        if (sheetName === undefined || !rId) {
          throw new XlsxParseError(
            "Malformed <sheet> element in xl/workbook.xml.",
            "MALFORMED_XLSX"
          );
        }

        const visibilityState: XlsxSheetVisibilityState =
          rawState === "hidden"
            ? "hidden"
            : rawState === "veryHidden"
              ? "veryHidden"
              : "visible";
        if (visibilityState === "hidden") hiddenSheetCount += 1;
        else if (visibilityState === "veryHidden") veryHiddenSheetCount += 1;

        const rel = relMap.get(rId);
        if (!rel) {
          throw new XlsxParseError(
            `Worksheet '${sheetName}' relationship '${rId}' not found in xl/_rels/workbook.xml.rels.`,
            "MALFORMED_XLSX"
          );
        }

        if (!index.entries.has(rel.target)) {
          throw new XlsxParseError(
            `Worksheet '${sheetName}' target ZIP entry '${rel.target}' is missing.`,
            "MALFORMED_XLSX"
          );
        }

        worksheets.push({
          sheetIndex: worksheets.length + 1,
          sheetName,
          visibilityState,
          relationshipId: rId,
          targetXmlPath: rel.target,
        });
      }
    },
  });

  return {
    fileSizeBytes,
    zipEntryCount: index.entryCount,
    totalCompressedBytes: index.totalCompressedBytes,
    totalUncompressedBytes: index.totalUncompressedBytes,
    compressionRatio: index.compressionRatio,
    hasSharedStrings: index.entries.has("xl/sharedStrings.xml"),
    hasStyles: index.entries.has("xl/styles.xml"),
    worksheets,
    hiddenSheetCount,
    veryHiddenSheetCount,
    unsupportedFeatures: index.unsupportedFeatures,
  };
}

export async function runXlsxPreflight(
  filePath: string
): Promise<XlsxPreflightResult> {
  const { fileSizeBytes, index } = await openValidatedZipArchive(filePath);
  try {
    return await runXlsxPreflightFromIndex(fileSizeBytes, index);
  } finally {
    index.zipFile.close();
  }
}
