export interface KmzSecurityLimits {
  maxFileSizeBytes: number;
  maxZipEntries: number;
  maxSingleEntryUncompressedBytes: number;
  maxTotalUncompressedBytes: number;
  maxCompressionRatio: number;
  maxXmlDepth: number;
  maxTextNodeBytes: number;
  maxCoordinatesPerFile: number;
}

export const KMZ_SECURITY_LIMITS: KmzSecurityLimits = {
  maxFileSizeBytes: 25 * 1024 * 1024, // 25 MB
  maxZipEntries: 1_000,
  maxSingleEntryUncompressedBytes: 50 * 1024 * 1024, // 50 MB
  maxTotalUncompressedBytes: 100 * 1024 * 1024, // 100 MB
  maxCompressionRatio: 100,
  maxXmlDepth: 64,
  maxTextNodeBytes: 10 * 1024 * 1024, // 10 MB
  maxCoordinatesPerFile: 2_000_000,
};

export type KmzErrorCode =
  | "FILE_NOT_FOUND"
  | "FILE_EMPTY"
  | "FILE_TOO_LARGE"
  | "TOO_MANY_ZIP_ENTRIES"
  | "ENTRY_TOO_LARGE"
  | "TOTAL_UNCOMPRESSED_TOO_LARGE"
  | "COMPRESSION_RATIO_EXCEEDED"
  | "ZIP_PATH_TRAVERSAL_REJECTED"
  | "SYMLINK_ENTRY_REJECTED"
  | "DUPLICATE_ZIP_ENTRY"
  | "ENCRYPTED_ENTRY_REJECTED"
  | "NO_KML_ENTRY_FOUND"
  | "DTD_OR_ENTITY_REJECTED"
  | "XML_DEPTH_EXCEEDED"
  | "TEXT_NODE_TOO_LARGE"
  | "COORDINATE_LIMIT_EXCEEDED"
  | "MALFORMED_KMZ"
  | "MALFORMED_KML"
  | "UNSUPPORTED_FORMAT";

export class KmzParseError extends Error {
  readonly code: KmzErrorCode;

  constructor(message: string, code: KmzErrorCode) {
    super(message);
    this.name = "KmzParseError";
    this.code = code;
  }
}

export interface KmzZipEntryMeta {
  entryPath: string;
  compressedSizeBytes: number;
  uncompressedSizeBytes: number;
  compressionMethod: number;
  isKmlEntry: boolean;
}

export interface KmzPreflightResult {
  sourceFormat: "KMZ" | "KML";
  fileSizeBytes: number;
  zipEntryCount: number;
  totalCompressedBytes: number;
  totalUncompressedBytes: number;
  compressionRatio: number;
  kmlEntryPaths: string[];
  nonKmlEntryPaths: string[];
  entries: KmzZipEntryMeta[];
  warnings: string[];
}
