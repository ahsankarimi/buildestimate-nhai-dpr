import { randomUUID } from "node:crypto";
import { and, desc, eq, like, or, sql, type SQL } from "drizzle-orm";
import { getDb, type AppDatabase } from "@/db";
import { auditLogs, projects, type ProjectRecord } from "@/db/schema";
import type {
  ListProjectsQuery,
  ParsedCreateProjectInput,
} from "./schemas";

export class DuplicateProjectCodeError extends Error {
  readonly projectCode: string;

  constructor(projectCode: string) {
    super(`A DPR project with code "${projectCode}" already exists.`);
    this.name = "DuplicateProjectCodeError";
    this.projectCode = projectCode;
  }
}

export interface ProjectSummaryStats {
  totalProjects: number;
  activeProjects: number;
  totalCorridorKm: number;
  totalEstimatedCostCr: number;
}

export interface ListProjectsResult {
  projects: ProjectRecord[];
  total: number;
  summary: ProjectSummaryStats;
}

function isUniqueProjectCodeError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  const msg = error.message.toLowerCase();
  const causeMsg =
    error.cause instanceof Error ? error.cause.message.toLowerCase() : "";

  return (
    msg.includes("unique constraint failed: projects.project_code") ||
    causeMsg.includes("unique constraint failed: projects.project_code") ||
    msg.includes("sqlite_constraint_unique") ||
    causeMsg.includes("sqlite_constraint_unique")
  );
}

export async function createProject(
  input: ParsedCreateProjectInput,
  db: AppDatabase = getDb()
): Promise<ProjectRecord> {
  const now = new Date().toISOString();
  const id = randomUUID();

  try {
    return await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(projects)
        .values({
          id,
          projectCode: input.projectCode,
          name: input.name,
          highwayNumber: input.highwayNumber,
          state: input.state,
          corridorLengthKm: input.corridorLengthKm,
          projectType: input.projectType,
          dprStage: input.dprStage ?? "DRAFT",
          consultantName: input.consultantName ?? null,
          estimatedCostCr: input.estimatedCostCr ?? null,
          status: input.status ?? "ACTIVE",
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      await tx.insert(auditLogs).values({
        id: randomUUID(),
        projectId: created.id,
        entityType: "project",
        entityId: created.id,
        action: "PROJECT_CREATED",
        actor: "system",
        metadataJson: JSON.stringify({
          projectCode: created.projectCode,
          highwayNumber: created.highwayNumber,
          projectType: created.projectType,
        }),
        createdAt: now,
      });

      return created;
    });
  } catch (error) {
    if (isUniqueProjectCodeError(error)) {
      throw new DuplicateProjectCodeError(input.projectCode);
    }
    throw error;
  }
}

export async function listProjects(
  query: Partial<ListProjectsQuery> = {},
  db: AppDatabase = getDb()
): Promise<ListProjectsResult> {
  const limit = query.limit ?? 50;
  const offset = query.offset ?? 0;

  const conditions: SQL[] = [];

  if (query.status) {
    conditions.push(eq(projects.status, query.status));
  }
  if (query.dprStage) {
    conditions.push(eq(projects.dprStage, query.dprStage));
  }
  if (query.projectType) {
    conditions.push(eq(projects.projectType, query.projectType));
  }
  if (query.search) {
    const pattern = `%${query.search}%`;
    const searchCondition = or(
      like(projects.projectCode, pattern),
      like(projects.name, pattern),
      like(projects.highwayNumber, pattern),
      like(projects.state, pattern)
    );
    if (searchCondition) {
      conditions.push(searchCondition);
    }
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [items, totalRows, summaryRows] = await Promise.all([
    db
      .select()
      .from(projects)
      .where(whereClause)
      .orderBy(desc(projects.createdAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)` })
      .from(projects)
      .where(whereClause),
    db
      .select({
        totalProjects: sql<number>`count(*)`,
        activeProjects: sql<number>`coalesce(sum(case when ${projects.status} = 'ACTIVE' then 1 else 0 end), 0)`,
        totalCorridorKm: sql<number>`coalesce(sum(${projects.corridorLengthKm}), 0)`,
        totalEstimatedCostCr: sql<number>`coalesce(sum(coalesce(${projects.estimatedCostCr}, 0)), 0)`,
      })
      .from(projects),
  ]);

  const summaryRow = summaryRows[0];

  return {
    projects: items,
    total: Number(totalRows[0]?.count ?? 0),
    summary: {
      totalProjects: Number(summaryRow?.totalProjects ?? 0),
      activeProjects: Number(summaryRow?.activeProjects ?? 0),
      totalCorridorKm: Number(Number(summaryRow?.totalCorridorKm ?? 0).toFixed(2)),
      totalEstimatedCostCr: Number(
        Number(summaryRow?.totalEstimatedCostCr ?? 0).toFixed(2)
      ),
    },
  };
}
