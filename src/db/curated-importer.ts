import path from "node:path";
import { createClient, type Client, type InStatement, type InValue } from "@libsql/client";
import { configureSqlitePragmas, createDatabaseConnection } from "./index";

export const IMPORT_TABLE_ORDER = [
  // Root / independent
  "projects",
  "standard_rules",
  // Level 1 (depend on projects)
  "visitor_workspaces",
  "dataset_manifests",
  "documents",
  "validation_jobs",
  "cross_doc_jobs",
  "audit_logs",
  // Level 2
  "dataset_manifest_files",
  "pages",
  "extraction_jobs",
  "cross_doc_evidence_items",
  "cross_doc_findings",
  // Level 3
  "extraction_results",
  "cross_doc_finding_evidence",
  "cross_doc_finding_reviews",
  "validation_findings",
  "pptx_presentations",
  "kmz_documents",
  "xlsx_workbooks",
  // Level 4
  "evidence_references",
  "extracted_facts",
  "extracted_schedules",
  "extracted_structures",
  "extracted_boq_items",
  "extraction_review_history",
  "validation_finding_reviews",
  "observations",
  "boq_items",
  "schedule_activities",
  "pptx_slides",
  "kmz_placemarks",
  "xlsx_worksheets",
  // Level 5
  "pptx_tables",
  "pptx_speaker_notes",
  "pptx_media_references",
  "pptx_extracted_items",
  "kmz_geometries",
  "xlsx_sheet_rows",
  // Level 6
  "kmz_coordinate_blocks",
] as const;

export type ImportTableName = (typeof IMPORT_TABLE_ORDER)[number];

export interface TableImportStats {
  table: string;
  sourceRows: number;
  targetRowsBefore: number;
  targetRowsAfter: number;
  rowsInserted: number;
  estimatedPayloadBytes: number;
  batches: number;
}

export interface TursoImportOptions {
  sourceDbPath: string;
  targetUrl: string;
  targetAuthToken?: string;
  expectedTargetUrl?: string;
  batchSize?: number;
  maxBatchBytes?: number;
  skipMatchingTables?: boolean;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  dryRun?: boolean;
  verifySourceIntegrity?: boolean;
  onProgress?: (table: string, processedRows: number, totalRows: number) => void;
}

export interface TursoImportReport {
  dryRun: boolean;
  sourceDbPath: string;
  sourceMigrationCount: number;
  targetMigrationCount: number;
  totalSourceRows: number;
  totalRowsInserted: number;
  totalEstimatedPayloadBytes: number;
  totalBatches: number;
  foreignKeyViolations: number;
  durationMs: number;
  tables: TableImportStats[];
}

function quoteIdent(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function estimateValueBytes(value: unknown): number {
  if (value === null || value === undefined) return 4;
  if (typeof value === "number" || typeof value === "boolean") return 8;
  if (typeof value === "bigint") return 16;
  if (typeof value === "string") return Buffer.byteLength(value, "utf8");
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
    return value.byteLength;
  }
  return Buffer.byteLength(String(value), "utf8");
}

function toInValue(value: unknown): InValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "boolean" ||
    value instanceof ArrayBuffer ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  if (value === undefined) return null;
  return String(value);
}

async function listUserTables(client: Client): Promise<string[]> {
  const res = await client.execute(
    `SELECT name FROM sqlite_master
     WHERE type = 'table'
       AND name NOT LIKE 'sqlite_%'
       AND name != '__drizzle_migrations'
     ORDER BY name ASC`
  );
  return res.rows.map((r) => String(r.name));
}

async function getTableColumns(client: Client, table: string): Promise<string[]> {
  const res = await client.execute(`PRAGMA table_info(${quoteIdent(table)})`);
  return res.rows.map((r) => String(r.name));
}

async function getRowCount(client: Client, table: string): Promise<number> {
  const res = await client.execute(`SELECT COUNT(*) AS cnt FROM ${quoteIdent(table)}`);
  return Number(res.rows[0]?.cnt ?? 0);
}

async function getMigrationCount(client: Client): Promise<number> {
  const exists = await client.execute(
    `SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations' LIMIT 1`
  );
  if (exists.rows.length === 0) {
    return 0;
  }
  const res = await client.execute(`SELECT COUNT(*) AS cnt FROM "__drizzle_migrations"`);
  return Number(res.rows[0]?.cnt ?? 0);
}

async function computeKmzGeometryTopologicalOrder(source: Client): Promise<string[]> {
  const res = await source.execute(
    `SELECT id, parent_geometry_id FROM "kmz_geometries" ORDER BY rowid ASC`
  );
  const childrenByParent = new Map<string | null, string[]>();
  const allIds = new Set<string>();

  for (const row of res.rows) {
    const id = String(row.id);
    const parentId = row.parent_geometry_id === null ? null : String(row.parent_geometry_id);
    allIds.add(id);
    const list = childrenByParent.get(parentId) ?? [];
    list.push(id);
    childrenByParent.set(parentId, list);
  }

  const ordered: string[] = [];
  const visited = new Set<string>();
  const queue: string[] = [...(childrenByParent.get(null) ?? [])];

  // Also seed any roots whose parent is not present in the table (defensive)
  for (const [parentId, children] of childrenByParent.entries()) {
    if (parentId !== null && !allIds.has(parentId)) {
      queue.push(...children);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const current = queue[head++];
    if (visited.has(current)) continue;
    visited.add(current);
    ordered.push(current);
    const children = childrenByParent.get(current);
    if (children) {
      for (const child of children) {
        if (!visited.has(child)) {
          queue.push(child);
        }
      }
    }
  }

  if (ordered.length !== allIds.size) {
    throw new Error(
      `kmz_geometries contains a cyclic parent_geometry_id reference (${ordered.length} ordered vs ${allIds.size} total)`
    );
  }

  return ordered;
}

function buildInsertIgnoreSql(table: string, columns: string[]): string {
  const colList = columns.map(quoteIdent).join(", ");
  const placeholders = columns.map(() => "?").join(", ");
  return `INSERT OR IGNORE INTO ${quoteIdent(table)} (${colList}) VALUES (${placeholders})`;
}

const TRANSIENT_ERROR_PATTERNS = [
  "fetch failed",
  "econnreset",
  "etimedout",
  "econnrefused",
  "enotfound",
  "eai_again",
  "socket hang up",
  "und_err_",
  "hrana_websocket",
  "http status 429",
  "http status 502",
  "http status 503",
  "http status 504",
  "timed out",
];

export function isTransientNetworkError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;

  while (current && !seen.has(current)) {
    seen.add(current);
    const msg =
      current instanceof Error ? current.message.toLowerCase() : String(current).toLowerCase();
    if (TRANSIENT_ERROR_PATTERNS.some((pattern) => msg.includes(pattern))) {
      return true;
    }
    current = current instanceof Error ? (current as { cause?: unknown }).cause : undefined;
  }

  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function flushBatch(
  target: Client,
  statements: InStatement[],
  dryRun: boolean,
  maxRetries: number,
  retryBaseDelayMs: number
): Promise<number> {
  if (statements.length === 0) return 0;
  if (dryRun) return 0;

  let attempt = 0;
  while (true) {
    try {
      const results = await target.batch(statements, "write");
      let affected = 0;
      for (const r of results) {
        affected += Number(r.rowsAffected ?? 0);
      }
      return affected;
    } catch (error) {
      if (attempt >= maxRetries || !isTransientNetworkError(error)) {
        throw error;
      }
      const jitterMs = Math.floor(Math.random() * Math.min(250, retryBaseDelayMs));
      const delayMs = retryBaseDelayMs * 2 ** attempt + jitterMs;
      attempt += 1;
      await sleep(delayMs);
    }
  }
}

export async function runCuratedTursoImport(
  options: TursoImportOptions
): Promise<TursoImportReport> {
  const startedAt = Date.now();
  const batchSize = options.batchSize ?? 100;
  const maxBatchBytes = options.maxBatchBytes ?? 512 * 1024;
  const skipMatchingTables = options.skipMatchingTables ?? false;
  const maxRetries = options.maxRetries ?? 4;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? 500;
  const dryRun = options.dryRun ?? false;
  const verifySourceIntegrity = options.verifySourceIntegrity ?? true;

  if (
    options.expectedTargetUrl &&
    options.targetUrl.trim() !== options.expectedTargetUrl.trim()
  ) {
    throw new Error(
      `Target URL mismatch: expected "${options.expectedTargetUrl.trim()}", refusing to connect.`
    );
  }

  if (batchSize < 1 || batchSize > 500) {
    throw new Error(`Invalid batchSize=${batchSize}; must be between 1 and 500`);
  }

  const resolvedSource = path.resolve(options.sourceDbPath);
  const sourceUrl = `file:${resolvedSource}`;
  const source = createClient({ url: sourceUrl });

  const targetConn = createDatabaseConnection({
    url: options.targetUrl,
    authToken: options.targetAuthToken,
  });
  const target = targetConn.client;

  try {
    // Strictly read-only mode on source
    await source.execute("PRAGMA query_only = ON;");
    await source.execute("PRAGMA foreign_keys = ON;");

    await configureSqlitePragmas(target, options.targetUrl);

    if (verifySourceIntegrity) {
      const integrityRes = await source.execute("PRAGMA integrity_check;");
      const integrityVal = String(integrityRes.rows[0]?.integrity_check ?? "");
      if (integrityVal !== "ok") {
        throw new Error(`Source DB integrity_check failed: ${integrityVal}`);
      }
      const fkRes = await source.execute("PRAGMA foreign_key_check;");
      if (fkRes.rows.length > 0) {
        throw new Error(
          `Source DB has ${fkRes.rows.length} foreign key violations before import`
        );
      }
    }

    // 1. Verify migration history compatibility without modifying target schema
    const sourceMigrationCount = await getMigrationCount(source);
    const targetMigrationCount = await getMigrationCount(target);
    if (targetMigrationCount === 0) {
      throw new Error(
        "Target database has no __drizzle_migrations history. Apply schema migrations (0000-0009) before importing."
      );
    }
    if (targetMigrationCount < sourceMigrationCount) {
      throw new Error(
        `Target database has fewer migrations (${targetMigrationCount}) than source (${sourceMigrationCount}).`
      );
    }

    // 2. Verify all source tables are covered in IMPORT_TABLE_ORDER and exist on target with matching columns
    const sourceTables = new Set(await listUserTables(source));
    const targetTables = new Set(await listUserTables(target));
    const orderSet = new Set<string>(IMPORT_TABLE_ORDER);

    for (const tbl of sourceTables) {
      if (!orderSet.has(tbl)) {
        throw new Error(`Source table "${tbl}" is missing from IMPORT_TABLE_ORDER`);
      }
      if (!targetTables.has(tbl)) {
        throw new Error(`Target database is missing required table "${tbl}"`);
      }
    }

    const OPTIONAL_RUNTIME_TABLES = new Set<string>(["visitor_workspaces"]);
    const tableColumns = new Map<string, string[]>();
    for (const tbl of IMPORT_TABLE_ORDER) {
      if (!sourceTables.has(tbl)) {
        if (OPTIONAL_RUNTIME_TABLES.has(tbl)) {
          continue;
        }
        throw new Error(`Expected table "${tbl}" not found in source database`);
      }
      const srcCols = await getTableColumns(source, tbl);
      const tgtCols = await getTableColumns(target, tbl);
      if (
        srcCols.length !== tgtCols.length ||
        srcCols.some((c, idx) => c !== tgtCols[idx])
      ) {
        throw new Error(
          `Column mismatch on table "${tbl}": source=[${srcCols.join(",")}] vs target=[${tgtCols.join(",")}]`
        );
      }
      tableColumns.set(tbl, srcCols);
    }

    // 3. Conflict check: ensure target does not contain unrelated projects
    const sourceProjectsRes = await source.execute(`SELECT id FROM "projects"`);
    const sourceProjectIds = new Set(sourceProjectsRes.rows.map((r) => String(r.id)));
    const targetProjectsRes = await target.execute(`SELECT id, project_code FROM "projects"`);
    for (const row of targetProjectsRes.rows) {
      const tgtId = String(row.id);
      if (!sourceProjectIds.has(tgtId)) {
        throw new Error(
          `Target database already contains an unrelated project (id=${tgtId}, project_code=${String(row.project_code)}). Aborting to avoid data conflict.`
        );
      }
    }

    // 4. Import table by table in topological parent-first order
    const tableStats: TableImportStats[] = [];
    let totalSourceRows = 0;
    let totalRowsInserted = 0;
    let totalEstimatedPayloadBytes = 0;
    let totalBatches = 0;

    for (const tbl of IMPORT_TABLE_ORDER) {
      const cols = tableColumns.get(tbl);
      if (!cols) {
        continue;
      }
      const sourceRows = await getRowCount(source, tbl);
      const targetRowsBefore = await getRowCount(target, tbl);
      totalSourceRows += sourceRows;

      if (sourceRows === 0 || (skipMatchingTables && targetRowsBefore === sourceRows)) {
        tableStats.push({
          table: tbl,
          sourceRows,
          targetRowsBefore,
          targetRowsAfter: targetRowsBefore,
          rowsInserted: 0,
          estimatedPayloadBytes: 0,
          batches: 0,
        });
        options.onProgress?.(tbl, sourceRows, sourceRows);
        continue;
      }

      const insertSql = buildInsertIgnoreSql(tbl, cols);
      let rowsInserted = 0;
      let estimatedPayloadBytes = 0;
      let batches = 0;
      let processed = 0;

      const sendRowsInBoundedBatches = async (rows: Record<string, unknown>[]) => {
        let currentStmts: InStatement[] = [];
        let currentBytes = 0;

        for (const row of rows) {
          const args = cols.map((col) => toInValue(row[col]));
          let rowBytes = Buffer.byteLength(insertSql, "utf8");
          for (const val of args) {
            rowBytes += estimateValueBytes(val);
          }

          if (
            currentStmts.length > 0 &&
            (currentStmts.length >= batchSize || currentBytes + rowBytes > maxBatchBytes)
          ) {
            rowsInserted += await flushBatch(
              target,
              currentStmts,
              dryRun,
              maxRetries,
              retryBaseDelayMs
            );
            batches += 1;
            currentStmts = [];
            currentBytes = 0;
          }

          currentStmts.push({ sql: insertSql, args });
          currentBytes += rowBytes;
          estimatedPayloadBytes += rowBytes;
          processed += 1;
        }

        if (currentStmts.length > 0) {
          rowsInserted += await flushBatch(
            target,
            currentStmts,
            dryRun,
            maxRetries,
            retryBaseDelayMs
          );
          batches += 1;
        }
      };

      if (tbl === "kmz_geometries") {
        // Self-referencing FK (parent_geometry_id -> kmz_geometries.id): insert parents before children
        const orderedIds = await computeKmzGeometryTopologicalOrder(source);
        for (let i = 0; i < orderedIds.length; i += batchSize) {
          const idSlice = orderedIds.slice(i, i + batchSize);
          const placeholders = idSlice.map(() => "?").join(", ");
          const chunkRes = await source.execute({
            sql: `SELECT * FROM "kmz_geometries" WHERE id IN (${placeholders})`,
            args: idSlice,
          });
          const byId = new Map<string, Record<string, unknown>>();
          for (const r of chunkRes.rows) {
            byId.set(String(r.id), r as unknown as Record<string, unknown>);
          }
          const orderedChunk = idSlice
            .map((id) => byId.get(id))
            .filter((r): r is Record<string, unknown> => Boolean(r));
          await sendRowsInBoundedBatches(orderedChunk);
          options.onProgress?.(tbl, processed, sourceRows);
        }
      } else {
        // Deterministic rowid-paged reads from source SQLite
        let lastRowId = 0;
        const pageSize = Math.max(batchSize * 5, 500);
        while (true) {
          const pageRes = await source.execute({
            sql: `SELECT rowid AS _src_rowid, * FROM ${quoteIdent(tbl)} WHERE rowid > ? ORDER BY rowid ASC LIMIT ?`,
            args: [lastRowId, pageSize],
          });
          if (pageRes.rows.length === 0) break;
          lastRowId = Number(pageRes.rows[pageRes.rows.length - 1]!._src_rowid);
          await sendRowsInBoundedBatches(
            pageRes.rows as unknown as Record<string, unknown>[]
          );
          options.onProgress?.(tbl, processed, sourceRows);
        }
      }

      const targetRowsAfter = dryRun ? targetRowsBefore : await getRowCount(target, tbl);
      if (!dryRun && targetRowsAfter < sourceRows) {
        throw new Error(
          `Post-import count check failed for "${tbl}": target has ${targetRowsAfter} rows, expected >= ${sourceRows}`
        );
      }

      totalRowsInserted += rowsInserted;
      totalEstimatedPayloadBytes += estimatedPayloadBytes;
      totalBatches += batches;

      tableStats.push({
        table: tbl,
        sourceRows,
        targetRowsBefore,
        targetRowsAfter,
        rowsInserted,
        estimatedPayloadBytes,
        batches,
      });
    }

    const fkCheckRes = dryRun
      ? { rows: [] }
      : await target.execute("PRAGMA foreign_key_check;");
    const foreignKeyViolations = fkCheckRes.rows.length;
    if (!dryRun && foreignKeyViolations > 0) {
      throw new Error(
        `Target database reported ${foreignKeyViolations} foreign key violations after import`
      );
    }

    return {
      dryRun,
      sourceDbPath: resolvedSource,
      sourceMigrationCount,
      targetMigrationCount,
      totalSourceRows,
      totalRowsInserted,
      totalEstimatedPayloadBytes,
      totalBatches,
      foreignKeyViolations,
      durationMs: Date.now() - startedAt,
      tables: tableStats,
    };
  } finally {
    source.close();
    target.close();
  }
}
