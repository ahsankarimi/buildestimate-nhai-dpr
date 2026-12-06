import type { NextRequest } from "next/server";
import { formatZodErrors, jsonError, jsonOk } from "@/lib/api-response";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { enforcePublicProjectScope } from "@/lib/public-demo";
import { handleDocumentApiError } from "@/modules/documents/http-errors";
import { uploadDocumentMetadataSchema } from "@/modules/documents/schemas";
import {
  listProjectDocuments,
  uploadDocumentsToProject,
} from "@/modules/documents/service";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> }
) {
  void request.url;
  const { projectId } = await context.params;

  try {
    const scopeGuard = await enforcePublicProjectScope({
      request,
      projectId,
      mode: "read",
    });
    if (scopeGuard) {
      return scopeGuard;
    }

    const result = await listProjectDocuments(projectId);
    return jsonOk(result, 200);
  } catch (error) {
    return handleDocumentApiError(
      error,
      "Failed to fetch project DPR documents."
    );
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> }
) {
  const { projectId } = await context.params;

  const scopeGuard = await enforcePublicProjectScope({
    request,
    projectId,
    mode: "write",
  });
  if (scopeGuard) {
    return scopeGuard;
  }

  const storageProvider = getEnv().STORAGE_PROVIDER;
  if (storageProvider === "disabled") {
    return jsonError(
      "Object storage is disabled (STORAGE_PROVIDER=disabled). PDF uploads are unavailable in this preview.",
      503
    );
  }
  if (storageProvider === "s3") {
    return jsonError(
      "Direct multipart upload is disabled in remote S3/R2 mode. Initialize upload via /upload-url.",
      400
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonError(
      "Request must be multipart/form-data containing PDF files.",
      400
    );
  }

  const rawDocumentType = formData.get("documentType");
  const rawTitle = formData.get("title");

  const parsedMeta = uploadDocumentMetadataSchema.safeParse({
    documentType:
      typeof rawDocumentType === "string" ? rawDocumentType : undefined,
    title:
      typeof rawTitle === "string" && rawTitle.trim().length > 0
        ? rawTitle
        : undefined,
  });

  if (!parsedMeta.success) {
    return jsonError(
      "Invalid document upload metadata.",
      400,
      formatZodErrors(parsedMeta.error)
    );
  }

  const rawFiles = [
    ...formData.getAll("files"),
    ...formData.getAll("file"),
  ].filter((entry): entry is File => entry instanceof File);

  if (rawFiles.length === 0) {
    return jsonError("At least one PDF file must be attached.", 400, [
      { field: "files", message: "No PDF files were uploaded." },
    ]);
  }

  try {
    const fileBuffers = await Promise.all(
      rawFiles.map(async (file) => ({
        name: file.name,
        type: file.type,
        buffer: Buffer.from(await file.arrayBuffer()),
      }))
    );

    const created = await uploadDocumentsToProject({
      projectId,
      documentType: parsedMeta.data.documentType,
      title: parsedMeta.data.title,
      files: fileBuffers,
    });

    logger.info("DPR documents uploaded", {
      projectId,
      count: created.length,
      documentIds: created.map((d) => d.id),
    });

    return jsonOk({ documents: created }, 201);
  } catch (error) {
    return handleDocumentApiError(
      error,
      "Failed to upload DPR documents."
    );
  }
}
