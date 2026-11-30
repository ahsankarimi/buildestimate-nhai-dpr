export class DatasetHttpError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 400, code = "DATASET_ERROR") {
    super(message);
    this.name = "DatasetHttpError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function isDatasetHttpError(error: unknown): error is DatasetHttpError {
  return error instanceof DatasetHttpError;
}
