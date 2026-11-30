import { NextResponse } from "next/server";
import type { ZodError } from "zod";

export interface ApiFieldError {
  field: string;
  message: string;
}

export function formatZodErrors(error: ZodError): ApiFieldError[] {
  return error.issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.join(".") : "root",
    message: issue.message,
  }));
}

export function jsonOk<T>(data: T, status = 200): NextResponse {
  return NextResponse.json(data, { status });
}

export function jsonError(
  message: string,
  status: number,
  details?: ApiFieldError[]
): NextResponse {
  return NextResponse.json(
    {
      error: {
        message,
        ...(details ? { details } : {}),
      },
    },
    { status }
  );
}
