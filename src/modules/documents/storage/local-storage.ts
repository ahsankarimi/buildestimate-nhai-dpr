import {
  access,
  mkdir,
  open,
  readFile,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { getEnv, validateStorageConfig } from "@/lib/env";
import {
  normalizeSafeStorageKey,
  StorageConfigurationError,
  StorageDisabledError,
  StorageObjectNotFoundError,
  StoragePathError,
} from "./errors";
import { S3CompatibleStorage } from "./s3-storage";
import type {
  FileStorageAdapter,
  PutObjectOptions,
  StorageRangeReader,
  StoredObjectMetadata,
} from "./types";

export { StorageObjectNotFoundError, StoragePathError };

export class LocalFileStorage implements FileStorageAdapter {
  readonly providerName = "local" as const;
  private readonly rootDir: string;

  constructor(rootDir?: string) {
    const configuredRoot = rootDir ?? getEnv().STORAGE_ROOT;
    this.rootDir = path.isAbsolute(configuredRoot)
      ? path.normalize(configuredRoot)
      : path.resolve(/*turbopackIgnore: true*/ process.cwd(), configuredRoot);
  }

  private resolveSafePath(storageKey: string): string {
    const normalizedKey = normalizeSafeStorageKey(storageKey);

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

  async put(
    storageKey: string,
    data: Buffer,
    options?: PutObjectOptions
  ): Promise<StoredObjectMetadata> {
    const targetPath = this.resolveSafePath(storageKey);
    await mkdir(path.dirname(targetPath), { recursive: true });
    // Exclusive create flag ensures an existing stored file is never overwritten.
    await writeFile(targetPath, data, { flag: "wx" });

    return {
      storageKey,
      sizeBytes: data.byteLength,
      ...(options?.contentType ? { contentType: options.contentType } : {}),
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

  async stat(storageKey: string): Promise<{ sizeBytes: number }> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      const info = await stat(targetPath);
      return { sizeBytes: info.size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        throw new StorageObjectNotFoundError(storageKey);
      }
      throw error;
    }
  }

  async openRangeReader(storageKey: string): Promise<StorageRangeReader> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      return await createFileRangeReader(targetPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        throw new StorageObjectNotFoundError(storageKey);
      }
      throw error;
    }
  }
}

export async function createFileRangeReader(
  filePath: string
): Promise<StorageRangeReader> {
  const handle = await open(filePath, "r");
  let closed = false;

  try {
    const info = await handle.stat();
    const sizeBytes = info.size;

    return {
      sizeBytes,
      filePath,
      async readRange(begin: number, end: number): Promise<Uint8Array> {
        if (closed) {
          throw new Error("Range reader is already closed.");
        }
        if (
          !Number.isInteger(begin) ||
          !Number.isInteger(end) ||
          begin < 0 ||
          end < begin ||
          end > sizeBytes
        ) {
          throw new RangeError(
            `Invalid byte range [${begin}, ${end}) for file size ${sizeBytes}.`
          );
        }
        const length = end - begin;
        if (length === 0) {
          return new Uint8Array(0);
        }
        const buffer = Buffer.allocUnsafe(length);
        let totalRead = 0;
        while (totalRead < length) {
          const { bytesRead } = await handle.read(
            buffer,
            totalRead,
            length - totalRead,
            begin + totalRead
          );
          if (bytesRead === 0) {
            break;
          }
          totalRead += bytesRead;
        }
        return new Uint8Array(buffer.buffer, buffer.byteOffset, totalRead);
      },
      async close(): Promise<void> {
        if (closed) return;
        closed = true;
        await handle.close();
      },
    };
  } catch (error) {
    closed = true;
    await handle.close().catch(() => {});
    throw error;
  }
}

export function createStorageAdapter(rootDir?: string): FileStorageAdapter {
  if (rootDir !== undefined) {
    return new LocalFileStorage(rootDir);
  }

  const env = getEnv();
  if (env.STORAGE_PROVIDER === "disabled") {
    throw new StorageDisabledError();
  }
  if (env.STORAGE_PROVIDER === "local") {
    return new LocalFileStorage(env.STORAGE_ROOT);
  }

  const issues = validateStorageConfig(env);
  if (issues.length > 0) {
    throw new StorageConfigurationError(
      issues.map((issue) => `${issue.field}: ${issue.message}`).join("; ")
    );
  }

  return new S3CompatibleStorage({
    bucket: env.S3_BUCKET!,
    region: env.S3_REGION,
    accessKeyId: env.S3_ACCESS_KEY_ID!,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
    endpoint: env.S3_ENDPOINT,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
  });
}
