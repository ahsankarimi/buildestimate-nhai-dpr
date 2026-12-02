import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  planR2MigrationDryRun,
  type R2MigrationManifest,
} from "@/modules/documents/storage/migration-planner";

function sha256Upper(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex").toUpperCase();
}

describe("Phase 2Z — Safe Dry-Run R2 Migration Planner", () => {
  let tempRoot: string;
  let storageRoot: string;
  const projectId = "81cac681-a30f-440d-8330-443059aa49e8";

  beforeAll(async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), "nhai-dpr-phase2z-"));
    storageRoot = path.join(tempRoot, "storage", "uploads");
    await mkdir(path.join(tempRoot, "data", "ds1"), { recursive: true });
    await mkdir(path.join(storageRoot, "projects", projectId), {
      recursive: true,
    });
  });

  afterAll(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it("maps upload-keyed and manifest-file documents, verifies SHA-256, and leaves source files untouched", async () => {
    const buf1 = Buffer.from("%PDF-1.7 upload doc content\n%%EOF\n");
    const buf2 = Buffer.from("%PDF-1.7 manifest doc content\n%%EOF\n");
    const sha1 = sha256Upper(buf1);
    const sha2 = sha256Upper(buf2);

    const uploadPath = path.join(storageRoot, "projects", projectId, "doc-1.pdf");
    const manifestPath = path.join(tempRoot, "data", "ds1", "drawing.pdf");
    await writeFile(uploadPath, buf1);
    await writeFile(manifestPath, buf2);

    const manifest = await planR2MigrationDryRun({
      documents: [
        {
          id: "doc-1",
          projectId,
          fileName: "doc-1.pdf",
          storageKey: `projects/${projectId}/doc-1.pdf`,
          mimeType: "application/pdf",
          fileSizeBytes: buf1.byteLength,
          sha256Checksum: sha1,
        },
        {
          id: "doc-2",
          projectId,
          fileName: "drawing.pdf",
          storageKey: "manifest-file:mf-2",
          mimeType: "application/pdf",
          fileSizeBytes: buf2.byteLength,
          sha256Checksum: sha2,
        },
      ],
      manifestFiles: [
        {
          id: "mf-2",
          projectId,
          datasetRoot: "data/ds1",
          relativePath: "drawing.pdf",
          fileSizeBytes: buf2.byteLength,
          sha256: sha2,
        },
      ],
      workspaceRoot: tempRoot,
      storageRoot,
    });

    expect(manifest.dryRun).toBe(true);
    expect(manifest.totalDocuments).toBe(2);
    expect(manifest.summary.READY_DRY_RUN).toBe(2);
    expect(manifest.totalReadyBytes).toBe(buf1.byteLength + buf2.byteLength);

    expect(manifest.entries[0].requiresDbStorageKeyUpdate).toBe(false);
    expect(manifest.entries[0].targetObjectKey).toBe(
      `projects/${projectId}/doc-1.pdf`
    );
    expect(manifest.entries[1].requiresDbStorageKeyUpdate).toBe(true);
    expect(manifest.entries[1].targetObjectKey).toBe(
      `projects/${projectId}/doc-2.pdf`
    );

    // Source files remain untouched on disk
    expect((await readFile(uploadPath)).equals(buf1)).toBe(true);
    expect((await readFile(manifestPath)).equals(buf2)).toBe(true);
  });

  it("detects missing, size-mismatched, checksum-mismatched, ambiguous, and duplicate entries without guessing", async () => {
    const validBuf = Buffer.from("%PDF-1.7 valid\n%%EOF\n");
    const ambigBuf = Buffer.from("%PDF-1.7 ambiguous\n%%EOF\n");
    const mismatchBuf = Buffer.from("%PDF-1.7 mismatch\n%%EOF\n");
    const ambigSha = sha256Upper(ambigBuf);

    await writeFile(
      path.join(tempRoot, "data", "ds1", "copy-a.pdf"),
      ambigBuf
    );
    await writeFile(
      path.join(tempRoot, "data", "ds1", "copy-b.pdf"),
      ambigBuf
    );
    await writeFile(
      path.join(tempRoot, "data", "ds1", "size-bad.pdf"),
      validBuf
    );
    await writeFile(
      path.join(tempRoot, "data", "ds1", "sha-bad.pdf"),
      mismatchBuf
    );

    const manifest = await planR2MigrationDryRun({
      documents: [
        {
          id: "doc-missing",
          projectId,
          fileName: "missing.pdf",
          storageKey: "manifest-file:mf-missing",
          mimeType: "application/pdf",
          fileSizeBytes: 100,
          sha256Checksum: "A".repeat(64),
        },
        {
          id: "doc-size",
          projectId,
          fileName: "size-bad.pdf",
          storageKey: "manifest-file:mf-size",
          mimeType: "application/pdf",
          fileSizeBytes: validBuf.byteLength + 10,
          sha256Checksum: sha256Upper(validBuf),
        },
        {
          id: "doc-sha",
          projectId,
          fileName: "sha-bad.pdf",
          storageKey: "manifest-file:mf-sha",
          mimeType: "application/pdf",
          fileSizeBytes: mismatchBuf.byteLength,
          sha256Checksum: "B".repeat(64),
        },
        {
          id: "doc-ambig",
          projectId,
          fileName: "ambig.pdf",
          storageKey: `projects/${projectId}/doc-ambig.pdf`,
          mimeType: "application/pdf",
          fileSizeBytes: ambigBuf.byteLength,
          sha256Checksum: ambigSha,
        },
        {
          id: "doc-missing",
          projectId,
          fileName: "duplicate.pdf",
          storageKey: "manifest-file:mf-missing",
          mimeType: "application/pdf",
          fileSizeBytes: 100,
          sha256Checksum: "A".repeat(64),
        },
      ],
      manifestFiles: [
        {
          id: "mf-size",
          projectId,
          datasetRoot: "data/ds1",
          relativePath: "size-bad.pdf",
          fileSizeBytes: validBuf.byteLength,
          sha256: sha256Upper(validBuf),
        },
        {
          id: "mf-sha",
          projectId,
          datasetRoot: "data/ds1",
          relativePath: "sha-bad.pdf",
          fileSizeBytes: mismatchBuf.byteLength,
          sha256: "B".repeat(64),
        },
        {
          id: "mf-ambig-1",
          projectId,
          datasetRoot: "data/ds1",
          relativePath: "copy-a.pdf",
          fileSizeBytes: ambigBuf.byteLength,
          sha256: ambigSha,
        },
        {
          id: "mf-ambig-2",
          projectId,
          datasetRoot: "data/ds1",
          relativePath: "copy-b.pdf",
          fileSizeBytes: ambigBuf.byteLength,
          sha256: ambigSha,
        },
      ],
      workspaceRoot: tempRoot,
      storageRoot,
    });

    expect(manifest.summary.MISSING_SOURCE).toBe(1);
    expect(manifest.summary.SIZE_MISMATCH).toBe(1);
    expect(manifest.summary.CHECKSUM_MISMATCH).toBe(1);
    expect(manifest.summary.AMBIGUOUS_SOURCE).toBe(1);
    expect(manifest.summary.DUPLICATE_DOCUMENT_ID).toBe(1);
  });

  it("supports safe idempotent resume without overwriting completed UPLOADED/VERIFIED entries", async () => {
    const buf = Buffer.from("%PDF-1.7 resume test\n%%EOF\n");
    const sha = sha256Upper(buf);
    await writeFile(
      path.join(storageRoot, "projects", projectId, "doc-res.pdf"),
      buf
    );

    const existingManifest: R2MigrationManifest = {
      version: 1,
      dryRun: true,
      generatedAt: "2026-12-02T10:00:00.000Z",
      totalDocuments: 1,
      totalReadyBytes: buf.byteLength,
      summary: {
        READY_DRY_RUN: 0,
        UPLOADED: 0,
        VERIFIED: 1,
        MISSING_SOURCE: 0,
        SIZE_MISMATCH: 0,
        CHECKSUM_MISMATCH: 0,
        AMBIGUOUS_SOURCE: 0,
        DUPLICATE_DOCUMENT_ID: 0,
        DUPLICATE_TARGET_KEY: 0,
        INVALID_TARGET_KEY: 0,
      },
      entries: [
        {
          documentId: "doc-res",
          projectId,
          fileName: "doc-res.pdf",
          sourceKind: "upload-key",
          sourceIdentifier: `projects/${projectId}/doc-res.pdf`,
          resolvedRelativePath: "storage/uploads/projects/...",
          expectedSha256: sha,
          actualSha256: sha,
          expectedSizeBytes: buf.byteLength,
          actualSizeBytes: buf.byteLength,
          contentType: "application/pdf",
          targetObjectKey: `projects/${projectId}/doc-res.pdf`,
          requiresDbStorageKeyUpdate: false,
          migrationStatus: "VERIFIED",
        },
      ],
    };

    const resumed = await planR2MigrationDryRun({
      documents: [
        {
          id: "doc-res",
          projectId,
          fileName: "doc-res.pdf",
          storageKey: `projects/${projectId}/doc-res.pdf`,
          mimeType: "application/pdf",
          fileSizeBytes: buf.byteLength,
          sha256Checksum: sha,
        },
      ],
      manifestFiles: [],
      workspaceRoot: tempRoot,
      storageRoot,
      existingManifest,
      overwriteExisting: false,
    });

    expect(resumed.summary.VERIFIED).toBe(1);
    expect(resumed.entries[0].migrationStatus).toBe("VERIFIED");
  });
});
