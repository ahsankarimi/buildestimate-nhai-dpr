export class ValidationHttpError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "ValidationHttpError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function isValidationHttpError(err: unknown): err is ValidationHttpError {
  return err instanceof ValidationHttpError;
}
