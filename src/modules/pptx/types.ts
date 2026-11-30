export interface PptxSecurityLimits {
  maxFileSizeBytes: number;
  maxZipEntries: number;
  maxSingleEntryUncompressedBytes: number;
  maxTotalUncompressedBytes: number;
  maxCompressionRatio: number;
}

export const PPTX_SECURITY_LIMITS: PptxSecurityLimits = {
  maxFileSizeBytes: 50 * 1024 * 1024, // 50 MB
  maxZipEntries: 5_000,
  maxSingleEntryUncompressedBytes: 100 * 1024 * 1024, // 100 MB
  maxTotalUncompressedBytes: 500 * 1024 * 1024, // 500 MB
  maxCompressionRatio: 100,
};

export type PptxErrorCode =
  | "FILE_NOT_FOUND"
  | "FILE_EMPTY"
  | "FILE_TOO_LARGE"
  | "TOO_MANY_ZIP_ENTRIES"
  | "ENTRY_TOO_LARGE"
  | "TOTAL_UNCOMPRESSED_TOO_LARGE"
  | "COMPRESSION_RATIO_EXCEEDED"
  | "ZIP_PATH_TRAVERSAL_REJECTED"
  | "DUPLICATE_ZIP_ENTRY"
  | "ENCRYPTED_ENTRY_REJECTED"
  | "MISSING_REQUIRED_PART"
  | "EXTERNAL_RELATIONSHIP_REJECTED"
  | "RELATIONSHIP_TRAVERSAL_REJECTED"
  | "CORRUPTED_RELATIONSHIP"
  | "DTD_OR_ENTITY_REJECTED"
  | "MALFORMED_PPTX"
  | "UNSUPPORTED_PPTX";

export class PptxParseError extends Error {
  readonly code: PptxErrorCode;

  constructor(message: string, code: PptxErrorCode) {
    super(message);
    this.name = "PptxParseError";
    this.code = code;
  }
}

export interface PptxMediaInventoryItem {
  partPath: string;
  extension: string;
  compressedSizeBytes: number;
  uncompressedSizeBytes: number;
}

export interface PptxPreflightMediaRel {
  relationshipId: string;
  targetPartPath: string;
  mediaKind: "IMAGE" | "VIDEO" | "AUDIO";
}

export interface PptxPreflightChartRel {
  relationshipId: string;
  chartPartPath: string;
}

export interface PptxPreflightSlideInfo {
  slideNumber: number;
  slideOrder: number;
  slideId: string;
  relationshipId: string;
  slidePartPath: string;
  notesPartPath: string | null;
  chartPartPaths: string[];
  chartRelationships: PptxPreflightChartRel[];
  mediaPartPaths: string[];
  mediaRelationships: PptxPreflightMediaRel[];
  diagramPartPaths: string[];
  oleObjectTargets: string[];
  hasExternalLinkWarning: boolean;
}

export interface PptxPreflightResult {
  fileSizeBytes: number;
  zipEntryCount: number;
  totalCompressedBytes: number;
  totalUncompressedBytes: number;
  compressionRatio: number;
  totalSlides: number;
  hiddenSlidesDetected: number;
  notesSlideCount: number;
  slideMasterCount: number;
  slideLayoutCount: number;
  mediaCount: number;
  mediaInventory: PptxMediaInventoryItem[];
  chartCount: number;
  diagramCount: number;
  oleObjectCount: number;
  hasVbaMacros: boolean;
  unsupportedParts: string[];
  warnings: string[];
  slides: PptxPreflightSlideInfo[];
}
