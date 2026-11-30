import { stat } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import sax from "sax";
import yauzl from "yauzl";
import {
  PPTX_SECURITY_LIMITS,
  PptxParseError,
  type PptxMediaInventoryItem,
  type PptxPreflightChartRel,
  type PptxPreflightMediaRel,
  type PptxPreflightResult,
  type PptxPreflightSlideInfo,
  type PptxSecurityLimits,
} from "./types";

export interface PptxZipEntryIndex {
  zipFile: yauzl.ZipFile;
  entries: Map<string, yauzl.Entry>;
  entryCount: number;
  totalCompressedBytes: number;
  totalUncompressedBytes: number;
  compressionRatio: number;
  hasVbaMacros: boolean;
  unsupportedParts: string[];
}

export interface PptxRelationshipRecord {
  id: string;
  type: string;
  target: string;
  targetMode?: string;
  resolvedPath: string;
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

/**
 * Normalizes a raw ZIP entry name and rejects path traversal, drive letters,
 * absolute paths, and null bytes.
 */
export function normalizeValidatedZipEntryName(rawName: string): string {
  if (!rawName || rawName.includes("\0")) {
    throw new PptxParseError(
      "ZIP entry name is empty or contains null bytes.",
      "ZIP_PATH_TRAVERSAL_REJECTED"
    );
  }

  const slashNormalized = rawName.replaceAll("\\", "/");
  if (
    slashNormalized.startsWith("/") ||
    /^[a-zA-Z]:/.test(slashNormalized)
  ) {
    throw new PptxParseError(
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
      throw new PptxParseError(
        `Path traversal segment '..' in ZIP entry '${rawName}' is prohibited.`,
        "ZIP_PATH_TRAVERSAL_REJECTED"
      );
    }
    cleanSegments.push(seg);
  }

  if (cleanSegments.length === 0) {
    throw new PptxParseError(
      `ZIP entry '${rawName}' normalized to an empty path.`,
      "ZIP_PATH_TRAVERSAL_REJECTED"
    );
  }

  return cleanSegments.join("/");
}

/**
 * Resolves an OOXML relationship target safely inside the PPTX ZIP package.
 * Rejects External TargetMode, URI schemes, and root-escaping traversal.
 */
export function resolvePptxRelationshipTarget(
  baseDir: string,
  target: string,
  targetMode: string | undefined,
  relId: string
): string {
  if (targetMode && targetMode.trim().toLowerCase() === "external") {
    throw new PptxParseError(
      `External relationship '${relId}' ('${target}') is prohibited.`,
      "EXTERNAL_RELATIONSHIP_REJECTED"
    );
  }

  if (!target || target.trim().length === 0) {
    throw new PptxParseError(
      `Empty relationship target for '${relId}'.`,
      "CORRUPTED_RELATIONSHIP"
    );
  }

  const norm = target.trim().replaceAll("\\", "/");
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(norm) || norm.startsWith("//")) {
    throw new PptxParseError(
      `External URI relationship target '${target}' is prohibited for '${relId}'.`,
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
        throw new PptxParseError(
          `Relationship target '${target}' ('${relId}') escapes the PPTX package root.`,
          "RELATIONSHIP_TRAVERSAL_REJECTED"
        );
      }
      stack.pop();
    } else {
      stack.push(seg);
    }
  }

  if (stack.length === 0) {
    throw new PptxParseError(
      `Relationship target '${target}' ('${relId}') resolved to an empty path.`,
      "CORRUPTED_RELATIONSHIP"
    );
  }

  return stack.join("/");
}

/**
 * Opens a PPTX ZIP archive using yauzl lazy central-directory scanning and
 * enforces file size, entry count, single/total uncompressed sizes, compression
 * ratio, duplicate paths, path traversal, and encrypted-entry rejection.
 */
export async function openValidatedPptxArchive(
  filePath: string,
  limits: PptxSecurityLimits = PPTX_SECURITY_LIMITS
): Promise<{ fileSizeBytes: number; index: PptxZipEntryIndex }> {
  let fileStat: Awaited<ReturnType<typeof stat>>;
  try {
    fileStat = await stat(filePath);
  } catch {
    throw new PptxParseError(
      "PPTX source file was not found or cannot be accessed.",
      "FILE_NOT_FOUND"
    );
  }

  if (!fileStat.isFile()) {
    throw new PptxParseError(
      "PPTX source path is not a regular file.",
      "MALFORMED_PPTX"
    );
  }
  if (fileStat.size === 0) {
    throw new PptxParseError("PPTX file is empty (0 bytes).", "FILE_EMPTY");
  }
  if (fileStat.size > limits.maxFileSizeBytes) {
    throw new PptxParseError(
      `PPTX file exceeds maximum allowed size (${fileStat.size} bytes > ${limits.maxFileSizeBytes} bytes).`,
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
            new PptxParseError(
              `Malformed PPTX/ZIP archive: ${err?.message ?? "unknown error"}`,
              "MALFORMED_PPTX"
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
  let hasVbaMacros = false;
  const unsupportedSet = new Set<string>();

  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (err: PptxParseError) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      zipFile.on("entry", (entry: yauzl.Entry) => {
        if (settled) return;

        // Skip directory entries for entry-count accounting or still validate name
        entryCount += 1;
        if (entryCount > limits.maxZipEntries) {
          fail(
            new PptxParseError(
              `ZIP entry count (${entryCount}) exceeds limit of ${limits.maxZipEntries}.`,
              "TOO_MANY_ZIP_ENTRIES"
            )
          );
          return;
        }

        // Bit 0 of generalPurposeBitFlag indicates traditional/AES ZIP encryption
        if ((entry.generalPurposeBitFlag & 0x1) !== 0) {
          fail(
            new PptxParseError(
              `Encrypted ZIP entry '${entry.fileName}' is not supported.`,
              "ENCRYPTED_ENTRY_REJECTED"
            )
          );
          return;
        }

        let normName: string;
        try {
          normName = normalizeValidatedZipEntryName(entry.fileName);
        } catch (err) {
          fail(
            err instanceof PptxParseError
              ? err
              : new PptxParseError("Invalid ZIP entry path.", "ZIP_PATH_TRAVERSAL_REJECTED")
          );
          return;
        }

        if (normName === "EncryptedPackage" || normName === "EncryptionInfo") {
          fail(
            new PptxParseError(
              "Encrypted/password-protected PPTX packages are not supported.",
              "ENCRYPTED_ENTRY_REJECTED"
            )
          );
          return;
        }

        if (entries.has(normName)) {
          fail(
            new PptxParseError(
              `Duplicate normalized ZIP entry path '${normName}' detected.`,
              "DUPLICATE_ZIP_ENTRY"
            )
          );
          return;
        }

        if (entry.uncompressedSize > limits.maxSingleEntryUncompressedBytes) {
          fail(
            new PptxParseError(
              `ZIP entry '${normName}' exceeds single-entry uncompressed limit (${entry.uncompressedSize} bytes).`,
              "ENTRY_TOO_LARGE"
            )
          );
          return;
        }

        if (entry.compressedSize > 0) {
          const entryRatio = entry.uncompressedSize / entry.compressedSize;
          if (entryRatio > limits.maxCompressionRatio) {
            fail(
              new PptxParseError(
                `ZIP entry '${normName}' compression ratio (${entryRatio.toFixed(1)}x) exceeds ${limits.maxCompressionRatio}x limit.`,
                "COMPRESSION_RATIO_EXCEEDED"
              )
            );
            return;
          }
        } else if (entry.uncompressedSize > 100_000) {
          fail(
            new PptxParseError(
              `ZIP entry '${normName}' reports 0 compressed bytes with ${entry.uncompressedSize} uncompressed bytes.`,
              "COMPRESSION_RATIO_EXCEEDED"
            )
          );
          return;
        }

        totalCompressedBytes += entry.compressedSize;
        totalUncompressedBytes += entry.uncompressedSize;
        if (totalUncompressedBytes > limits.maxTotalUncompressedBytes) {
          fail(
            new PptxParseError(
              `Total uncompressed PPTX size (${totalUncompressedBytes} bytes) exceeds limit.`,
              "TOTAL_UNCOMPRESSED_TOO_LARGE"
            )
          );
          return;
        }

        if (normName.endsWith("vbaProject.bin")) {
          hasVbaMacros = true;
          unsupportedSet.add(normName);
        } else if (
          normName.startsWith("ppt/embeddings/") ||
          normName.startsWith("ppt/activeX/")
        ) {
          unsupportedSet.add(normName);
        }

        entries.set(normName, entry);
        zipFile.readEntry();
      });

      zipFile.on("end", () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      zipFile.on("error", (err) => {
        const isTraversal = /invalid relative path|invalid.*path|absolute path/i.test(
          err.message
        );
        fail(
          new PptxParseError(
            `Malformed PPTX/ZIP archive: ${err.message}`,
            isTraversal ? "ZIP_PATH_TRAVERSAL_REJECTED" : "MALFORMED_PPTX"
          )
        );
      });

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
  if (compressionRatio > limits.maxCompressionRatio) {
    zipFile.close();
    throw new PptxParseError(
      `Overall ZIP compression ratio (${compressionRatio}x) exceeds ${limits.maxCompressionRatio}x limit.`,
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
      hasVbaMacros,
      unsupportedParts: [...unsupportedSet],
    },
  };
}

/**
 * Streams a single ZIP entry through a decompressed byte-limit guard and strict
 * SAX parser, rejecting DTD/ENTITY declarations and malformed XML.
 */
export async function streamPptxEntryWithSax(
  zipFile: yauzl.ZipFile,
  entry: yauzl.Entry,
  handlers: {
    onOpenTag?: (tag: sax.QualifiedTag | sax.Tag) => void;
    onText?: (text: string) => void;
    onCloseTag?: (tagName: string) => void;
  },
  limits: PptxSecurityLimits = PPTX_SECURITY_LIMITS
): Promise<void> {
  const readStream = await new Promise<NodeJS.ReadableStream>(
    (resolve, reject) => {
      zipFile.openReadStream(entry, (err, stream) => {
        if (err || !stream) {
          reject(
            new PptxParseError(
              `Failed to open ZIP entry '${entry.fileName}': ${err?.message ?? "unknown error"}`,
              "MALFORMED_PPTX"
            )
          );
          return;
        }
        resolve(stream);
      });
    }
  );

  let bytesRead = 0;
  let crc = 0xffffffff;
  const byteGuard = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytesRead += chunk.byteLength;
      if (bytesRead > limits.maxSingleEntryUncompressedBytes) {
        callback(
          new PptxParseError(
            `ZIP entry '${entry.fileName}' exceeded single-entry uncompressed byte limit during streaming.`,
            "ENTRY_TOO_LARGE"
          )
        );
        return;
      }
      for (let i = 0; i < chunk.length; i++) {
        crc = CRC32_TABLE[(crc ^ chunk[i]) & 0xff] ^ (crc >>> 8);
      }
      callback(null, chunk);
    },
    flush(callback) {
      const actualCrc32 = (crc ^ 0xffffffff) >>> 0;
      if (actualCrc32 !== entry.crc32) {
        callback(
          new PptxParseError(
            `CRC-32 mismatch in ZIP entry '${entry.fileName}' (expected ${entry.crc32}, computed ${actualCrc32}).`,
            "MALFORMED_PPTX"
          )
        );
        return;
      }
      callback();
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
      saxStream.removeAllListeners();
      if ("destroy" in readStream && typeof readStream.destroy === "function") {
        readStream.destroy();
      }
      byteGuard.destroy();
      reject(err);
    };

    const wrapHandler = <T>(fn?: (arg: T) => void) => {
      if (!fn) return undefined;
      return (arg: T) => {
        if (settled) return;
        try {
          fn(arg);
        } catch (err) {
          fail(err instanceof Error ? err : new Error(String(err)));
        }
      };
    };

    saxStream.on("doctype", () => {
      fail(
        new PptxParseError(
          `DTD declaration detected in '${entry.fileName}'; DTD/XXE is prohibited.`,
          "DTD_OR_ENTITY_REJECTED"
        )
      );
    });

    saxStream.on("processinginstruction", (pi) => {
      if (pi.name.toLowerCase() === "entity" || /<!ENTITY/i.test(pi.body)) {
        fail(
          new PptxParseError(
            `Entity declaration detected in '${entry.fileName}'; prohibited.`,
            "DTD_OR_ENTITY_REJECTED"
          )
        );
      }
    });

    const wrappedOpen = wrapHandler(handlers.onOpenTag);
    const wrappedText = wrapHandler(handlers.onText);
    const wrappedClose = wrapHandler(handlers.onCloseTag);
    if (wrappedOpen) saxStream.on("opentag", wrappedOpen);
    if (wrappedText) saxStream.on("text", wrappedText);
    if (wrappedClose) saxStream.on("closetag", wrappedClose);

    saxStream.on("error", (err) => {
      fail(
        new PptxParseError(
          `Malformed XML in '${entry.fileName}': ${err.message}`,
          "MALFORMED_PPTX"
        )
      );
    });

    byteGuard.on("error", (err) => fail(err));
    readStream.on("error", (err) =>
      fail(
        new PptxParseError(
          `ZIP stream error in '${entry.fileName}': ${err.message}`,
          "MALFORMED_PPTX"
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
      if (settled) return;
      try {
        saxStream.write(chunk);
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    });
    byteGuard.on("end", () => {
      if (settled) return;
      try {
        saxStream.end();
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    });

    readStream.pipe(byteGuard);
  });
}

async function parseRelationshipsPart(
  index: PptxZipEntryIndex,
  relsPath: string,
  baseDir: string,
  limits: PptxSecurityLimits
): Promise<Map<string, PptxRelationshipRecord>> {
  const relsEntry = index.entries.get(relsPath);
  const relMap = new Map<string, PptxRelationshipRecord>();
  if (!relsEntry) {
    return relMap;
  }

  await streamPptxEntryWithSax(
    index.zipFile,
    relsEntry,
    {
      onOpenTag(tag) {
        if (getLocalTagName(tag.name) !== "Relationship") return;
        const attrs = tag.attributes as Record<
          string,
          string | sax.QualifiedAttribute
        >;
        const id = getAttr(attrs, "Id") ?? "";
        const type = getAttr(attrs, "Type") ?? "";
        const target = getAttr(attrs, "Target") ?? "";
        const targetMode = getAttr(attrs, "TargetMode");

        if (!id) {
          throw new PptxParseError(
            `Relationship entry in '${relsPath}' is missing required Id attribute.`,
            "CORRUPTED_RELATIONSHIP"
          );
        }
        if (relMap.has(id)) {
          throw new PptxParseError(
            `Duplicate relationship Id '${id}' in '${relsPath}'.`,
            "CORRUPTED_RELATIONSHIP"
          );
        }

        if (
          type.endsWith("/hyperlink") &&
          targetMode?.trim().toLowerCase() === "external"
        ) {
          relMap.set(id, {
            id,
            type,
            target,
            targetMode,
            resolvedPath: "",
          });
          return;
        }

        const resolvedPath = resolvePptxRelationshipTarget(
          baseDir,
          target,
          targetMode,
          id
        );
        relMap.set(id, { id, type, target, targetMode, resolvedPath });
      },
    },
    limits
  );

  return relMap;
}

export async function runPptxPreflightFromIndex(
  fileSizeBytes: number,
  index: PptxZipEntryIndex,
  limits: PptxSecurityLimits = PPTX_SECURITY_LIMITS
): Promise<PptxPreflightResult> {
  const requiredEntries = [
    "[Content_Types].xml",
    "_rels/.rels",
    "ppt/presentation.xml",
    "ppt/_rels/presentation.xml.rels",
  ];
  for (const reqPath of requiredEntries) {
    if (!index.entries.has(reqPath)) {
      throw new PptxParseError(
        `Missing required PPTX package entry '${reqPath}'.`,
        "MISSING_REQUIRED_PART"
      );
    }
  }

  // Validate [Content_Types].xml & _rels/.rels XML safety
  await streamPptxEntryWithSax(
    index.zipFile,
    index.entries.get("[Content_Types].xml")!,
    {},
    limits
  );

  const rootRels = await parseRelationshipsPart(
    index,
    "_rels/.rels",
    "",
    limits
  );
  const hasOfficeDocRel = [...rootRels.values()].some(
    (r) =>
      r.type.endsWith("/officeDocument") &&
      r.resolvedPath === "ppt/presentation.xml"
  );
  if (!hasOfficeDocRel) {
    throw new PptxParseError(
      "Root relationships (_rels/.rels) do not reference ppt/presentation.xml.",
      "MISSING_REQUIRED_PART"
    );
  }

  const presRels = await parseRelationshipsPart(
    index,
    "ppt/_rels/presentation.xml.rels",
    "ppt",
    limits
  );

  const rawSlideRefs: Array<{ slideId: string; rId: string }> = [];
  let inPresentationSldIdLst = false;
  await streamPptxEntryWithSax(
    index.zipFile,
    index.entries.get("ppt/presentation.xml")!,
    {
      onOpenTag(tag) {
        if (tag.name === "p:sldIdLst" || tag.name === "sldIdLst") {
          inPresentationSldIdLst = true;
          return;
        }
        if (!inPresentationSldIdLst) return;
        if (getLocalTagName(tag.name) !== "sldId") return;
        const attrs = tag.attributes as Record<
          string,
          string | sax.QualifiedAttribute
        >;
        const slideId = getAttr(attrs, "id") ?? "";
        const rId = getAttr(attrs, "r:id") ?? "";
        if (!rId) {
          throw new PptxParseError(
            "Slide entry in presentation.xml is missing r:id.",
            "CORRUPTED_RELATIONSHIP"
          );
        }
        rawSlideRefs.push({ slideId, rId });
      },
      onCloseTag(tagName) {
        if (tagName === "p:sldIdLst" || tagName === "sldIdLst") {
          inPresentationSldIdLst = false;
        }
      },
    },
    limits
  );

  const slides: PptxPreflightSlideInfo[] = [];
  const warnings: string[] = [];
  let notesSlideCount = 0;
  let chartCount = 0;
  let diagramCount = 0;
  let oleObjectCount = 0;

  for (let i = 0; i < rawSlideRefs.length; i++) {
    const ref = rawSlideRefs[i];
    const rel = presRels.get(ref.rId);
    if (!rel) {
      throw new PptxParseError(
        `Presentation slide relationship '${ref.rId}' was not found in ppt/_rels/presentation.xml.rels.`,
        "CORRUPTED_RELATIONSHIP"
      );
    }
    if (!index.entries.has(rel.resolvedPath)) {
      throw new PptxParseError(
        `Slide XML part '${rel.resolvedPath}' referenced by '${ref.rId}' is missing from the PPTX package.`,
        "MISSING_REQUIRED_PART"
      );
    }

    const slideOrder = i + 1;
    const slideBaseDir = path.posix.dirname(rel.resolvedPath);
    const slideBaseName = path.posix.basename(rel.resolvedPath);
    const slideRelsPath = `${slideBaseDir}/_rels/${slideBaseName}.rels`;
    const slideRels = await parseRelationshipsPart(
      index,
      slideRelsPath,
      slideBaseDir,
      limits
    );

    let notesPartPath: string | null = null;
    const chartPartPaths: string[] = [];
    const chartRelationships: PptxPreflightChartRel[] = [];
    const mediaPartPaths: string[] = [];
    const mediaRelationships: PptxPreflightMediaRel[] = [];
    const diagramPartPaths: string[] = [];
    const oleObjectTargets: string[] = [];
    let hasExternalLinkWarning = false;

    for (const sRel of slideRels.values()) {
      if (
        sRel.type.endsWith("/hyperlink") &&
        sRel.targetMode?.trim().toLowerCase() === "external"
      ) {
        hasExternalLinkWarning = true;
      } else if (sRel.type.endsWith("/notesSlide")) {
        notesPartPath = sRel.resolvedPath;
        notesSlideCount += 1;
      } else if (sRel.type.endsWith("/chart")) {
        chartPartPaths.push(sRel.resolvedPath);
        chartRelationships.push({
          relationshipId: sRel.id,
          chartPartPath: sRel.resolvedPath,
        });
        chartCount += 1;
      } else if (
        sRel.type.endsWith("/image") ||
        sRel.type.endsWith("/video") ||
        sRel.type.endsWith("/audio")
      ) {
        const mediaKind = sRel.type.endsWith("/video")
          ? "VIDEO"
          : sRel.type.endsWith("/audio")
            ? "AUDIO"
            : "IMAGE";
        mediaPartPaths.push(sRel.resolvedPath);
        mediaRelationships.push({
          relationshipId: sRel.id,
          targetPartPath: sRel.resolvedPath,
          mediaKind,
        });
      } else if (sRel.type.endsWith("/diagramData")) {
        diagramPartPaths.push(sRel.resolvedPath);
        diagramCount += 1;
      } else if (sRel.type.endsWith("/oleObject")) {
        oleObjectTargets.push(sRel.resolvedPath);
        oleObjectCount += 1;
      }
    }

    slides.push({
      slideNumber: slideOrder,
      slideOrder,
      slideId: ref.slideId,
      relationshipId: ref.rId,
      slidePartPath: rel.resolvedPath,
      notesPartPath,
      chartPartPaths,
      chartRelationships,
      mediaPartPaths,
      mediaRelationships,
      diagramPartPaths,
      oleObjectTargets,
      hasExternalLinkWarning,
    });
  }

  // Validate all remaining .rels parts (slideMasters, slideLayouts, notesMasters, etc.)
  const checkedRels = new Set<string>([
    "_rels/.rels",
    "ppt/_rels/presentation.xml.rels",
    ...slides.map(
      (s) =>
        `${path.posix.dirname(s.slidePartPath)}/_rels/${path.posix.basename(s.slidePartPath)}.rels`
    ),
  ]);
  for (const partPath of index.entries.keys()) {
    if (!partPath.endsWith(".rels") || checkedRels.has(partPath)) continue;
    const relsDir = path.posix.dirname(partPath);
    const parentBaseDir = relsDir.endsWith("/_rels")
      ? relsDir.slice(0, -6)
      : relsDir === "_rels"
        ? ""
        : relsDir;
    await parseRelationshipsPart(index, partPath, parentBaseDir, limits);
  }

  let slideMasterCount = 0;
  let slideLayoutCount = 0;
  const mediaInventory: PptxMediaInventoryItem[] = [];

  for (const [partPath, entry] of index.entries.entries()) {
    if (
      partPath.startsWith("ppt/slideMasters/") &&
      partPath.endsWith(".xml")
    ) {
      slideMasterCount += 1;
    } else if (
      partPath.startsWith("ppt/slideLayouts/") &&
      partPath.endsWith(".xml")
    ) {
      slideLayoutCount += 1;
    } else if (partPath.startsWith("ppt/media/")) {
      mediaInventory.push({
        partPath,
        extension: path.posix.extname(partPath).toLowerCase(),
        compressedSizeBytes: entry.compressedSize,
        uncompressedSizeBytes: entry.uncompressedSize,
      });
    }
  }

  if (index.hasVbaMacros) {
    warnings.push("VBA macro project (vbaProject.bin) detected and ignored.");
  }
  if (oleObjectCount > 0) {
    warnings.push(
      `Detected ${oleObjectCount} embedded OLE object(s); embedded objects are never executed.`
    );
  }

  return {
    fileSizeBytes,
    zipEntryCount: index.entryCount,
    totalCompressedBytes: index.totalCompressedBytes,
    totalUncompressedBytes: index.totalUncompressedBytes,
    compressionRatio: index.compressionRatio,
    totalSlides: slides.length,
    hiddenSlidesDetected: 0,
    notesSlideCount,
    slideMasterCount,
    slideLayoutCount,
    mediaCount: mediaInventory.length,
    mediaInventory,
    chartCount,
    diagramCount,
    oleObjectCount,
    hasVbaMacros: index.hasVbaMacros,
    unsupportedParts: index.unsupportedParts,
    warnings,
    slides,
  };
}

export async function runPptxPreflight(
  filePath: string,
  limits: PptxSecurityLimits = PPTX_SECURITY_LIMITS
): Promise<PptxPreflightResult> {
  const { fileSizeBytes, index } = await openValidatedPptxArchive(
    filePath,
    limits
  );
  try {
    return await runPptxPreflightFromIndex(fileSizeBytes, index, limits);
  } finally {
    index.zipFile.close();
  }
}
