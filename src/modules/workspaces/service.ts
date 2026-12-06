import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, gt, inArray, lte, or, sql } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { auditLogs } from "@/db/schema/audit";
import { crossDocFindingReviews } from "@/db/schema/cross-doc";
import { documents, pages } from "@/db/schema/documents";
import {
  evidenceReferences,
  extractedBoqItems,
  extractedFacts,
  extractedStructures,
  extractionJobs,
  extractionResults,
} from "@/db/schema/extraction";
import { projects, type ProjectRecord, type ProjectType } from "@/db/schema/projects";
import {
  visitorWorkspaces,
  type VisitorWorkspaceRecord,
} from "@/db/schema/workspaces";
import { DEFAULT_CANONICAL_PROJECT_ID, getEnv } from "@/lib/env";

export const DEFAULT_WORKSPACE_TTL_HOURS = 4;
export const MAX_ACTIVE_WORKSPACES_PER_IP = 5;
export const MAX_TOTAL_ACTIVE_WORKSPACES = 100;

export class WorkspaceQuotaExceededError extends Error {
  readonly statusCode = 429;
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceQuotaExceededError";
  }
}

export class WorkspaceNotFoundError extends Error {
  readonly statusCode = 404;
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceNotFoundError";
  }
}

export class WorkspaceBusyError extends Error {
  readonly statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceBusyError";
  }
}

const TRANSIENT_BUSY_CODES = new Set([
  "SQLITE_BUSY",
  "SQLITE_BUSY_SNAPSHOT",
  "SQLITE_BUSY_RECOVERY",
  "SQLITE_LOCKED",
  "SQLITE_LOCKED_SHAREDCACHE",
]);

export function isTransientSqliteBusyError(error: unknown, depth = 0): boolean {
  if (!error || depth > 3) {
    return false;
  }
  if (
    error instanceof WorkspaceQuotaExceededError ||
    error instanceof WorkspaceNotFoundError ||
    error instanceof WorkspaceBusyError
  ) {
    return false;
  }

  if (typeof error === "object") {
    const errObj = error as {
      code?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    if (
      typeof errObj.code === "string" &&
      TRANSIENT_BUSY_CODES.has(errObj.code.toUpperCase())
    ) {
      return true;
    }
    if (typeof errObj.message === "string") {
      const msg = errObj.message.toLowerCase();
      if (
        msg.includes("sqlite_busy") ||
        msg.includes("sqlite_locked") ||
        msg.includes("database is locked") ||
        msg.includes("database is busy") ||
        msg.includes("database table is locked") ||
        msg.includes("cannot start a transaction within a transaction")
      ) {
        return true;
      }
    }
    if (errObj.cause !== undefined) {
      return isTransientSqliteBusyError(errObj.cause, depth + 1);
    }
  }

  return false;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function hashSha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function hashesMatch(aHex: string, bHex: string): boolean {
  if (!aHex || !bHex || aHex.length !== bHex.length) {
    return false;
  }
  try {
    return timingSafeEqual(
      Buffer.from(aHex, "hex"),
      Buffer.from(bHex, "hex")
    );
  } catch {
    return false;
  }
}

async function deleteProjectSafely(
  db: AppDatabase,
  projectId: string,
  canonicalProjectId: string
): Promise<boolean> {
  if (!projectId || projectId.toLowerCase() === canonicalProjectId.toLowerCase()) {
    return false;
  }

  await db.transaction(async (tx) => {
    // cross_doc_finding_reviews has ON DELETE RESTRICT on projects.id
    await tx
      .delete(crossDocFindingReviews)
      .where(eq(crossDocFindingReviews.projectId, projectId));
    await tx.delete(auditLogs).where(eq(auditLogs.projectId, projectId));
    await tx.delete(projects).where(eq(projects.id, projectId));
  });

  return true;
}

export async function cleanupExpiredVisitorWorkspaces(
  db: AppDatabase,
  options?: {
    nowIso?: string;
    limit?: number;
    canonicalProjectId?: string;
  }
): Promise<{ deletedCount: number; deletedProjectIds: string[] }> {
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const limit = Math.max(1, Math.min(options?.limit ?? 20, 100));
  const canonicalId =
    options?.canonicalProjectId ??
    (() => {
      try {
        return getEnv().PUBLIC_CANONICAL_PROJECT_ID;
      } catch {
        return DEFAULT_CANONICAL_PROJECT_ID;
      }
    })();

  const candidates = await db
    .select({
      id: visitorWorkspaces.id,
      projectId: visitorWorkspaces.projectId,
    })
    .from(visitorWorkspaces)
    .where(
      or(
        lte(visitorWorkspaces.expiresAt, nowIso),
        inArray(visitorWorkspaces.status, ["EXPIRED", "DELETED"])
      )
    )
    .limit(limit);

  const deletedProjectIds: string[] = [];
  for (const row of candidates) {
    const deleted = await deleteProjectSafely(db, row.projectId, canonicalId);
    if (deleted) {
      deletedProjectIds.push(row.projectId);
    }
  }

  return {
    deletedCount: deletedProjectIds.length,
    deletedProjectIds,
  };
}

type DbExecutor = Pick<AppDatabase, "insert" | "select" | "update" | "delete">;

async function seedWorkspaceSampleDpr(
  db: DbExecutor,
  projectId: string,
  nowIso: string
): Promise<void> {
  const docId = randomUUID();
  const page1Id = randomUUID();
  const page2Id = randomUUID();
  const extJobId = randomUUID();
  const extRes1Id = randomUUID();
  const extRes2Id = randomUUID();
  const evRef1Id = randomUUID();
  const evRef2Id = randomUUID();

  await db.insert(documents).values({
    id: docId,
    projectId,
    title: "Sample DPR Extract (Isolated Workspace)",
    documentType: "MAIN_REPORT",
    fileName: "workspace-sample-dpr.pdf",
    storageKey: `workspaces/${projectId}/workspace-sample-dpr.pdf`,
    mimeType: "application/pdf",
    fileSizeBytes: 98400,
    sha256Checksum: hashSha256Hex(`workspace-sample:${projectId}`),
    pageCount: 2,
    tableCount: 1,
    ingestionStatus: "PARSED",
    processingStartedAt: nowIso,
    processingCompletedAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  await db.insert(pages).values([
    {
      id: page1Id,
      documentId: docId,
      pageNumber: 1,
      sectionHeading: "Executive Summary & Design Parameters",
      rawText:
        "Four-Laning of Highway Corridor (Total Length 56.23 km). Design Speed 100 km/h (Plain/Rolling terrain), Lane Width 3.5 m, 4-Lane Main Carriageway 14.0 m, Proposed ROW 60.0 m.",
      charCount: 175,
      textSource: "DIGITAL",
      ocrStatus: "NOT_NEEDED",
      extractionStatus: "EXTRACTED",
      createdAt: nowIso,
    },
    {
      id: page2Id,
      documentId: docId,
      pageNumber: 2,
      sectionHeading: "BOQ & Schedule Summary",
      rawText:
        "BOQ Item 1: Earthwork Embankment 12000 cum @ Rs. 450/cum = Rs. 54,00,000. BOQ Item 2: Granular Sub-Base (GSB) 4500 cum @ Rs. 1,650/cum = Rs. 74,25,000. Project duration 730 days.",
      charCount: 180,
      textSource: "DIGITAL",
      ocrStatus: "NOT_NEEDED",
      extractionStatus: "EXTRACTED",
      createdAt: nowIso,
    },
  ]);

  await db.insert(extractionJobs).values({
    id: extJobId,
    projectId,
    documentId: docId,
    documentClassification: "MAIN_REPORT",
    targetCategoriesJson: JSON.stringify([
      "PROJECT_METADATA",
      "BOQ_INFORMATION",
      "BRIDGES_STRUCTURES",
    ]),
    status: "COMPLETED",
    modelName: "workspace-seed",
    promptVersion: "v1",
    schemaVersion: "v1",
    totalPages: 2,
    totalChunks: 1,
    completedChunks: 1,
    failedChunks: 0,
    chunkMaxPages: 2,
    chunkMaxChars: 10000,
    contentHash: hashSha256Hex(`workspace-job:${projectId}`),
    startedAt: nowIso,
    completedAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  await db.insert(extractionResults).values([
    {
      id: extRes1Id,
      jobId: extJobId,
      projectId,
      documentId: docId,
      category: "PROJECT_METADATA",
      fieldKey: "corridor_chainage_span",
      itemLabel: "Highway Corridor Length",
      extractedValueJson: JSON.stringify({
        chainageFromKm: 116.67,
        chainageToKm: 172.9,
        corridorLengthKm: 56.23,
      }),
      normalizedValueJson: JSON.stringify({ value: 56.23, unit: "km" }),
      sourcePageNumber: 1,
      evidenceSnippet:
        "Design Speed 100 km/h (Plain/Rolling terrain), Lane Width 3.5 m, Proposed ROW 60.0 m.",
      confidence: 0.94,
      extractionStatus: "EXTRACTED",
      verificationStatus: "VERIFIED",
      reviewStatus: "PENDING_REVIEW",
      modelName: "workspace-seed",
      promptVersion: "v1",
      schemaVersion: "v1",
      dedupKey: `ws:${projectId}:corridor_chainage_span`,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: extRes2Id,
      jobId: extJobId,
      projectId,
      documentId: docId,
      category: "BOQ_INFORMATION",
      fieldKey: "boq_item_2_01",
      itemLabel: "Item 2.01 Embankment Construction",
      extractedValueJson: JSON.stringify({
        itemNumber: "2.01",
        quantity: -1250,
        rate: 150,
        amount: -187500,
      }),
      normalizedValueJson: JSON.stringify({
        quantity: -1250,
        rate: 150,
        amount: -187500,
      }),
      sourcePageNumber: 2,
      evidenceSnippet:
        "BOQ Item 1: Earthwork Embankment 12000 cum @ Rs. 450/cum = Rs. 54,00,000.",
      confidence: 0.91,
      extractionStatus: "NEEDS_REVIEW",
      verificationStatus: "VERIFIED",
      reviewStatus: "PENDING_REVIEW",
      modelName: "workspace-seed",
      promptVersion: "v1",
      schemaVersion: "v1",
      dedupKey: `ws:${projectId}:boq_item_2_01`,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ]);

  await db.insert(evidenceReferences).values([
    {
      id: evRef1Id,
      extractionResultId: extRes1Id,
      documentId: docId,
      pageId: page1Id,
      pageNumber: 1,
      evidenceSnippet:
        "Design Speed 100 km/h (Plain/Rolling terrain), Lane Width 3.5 m, Proposed ROW 60.0 m.",
      verified: true,
      verificationMethod: "EXACT",
      matchOffset: 0,
      createdAt: nowIso,
    },
    {
      id: evRef2Id,
      extractionResultId: extRes2Id,
      documentId: docId,
      pageId: page2Id,
      pageNumber: 2,
      evidenceSnippet:
        "BOQ Item 1: Earthwork Embankment 12000 cum @ Rs. 450/cum = Rs. 54,00,000.",
      verified: true,
      verificationMethod: "EXACT",
      matchOffset: 0,
      createdAt: nowIso,
    },
  ]);

  await db.insert(extractedFacts).values({
    id: randomUUID(),
    projectId,
    documentId: docId,
    pageId: page1Id,
    jobId: extJobId,
    extractionResultId: extRes1Id,
    factCategory: "ALIGNMENT",
    factKey: "corridor_length_km",
    factValue: "56.23",
    numericValue: 56.23,
    unit: "km",
    chainageFromKm: 116.67,
    chainageToKm: 172.9,
    sourcePageNumber: 1,
    extractionStatus: "EXTRACTED",
    reviewStatus: "PENDING_REVIEW",
    confidence: 0.94,
    sourceQuote:
      "Four-Laning of Highway Corridor (Total Length 56.23 km).",
    createdAt: nowIso,
  });

  await db.insert(extractedBoqItems).values([
    {
      id: randomUUID(),
      jobId: extJobId,
      extractionResultId: extRes1Id,
      projectId,
      documentId: docId,
      pageId: page2Id,
      sourcePageNumber: 2,
      itemNumber: "1.01",
      morthSpecRef: "Clause 201",
      description: "Earthwork in Embankment Construction",
      unit: "cum",
      rawQuantity: "12000",
      rawRate: "450",
      rawAmount: "5400000",
      normalizedQuantity: 12000,
      normalizedRateInr: 450,
      normalizedAmountInr: 5400000,
      confidence: 0.92,
      extractionStatus: "EXTRACTED",
      createdAt: nowIso,
    },
    {
      id: randomUUID(),
      jobId: extJobId,
      extractionResultId: extRes2Id,
      projectId,
      documentId: docId,
      pageId: page2Id,
      sourcePageNumber: 2,
      itemNumber: "2.01",
      morthSpecRef: "Clause 305",
      description: "Embankment Construction (Negative Quantity Sample)",
      unit: "cum",
      rawQuantity: "-1250",
      rawRate: "150",
      rawAmount: "-187500",
      normalizedQuantity: -1250,
      normalizedRateInr: 150,
      normalizedAmountInr: -187500,
      confidence: 0.91,
      extractionStatus: "NEEDS_REVIEW",
      createdAt: nowIso,
    },
  ]);

  await db.insert(extractedStructures).values({
    id: randomUUID(),
    jobId: extJobId,
    extractionResultId: extRes1Id,
    projectId,
    documentId: docId,
    pageId: page1Id,
    sourcePageNumber: 1,
    structureIdCode: "MJB-1",
    structureType: "MAJOR_BRIDGE",
    chainage: "Km 125+400",
    spanArrangement: "3 x 25m",
    numberOfSpans: 3,
    totalLength: "75m",
    carriagewayWidth: "12.0m",
    confidence: 0.89,
    extractionStatus: "EXTRACTED",
    createdAt: nowIso,
  });
}

export interface CreateVisitorWorkspaceParams {
  jti: string;
  clientIp?: string;
  name?: string;
  highwayNumber?: string;
  state?: string;
  corridorLengthKm?: number;
  projectType?: ProjectType;
  ttlHours?: number;
  seedSampleData?: boolean;
  /** Test hook to simulate a mid-transaction failure after inserting project/workspace rows. */
  onBeforeSeedSample?: () => Promise<void> | void;
}

let workspaceCreateQueue: Promise<void> = Promise.resolve();

function withWorkspaceCreateLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = workspaceCreateQueue.then(fn, fn);
  workspaceCreateQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export async function createIsolatedVisitorWorkspace(
  db: AppDatabase,
  params: CreateVisitorWorkspaceParams
): Promise<{
  workspace: VisitorWorkspaceRecord;
  project: ProjectRecord;
}> {
  return withWorkspaceCreateLock(async () => {
    const now = new Date();
    const nowIso = now.toISOString();

    await cleanupExpiredVisitorWorkspaces(db, { nowIso, limit: 25 });

    const ipHash = params.clientIp ? hashSha256Hex(`ip:${params.clientIp}`) : null;
    const workspaceId = randomUUID();
    const projectId = randomUUID();
    const ttlHours = params.ttlHours ?? DEFAULT_WORKSPACE_TTL_HOURS;
    const expiresAt = new Date(
      now.getTime() + ttlHours * 60 * 60 * 1000
    ).toISOString();

    const projectCode = `NHAI-WS-${projectId.slice(0, 8).toUpperCase()}`;
    const projectRecord: ProjectRecord = {
      id: projectId,
      projectCode,
      name: params.name?.trim() || `Visitor DPR Workspace (${projectId.slice(0, 6)})`,
      highwayNumber: params.highwayNumber?.trim() || "NH-753B",
      state: params.state?.trim() || "Gujarat",
      corridorLengthKm: params.corridorLengthKm ?? 56.23,
      projectType: params.projectType ?? "HAM",
      dprStage: "DRAFT",
      consultantName: "Public Preview Visitor",
      estimatedCostCr: null,
      status: "ACTIVE",
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const workspaceRecord: VisitorWorkspaceRecord = {
      id: workspaceId,
      projectId,
      ownerTokenHash: hashSha256Hex(params.jti),
      createdByIpHash: ipHash,
      status: "ACTIVE",
      expiresAt,
      lastAccessedAt: nowIso,
      createdAt: nowIso,
    };

    const MAX_TX_ATTEMPTS = 4;
    const BASE_RETRY_DELAY_MS = 25;

    for (let attempt = 1; attempt <= MAX_TX_ATTEMPTS; attempt++) {
      try {
        await db.transaction(
          async (tx) => {
            const [totalRow] = await tx
              .select({ count: sql<number>`count(*)` })
              .from(visitorWorkspaces)
              .where(
                and(
                  eq(visitorWorkspaces.status, "ACTIVE"),
                  gt(visitorWorkspaces.expiresAt, nowIso)
                )
              );

            if ((totalRow?.count ?? 0) >= MAX_TOTAL_ACTIVE_WORKSPACES) {
              throw new WorkspaceQuotaExceededError(
                "Maximum active public workspaces reached. Please try again later."
              );
            }

            if (ipHash) {
              const [ipRow] = await tx
                .select({ count: sql<number>`count(*)` })
                .from(visitorWorkspaces)
                .where(
                  and(
                    eq(visitorWorkspaces.createdByIpHash, ipHash),
                    eq(visitorWorkspaces.status, "ACTIVE"),
                    gt(visitorWorkspaces.expiresAt, nowIso)
                  )
                );

              if ((ipRow?.count ?? 0) >= MAX_ACTIVE_WORKSPACES_PER_IP) {
                throw new WorkspaceQuotaExceededError(
                  "Workspace creation limit reached for this client. Please reuse or close an existing workspace."
                );
              }
            }

            await tx.insert(projects).values(projectRecord);
            await tx.insert(visitorWorkspaces).values(workspaceRecord);

            if (params.onBeforeSeedSample) {
              await params.onBeforeSeedSample();
            }

            if (params.seedSampleData ?? true) {
              await seedWorkspaceSampleDpr(tx, projectId, nowIso);
            }
          },
          { behavior: "immediate" }
        );

        return { workspace: workspaceRecord, project: projectRecord };
      } catch (error) {
        if (
          error instanceof WorkspaceQuotaExceededError ||
          !isTransientSqliteBusyError(error)
        ) {
          throw error;
        }
        if (attempt >= MAX_TX_ATTEMPTS) {
          throw new WorkspaceBusyError(
            "Workspace service is temporarily busy. Please retry shortly."
          );
        }
        const backoffMs = BASE_RETRY_DELAY_MS * 2 ** (attempt - 1);
        const jitterMs = Math.floor(Math.random() * BASE_RETRY_DELAY_MS);
        await sleepMs(backoffMs + jitterMs);
      }
    }

    throw new WorkspaceBusyError(
      "Workspace service is temporarily busy. Please retry shortly."
    );
  });
}

export async function getActiveVisitorWorkspace(
  db: AppDatabase,
  params: {
    workspaceId: string;
    projectId: string;
    jti: string;
    nowIso?: string;
  }
): Promise<VisitorWorkspaceRecord | null> {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const [ws] = await db
    .select()
    .from(visitorWorkspaces)
    .where(
      and(
        eq(visitorWorkspaces.id, params.workspaceId.toLowerCase()),
        eq(visitorWorkspaces.projectId, params.projectId.toLowerCase())
      )
    )
    .limit(1);

  if (!ws || ws.status !== "ACTIVE") {
    return null;
  }

  if (ws.expiresAt <= nowIso) {
    await db
      .update(visitorWorkspaces)
      .set({ status: "EXPIRED" })
      .where(eq(visitorWorkspaces.id, ws.id));
    return null;
  }

  if (!hashesMatch(ws.ownerTokenHash, hashSha256Hex(params.jti))) {
    return null;
  }

  await db
    .update(visitorWorkspaces)
    .set({ lastAccessedAt: nowIso })
    .where(eq(visitorWorkspaces.id, ws.id))
    .catch(() => {});

  return ws;
}

export async function deleteVisitorWorkspace(
  db: AppDatabase,
  params: {
    workspaceId: string;
    projectId: string;
    jti: string;
  }
): Promise<boolean> {
  const ws = await getActiveVisitorWorkspace(db, params);
  if (!ws) {
    return false;
  }

  const canonicalId = (() => {
    try {
      return getEnv().PUBLIC_CANONICAL_PROJECT_ID;
    } catch {
      return DEFAULT_CANONICAL_PROJECT_ID;
    }
  })();

  return deleteProjectSafely(db, ws.projectId, canonicalId);
}
