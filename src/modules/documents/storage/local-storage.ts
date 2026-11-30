import { access, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { getEnv } from "@/lib/env";
import type { FileStorageAdapter, StoredObjectMetadata } from "./types";

export class StoragePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoragePathError";
  }
}

export class StorageObjectNotFoundError extends Error {
  constructor(storageKey: string) {
    super(`Stored file not found for key "${storageKey}".`);
    this.name = "StorageObjectNotFoundError";
  }
}

export class LocalFileStorage implements FileStorageAdapter {
  private readonly rootDir: string;

  constructor(rootDir?: string) {
    const configuredRoot = rootDir ?? getEnv().STORAGE_ROOT;
    this.rootDir = path.isAbsolute(configuredRoot)
      ? path.normalize(configuredRoot)
      : path.resolve(/*turbopackIgnore: true*/ process.cwd(), configuredRoot);
  }

  private resolveSafePath(storageKey: string): string {
    if (!storageKey || storageKey.includes("\0")) {
      throw new StoragePathError("Invalid storage key.");
    }

    const normalizedKey = storageKey.replaceAll("\\", "/");
    if (
      normalizedKey.startsWith("/") ||
      /^[a-zA-Z]:/.test(normalizedKey) ||
      normalizedKey.split("/").some((segment) => segment === "..")
    ) {
      throw new StoragePathError("Path traversal detected in storage key.");
    }

    const resolved = path.resolve(this.rootDir, normalizedKey);
    const relative = path.relative(this.rootDir, resolved);

    if (
      relative === "" ||
      relative.startsWith("..") ||
      path.isAbsolute(relative)
    ) {
      throw new StoragePathError("Resolved path escapes configured storage root.");
    }

    return resolved;
  }

  async put(storageKey: string, data: Buffer): Promise<StoredObjectMetadata> {
    const targetPath = this.resolveSafePath(storageKey);
    await mkdir(path.dirname(targetPath), { recursive: true });
    // Exclusive create flag ensures an existing stored file is never overwritten.
    await writeFile(targetPath, data, { flag: "wx" });

    return {
      storageKey,
      sizeBytes: data.byteLength,
    };
  }

  async read(storageKey: string): Promise<Buffer> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      return await readFile(targetPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        throw new StorageObjectNotFoundError(storageKey);
      }
      throw error;
    }
  }

  async delete(storageKey: string): Promise<void> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      await unlink(targetPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        return;
      }
      throw error;
    }
  }

  async exists(storageKey: string): Promise<boolean> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      await access(targetPath);
      return true;
    } catch {
      return false;
    }
  }
}

export function createStorageAdapter(rootDir?: string): FileStorageAdapter {
  return new LocalFileStorage(rootDir);
}
