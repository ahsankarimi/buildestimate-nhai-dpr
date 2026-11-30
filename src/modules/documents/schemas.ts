import { z } from "zod";
import { DOCUMENT_TYPES, OCR_STATUSES } from "@/db/schema/documents";

export const uploadDocumentMetadataSchema = z.object({
  documentType: z.enum(DOCUMENT_TYPES, {
    error: "Invalid DPR document category.",
  }),
  title: z
    .string()
    .trim()
    .min(2, "Title must be at least 2 characters.")
    .max(200, "Title must be at most 200 characters.")
    .optional(),
});

export const processDocumentBodySchema = z
  .object({
    projectId: z.string().trim().min(1).optional(),
    forceReprocess: z.boolean().optional().default(true),
  })
  .optional()
  .default({ forceReprocess: true });

export const documentOwnershipQuerySchema = z.object({
  projectId: z.string().trim().min(1).optional(),
});

export const listDocumentPagesQuerySchema = z.object({
  projectId: z.string().trim().min(1).optional(),
  pageNumber: z.coerce.number().int().positive().optional(),
  ocrStatus: z.enum(OCR_STATUSES).optional(),
  hasTables: z
    .enum(["true", "false"])
    .optional()
    .transform((val) =>
      val === undefined ? undefined : val === "true"
    ),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type UploadDocumentMetadataInput = z.infer<
  typeof uploadDocumentMetadataSchema
>;
export type ListDocumentPagesQuery = z.output<
  typeof listDocumentPagesQuerySchema
>;
