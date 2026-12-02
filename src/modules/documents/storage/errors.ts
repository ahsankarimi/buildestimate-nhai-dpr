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

export class StorageConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageConfigurationError";
  }
}

export class StorageProviderError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = "StorageProviderError";
    this.statusCode = statusCode;
  }
}

export class StorageDisabledError extends Error {
  constructor(
    message = "Object storage is disabled (STORAGE_PROVIDER=disabled). PDF upload, download, and binary processing are unavailable."
  ) {
    super(message);
    this.name = "StorageDisabledError";
  }
}

/**
 * Normalizes and validates a logical object storage key against null bytes,
 * leading slashes, drive letters, and path traversal segments.
 */
export function normalizeSafeStorageKey(storageKey: string): string {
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

  const trimmed = normalizedKey
    .split("/")
    .filter((segment) => segment.length > 0 && segment !== ".")
    .join("/");

  if (!trimmed) {
    throw new StoragePathError("Invalid storage key.");
  }

  return trimmed;
}
