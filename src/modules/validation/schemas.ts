import { z } from "zod";
import {
  FINDING_REVIEW_ACTIONS,
  FINDING_SEVERITIES,
  RULE_VERIFICATION_STATUSES,
  STANDARD_BODIES,
  VALIDATION_CHECK_CATEGORIES,
  VALIDATION_OUTCOME_STATUSES,
} from "@/db/schema/validation";

export const validationToleranceSchema = z.object({
  amountAbsoluteToleranceInr: z.number().min(0).max(1_000_000).optional(),
  amountPercentTolerance: z.number().min(0).max(0.25).optional(),
  totalAbsoluteToleranceInr: z.number().min(0).max(10_000_000).optional(),
  quantityRelativeTolerance: z.number().min(0).max(0.5).optional(),
  scheduleDurationToleranceDays: z.number().int().min(0).max(365).optional(),
});

export const runValidationRequestSchema = z.object({
  forceRevalidate: z.boolean().optional().default(false),
  triggeredBy: z.string().trim().min(1).max(120).optional().default("engineer"),
  tolerance: validationToleranceSchema.optional(),
  ruleCodes: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
});

export const listFindingsQuerySchema = z.object({
  jobId: z.string().uuid().optional(),
  category: z.enum(VALIDATION_CHECK_CATEGORIES).optional(),
  status: z.enum(VALIDATION_OUTCOME_STATUSES).optional(),
  severity: z.enum(FINDING_SEVERITIES).optional(),
  reviewAction: z.enum(FINDING_REVIEW_ACTIONS).optional(),
  documentId: z.string().uuid().optional(),
  ruleCode: z.string().trim().min(1).max(80).optional(),
});

export const reviewFindingSchema = z.object({
  action: z.enum(FINDING_REVIEW_ACTIONS).refine((val) => val !== "PENDING_REVIEW", {
    message: "Reviewer action must transition finding out of PENDING_REVIEW.",
  }),
  comment: z.string().trim().min(2).max(2000),
  reviewerIdentity: z.string().trim().min(1).max(120).optional().default("engineer"),
});

const SAFE_FIELD_NAME_BLOCKLIST = new Set(["__proto__", "constructor", "prototype", "toString", "valueOf"]);

const safeFieldNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, {
    message: "Field name must be an alphanumeric identifier starting with a letter.",
  })
  .refine((val) => !SAFE_FIELD_NAME_BLOCKLIST.has(val), {
    message: "Reserved prototype property names are forbidden in rule expressions.",
  });

export const ruleTargetScopeSchema = z.enum([
  "PROJECT",
  "BOQ_ITEM",
  "STRUCTURE",
  "SCHEDULE",
  "FACT",
]);

export const declarativeRuleExpressionSchema = z.object({
  targetScope: ruleTargetScopeSchema,
  /** Filter condition evaluated before deciding applicability. */
  applicability: z
    .object({
      field: safeFieldNameSchema,
      operator: z.enum(["EXISTS", "EQUALS", "CONTAINS", "GT", "GTE", "LT", "LTE"]),
      value: z.union([z.string(), z.number(), z.boolean()]).optional(),
    })
    .optional(),
  requiredFields: z.array(safeFieldNameSchema).min(1).max(20),
  /** Deterministic comparison expression executed only when verificationStatus === VERIFIED. */
  check: z
    .object({
      leftField: safeFieldNameSchema,
      operator: z.enum([
        "GT",
        "GTE",
        "LT",
        "LTE",
        "EQ",
        "NEQ",
        "BETWEEN",
        "NOT_EMPTY",
      ]),
      rightValue: z.union([z.number(), z.string(), z.boolean()]).optional(),
      maxValue: z.number().optional(),
      formulaLabel: z.string().trim().min(1).max(200),
    })
    .superRefine((check, ctx) => {
      if (
        typeof check.rightValue === "number" &&
        !Number.isFinite(check.rightValue)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["rightValue"],
          message: "rightValue must be a finite number.",
        });
      }
      if (
        typeof check.maxValue === "number" &&
        !Number.isFinite(check.maxValue)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["maxValue"],
          message: "maxValue must be a finite number.",
        });
      }
      if (check.operator === "BETWEEN") {
        if (
          typeof check.rightValue !== "number" ||
          typeof check.maxValue !== "number" ||
          !Number.isFinite(check.rightValue) ||
          !Number.isFinite(check.maxValue)
        ) {
          ctx.addIssue({
            code: "custom",
            message: "BETWEEN operator requires finite numeric rightValue (min) and maxValue (max).",
          });
        } else if (check.rightValue > check.maxValue) {
          ctx.addIssue({
            code: "custom",
            path: ["rightValue"],
            message: "BETWEEN lower bound (rightValue) must not exceed upper bound (maxValue).",
          });
        }
      }
      if (
        (check.operator === "GT" ||
          check.operator === "GTE" ||
          check.operator === "LT" ||
          check.operator === "LTE") &&
        (typeof check.rightValue !== "number" || !Number.isFinite(check.rightValue))
      ) {
        ctx.addIssue({
          code: "custom",
          message: `${check.operator} operator requires a finite numeric rightValue.`,
        });
      }
      if (check.operator === "EQ" || check.operator === "NEQ") {
        const missingOrEmpty =
          check.rightValue === undefined ||
          (typeof check.rightValue === "string" && check.rightValue.trim().length === 0) ||
          (typeof check.rightValue === "number" && !Number.isFinite(check.rightValue));
        if (missingOrEmpty) {
          ctx.addIssue({
            code: "custom",
            path: ["rightValue"],
            message: `${check.operator} operator requires a valid non-empty comparison rightValue.`,
          });
        }
      }
    }),
});

const UNRESOLVED_PLACEHOLDER_PATTERN =
  /\b(tbd|todo|placeholder|to\s+be\s+determined|to\s+be\s+decided)\b/i;
const VERIFIED_PLACEHOLDER_PATTERN =
  /\b(n\/?a|tbd|none|unknown|unverified|todo|placeholder|pending|to\s+be\s+determined|to\s+be\s+decided)\b/i;

export const createCustomRuleSchema = z
  .object({
    ruleCode: z
      .string()
      .trim()
      .min(3)
      .max(80)
      .regex(/^[A-Z0-9][A-Z0-9._-]+$/, {
        message: "ruleCode must use uppercase letters, digits, dots, underscores, or hyphens.",
      }),
    standardBody: z.enum(STANDARD_BODIES),
    standardName: z.string().trim().min(2).max(120),
    standardEdition: z.string().trim().max(60).optional().nullable(),
    clauseRef: z.string().trim().min(1).max(120),
    title: z.string().trim().min(3).max(200),
    description: z.string().trim().min(5).max(2000),
    severity: z.enum(FINDING_SEVERITIES).default("MEDIUM"),
    sourceReference: z.string().trim().min(5).max(500),
    verificationStatus: z.enum(RULE_VERIFICATION_STATUSES).default("UNVERIFIED"),
    expression: declarativeRuleExpressionSchema,
    isActive: z.boolean().optional().default(true),
  })
  .superRefine((val, ctx) => {
    const trimmedSource = val.sourceReference.trim();
    if (UNRESOLVED_PLACEHOLDER_PATTERN.test(trimmedSource)) {
      ctx.addIssue({
        code: "custom",
        path: ["sourceReference"],
        message: "sourceReference cannot contain unresolved placeholder text (e.g., TBD, TODO, placeholder).",
      });
      return;
    }
    if (
      val.verificationStatus === "VERIFIED" &&
      VERIFIED_PLACEHOLDER_PATTERN.test(trimmedSource)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["sourceReference"],
        message: "VERIFIED rules require a valid non-placeholder sourceReference.",
      });
    }
  });

export type RunValidationRequest = z.infer<typeof runValidationRequestSchema>;
export type ListFindingsQuery = z.infer<typeof listFindingsQuerySchema>;
export type ReviewFindingRequest = z.infer<typeof reviewFindingSchema>;
export type CreateCustomRuleRequest = z.infer<typeof createCustomRuleSchema>;
export type DeclarativeRuleExpression = z.infer<typeof declarativeRuleExpressionSchema>;
