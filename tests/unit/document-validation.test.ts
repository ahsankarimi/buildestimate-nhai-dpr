import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LocalFileStorage,
  StoragePathError,
} from "@/modules/documents/storage/local-storage";
import {
  DocumentValidationError,
  sanitizeFilename,
  validatePdfUpload,
} from "@/modules/documents/validation";
import {
  createEmptyBuffer,
  createInvalidFileTypeBuffer,
  createOversizedPdfBuffer,
  createTruncatedCorruptedPdf,
} from "../fixtures/pdf-fixtures";

describe("Document Upload Validation & Storage Guards", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sanitizes filenames and blocks path traversal attempts", () => {
    expect(sanitizeFilename("../../../etc/passwd.pdf")).toBe("passwd.pdf");
    expect(sanitizeFilename("C:\\Users\\test\\NH44:DPR?.pdf")).toBe(
      "NH44_DPR_.pdf"
    );
    expect(() => sanitizeFilename("..")).toThrow(DocumentValidationError);
    expect(() => sanitizeFilename("bad\0name.pdf")).toThrow(
      DocumentValidationError
    );
  });

  it("rejects empty, oversized, non-PDF magic bytes, and truncated PDFs", () => {
    const limit = 100 * 1024;

    expect(() =>
      validatePdfUpload({
        rawFileName: "empty.pdf",
        declaredMimeType: "application/pdf",
        buffer: createEmptyBuffer(),
        maxUploadSizeBytes: limit,
      })
    ).toThrow(/empty/i);

    expect(() =>
      validatePdfUpload({
        rawFileName: "huge.pdf",
        declaredMimeType: "application/pdf",
        buffer: createOversizedPdfBuffer(limit),
        maxUploadSizeBytes: limit,
      })
    ).toThrow(/exceeds/i);

    expect(() =>
      validatePdfUpload({
        rawFileName: "disguised.pdf",
        declaredMimeType: "application/pdf",
        buffer: createInvalidFileTypeBuffer(),
        maxUploadSizeBytes: limit,
      })
    ).toThrow(/%PDF-/i);

    expect(() =>
      validatePdfUpload({
        rawFileName: "truncated.pdf",
        declaredMimeType: "application/pdf",
        buffer: createTruncatedCorruptedPdf(),
        maxUploadSizeBytes: limit,
      })
    ).toThrow(/corrupted|%%EOF/i);
  });

  it("prevents storage path traversal and prevents overwriting existing files", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "nhai-storage-"));
    tempDirs.push(root);
    const storage = new LocalFileStorage(root);

    await expect(
      storage.put("../outside.pdf", Buffer.from("%PDF-1.7\n%%EOF"))
    ).rejects.toThrow(StoragePathError);

    await expect(
      storage.read("..\\..\\Windows\\win.ini")
    ).rejects.toThrow(StoragePathError);

    await expect(
      storage.read("D:secret.pdf")
    ).rejects.toThrow(StoragePathError);

    await expect(
      storage.read("/etc/passwd")
    ).rejects.toThrow(StoragePathError);

    await storage.put("projects/p1/doc1.pdf", Buffer.from("v1"));
    await expect(
      storage.put("projects/p1/doc1.pdf", Buffer.from("v2"))
    ).rejects.toThrow();

    expect((await storage.read("projects/p1/doc1.pdf")).toString()).toBe("v1");
  });
});
