import { z } from "zod";
import {
  EXTRACTION_CATEGORIES,
  EXTRACTION_FIELD_STATUSES,
  REVIEW_ACTIONS,
  REVIEW_STATUSES,
  type ExtractionCategory,
} from "@/db/schema/extraction";

export const PROMPT_VERSION = "dpr-extract-v1.0";
export const SCHEMA_VERSION = "m3-schema-v1";

function preprocessPositiveInt(val: unknown): unknown {
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }
  return val;
}

const positiveSafeIntNullableSchema = z.preprocess(
  preprocessPositiveInt,
  z
    .number()
    .int()
    .positive()
    .refine((n) => Number.isSafeInteger(n), "Expected a safe integer.")
    .nullable()
);

function preprocessSupportedParamString(val: unknown): unknown {
  if (
    val !== null &&
    typeof val === "object" &&
    !Array.isArray(val) &&
    Object.getPrototypeOf(val) === Object.prototype
  ) {
    const entries = Object.entries(val as Record<string, unknown>);
    if (entries.length === 0) {
      return val;
    }
    const formattedParts: string[] = [];
    for (const [key, raw] of entries) {
      const cleanKey = key.trim();
      if (!cleanKey) {
        return val;
      }
      if (typeof raw === "string") {
        const cleanVal = raw.trim();
        if (!cleanVal) {
          return val;
        }
        formattedParts.push(`${cleanKey}: ${cleanVal}`);
      } else if (typeof raw === "number" && Number.isFinite(raw)) {
        formattedParts.push(`${cleanKey}: ${raw}`);
      } else if (typeof raw === "boolean") {
        formattedParts.push(`${cleanKey}: ${raw}`);
      } else {
        return val;
      }
    }
    return formattedParts.join("; ");
  }
  return val;
}

const nullableNormalizedParamStringSchema = z.preprocess(
  preprocessSupportedParamString,
  z.string().trim().min(1).nullable()
);

export function createExtractedFieldSchema<T extends z.ZodTypeAny>(
  valueSchema: T
) {
  return z.object({
    extractedValue: valueSchema.nullable(),
    sourceDocumentId: z.string().trim().min(1),
    sourcePageNumber: positiveSafeIntNullableSchema,
    evidenceSnippet: z.string().nullable(),
    confidence: z.number().min(0).max(1),
    extractionStatus: z.enum(EXTRACTION_FIELD_STATUSES),
  });
}

export const scalarStringValueSchema = z.string().trim().min(1);
export const scalarStringOrNumberSchema = z.union([
  z.string().trim().min(1),
  z.number().finite(),
]);

export const scalarFieldSchema = createExtractedFieldSchema(
  scalarStringOrNumberSchema
);
export const stringListFieldSchema = createExtractedFieldSchema(
  z.array(z.string().trim().min(1)).min(1)
);

export const projectMetadataSchema = z.object({
  projectName: scalarFieldSchema,
  nationalHighwayNumber: scalarFieldSchema,
  state: scalarFieldSchema,
  startingLocation: scalarFieldSchema,
  endingLocation: scalarFieldSchema,
  projectCorridorLength: scalarFieldSchema,
  designSpeed: scalarFieldSchema,
  numberOfLanes: scalarFieldSchema,
  projectType: scalarFieldSchema,
  estimatedProjectCost: scalarFieldSchema,
  packageInformation: scalarFieldSchema,
});

export const highwayAlignmentSchema = z.object({
  chainageStart: scalarFieldSchema,
  chainageEnd: scalarFieldSchema,
  existingRoadLength: scalarFieldSchema,
  proposedRoadLength: scalarFieldSchema,
  alignmentSections: stringListFieldSchema,
  majorJunctions: stringListFieldSchema,
  rightOfWay: scalarFieldSchema,
});

export const boqItemPayloadSchema = z.object({
  itemNumber: z.string().trim().min(1).nullable(),
  morthSpecRef: z.string().trim().min(1).nullable(),
  description: z.string().trim().min(1),
  unit: z.string().trim().min(1).nullable(),
  quantity: z.union([z.string().trim().min(1), z.number().finite()]).nullable(),
  rate: z.union([z.string().trim().min(1), z.number().finite()]).nullable(),
  amount: z.union([z.string().trim().min(1), z.number().finite()]).nullable(),
});

export const boqInformationSchema = z.object({
  items: z.array(createExtractedFieldSchema(boqItemPayloadSchema)),
});

export const bridgeStructurePayloadSchema = z.object({
  bridgeIdentification: z.string().trim().min(1).nullable(),
  chainage: z.string().trim().min(1).nullable(),
  structureType: z.string().trim().min(1).nullable(),
  spanArrangement: z.string().trim().min(1).nullable(),
  totalLength: z.string().trim().min(1).nullable(),
  carriagewayWidth: z.string().trim().min(1).nullable(),
  numberOfSpans: positiveSafeIntNullableSchema,
  foundationType: z.string().trim().min(1).nullable(),
  otherDimensions: z.string().trim().min(1).nullable(),
});

export const bridgesStructuresSchema = z.object({
  structures: z.array(createExtractedFieldSchema(bridgeStructurePayloadSchema)),
});

export const pavementDesignPayloadSchema = z.object({
  pavementLayer: z.string().trim().min(1).nullable(),
  material: z.string().trim().min(1).nullable(),
  layerThickness: nullableNormalizedParamStringSchema,
  cbrValues: z.string().trim().min(1).nullable(),
  designParameters: nullableNormalizedParamStringSchema,
});

export const pavementDesignSchema = z.object({
  layers: z.array(createExtractedFieldSchema(pavementDesignPayloadSchema)),
});

export const geotechnicalPayloadSchema = z.object({
  soilType: z.string().trim().min(1).nullable(),
  boreholeInformation: z.string().trim().min(1).nullable(),
  soilInvestigationResults: z.string().trim().min(1).nullable(),
  groundwaterLevel: z.string().trim().min(1).nullable(),
  cbr: z.string().trim().min(1).nullable(),
  laboratoryTestResults: z.string().trim().min(1).nullable(),
});

export const geotechnicalInformationSchema = z.object({
  records: z.array(createExtractedFieldSchema(geotechnicalPayloadSchema)),
});

export const technicalSchedulePayloadSchema = z.object({
  activity: z.string().trim().min(1),
  duration: z.string().trim().min(1).nullable(),
  startInfo: z.string().trim().min(1).nullable(),
  endInfo: z.string().trim().min(1).nullable(),
  dependencies: z.string().trim().min(1).nullable(),
  milestones: z.string().trim().min(1).nullable(),
});

export const technicalScheduleSchema = z.object({
  activities: z.array(
    createExtractedFieldSchema(technicalSchedulePayloadSchema)
  ),
});

export const chunkExtractionResponseSchema = z.object({
  PROJECT_METADATA: projectMetadataSchema.optional(),
  HIGHWAY_ALIGNMENT: highwayAlignmentSchema.optional(),
  BOQ_INFORMATION: boqInformationSchema.optional(),
  BRIDGES_STRUCTURES: bridgesStructuresSchema.optional(),
  PAVEMENT_DESIGN: pavementDesignSchema.optional(),
  GEOTECHNICAL_INFORMATION: geotechnicalInformationSchema.optional(),
  TECHNICAL_SCHEDULE: technicalScheduleSchema.optional(),
});

export type ChunkExtractionResponse = z.infer<
  typeof chunkExtractionResponseSchema
>;
export type BoqItemPayload = z.infer<typeof boqItemPayloadSchema>;
export type BridgeStructurePayload = z.infer<
  typeof bridgeStructurePayloadSchema
>;
export type PavementDesignPayload = z.infer<typeof pavementDesignPayloadSchema>;
export type GeotechnicalPayload = z.infer<typeof geotechnicalPayloadSchema>;
export type TechnicalSchedulePayload = z.infer<
  typeof technicalSchedulePayloadSchema
>;

export const startExtractionRequestSchema = z
  .object({
    projectId: z.string().trim().min(1).optional(),
    categories: z.array(z.enum(EXTRACTION_CATEGORIES)).min(1).optional(),
    forceReextract: z.boolean().optional().default(false),
    chunkMaxPages: z.number().int().min(1).max(20).optional(),
    chunkMaxChars: z.number().int().min(1000).max(100_000).optional(),
  })
  .optional()
  .default({ forceReextract: false });

export const listExtractionsQuerySchema = z.object({
  documentId: z.string().trim().min(1).optional(),
  category: z.enum(EXTRACTION_CATEGORIES).optional(),
  extractionStatus: z.enum(EXTRACTION_FIELD_STATUSES).optional(),
  reviewStatus: z.enum(REVIEW_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

export const reviewExtractionSchema = z
  .object({
    action: z.enum(REVIEW_ACTIONS),
    editedValue: z.unknown().optional(),
    comment: z.string().trim().max(1000).optional(),
    reviewerIdentity: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .default("prototype-reviewer"),
  })
  .superRefine((data, ctx) => {
    if (data.action === "EDITED" && data.editedValue === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["editedValue"],
        message: "editedValue is required when action is EDITED.",
      });
    }
  });

export function parseNumericFromString(raw: string | number | null): number | null {
  if (raw === null) return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  const cleaned = raw.replace(/,/g, "").trim();
  const match = cleaned.match(/^-?\d+(\.\d+)?$/);
  if (!match) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function computeDeterministicNormalization(
  rawValue: unknown
): Record<string, unknown> | null {
  if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
    return { numericValue: rawValue, unit: null, rule: "direct-number" };
  }

  if (typeof rawValue !== "string") {
    return null;
  }

  const trimmed = rawValue.replace(/,/g, "").trim();

  const kmMatch = trimmed.match(/^(\d+(?:\.\d+)?)\s*(km|kms|kilometers?)$/i);
  if (kmMatch) {
    return {
      numericValue: Number(kmMatch[1]),
      unit: "km",
      rule: "length-km",
    };
  }

  const meterMatch = trimmed.match(/^(\d+(?:\.\d+)?)\s*(m|mtrs?|meters?)$/i);
  if (meterMatch) {
    const meters = Number(meterMatch[1]);
    return {
      numericValue: meters,
      unit: "m",
      kilometers: Number((meters / 1000).toFixed(4)),
      rule: "length-m-to-km",
    };
  }

  const speedMatch = trimmed.match(/^(\d+(?:\.\d+)?)\s*(kmph|km\/h|kph)$/i);
  if (speedMatch) {
    return {
      numericValue: Number(speedMatch[1]),
      unit: "km/h",
      rule: "speed-kmph",
    };
  }

  const crMatch = trimmed.match(
    /^(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(cr|crores?)$/i
  );
  if (crMatch) {
    return {
      numericValue: Number(crMatch[1]),
      unit: "INR_CR",
      rule: "currency-inr-crore",
    };
  }

  const plainNum = parseNumericFromString(trimmed);
  if (plainNum !== null) {
    return { numericValue: plainNum, unit: null, rule: "plain-number" };
  }

  return null;
}

export const CATEGORY_FIELD_LABELS: Record<ExtractionCategory, string> = {
  PROJECT_METADATA: "Project Metadata",
  HIGHWAY_ALIGNMENT: "Highway Alignment",
  BOQ_INFORMATION: "BOQ Information",
  BRIDGES_STRUCTURES: "Bridges & Structures",
  PAVEMENT_DESIGN: "Pavement Design",
  GEOTECHNICAL_INFORMATION: "Geotechnical Information",
  TECHNICAL_SCHEDULE: "Technical Schedule",
};
