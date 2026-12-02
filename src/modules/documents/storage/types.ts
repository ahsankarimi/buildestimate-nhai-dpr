export interface StoredObjectMetadata {
  storageKey: string;
  sizeBytes: number;
}

export interface StorageRangeReader {
  sizeBytes: number;
  filePath?: string;
  readRange(begin: number, end: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

export interface FileStorageAdapter {
  put(storageKey: string, data: Buffer): Promise<StoredObjectMetadata>;
  read(storageKey: string): Promise<Buffer>;
  delete(storageKey: string): Promise<void>;
  exists(storageKey: string): Promise<boolean>;
  stat?(storageKey: string): Promise<{ sizeBytes: number }>;
  openRangeReader?(storageKey: string): Promise<StorageRangeReader>;
}
