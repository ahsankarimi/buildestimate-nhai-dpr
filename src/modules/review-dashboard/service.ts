import { randomUUID } from "node:crypto";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { auditLogs } from "@/db/schema/audit";
import { crossDocFindings } from "@/db/schema/cross-doc";
import { documents, pages } from "@/db/schema/documents";
import { projects } from "@/db/schema/projects";
import { observations, validationFindings } from "@/db/schema/validation";
import { listProjectCrossDocOverview } from "@/modules/cross-doc/service";
import { listProjectFindings } from "@/modules/validation/service";
import {
  ReviewDashboardConflictError,
  ReviewDashboardNotFoundError,
  ReviewDashboardServiceUnavailableError,
  ReviewDashboardValidationError,
} from "./route-helpers";
import {
  OBSERVATION_STATUS_TRANSITIONS,
  type CrossDocAvailability,
  type CrossDocObservationLinkAvailability,
  type ObservationDto,
  type ObservationStatus,
  type ObservationType,
  type PaginatedAuditLogsResult,
  type PaginatedObservationsResult,
  type ReviewDashboardOverviewResult,
  type ReviewDashboardSchemaAvailability,
} from "./types";

const REQUIRED_CROSS_DOC_TABLES = [
  "cross_doc_jobs",
  "cross_doc_evidence_items",
  "cross_doc_findings",
  "cross_doc_finding_evidence",
  "cross_doc_finding_reviews",
] as const;

const LOCAL_DEMO_NOTICE =
  "Local Demo Review Context (No Auth / RBAC): Not production-secure multi-user access; actions are recorded under unauthenticated-local-demo.";

const OBSERVATIONS_BASE_COLUMNS = {
  id: observations.id,
  projectId: observations.projectId,
  findingId: observations.findingId,
  documentId: observations.documentId,
  pageId: observations.pageId,
  authorName: observations.authorName,
  authorRole: observations.authorRole,
  observationType: observations.observationType,
  status: observations.status,
  comment: observations.comment,
  createdAt: observations.createdAt,
  updatedAt: observations.updatedAt,
};

function normalizePagination(offset?: number, limit?: number): {
  offset: number;
  limit: number;
} {
  const safeOffset = offset ?? 0;
  const safeLimit = limit ?? 25;
  if (!Number.isInteger(safeOffset) || safeOffset < 0) {
    throw new ReviewDashboardValidationError(
      "offset must be a non-negative integer."
    );
  }
  if (!Number.isInteger(safeLimit) || safeLimit < 1 || safeLimit > 50) {
    throw new ReviewDashboardValidationError(
      "limit must be an integer between 1 and 50."
    );
  }
  return { offset: safeOffset, limit: safeLimit };
}

/**
 * Introspects actual SQLite tables and columns at runtime rather than assuming
 * Drizzle TypeScript schema definitions match applied migrations.
 */
export async function detectReviewDashboardSchemaAvailability(
  db: AppDatabase
): Promise<ReviewDashboardSchemaAvailability> {
  const tableRows = await db.all<{ name: string }>(
    sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'cross_doc_%'`
  );
  const presentTables = new Set(tableRows.map((r) => r.name));
  const has0008 = REQUIRED_CROSS_DOC_TABLES.every((t) => presentTables.has(t));

  const crossDocAvailability: CrossDocAvailability = has0008
    ? {
        available: true,
        reason: "AVAILABLE",
        message: "Cross-document comparison tables (migration 0008) are available.",
      }
    : {
        available: false,
        reason: "MIGRATION_0008_NOT_APPLIED",
        message:
          "Cross-document tables are unavailable because migration 0008 has not been applied.",
      };

  let has0009Column = false;
  if (has0008) {
    const colRows = await db.all<{ name: string }>(
      sql`PRAGMA table_info(observations)`
    );
    has0009Column = colRows.some((r) => r.name === "cross_doc_finding_id");
  }

  const crossDocObservationLinkAvailability: CrossDocObservationLinkAvailability =
    !has0008
      ? {
          available: false,
          reason: "MIGRATION_0008_NOT_APPLIED",
          message:
            "Cross-document observation linking is unavailable because migration 0008 has not been applied.",
        }
      : has0009Column
        ? {
            available: true,
            reason: "AVAILABLE",
            message:
              "Cross-document observation linking (migration 0009) is available.",
          }
        : {
            available: false,
            reason: "MIGRATION_0009_NOT_APPLIED",
            message:
              "Cross-document observation linking is unavailable because migration 0009 has not been applied.",
          };

  return {
    crossDocAvailability,
    crossDocObservationLinkAvailability,
  };
}

async function assertProjectExists(db: AppDatabase, projectId: string) {
  const [project] = await db
    .select({
      id: projects.id,
      projectCode: projects.projectCode,
      name: projects.name,
      highwayNumber: projects.highwayNumber,
      state: projects.state,
      corridorLengthKm: projects.corridorLengthKm,
    })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) {
    throw new ReviewDashboardNotFoundError(`Project ${projectId} not found.`);
  }
  return project;
}

export async function getProjectReviewDashboardOverview(
  db: AppDatabase,
  projectId: string,
  query: { offset?: number; limit?: number } = {}
): Promise<ReviewDashboardOverviewResult> {
  const project = await assertProjectExists(db, projectId);
  const { offset, limit } = normalizePagination(query.offset, query.limit);
  const { crossDocAvailability, crossDocObservationLinkAvailability } =
    await detectReviewDashboardSchemaAvailability(db);

  const crossDoc = crossDocAvailability.available
    ? await (async () => {
        const overview = await listProjectCrossDocOverview(db, projectId, {
          offset,
          limit,
        });
        return {
          job: overview.job,
          coverageSummary: overview.coverageSummary,
          findings: overview.findings,
          pagination: overview.pagination,
        };
      })()
    : null;

  const validationResult = await listProjectFindings(db, projectId, {});

  const obsStatusRows = await db
    .select({
      status: observations.status,
      count: sql<number>`COUNT(*)`,
    })
    .from(observations)
    .where(eq(observations.projectId, projectId))
    .groupBy(observations.status);

  let open = 0;
  let inDiscussion = 0;
  let closed = 0;
  for (const row of obsStatusRows) {
    const count = Number(row.count ?? 0);
    if (row.status === "OPEN") open = count;
    else if (row.status === "IN_DISCUSSION") inDiscussion = count;
    else if (row.status === "CLOSED") closed = count;
  }

  const [auditCountRow] = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(auditLogs)
    .where(eq(auditLogs.projectId, projectId));

  return {
    project,
    localDemoNotice: LOCAL_DEMO_NOTICE,
    crossDocAvailability,
    crossDocObservationLinkAvailability,
    crossDoc,
    validationSummary: validationResult.summary,
    observationCounts: {
      open,
      inDiscussion,
      closed,
      total: open + inDiscussion + closed,
    },
    auditLogCount: Number(auditCountRow?.count ?? 0),
  };
}

export async function listProjectObservations(
  db: AppDatabase,
  projectId: string,
  query: {
    status?: ObservationStatus;
    observationType?: ObservationType;
    findingId?: string;
    crossDocFindingId?: string;
    offset?: number;
    limit?: number;
  } = {}
): Promise<PaginatedObservationsResult> {
  await assertProjectExists(db, projectId);
  const { offset, limit } = normalizePagination(query.offset, query.limit);
  const { crossDocObservationLinkAvailability } =
    await detectReviewDashboardSchemaAvailability(db);

  if (query.crossDocFindingId && !crossDocObservationLinkAvailability.available) {
    throw new ReviewDashboardServiceUnavailableError(
      crossDocObservationLinkAvailability.message,
      "OBSERVATION_CROSS_DOC_LINK_UNAVAILABLE"
    );
  }

  const conditions: SQL[] = [eq(observations.projectId, projectId)];
  if (query.status) {
    conditions.push(eq(observations.status, query.status));
  }
  if (query.observationType) {
    conditions.push(eq(observations.observationType, query.observationType));
  }
  if (query.findingId) {
    conditions.push(eq(observations.findingId, query.findingId));
  }
  if (query.crossDocFindingId) {
    conditions.push(
      eq(observations.crossDocFindingId, query.crossDocFindingId)
    );
  }

  const whereClause = and(...conditions);

  const [countRow] = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(observations)
    .where(whereClause);

  const rows: ObservationDto[] = crossDocObservationLinkAvailability.available
    ? await db
        .select({
          ...OBSERVATIONS_BASE_COLUMNS,
          crossDocFindingId: observations.crossDocFindingId,
        })
        .from(observations)
        .where(whereClause)
        .orderBy(desc(observations.createdAt), desc(observations.id))
        .limit(limit)
        .offset(offset)
    : (
        await db
          .select(OBSERVATIONS_BASE_COLUMNS)
          .from(observations)
          .where(whereClause)
          .orderBy(desc(observations.createdAt), desc(observations.id))
          .limit(limit)
          .offset(offset)
      ).map((row) => ({
        ...row,
        crossDocFindingId: null,
      }));

  return {
    observations: rows,
    crossDocObservationLinkAvailability,
    pagination: {
      offset,
      limit,
      total: Number(countRow?.count ?? 0),
    },
  };
}

export async function createProjectObservation(
  db: AppDatabase,
  projectId: string,
  input: {
    observationType: ObservationType;
    comment: string;
    findingId?: string | null;
    crossDocFindingId?: string | null;
    documentId?: string | null;
    pageId?: string | null;
    authorRole?: string;
    authorName?: string | null;
  }
): Promise<ObservationDto> {
  await assertProjectExists(db, projectId);

  const trimmedComment = input.comment.trim();
  if (!trimmedComment) {
    throw new ReviewDashboardValidationError(
      "Observation comment cannot be empty."
    );
  }
  if (input.findingId && input.crossDocFindingId) {
    throw new ReviewDashboardValidationError(
      "An observation can link to at most one of findingId or crossDocFindingId."
    );
  }

  const { crossDocObservationLinkAvailability } =
    await detectReviewDashboardSchemaAvailability(db);

  if (input.crossDocFindingId && !crossDocObservationLinkAvailability.available) {
    throw new ReviewDashboardServiceUnavailableError(
      crossDocObservationLinkAvailability.message,
      "OBSERVATION_CROSS_DOC_LINK_UNAVAILABLE"
    );
  }

  // Project-scoped FK verification before insert
  if (input.findingId) {
    const [finding] = await db
      .select({ id: validationFindings.id })
      .from(validationFindings)
      .where(
        and(
          eq(validationFindings.id, input.findingId),
          eq(validationFindings.projectId, projectId)
        )
      )
      .limit(1);
    if (!finding) {
      throw new ReviewDashboardNotFoundError(
        `Validation finding ${input.findingId} not found for project ${projectId}.`
      );
    }
  }

  if (input.crossDocFindingId) {
    const [cdf] = await db
      .select({ id: crossDocFindings.id })
      .from(crossDocFindings)
      .where(
        and(
          eq(crossDocFindings.id, input.crossDocFindingId),
          eq(crossDocFindings.projectId, projectId)
        )
      )
      .limit(1);
    if (!cdf) {
      throw new ReviewDashboardNotFoundError(
        `Cross-document finding ${input.crossDocFindingId} not found for project ${projectId}.`
      );
    }
  }

  if (input.documentId) {
    const [doc] = await db
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          eq(documents.id, input.documentId),
          eq(documents.projectId, projectId)
        )
      )
      .limit(1);
    if (!doc) {
      throw new ReviewDashboardNotFoundError(
        `Document ${input.documentId} not found for project ${projectId}.`
      );
    }
  }

  if (input.pageId) {
    const pageConditions: SQL[] = [
      eq(pages.id, input.pageId),
      eq(documents.projectId, projectId),
    ];
    if (input.documentId) {
      pageConditions.push(eq(pages.documentId, input.documentId));
    }
    const [page] = await db
      .select({ id: pages.id })
      .from(pages)
      .innerJoin(documents, eq(pages.documentId, documents.id))
      .where(and(...pageConditions))
      .limit(1);
    if (!page) {
      throw new ReviewDashboardNotFoundError(
        `Page ${input.pageId} not found for project ${projectId}.`
      );
    }
  }

  const nowIso = new Date().toISOString();
  const obsId = randomUUID();
  const authorRole = input.authorRole?.trim() || "engineer";
  // Auth/RBAC is absent; never trust client-supplied authorName as verified auth.
  const authorName = "unauthenticated-local-demo";

  await db.transaction(async (tx) => {
    const baseValues = {
      id: obsId,
      projectId,
      findingId: input.findingId ?? null,
      documentId: input.documentId ?? null,
      pageId: input.pageId ?? null,
      authorName,
      authorRole,
      observationType: input.observationType,
      status: "OPEN" as const,
      comment: trimmedComment,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    if (crossDocObservationLinkAvailability.available) {
      await tx.insert(observations).values({
        ...baseValues,
        crossDocFindingId: input.crossDocFindingId ?? null,
      });
    } else {
      await tx.run(
        sql`INSERT INTO observations (
          id, project_id, finding_id, document_id, page_id,
          author_name, author_role, observation_type, status, comment,
          created_at, updated_at
        ) VALUES (
          ${obsId}, ${projectId}, ${input.findingId ?? null}, ${input.documentId ?? null}, ${input.pageId ?? null},
          ${authorName}, ${authorRole}, ${input.observationType}, ${"OPEN"}, ${trimmedComment},
          ${nowIso}, ${nowIso}
        )`
      );
    }

    await tx.insert(auditLogs).values({
      id: randomUUID(),
      projectId,
      entityType: "observation",
      entityId: obsId,
      action: "OBSERVATION_CREATED",
      actor: "engineer",
      metadataJson: JSON.stringify({
        observationType: input.observationType,
        status: "OPEN",
        findingId: input.findingId ?? null,
        crossDocFindingId: input.crossDocFindingId ?? null,
        documentId: input.documentId ?? null,
        pageId: input.pageId ?? null,
        unauthenticatedDemoContext: true,
      }),
      createdAt: nowIso,
    });
  });

  return {
    id: obsId,
    projectId,
    findingId: input.findingId ?? null,
    crossDocFindingId: input.crossDocFindingId ?? null,
    documentId: input.documentId ?? null,
    pageId: input.pageId ?? null,
    authorName,
    authorRole,
    observationType: input.observationType,
    status: "OPEN",
    comment: trimmedComment,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export async function updateObservationStatus(
  db: AppDatabase,
  projectId: string,
  observationId: string,
  input: {
    status: ObservationStatus;
    note?: string | null;
  }
): Promise<ObservationDto> {
  await assertProjectExists(db, projectId);
  const { crossDocObservationLinkAvailability } =
    await detectReviewDashboardSchemaAvailability(db);

  const nowIso = new Date().toISOString();

  return await db.transaction(async (tx) => {
    const existingRows = crossDocObservationLinkAvailability.available
      ? await tx
          .select({
            ...OBSERVATIONS_BASE_COLUMNS,
            crossDocFindingId: observations.crossDocFindingId,
          })
          .from(observations)
          .where(
            and(
              eq(observations.id, observationId),
              eq(observations.projectId, projectId)
            )
          )
          .limit(1)
      : (
          await tx
            .select(OBSERVATIONS_BASE_COLUMNS)
            .from(observations)
            .where(
              and(
                eq(observations.id, observationId),
                eq(observations.projectId, projectId)
              )
            )
            .limit(1)
        ).map((row) => ({ ...row, crossDocFindingId: null }));

    const existing = existingRows[0];
    if (!existing) {
      throw new ReviewDashboardNotFoundError(
        `Observation ${observationId} not found for project ${projectId}.`
      );
    }

    const allowedNext = OBSERVATION_STATUS_TRANSITIONS[existing.status];
    if (!allowedNext.includes(input.status)) {
      throw new ReviewDashboardConflictError(
        `Invalid observation status transition from ${existing.status} to ${input.status}.`,
        "INVALID_OBSERVATION_STATUS_TRANSITION"
      );
    }

    // Preserve original observations.comment unchanged.
    await tx
      .update(observations)
      .set({
        status: input.status,
        updatedAt: nowIso,
      })
      .where(
        and(
          eq(observations.id, observationId),
          eq(observations.projectId, projectId)
        )
      );

    await tx.insert(auditLogs).values({
      id: randomUUID(),
      projectId,
      entityType: "observation",
      entityId: observationId,
      action: "OBSERVATION_STATUS_UPDATED",
      actor: "engineer",
      metadataJson: JSON.stringify({
        previousStatus: existing.status,
        newStatus: input.status,
        note: input.note?.trim() || null,
        unauthenticatedDemoContext: true,
      }),
      createdAt: nowIso,
    });

    return {
      ...existing,
      status: input.status,
      updatedAt: nowIso,
    };
  });
}

export async function listProjectAuditLogs(
  db: AppDatabase,
  projectId: string,
  query: {
    entityType?: string;
    action?: string;
    offset?: number;
    limit?: number;
  } = {}
): Promise<PaginatedAuditLogsResult> {
  await assertProjectExists(db, projectId);
  const { offset, limit } = normalizePagination(query.offset, query.limit);

  const conditions: SQL[] = [eq(auditLogs.projectId, projectId)];
  if (query.entityType) {
    conditions.push(eq(auditLogs.entityType, query.entityType));
  }
  if (query.action) {
    conditions.push(eq(auditLogs.action, query.action));
  }

  const whereClause = and(...conditions);

  const [countRow] = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(auditLogs)
    .where(whereClause);

  const rows = await db
    .select()
    .from(auditLogs)
    .where(whereClause)
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(limit)
    .offset(offset);

  return {
    auditLogs: rows,
    pagination: {
      offset,
      limit,
      total: Number(countRow?.count ?? 0),
    },
  };
}
