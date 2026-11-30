import type {
  CrossDocFindingRecord,
  CrossDocJobRecord,
} from "@/db/schema/cross-doc";
import type { AuditLogRecord } from "@/db/schema/audit";
import type { CrossDocCoverageSummary } from "@/modules/cross-doc/types";
import type { ValidationSummaryCounts } from "@/modules/validation/types";

export const OBSERVATION_TYPES = [
  "TECHNICAL_QUERY",
  "NON_CONFORMANCE",
  "DATA_GAP",
  "REVIEW_NOTE",
] as const;

export const OBSERVATION_STATUSES = [
  "OPEN",
  "IN_DISCUSSION",
  "CLOSED",
] as const;

export type ObservationType = (typeof OBSERVATION_TYPES)[number];
export type ObservationStatus = (typeof OBSERVATION_STATUSES)[number];

export const OBSERVATION_STATUS_TRANSITIONS: Record<
  ObservationStatus,
  readonly ObservationStatus[]
> = {
  OPEN: ["IN_DISCUSSION"],
  IN_DISCUSSION: ["CLOSED"],
  CLOSED: ["IN_DISCUSSION"],
};

export interface CrossDocAvailability {
  available: boolean;
  reason: "AVAILABLE" | "MIGRATION_0008_NOT_APPLIED";
  message: string;
}

export interface CrossDocObservationLinkAvailability {
  available: boolean;
  reason:
    | "AVAILABLE"
    | "MIGRATION_0008_NOT_APPLIED"
    | "MIGRATION_0009_NOT_APPLIED";
  message: string;
}

export interface ReviewDashboardSchemaAvailability {
  crossDocAvailability: CrossDocAvailability;
  crossDocObservationLinkAvailability: CrossDocObservationLinkAvailability;
}

export interface ObservationDto {
  id: string;
  projectId: string;
  findingId: string | null;
  crossDocFindingId: string | null;
  documentId: string | null;
  pageId: string | null;
  authorName: string;
  authorRole: string;
  observationType: ObservationType;
  status: ObservationStatus;
  comment: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReviewDashboardOverviewResult {
  project: {
    id: string;
    projectCode: string;
    name: string;
    highwayNumber: string;
    state: string;
    corridorLengthKm: number;
  };
  localDemoNotice: string;
  crossDocAvailability: CrossDocAvailability;
  crossDocObservationLinkAvailability: CrossDocObservationLinkAvailability;
  crossDoc: {
    job: CrossDocJobRecord | null;
    coverageSummary: CrossDocCoverageSummary | null;
    findings: CrossDocFindingRecord[];
    pagination: {
      offset: number;
      limit: number;
      total: number;
    };
  } | null;
  validationSummary: ValidationSummaryCounts;
  observationCounts: {
    open: number;
    inDiscussion: number;
    closed: number;
    total: number;
  };
  auditLogCount: number;
}

export interface PaginatedObservationsResult {
  observations: ObservationDto[];
  crossDocObservationLinkAvailability: CrossDocObservationLinkAvailability;
  pagination: {
    offset: number;
    limit: number;
    total: number;
  };
}

export interface PaginatedAuditLogsResult {
  auditLogs: AuditLogRecord[];
  pagination: {
    offset: number;
    limit: number;
    total: number;
  };
}
