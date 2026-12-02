import { createHash } from "node:crypto";
import path from "node:path";

const ALLOWED_PDF_MIME_TYPES = new Set([
  "application/pdf",
  "application/x-pdf",
  "application/acrobat",
  "application/octet-stream",
  "",
]);

export class DocumentValidationError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 400, code = "INVALID_FILE") {
    super(message);
    this.name = "DocumentValidationError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function sanitizeFilename(rawFilename: string): string {
  if (!rawFilename || rawFilename.includes("\0")) {
    throw new DocumentValidationError(
      "Invalid filename: filename is empty or contains null bytes.",
      400,
      "UNSAFE_FILENAME"
    );
  }

  // Strip both Windows and POSIX directory paths to prevent path traversal.
  const basePosix = path.posix.basename(rawFilename.replaceAll("\\", "/"));
  const baseName = path.win32.basename(basePosix).trim();

  if (
    !baseName ||
    baseName === "." ||
    baseName === ".." ||
    baseName.includes("..")
  ) {
    throw new DocumentValidationError(
      "Unsafe filename: path traversal sequences are not permitted.",
      400,
      "UNSAFE_FILENAME"
    );
  }

  const cleaned = baseName
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, "_")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) {
    throw new DocumentValidationError(
      "Filename contains no valid characters.",
      400,
      "UNSAFE_FILENAME"
    );
  }

  return cleaned.slice(0, 180);
}

export function deriveDocumentTitle(
  safeFilename: string,
  explicitTitle?: string | null
): string {
  if (explicitTitle && explicitTitle.trim().length > 0) {
    return explicitTitle.trim().slice(0, 200);
  }
  const stem = safeFilename.replace(/\.pdf$/i, "").trim();
  return (stem.length > 0 ? stem : safeFilename).slice(0, 200);
}

export interface ValidatedPdfUpload {
  safeFileName: string;
  title: string;
  mimeType: "application/pdf";
  fileSizeBytes: number;
  sha256Checksum: string;
  buffer: Buffer;
}

export function validatePdfUploadMetadata(params: {
  rawFileName: string;
  declaredMimeType: string;
  fileSizeBytes: number;
  maxUploadSizeBytes: number;
  explicitTitle?: string | null;
}): {
  safeFileName: string;
  title: string;
  mimeType: "application/pdf";
  fileSizeBytes: number;
} {
  const safeFileName = sanitizeFilename(params.rawFileName);
  const normalizedMime = params.declaredMimeType.trim().toLowerCase();

  if (!ALLOWED_PDF_MIME_TYPES.has(normalizedMime)) {
    throw new DocumentValidationError(
      `Unsupported MIME type "${params.declaredMimeType}" for "${safeFileName}". Only PDF documents are accepted.`,
      415,
      "UNSUPPORTED_MEDIA_TYPE"
    );
  }

  if (params.fileSizeBytes <= 0) {
    throw new DocumentValidationError(
      `File "${safeFileName}" is empty (0 bytes).`,
      400,
      "EMPTY_FILE"
    );
  }

  if (params.fileSizeBytes > params.maxUploadSizeBytes) {
    const maxMb = (params.maxUploadSizeBytes / (1024 * 1024)).toFixed(1);
    throw new DocumentValidationError(
      `File "${safeFileName}" exceeds the configured upload limit of ${maxMb} MB (${params.maxUploadSizeBytes} bytes).`,
      413,
      "FILE_TOO_LARGE"
    );
  }

  return {
    safeFileName,
    title: deriveDocumentTitle(safeFileName, params.explicitTitle),
    mimeType: "application/pdf",
    fileSizeBytes: params.fileSizeBytes,
  };
}

export function assertPdfMagicSignature(
  headerBytes: Uint8Array,
  safeFileName: string
): void {
  const headerSlice = Buffer.from(
    headerBytes.subarray(0, Math.min(1024, headerBytes.byteLength))
  ).toString("latin1");
  const trimmedHeader = headerSlice.replace(/^\uFEFF/, "").trimStart();

  if (!trimmedHeader.startsWith("%PDF-")) {
    throw new DocumentValidationError(
      `File "${safeFileName}" does not have a valid PDF signature (%PDF-).`,
      415,
      "INVALID_PDF_SIGNATURE"
    );
  }
}

export function validatePdfUpload(params: {
  rawFileName: string;
  declaredMimeType: string;
  buffer: Buffer;
  maxUploadSizeBytes: number;
  explicitTitle?: string | null;
}): ValidatedPdfUpload {
  const meta = validatePdfUploadMetadata({
    rawFileName: params.rawFileName,
    declaredMimeType: params.declaredMimeType,
    fileSizeBytes: params.buffer.byteLength,
    maxUploadSizeBytes: params.maxUploadSizeBytes,
    explicitTitle: params.explicitTitle,
  });

  // Verify actual PDF magic signature rather than trusting file extension.
  assertPdfMagicSignature(params.buffer, meta.safeFileName);

  const tailOffset = Math.max(0, params.buffer.byteLength - 2048);
  const tailSlice = params.buffer.subarray(tailOffset).toString("latin1");
  if (!tailSlice.includes("%%EOF")) {
    throw new DocumentValidationError(
      `File "${meta.safeFileName}" appears corrupted or truncated (missing %%EOF trailer).`,
      400,
      "CORRUPTED_PDF"
    );
  }

  const sha256Checksum = createHash("sha256")
    .update(params.buffer)
    .digest("hex");

  return {
    ...meta,
    sha256Checksum,
    buffer: params.buffer,
  };
}
