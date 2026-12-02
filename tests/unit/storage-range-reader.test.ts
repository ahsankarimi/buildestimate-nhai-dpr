import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LocalFileStorage,
  StorageObjectNotFoundError,
  StoragePathError,
} from "@/modules/documents/storage/local-storage";

describe("Phase 2I — LocalFileStorage stat & openRangeReader", () => {
  let rootDir: string;
  let storage: LocalFileStorage;

  beforeEach(() => {
    rootDir = mkdtempSync(path.join(os.tmpdir(), "nhai-range-storage-"));
    storage = new LocalFileStorage(rootDir);
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
  });

  it("reads exact byte slices, handles empty ranges, and enforces bounds and close", async () => {
    const payload = Buffer.from("%PDF-1.7\n0123456789ABCDEF\n%%EOF", "latin1");
    await storage.put("projects/p1/sample.pdf", payload);

    const meta = await storage.stat("projects/p1/sample.pdf");
    expect(meta.sizeBytes).toBe(payload.byteLength);

    const reader = await storage.openRangeReader("projects/p1/sample.pdf");
    try {
      expect(reader.sizeBytes).toBe(payload.byteLength);
      expect(reader.filePath).toBeTruthy();

      const head = await reader.readRange(0, 8);
      expect(Buffer.from(head).toString("latin1")).toBe("%PDF-1.7");

      const mid = await reader.readRange(9, 19);
      expect(Buffer.from(mid).toString("latin1")).toBe("0123456789");

      const empty = await reader.readRange(5, 5);
      expect(empty.byteLength).toBe(0);

      await expect(reader.readRange(-1, 4)).rejects.toThrow(RangeError);
      await expect(reader.readRange(4, 2)).rejects.toThrow(RangeError);
      await expect(reader.readRange(0, payload.byteLength + 1)).rejects.toThrow(
        RangeError
      );
    } finally {
      await reader.close();
    }

    // Closing is idempotent; subsequent reads reject.
    await reader.close();
    await expect(reader.readRange(0, 4)).rejects.toThrow(/closed/i);
  });

  it("maps missing keys to StorageObjectNotFoundError and blocks traversal", async () => {
    await expect(storage.stat("projects/p1/missing.pdf")).rejects.toBeInstanceOf(
      StorageObjectNotFoundError
    );
    await expect(
      storage.openRangeReader("projects/p1/missing.pdf")
    ).rejects.toBeInstanceOf(StorageObjectNotFoundError);
    await expect(
      storage.openRangeReader("../outside.pdf")
    ).rejects.toBeInstanceOf(StoragePathError);
  });
});
