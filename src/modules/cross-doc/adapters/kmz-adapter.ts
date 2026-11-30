import { createHash } from "node:crypto";
import { and, asc, eq, or, sql } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { kmzCoordinateBlocks, kmzDocuments } from "@/db/schema/kmz";
import { extractHighwayCodes } from "../identity-guard";
import type {
  CrossDocEvidenceCandidate,
  CrossDocIdentitySignal,
  CrossDocSourceLocation,
} from "../types";

export interface KmzAdapterResult {
  evidence: CrossDocEvidenceCandidate[];
  identitySignals: CrossDocIdentitySignal[];
  totalZeroOriginTuples: number;
  hasRawRangeInf: boolean;
  boundingBox: {
    minLon: number | null;
    maxLon: number | null;
    minLat: number | null;
    maxLat: number | null;
  };
}

function hashProvenance(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function buildKmzEvidence(params: {
  candidateKey: string;
  sourceRecordId: string;
  sourceRevision: string | null;
  sourceLocation: CrossDocSourceLocation;
  domainCategory: CrossDocEvidenceCandidate["domainCategory"];
  scopeKey: string;
  originalValue: string | null;
  normalizedValue: string | null;
  normalizedUnit: string | null;
  extractionStatus: string;
}): CrossDocEvidenceCandidate {
  return {
    ...params,
    sourceKind: "KMZ",
    provenanceHash: hashProvenance({
      sourceKind: "KMZ",
      sourceRecordId: params.sourceRecordId,
      sourceRevision: params.sourceRevision,
      sourceLocation: params.sourceLocation,
      scopeKey: params.scopeKey,
      originalValue: params.originalValue,
    }),
  };
}

/**
 * Collects read-only spatial context from `kmz_documents` and aggregate
 * non-zero-origin bounding boxes from `kmz_coordinate_blocks`.
 *
 * Always tags KMZ geographic evidence as `CORROBORATING_GEOGRAPHY` only;
 * never treats KMZ as independent proof of highway identity.
 */
export async function collectKmzEvidence(
  db: AppDatabase,
  projectId: string
): Promise<KmzAdapterResult> {
  const docs = await db
    .select()
    .from(kmzDocuments)
    .where(eq(kmzDocuments.projectId, projectId))
    .orderBy(asc(kmzDocuments.fileName), asc(kmzDocuments.id));

  const evidence: CrossDocEvidenceCandidate[] = [];
  const identitySignals: CrossDocIdentitySignal[] = [];

  let totalZeroOriginTuples = 0;
  let hasRawRangeInf = false;
  let globalMinLon: number | null = null;
  let globalMaxLon: number | null = null;
  let globalMinLat: number | null = null;
  let globalMaxLat: number | null = null;

  for (const doc of docs) {
    const revision = doc.ingestedAt ?? doc.updatedAt;
    totalZeroOriginTuples += doc.zeroOriginTupleCount;

    if (doc.documentsMetadataJson) {
      let rawRangeInfDoc = false;
      let lookAtSummary = doc.documentsMetadataJson;
      try {
        const parsed = JSON.parse(doc.documentsMetadataJson);
        const rawText = JSON.stringify(parsed);
        rawRangeInfDoc = /"rawRange"\s*:\s*"inf"/i.test(rawText);
        if (rawRangeInfDoc) {
          hasRawRangeInf = true;
        }
        lookAtSummary = rawText;
      } catch {
        rawRangeInfDoc = /inf/i.test(doc.documentsMetadataJson);
        if (rawRangeInfDoc) hasRawRangeInf = true;
      }

      const candidateKey = `kmz:${doc.id}:lookat`;
      evidence.push(
        buildKmzEvidence({
          candidateKey,
          sourceRecordId: doc.id,
          sourceRevision: revision,
          sourceLocation: {
            sourceType: "KMZ",
            table: "kmz_documents",
            recordId: doc.id,
            manifestFileId: doc.manifestFileId,
            kmzDocumentId: doc.id,
            fileName: doc.fileName,
            note: "Corroborating spatial context only (LookAt)",
          },
          domainCategory: "ALIGNMENT_CHAINAGE",
          scopeKey: "CORROBORATING_GEOGRAPHY",
          originalValue: lookAtSummary,
          normalizedValue: rawRangeInfDoc ? "LOOKAT_RAW_RANGE_INF" : "LOOKAT_OK",
          normalizedUnit: null,
          extractionStatus: "CORROBORATING_ONLY",
        })
      );

      identitySignals.push({
        sourceKind: "KMZ",
        sourceLabel: `${doc.fileName} (LookAt)`,
        sourceRecordId: doc.id,
        candidateKey,
        highwayCodes: extractHighwayCodes(doc.fileName),
        rawHighwayText: doc.fileName,
        states: [],
        rawStateText: null,
        isCorroboratingGeographyOnly: true,
        isTemplateArtifactSuspect: false,
        lineageNote:
          "KMZ geographic metadata is corroborating spatial context only; never independent proof of highway identity.",
      });
    }

    if (doc.zeroOriginTupleCount > 0 || doc.warningCount > 0) {
      evidence.push(
        buildKmzEvidence({
          candidateKey: `kmz:${doc.id}:quality`,
          sourceRecordId: doc.id,
          sourceRevision: revision,
          sourceLocation: {
            sourceType: "KMZ",
            table: "kmz_documents",
            recordId: doc.id,
            manifestFileId: doc.manifestFileId,
            kmzDocumentId: doc.id,
            fileName: doc.fileName,
            note: `zeroOriginTupleCount=${doc.zeroOriginTupleCount}, warningCount=${doc.warningCount}`,
          },
          domainCategory: "SOURCE_QUALITY",
          scopeKey: "CORROBORATING_GEOGRAPHY",
          originalValue: `${doc.fileName}: zeroOriginTuples=${doc.zeroOriginTupleCount}, warnings=${doc.warningCount}`,
          normalizedValue: String(doc.zeroOriginTupleCount),
          normalizedUnit: "tuples",
          extractionStatus: "CORROBORATING_ONLY",
        })
      );
    }

    const [bbox] = await db
      .select({
        minLon: sql<number | null>`MIN(${kmzCoordinateBlocks.minLon})`,
        maxLon: sql<number | null>`MAX(${kmzCoordinateBlocks.maxLon})`,
        minLat: sql<number | null>`MIN(${kmzCoordinateBlocks.minLat})`,
        maxLat: sql<number | null>`MAX(${kmzCoordinateBlocks.maxLat})`,
      })
      .from(kmzCoordinateBlocks)
      .where(
        and(
          eq(kmzCoordinateBlocks.kmzDocumentId, doc.id),
          or(
            sql`${kmzCoordinateBlocks.minLon} != 0`,
            sql`${kmzCoordinateBlocks.maxLon} != 0`,
            sql`${kmzCoordinateBlocks.minLat} != 0`,
            sql`${kmzCoordinateBlocks.maxLat} != 0`
          )
        )
      );

    if (
      bbox &&
      bbox.minLon !== null &&
      bbox.maxLon !== null &&
      bbox.minLat !== null &&
      bbox.maxLat !== null
    ) {
      globalMinLon =
        globalMinLon === null ? bbox.minLon : Math.min(globalMinLon, bbox.minLon);
      globalMaxLon =
        globalMaxLon === null ? bbox.maxLon : Math.max(globalMaxLon, bbox.maxLon);
      globalMinLat =
        globalMinLat === null ? bbox.minLat : Math.min(globalMinLat, bbox.minLat);
      globalMaxLat =
        globalMaxLat === null ? bbox.maxLat : Math.max(globalMaxLat, bbox.maxLat);

      evidence.push(
        buildKmzEvidence({
          candidateKey: `kmz:${doc.id}:bbox`,
          sourceRecordId: doc.id,
          sourceRevision: revision,
          sourceLocation: {
            sourceType: "KMZ",
            table: "kmz_coordinate_blocks",
            recordId: doc.id,
            kmzDocumentId: doc.id,
            fileName: doc.fileName,
            note: "Aggregate non-zero-origin bounding box (corroborating geography only)",
          },
          domainCategory: "ALIGNMENT_CHAINAGE",
          scopeKey: "CORROBORATING_GEOGRAPHY",
          originalValue: `${bbox.minLon},${bbox.minLat}..${bbox.maxLon},${bbox.maxLat}`,
          normalizedValue: `${bbox.minLon.toFixed(4)},${bbox.minLat.toFixed(4)}..${bbox.maxLon.toFixed(4)},${bbox.maxLat.toFixed(4)}`,
          normalizedUnit: "deg",
          extractionStatus: "CORROBORATING_ONLY",
        })
      );
    }
  }

  return {
    evidence,
    identitySignals,
    totalZeroOriginTuples,
    hasRawRangeInf,
    boundingBox: {
      minLon: globalMinLon,
      maxLon: globalMaxLon,
      minLat: globalMinLat,
      maxLat: globalMaxLat,
    },
  };
}
