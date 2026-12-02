import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { auditLogs } from "@/db/schema/audit";
import {
  crossDocEvidenceItems,
  crossDocFindingEvidence,
  crossDocFindingReviews,
  crossDocFindings,
  crossDocJobs,
  type CrossDocFindingRecord,
  type CrossDocReviewAction,
} from "@/db/schema/cross-doc";
import { datasetManifestFiles, datasetManifests } from "@/db/schema/datasets";
import { documents, pages } from "@/db/schema/documents";
import {
  extractedBoqItems,
  extractedFacts,
  extractedSchedules,
  extractedStructures,
  extractionResults,
} from "@/db/schema/extraction";
import { kmzDocuments } from "@/db/schema/kmz";
import { pptxPresentations } from "@/db/schema/pptx";
import { projects } from "@/db/schema/projects";
import { xlsxWorkbooks } from "@/db/schema/xlsx";
import { collectKmzEvidence } from "./adapters/kmz-adapter";
import { collectManifestEvidence } from "./adapters/manifest-adapter";
import { collectPdfEvidence } from "./adapters/pdf-adapter";
import { collectPptxEvidence } from "./adapters/pptx-adapter";
import { collectXlsxEvidence } from "./adapters/xlsx-adapter";
import { resolveCrossDocIdentity } from "./identity-guard";
import { evaluateCrossDocRules } from "./rules";
import {
  CROSS_DOC_BATCH_INSERT_SIZE,
  CROSS_DOC_DEFAULT_BOQ_TOLERANCE_PCT,
  CROSS_DOC_DEFAULT_CHAINAGE_TOLERANCE_KM,
  CROSS_DOC_LEASE_DURATION_MS,
  CROSS_DOC_MAX_EVIDENCE_ITEMS,
  CROSS_DOC_MAX_ROWS_PER_SHEET,
  CROSS_DOC_RULE_SET_VERSION,
  type CrossDocClassification,
  type CrossDocCoverageSummary,
  type CrossDocEvidenceCandidate,
  type CrossDocJobResult,
  type CrossDocToleranceConfig,
} from "./types";

export class CrossDocNotFoundError extends Error {
  readonly statusCode = 404;
  constructor(message: string) {
    super(message);
    this.name = "CrossDocNotFoundError";
  }
}

export class CrossDocConflictError extends Error {
  readonly statusCode = 409;
  readonly code = "CROSS_DOC_JOB_IN_PROGRESS";
  constructor(message: string) {
    super(message);
    this.name = "CrossDocConflictError";
  }
}

export class CrossDocValidationError extends Error {
  readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = "CrossDocValidationError";
  }
}

export class CrossDocLeaseLostError extends Error {
  readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = "CrossDocLeaseLostError";
  }
}

/**
 * Deterministic sorted-key JSON serializer for canonical snapshot hashing.
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries = keys.map(
    (key) => `${JSON.stringify(key)}:${canonicalJsonStringify(obj[key])}`
  );
  return `{${entries.join(",")}}`;
}

/**
 * Computes the deterministic SHA-256 `inputSnapshotHash` per Section 10 Issue 8
 * using only verified Drizzle schema fields.
 */
export async function computeCrossDocSnapshotHash(
  db: AppDatabase,
  projectId: string,
  toleranceConfig: CrossDocToleranceConfig = {
    boqTolerancePct: CROSS_DOC_DEFAULT_BOQ_TOLERANCE_PCT,
    chainageToleranceKm: CROSS_DOC_DEFAULT_CHAINAGE_TOLERANCE_KM,
    maxRowsPerSheet: CROSS_DOC_MAX_ROWS_PER_SHEET,
  }
): Promise<string> {
  const [project] = await db
    .select({
      id: projects.id,
      projectCode: projects.projectCode,
      highwayNumber: projects.highwayNumber,
      state: projects.state,
      corridorLengthKm: projects.corridorLengthKm,
      projectType: projects.projectType,
      updatedAt: projects.updatedAt,
    })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) {
    throw new CrossDocNotFoundError(`Project ${projectId} not found.`);
  }

  const manifests = await db
    .select({
      id: datasetManifests.id,
      registrationStatus: datasetManifests.registrationStatus,
      lastScannedAt: datasetManifests.lastScannedAt,
    })
    .from(datasetManifests)
    .where(eq(datasetManifests.projectId, projectId))
    .orderBy(asc(datasetManifests.id));

  const manifestIds = manifests.map((m) => m.id);
  const manifestFiles =
    manifestIds.length > 0
      ? await db
          .select({
            id: datasetManifestFiles.id,
            manifestId: datasetManifestFiles.manifestId,
            relativePath: datasetManifestFiles.relativePath,
            sha256: datasetManifestFiles.sha256,
            fileSizeBytes: datasetManifestFiles.fileSizeBytes,
            registrationStatus: datasetManifestFiles.registrationStatus,
          })
          .from(datasetManifestFiles)
          .where(inArray(datasetManifestFiles.manifestId, manifestIds))
          .orderBy(asc(datasetManifestFiles.id))
      : [];

  const xlsxRows = await db
    .select({
      id: xlsxWorkbooks.id,
      manifestFileId: xlsxWorkbooks.manifestFileId,
      sha256: xlsxWorkbooks.sha256,
      ingestionStatus: xlsxWorkbooks.ingestionStatus,
      ingestedAt: xlsxWorkbooks.ingestedAt,
    })
    .from(xlsxWorkbooks)
    .where(eq(xlsxWorkbooks.projectId, projectId))
    .orderBy(asc(xlsxWorkbooks.id));

  const pptxRows = await db
    .select({
      id: pptxPresentations.id,
      manifestFileId: pptxPresentations.manifestFileId,
      sha256: pptxPresentations.sha256,
      extractionStatus: pptxPresentations.extractionStatus,
      parserVersion: pptxPresentations.parserVersion,
      ingestedAt: pptxPresentations.ingestedAt,
    })
    .from(pptxPresentations)
    .where(eq(pptxPresentations.projectId, projectId))
    .orderBy(asc(pptxPresentations.id));

  const kmzRows = await db
    .select({
      id: kmzDocuments.id,
      manifestFileId: kmzDocuments.manifestFileId,
      sha256: kmzDocuments.sha256,
      extractionStatus: kmzDocuments.extractionStatus,
      parserVersion: kmzDocuments.parserVersion,
      ingestedAt: kmzDocuments.ingestedAt,
    })
    .from(kmzDocuments)
    .where(eq(kmzDocuments.projectId, projectId))
    .orderBy(asc(kmzDocuments.id));

  const docRows = await db
    .select({
      id: documents.id,
      sha256Checksum: documents.sha256Checksum,
      ingestionStatus: documents.ingestionStatus,
      updatedAt: documents.updatedAt,
    })
    .from(documents)
    .where(eq(documents.projectId, projectId))
    .orderBy(asc(documents.id));

  const pdfDocIds = docRows.map((d) => d.id);
  const pdfPagesRows =
    pdfDocIds.length > 0
      ? await db
          .select({
            id: pages.id,
            documentId: pages.documentId,
            pageNumber: pages.pageNumber,
          })
          .from(pages)
          .where(inArray(pages.documentId, pdfDocIds))
          .orderBy(asc(pages.id))
      : [];

  const pdfExtractionRows = await db
    .select({
      id: extractionResults.id,
      reviewStatus: extractionResults.reviewStatus,
      verificationStatus: extractionResults.verificationStatus,
      updatedAt: extractionResults.updatedAt,
    })
    .from(extractionResults)
    .where(eq(extractionResults.projectId, projectId))
    .orderBy(asc(extractionResults.id));

  const [pdfFactCountRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(extractedFacts)
    .where(eq(extractedFacts.projectId, projectId));
  const [pdfBoqCountRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(extractedBoqItems)
    .where(eq(extractedBoqItems.projectId, projectId));
  const [pdfStructureCountRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(extractedStructures)
    .where(eq(extractedStructures.projectId, projectId));
  const [pdfScheduleCountRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(extractedSchedules)
    .where(eq(extractedSchedules.projectId, projectId));

  const payload = {
    project,
    manifest: manifests.map((m) => ({
      id: m.id,
      registrationStatus: m.registrationStatus,
      lastScannedAt: m.lastScannedAt,
      files: manifestFiles
        .filter((f) => f.manifestId === m.id)
        .map((f) => ({
          id: f.id,
          relativePath: f.relativePath,
          sha256: f.sha256,
          fileSizeBytes: f.fileSizeBytes,
          registrationStatus: f.registrationStatus,
        })),
    })),
    xlsx: xlsxRows,
    pptx: pptxRows,
    kmz: kmzRows,
    documents: docRows,
    pdfPagesCount: pdfPagesRows.length,
    pdfExtractions: pdfExtractionRows,
    pdfStructuredCounts: {
      facts: Number(pdfFactCountRow?.count ?? 0),
      boq: Number(pdfBoqCountRow?.count ?? 0),
      structures: Number(pdfStructureCountRow?.count ?? 0),
      schedules: Number(pdfScheduleCountRow?.count ?? 0),
    },
    ruleSetVersion: CROSS_DOC_RULE_SET_VERSION,
    toleranceConfig,
  };

  return createHash("sha256")
    .update(canonicalJsonStringify(payload))
    .digest("hex");
}

function isSqliteConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { code?: unknown; cause?: unknown; message?: unknown };
  if (
    typeof record.code === "string" &&
    record.code.includes("SQLITE_CONSTRAINT")
  ) {
    return true;
  }
  if (
    typeof record.message === "string" &&
    record.message.includes("UNIQUE constraint failed")
  ) {
    return true;
  }
  return record.cause ? isSqliteConstraintError(record.cause) : false;
}

export interface RunCrossDocDeps {
  now?: () => Date;
  leaseDurationMs?: number;
  leaseOwnerId?: string;
  signal?: AbortSignal;
  toleranceConfig?: Partial<CrossDocToleranceConfig>;
  onBeforeFinalizationUpdate?: () => Promise<void> | void;
  onBeforeBatchInsert?: () => Promise<void> | void;
}

const inProcessProjectLocks = new Map<string, Promise<unknown>>();

export async function withCrossDocProjectLock<T>(
  projectId: string,
  fn: () => Promise<T>
): Promise<T> {
  const prev = inProcessProjectLocks.get(projectId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate);
  inProcessProjectLocks.set(projectId, chained);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (inProcessProjectLocks.get(projectId) === chained) {
      inProcessProjectLocks.delete(projectId);
    }
  }
}

/**
 * Step 1 (Acquire): Recovers any proven expired active job (`lease_expires_at IS NOT NULL AND lease_expires_at < now`)
 * and inserts a new `RUNNING` job inside one short SQLite write transaction.
 */
export async function acquireCrossDocJobLease(
  db: AppDatabase,
  params: {
    projectId: string;
    inputSnapshotHash: string;
    ruleSetVersion: string;
    leaseOwnerId: string;
    now: Date;
    leaseDurationMs: number;
  }
): Promise<{ jobId: string; startedAt: string; leaseExpiresAt: string }> {
  const nowIso = params.now.toISOString();
  const leaseExpiresAt = new Date(
    params.now.getTime() + params.leaseDurationMs
  ).toISOString();
  const jobId = randomUUID();

  try {
    await db.transaction(async (tx) => {
      const activeRows = await tx
        .select({
          id: crossDocJobs.id,
          status: crossDocJobs.status,
          leaseExpiresAt: crossDocJobs.leaseExpiresAt,
        })
        .from(crossDocJobs)
        .where(
          and(
            eq(crossDocJobs.projectId, params.projectId),
            inArray(crossDocJobs.status, ["QUEUED", "RUNNING"])
          )
        )
        .limit(1);

      if (activeRows.length > 0) {
        const active = activeRows[0];
        if (!active.leaseExpiresAt || active.leaseExpiresAt >= nowIso) {
          throw new CrossDocConflictError(
            "An active cross-document audit job is already running for this project."
          );
        }

        const recovered = await tx
          .update(crossDocJobs)
          .set({
            status: "FAILED",
            errorMessage: "Recovered expired worker lease",
            updatedAt: nowIso,
          })
          .where(
            and(
              eq(crossDocJobs.id, active.id),
              inArray(crossDocJobs.status, ["QUEUED", "RUNNING"]),
              lt(crossDocJobs.leaseExpiresAt, nowIso)
            )
          )
          .returning({ id: crossDocJobs.id });

        if (recovered.length !== 1) {
          throw new CrossDocConflictError(
            "Failed to recover expired cross-document audit job lease."
          );
        }
      }

      await tx.insert(crossDocJobs).values({
        id: jobId,
        projectId: params.projectId,
        status: "RUNNING",
        identityStatus: "UNRESOLVED",
        resolvedHighwayCode: null,
        inputSnapshotHash: params.inputSnapshotHash,
        ruleSetVersion: params.ruleSetVersion,
        leaseOwnerId: params.leaseOwnerId,
        heartbeatAt: nowIso,
        leaseExpiresAt,
        startedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    });
  } catch (error) {
    if (error instanceof CrossDocConflictError) {
      throw error;
    }
    if (isSqliteConstraintError(error)) {
      throw new CrossDocConflictError(
        "Concurrent cross-document audit job already holds the active project lock."
      );
    }
    throw error;
  }

  return { jobId, startedAt: nowIso, leaseExpiresAt };
}

/**
 * Step 2 (Heartbeat): Renews lease only if `id`, `lease_owner_id`, `status = 'RUNNING'`,
 * and `lease_expires_at >= now` all match. Never revives an expired lease.
 */
export async function renewCrossDocJobLease(
  db: AppDatabase,
  params: {
    jobId: string;
    leaseOwnerId: string;
    now: Date;
    leaseDurationMs: number;
  }
): Promise<string> {
  const nowIso = params.now.toISOString();
  const nextExpiryIso = new Date(
    params.now.getTime() + params.leaseDurationMs
  ).toISOString();

  const updated = await db
    .update(crossDocJobs)
    .set({
      heartbeatAt: nowIso,
      leaseExpiresAt: nextExpiryIso,
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(crossDocJobs.id, params.jobId),
        eq(crossDocJobs.leaseOwnerId, params.leaseOwnerId),
        eq(crossDocJobs.status, "RUNNING"),
        gte(crossDocJobs.leaseExpiresAt, nowIso)
      )
    )
    .returning({ id: crossDocJobs.id });

  if (updated.length !== 1) {
    throw new CrossDocLeaseLostError(
      `Lease renewal rejected for job ${params.jobId}: lease expired or ownership lost.`
    );
  }

  return nextExpiryIso;
}

/**
 * Step 4 (Failure Guard): Owner-guarded failure update so a stale worker can never
 * overwrite a recovered (`FAILED`) or `COMPLETED` job.
 */
export async function markCrossDocJobFailed(
  db: AppDatabase,
  params: {
    jobId: string;
    leaseOwnerId: string;
    errorMessage: string;
    now: Date;
  }
): Promise<boolean> {
  const nowIso = params.now.toISOString();
  const updated = await db
    .update(crossDocJobs)
    .set({
      status: "FAILED",
      errorMessage: params.errorMessage,
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(crossDocJobs.id, params.jobId),
        eq(crossDocJobs.leaseOwnerId, params.leaseOwnerId),
        eq(crossDocJobs.status, "RUNNING")
      )
    )
    .returning({ id: crossDocJobs.id });

  return updated.length === 1;
}

/**
 * Standalone expired-lease recovery helper (usable by concurrent recovery checks).
 */
export async function recoverExpiredCrossDocJob(
  db: AppDatabase,
  projectId: string,
  now: Date = new Date()
): Promise<boolean> {
  const nowIso = now.toISOString();
  const updated = await db
    .update(crossDocJobs)
    .set({
      status: "FAILED",
      errorMessage: "Recovered expired worker lease",
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(crossDocJobs.projectId, projectId),
        inArray(crossDocJobs.status, ["QUEUED", "RUNNING"]),
        lt(crossDocJobs.leaseExpiresAt, nowIso)
      )
    )
    .returning({ id: crossDocJobs.id });

  return updated.length === 1;
}

/**
 * Executes the 4-step Phase 2B cross-document comparison engine for a project.
 */
export async function runCrossDocumentAudit(
  db: AppDatabase,
  projectId: string,
  options?: { force?: boolean },
  deps?: RunCrossDocDeps
): Promise<CrossDocJobResult> {
  const nowFn = deps?.now ?? (() => new Date());
  const leaseDurationMs = deps?.leaseDurationMs ?? CROSS_DOC_LEASE_DURATION_MS;
  const leaseOwnerId = deps?.leaseOwnerId ?? randomUUID();
  const toleranceConfig: CrossDocToleranceConfig = {
    boqTolerancePct:
      deps?.toleranceConfig?.boqTolerancePct ??
      CROSS_DOC_DEFAULT_BOQ_TOLERANCE_PCT,
    chainageToleranceKm:
      deps?.toleranceConfig?.chainageToleranceKm ??
      CROSS_DOC_DEFAULT_CHAINAGE_TOLERANCE_KM,
    maxRowsPerSheet:
      deps?.toleranceConfig?.maxRowsPerSheet ?? CROSS_DOC_MAX_ROWS_PER_SHEET,
  };

  const inputSnapshotHash = await computeCrossDocSnapshotHash(
    db,
    projectId,
    toleranceConfig
  );

  // Check active job first (even if force !== true, do not bypass active-job conflict),
  // then return cached COMPLETED job if force !== true and snapshot+ruleset match.
  if (options?.force !== true) {
    const [active] = await db
      .select({
        id: crossDocJobs.id,
        leaseExpiresAt: crossDocJobs.leaseExpiresAt,
      })
      .from(crossDocJobs)
      .where(
        and(
          eq(crossDocJobs.projectId, projectId),
          inArray(crossDocJobs.status, ["QUEUED", "RUNNING"])
        )
      )
      .limit(1);

    if (!active) {
      const [cached] = await db
        .select()
        .from(crossDocJobs)
        .where(
          and(
            eq(crossDocJobs.projectId, projectId),
            eq(crossDocJobs.inputSnapshotHash, inputSnapshotHash),
            eq(crossDocJobs.ruleSetVersion, CROSS_DOC_RULE_SET_VERSION),
            eq(crossDocJobs.status, "COMPLETED"),
            isNull(crossDocJobs.archivedAt)
          )
        )
        .orderBy(desc(crossDocJobs.completedAt))
        .limit(1);

      if (cached) {
        return {
          jobId: cached.id,
          projectId: cached.projectId,
          status: cached.status,
          identityStatus: cached.identityStatus,
          resolvedHighwayCode: cached.resolvedHighwayCode,
          inputSnapshotHash: cached.inputSnapshotHash,
          ruleSetVersion: cached.ruleSetVersion,
          cached: true,
          totalFindings: cached.totalFindings,
          confirmedCount: cached.confirmedCount,
          potentialCount: cached.potentialCount,
          missingEvidenceCount: cached.missingEvidenceCount,
          uncertaintyCount: cached.uncertaintyCount,
          coverageSummary: cached.coverageSummaryJson
            ? (JSON.parse(cached.coverageSummaryJson) as CrossDocCoverageSummary)
            : {
                xlsxSheets: [],
                pdfTotalCount: 0,
                pdfParsedCount: 0,
                pdfMissingCount: 0,
                evidenceItemCount: 0,
                evidenceItemCap: CROSS_DOC_MAX_EVIDENCE_ITEMS,
                evidenceTruncated: false,
                kmzCorroboratingOnly: true,
              },
          txDurationMs: null,
          startedAt: cached.startedAt,
          completedAt: cached.completedAt,
        };
      }
    }
  }

  // Step 1: Acquire lease (atomic recovery + RUNNING insert inside one short write tx)
  const { jobId, startedAt } = await acquireCrossDocJobLease(db, {
    projectId,
    inputSnapshotHash,
    ruleSetVersion: CROSS_DOC_RULE_SET_VERSION,
    leaseOwnerId,
    now: nowFn(),
    leaseDurationMs,
  });

  try {
    // Step 2: Read-only adapters outside write transactions + Heartbeat
    if (deps?.signal?.aborted) {
      throw new Error("Cross-document audit aborted before evidence collection.");
    }
    const manifest = await collectManifestEvidence(db, projectId);
    if (!manifest.project) {
      throw new CrossDocNotFoundError(`Project ${projectId} not found.`);
    }

    await renewCrossDocJobLease(db, {
      jobId,
      leaseOwnerId,
      now: nowFn(),
      leaseDurationMs,
    });
    if (deps?.signal?.aborted) {
      throw new Error("Cross-document audit aborted during XLSX collection.");
    }
    const xlsx = await collectXlsxEvidence(db, projectId, {
      maxRowsPerSheet: toleranceConfig.maxRowsPerSheet,
    });

    await renewCrossDocJobLease(db, {
      jobId,
      leaseOwnerId,
      now: nowFn(),
      leaseDurationMs,
    });
    const pptx = await collectPptxEvidence(db, projectId);

    await renewCrossDocJobLease(db, {
      jobId,
      leaseOwnerId,
      now: nowFn(),
      leaseDurationMs,
    });
    const kmz = await collectKmzEvidence(db, projectId);
    const pdf = await collectPdfEvidence(db, projectId);

    const identityResolution = resolveCrossDocIdentity(
      {
        id: manifest.project.id,
        projectCode: manifest.project.projectCode,
        name: manifest.project.name,
        highwayNumber: manifest.project.highwayNumber,
        state: manifest.project.state,
      },
      [
        ...manifest.identitySignals,
        ...xlsx.identitySignals,
        ...pptx.identitySignals,
        ...kmz.identitySignals,
        ...pdf.identitySignals,
      ]
    );

    const allEvidenceRaw: CrossDocEvidenceCandidate[] = [
      ...manifest.evidence,
      ...xlsx.evidence,
      ...pptx.evidence,
      ...kmz.evidence,
      ...pdf.evidence,
    ];
    const evidenceTruncated =
      allEvidenceRaw.length > CROSS_DOC_MAX_EVIDENCE_ITEMS;
    const boundedEvidence = allEvidenceRaw.slice(
      0,
      CROSS_DOC_MAX_EVIDENCE_ITEMS
    );

    const findings = evaluateCrossDocRules({
      identityResolution,
      manifest,
      xlsx,
      pptx,
      kmz,
      pdf,
      toleranceConfig,
    });

    const confirmedCount = findings.filter(
      (f) => f.classification === "CONFIRMED_DISCREPANCY"
    ).length;
    const potentialCount = findings.filter(
      (f) => f.classification === "POTENTIAL_DISCREPANCY"
    ).length;
    const missingEvidenceCount = findings.filter(
      (f) => f.classification === "MISSING_EVIDENCE"
    ).length;
    const uncertaintyCount = findings.filter(
      (f) =>
        f.classification === "EXTRACTION_UNCERTAINTY" ||
        f.classification === "UNVERIFIED_ENGINEERING_RULE"
    ).length;

    const coverageSummary: CrossDocCoverageSummary = {
      xlsxSheets: xlsx.sheetCoverages,
      pdfTotalCount: manifest.pdfStats.totalPdfManifestEntries,
      pdfParsedCount: manifest.pdfStats.parsedPdfCount,
      pdfMissingCount: manifest.pdfStats.missingPdfCount,
      evidenceItemCount: boundedEvidence.length,
      evidenceItemCap: CROSS_DOC_MAX_EVIDENCE_ITEMS,
      evidenceTruncated,
      kmzCorroboratingOnly: true,
    };

    if (deps?.onBeforeFinalizationUpdate) {
      await deps.onBeforeFinalizationUpdate();
    }

    // Step 3: Finalization (single atomic transaction, guarded COMPLETED update FIRST)
    const txStart = performance.now();
    let completedAt = "";

    await db.transaction(async (tx) => {
      const txNow = nowFn().toISOString();
      completedAt = txNow;

      const finalized = await tx
        .update(crossDocJobs)
        .set({
          status: "COMPLETED",
          identityStatus: identityResolution.identityStatus,
          resolvedHighwayCode: identityResolution.resolvedHighwayCode,
          coverageSummaryJson: JSON.stringify(coverageSummary),
          totalFindings: findings.length,
          confirmedCount,
          potentialCount,
          missingEvidenceCount,
          uncertaintyCount,
          completedAt: txNow,
          updatedAt: txNow,
        })
        .where(
          and(
            eq(crossDocJobs.id, jobId),
            eq(crossDocJobs.status, "RUNNING"),
            eq(crossDocJobs.leaseOwnerId, leaseOwnerId),
            gte(crossDocJobs.leaseExpiresAt, txNow)
          )
        )
        .returning({ id: crossDocJobs.id });

      if (finalized.length !== 1) {
        throw new CrossDocLeaseLostError(
          `Finalization rejected for job ${jobId}: lease expired or ownership lost.`
        );
      }

      const evidenceIdByCandidateKey = new Map<string, string>();
      const evidenceRows = boundedEvidence.map((item) => {
        const id = randomUUID();
        evidenceIdByCandidateKey.set(item.candidateKey, id);
        return {
          id,
          jobId,
          projectId,
          sourceKind: item.sourceKind,
          sourceRecordId: item.sourceRecordId,
          sourceRevision: item.sourceRevision,
          sourceLocationJson: JSON.stringify(item.sourceLocation),
          domainCategory: item.domainCategory,
          scopeKey: item.scopeKey,
          originalValue: item.originalValue,
          normalizedValue: item.normalizedValue,
          normalizedUnit: item.normalizedUnit,
          extractionStatus: item.extractionStatus,
          provenanceHash: item.provenanceHash,
          createdAt: txNow,
        };
      });

      for (let i = 0; i < evidenceRows.length; i += CROSS_DOC_BATCH_INSERT_SIZE) {
        await tx
          .insert(crossDocEvidenceItems)
          .values(evidenceRows.slice(i, i + CROSS_DOC_BATCH_INSERT_SIZE));
      }

      if (deps?.onBeforeBatchInsert) {
        await deps.onBeforeBatchInsert();
      }

      const findingIdByDedup = new Map<string, string>();
      const findingRows = findings.map((f) => {
        const id = randomUUID();
        findingIdByDedup.set(f.dedupKey, id);
        return {
          id,
          jobId,
          projectId,
          ruleCode: f.ruleCode,
          ruleVersion: f.ruleVersion,
          domainCategory: f.domainCategory,
          severityDomain: f.severityDomain,
          classification: f.classification,
          severity: f.severity,
          verificationStatus: f.verificationStatus,
          title: f.title,
          explanation: f.explanation,
          expectedValue: f.expectedValue,
          actualValue: f.actualValue,
          differenceValue: f.differenceValue,
          toleranceApplied: f.toleranceApplied,
          recommendedAction: f.recommendedAction,
          reviewerAction: "PENDING_REVIEW" as const,
          dedupKey: f.dedupKey,
          createdAt: txNow,
          updatedAt: txNow,
        };
      });

      for (let i = 0; i < findingRows.length; i += CROSS_DOC_BATCH_INSERT_SIZE) {
        await tx
          .insert(crossDocFindings)
          .values(findingRows.slice(i, i + CROSS_DOC_BATCH_INSERT_SIZE));
      }

      const linkRows: Array<{
        id: string;
        findingId: string;
        evidenceId: string;
        jobId: string;
        projectId: string;
        role: "PRIMARY" | "COUNTERPART" | "CONTEXT";
        createdAt: string;
      }> = [];
      const seenLink = new Set<string>();

      for (const f of findings) {
        const findingId = findingIdByDedup.get(f.dedupKey);
        if (!findingId) continue;
        for (const link of f.evidenceLinks) {
          const evidenceId = evidenceIdByCandidateKey.get(link.candidateKey);
          if (!evidenceId) continue;
          const pairKey = `${findingId}:${evidenceId}`;
          if (seenLink.has(pairKey)) continue;
          seenLink.add(pairKey);
          linkRows.push({
            id: randomUUID(),
            findingId,
            evidenceId,
            jobId,
            projectId,
            role: link.role,
            createdAt: txNow,
          });
        }
      }

      for (let i = 0; i < linkRows.length; i += CROSS_DOC_BATCH_INSERT_SIZE) {
        await tx
          .insert(crossDocFindingEvidence)
          .values(linkRows.slice(i, i + CROSS_DOC_BATCH_INSERT_SIZE));
      }

      await tx.insert(auditLogs).values({
        id: randomUUID(),
        projectId,
        entityType: "cross_doc_job",
        entityId: jobId,
        action: "CROSS_DOC_AUDIT_COMPLETED",
        actor: "engineer",
        metadataJson: JSON.stringify({
          identityStatus: identityResolution.identityStatus,
          totalFindings: findings.length,
          evidenceCount: evidenceRows.length,
          ruleSetVersion: CROSS_DOC_RULE_SET_VERSION,
        }),
        createdAt: txNow,
      });
    });

    const txDurationMs = Math.round((performance.now() - txStart) * 100) / 100;

    return {
      jobId,
      projectId,
      status: "COMPLETED",
      identityStatus: identityResolution.identityStatus,
      resolvedHighwayCode: identityResolution.resolvedHighwayCode,
      inputSnapshotHash,
      ruleSetVersion: CROSS_DOC_RULE_SET_VERSION,
      cached: false,
      totalFindings: findings.length,
      confirmedCount,
      potentialCount,
      missingEvidenceCount,
      uncertaintyCount,
      coverageSummary,
      txDurationMs,
      startedAt,
      completedAt,
    };
  } catch (error) {
    if (!(error instanceof CrossDocLeaseLostError)) {
      await markCrossDocJobFailed(db, {
        jobId,
        leaseOwnerId,
        errorMessage:
          error instanceof Error ? error.message : String(error),
        now: nowFn(),
      });
    }
    throw error;
  }
}

export interface ListCrossDocOverviewQuery {
  jobId?: string;
  classification?: CrossDocClassification;
  offset?: number;
  limit?: number;
}

export async function listProjectCrossDocOverview(
  db: AppDatabase,
  projectId: string,
  query: ListCrossDocOverviewQuery = {}
) {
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
    throw new CrossDocNotFoundError(`Project ${projectId} not found.`);
  }

  const limit = Math.min(Math.max(query.limit ?? 25, 1), 50);
  const offset = Math.max(query.offset ?? 0, 0);

  const jobRows = query.jobId
    ? await db
        .select()
        .from(crossDocJobs)
        .where(
          and(
            eq(crossDocJobs.id, query.jobId),
            eq(crossDocJobs.projectId, projectId)
          )
        )
        .limit(1)
    : await db
        .select()
        .from(crossDocJobs)
        .where(
          and(
            eq(crossDocJobs.projectId, projectId),
            eq(crossDocJobs.status, "COMPLETED"),
            isNull(crossDocJobs.archivedAt)
          )
        )
        .orderBy(desc(crossDocJobs.completedAt), desc(crossDocJobs.createdAt))
        .limit(1);

  const job = jobRows[0] ?? null;
  if (!job) {
    return {
      project,
      job: null,
      coverageSummary: null,
      findings: [] as CrossDocFindingRecord[],
      pagination: { offset, limit, total: 0 },
    };
  }

  const whereClause = query.classification
    ? and(
        eq(crossDocFindings.jobId, job.id),
        eq(crossDocFindings.projectId, projectId),
        eq(crossDocFindings.classification, query.classification)
      )
    : and(
        eq(crossDocFindings.jobId, job.id),
        eq(crossDocFindings.projectId, projectId)
      );

  const [countRow] = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(crossDocFindings)
    .where(whereClause);

  const findings = await db
    .select()
    .from(crossDocFindings)
    .where(whereClause)
    .orderBy(asc(crossDocFindings.createdAt), asc(crossDocFindings.id))
    .limit(limit)
    .offset(offset);

  return {
    project,
    job,
    coverageSummary: job.coverageSummaryJson
      ? (JSON.parse(job.coverageSummaryJson) as CrossDocCoverageSummary)
      : null,
    findings,
    pagination: {
      offset,
      limit,
      total: Number(countRow?.count ?? 0),
    },
  };
}

export async function getCrossDocFindingDetail(
  db: AppDatabase,
  projectId: string,
  findingId: string
) {
  const [finding] = await db
    .select()
    .from(crossDocFindings)
    .where(
      and(
        eq(crossDocFindings.id, findingId),
        eq(crossDocFindings.projectId, projectId)
      )
    )
    .limit(1);

  if (!finding) {
    throw new CrossDocNotFoundError(
      `Cross-document finding ${findingId} not found for project ${projectId}.`
    );
  }

  const evidenceLinks = await db
    .select({
      role: crossDocFindingEvidence.role,
      evidence: crossDocEvidenceItems,
    })
    .from(crossDocFindingEvidence)
    .innerJoin(
      crossDocEvidenceItems,
      eq(crossDocFindingEvidence.evidenceId, crossDocEvidenceItems.id)
    )
    .where(
      and(
        eq(crossDocFindingEvidence.findingId, findingId),
        eq(crossDocFindingEvidence.projectId, projectId)
      )
    );

  const reviews = await db
    .select()
    .from(crossDocFindingReviews)
    .where(
      and(
        eq(crossDocFindingReviews.findingId, findingId),
        eq(crossDocFindingReviews.projectId, projectId)
      )
    )
    .orderBy(asc(crossDocFindingReviews.createdAt), asc(crossDocFindingReviews.id));

  return {
    finding,
    evidence: evidenceLinks.map((row) => ({
      role: row.role,
      ...row.evidence,
    })),
    reviews,
  };
}

export async function reviewCrossDocFinding(
  db: AppDatabase,
  projectId: string,
  findingId: string,
  input: {
    action: CrossDocReviewAction;
    comment?: string | null;
    reviewerIdentity?: string | null;
  }
) {
  const nowIso = new Date().toISOString();

  return await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(crossDocFindings)
      .where(
        and(
          eq(crossDocFindings.id, findingId),
          eq(crossDocFindings.projectId, projectId)
        )
      )
      .limit(1);

    if (!existing) {
      throw new CrossDocNotFoundError(
        `Cross-document finding ${findingId} not found for project ${projectId}.`
      );
    }

    await tx
      .update(crossDocFindings)
      .set({
        reviewerAction: input.action,
        reviewerComment: input.comment ?? null,
        reviewedAt: nowIso,
        updatedAt: nowIso,
      })
      .where(
        and(
          eq(crossDocFindings.id, findingId),
          eq(crossDocFindings.projectId, projectId)
        )
      );

    // Auth/RBAC is absent; never trust client-supplied reviewerIdentity as verified identity.
    const reviewId = randomUUID();
    await tx.insert(crossDocFindingReviews).values({
      id: reviewId,
      findingId,
      projectId,
      previousAction: existing.reviewerAction,
      newAction: input.action,
      reviewerIdentity: "unauthenticated-local-demo",
      comment: input.comment ?? null,
      createdAt: nowIso,
    });

    await tx.insert(auditLogs).values({
      id: randomUUID(),
      projectId,
      entityType: "cross_doc_finding",
      entityId: findingId,
      action: "CROSS_DOC_FINDING_REVIEWED",
      actor: "engineer",
      metadataJson: JSON.stringify({
        previousAction: existing.reviewerAction,
        newAction: input.action,
        unauthenticatedDemoContext: true,
      }),
      createdAt: nowIso,
    });

    const [updated] = await tx
      .select()
      .from(crossDocFindings)
      .where(eq(crossDocFindings.id, findingId))
      .limit(1);

    return {
      finding: updated,
      reviewId,
      reviewedAt: nowIso,
    };
  });
}
