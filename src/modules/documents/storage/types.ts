export interface StoredObjectMetadata {
  storageKey: string;
  sizeBytes: number;
}

export interface FileStorageAdapter {
  put(storageKey: string, data: Buffer): Promise<StoredObjectMetadata>;
  read(storageKey: string): Promise<Buffer>;
  delete(storageKey: string): Promise<void>;
  exists(storageKey: string): Promise<boolean>;
}
