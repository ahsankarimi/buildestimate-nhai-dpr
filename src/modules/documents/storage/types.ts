export interface StoredObjectMetadata {
  storageKey: string;
  sizeBytes: number;
  contentType?: string;
  etag?: string;
}

export interface PutObjectOptions {
  contentType?: string;
}

export interface PresignedUploadUrlResult {
  url: string;
  method: "PUT";
  headers: Record<string, string>;
  expiresAt: string;
}

export interface PresignedDownloadUrlResult {
  url: string;
  method: "GET";
  expiresAt: string;
}

export interface StorageRangeReader {
  sizeBytes: number;
  filePath?: string;
  readRange(begin: number, end: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

export interface FileStorageAdapter {
  readonly providerName?: "local" | "s3";
  put(
    storageKey: string,
    data: Buffer,
    options?: PutObjectOptions
  ): Promise<StoredObjectMetadata>;
  read(storageKey: string): Promise<Buffer>;
  delete(storageKey: string): Promise<void>;
  exists(storageKey: string): Promise<boolean>;
  stat?(storageKey: string): Promise<{
    sizeBytes: number;
    contentType?: string;
    etag?: string;
  }>;
  openRangeReader?(storageKey: string): Promise<StorageRangeReader>;
  createPresignedUploadUrl?(params: {
    storageKey: string;
    contentType: string;
    contentLength?: number;
    expiresInSeconds?: number;
  }): Promise<PresignedUploadUrlResult>;
  createPresignedDownloadUrl?(params: {
    storageKey: string;
    fileName?: string;
    download?: boolean;
    expiresInSeconds?: number;
  }): Promise<PresignedDownloadUrlResult>;
}
