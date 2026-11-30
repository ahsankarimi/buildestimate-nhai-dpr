import { z } from "zod";
import {
  DPR_STAGES,
  PROJECT_STATUSES,
  PROJECT_TYPES,
} from "@/db/schema/projects";

export const PROJECT_CODE_REGEX = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;

const optionalTrimmedString = (maxLength: number) =>
  z.preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? null : val),
    z.string().trim().min(2).max(maxLength).nullable().optional()
  );

export const createProjectSchema = z.object({
  projectCode: z
    .string()
    .trim()
    .transform((value) => value.toUpperCase())
    .pipe(
      z
        .string()
        .min(3, "Project code must be at least 3 characters.")
        .max(32, "Project code must be at most 32 characters.")
        .regex(
          PROJECT_CODE_REGEX,
          "Project code may contain uppercase letters, numbers, hyphens, and underscores only."
        )
    ),
  name: z
    .string()
    .trim()
    .min(3, "Project name must be at least 3 characters.")
    .max(200, "Project name must be at most 200 characters."),
  highwayNumber: z
    .string()
    .trim()
    .min(2, "Highway number is required (e.g., NH-44).")
    .max(40, "Highway number must be at most 40 characters."),
  state: z
    .string()
    .trim()
    .min(2, "State/UT is required.")
    .max(80, "State/UT must be at most 80 characters."),
  corridorLengthKm: z
    .number({ error: "Corridor length (km) must be a valid number." })
    .finite("Corridor length must be finite.")
    .positive("Corridor length must be greater than 0 km.")
    .max(5000, "Corridor length cannot exceed 5,000 km."),
  projectType: z.enum(PROJECT_TYPES, {
    error: "Project type must be one of HAM, EPC, BOT_TOLL, or ITEM_RATE.",
  }),
  dprStage: z.enum(DPR_STAGES).optional().default("DRAFT"),
  consultantName: optionalTrimmedString(160),
  estimatedCostCr: z.preprocess(
    (val) => (val === "" || val === undefined ? null : val),
    z
      .number({ error: "Estimated cost must be a valid number." })
      .finite("Estimated cost must be finite.")
      .positive("Estimated cost must be greater than 0 Cr.")
      .max(1_000_000, "Estimated cost exceeds upper bound.")
      .nullable()
      .optional()
  ),
  status: z.enum(PROJECT_STATUSES).optional().default("ACTIVE"),
});

export const listProjectsQuerySchema = z.object({
  search: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
  status: z.enum(PROJECT_STATUSES).optional(),
  dprStage: z.enum(DPR_STAGES).optional(),
  projectType: z.enum(PROJECT_TYPES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type CreateProjectInput = z.input<typeof createProjectSchema>;
export type ParsedCreateProjectInput = z.output<typeof createProjectSchema>;
export type ListProjectsQuery = z.output<typeof listProjectsQuerySchema>;
