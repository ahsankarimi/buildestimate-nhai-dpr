import path from "node:path";
import { createClient } from "@libsql/client";
import { IMPORT_TABLE_ORDER } from "../src/db/curated-importer";
import { createDatabaseConnection, redactDatabaseSecret } from "../src/db/index";

const EXPECTED_PREVIEW_URL =
  "libsql://nhai-dpr-preview-ahsankarimi.aws-ap-south-1.turso.io";
const EXPECTED_PROJECT_ID = "81cac681-a30f-440d-8330-443059aa49e8";
const EXPECTED_TOTAL_SOURCE_ROWS = 44286;
const SOURCE_DB_PATH = "data/demo/nhai-dpr-demo-curated.db";

type TableAuditStatus = "MATCH" | "MISSING" | "EXCESS";

interface TableAuditRow {
  table: string;
  sourceRows: number;
  targetRows: number;
  delta: number;
  status: TableAuditStatus;
}

function quoteIdent(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

async function main() {
  const rawUrl = process.env.DATABASE_URL?.trim() ?? "";
  const rawToken = process.env.DATABASE_AUTH_TOKEN?.trim() ?? "";

  if (!rawUrl || !rawToken) {
    throw new Error(
      "Missing DATABASE_URL or DATABASE_AUTH_TOKEN in the current process environment."
    );
  }

  if (rawUrl !== EXPECTED_PREVIEW_URL) {
    throw new Error(
      `Refusing to audit: DATABASE_URL does not exactly match the expected Preview Turso URL (${EXPECTED_PREVIEW_URL}).`
    );
  }

  const resolvedSource = path.resolve(SOURCE_DB_PATH);
  const source = createClient({ url: `file:${resolvedSource}` });
  const targetConn = createDatabaseConnection({
    url: rawUrl,
    authToken: rawToken,
  });
  const target = targetConn.client;

  try {
    // Strictly read-only on source
    await source.execute("PRAGMA query_only = ON;");

    // Read-only migration count check
    const srcMigRes = await source.execute(
      `SELECT COUNT(*) AS cnt FROM "__drizzle_migrations"`
    );
    const tgtMigRes = await target.execute(
      `SELECT COUNT(*) AS cnt FROM "__drizzle_migrations"`
    );
    const sourceMigrations = Number(srcMigRes.rows[0]?.cnt ?? 0);
    const targetMigrations = Number(tgtMigRes.rows[0]?.cnt ?? 0);

    // Read-only project identity check
    const projectsRes = await target.execute(
      `SELECT id, project_code FROM "projects" ORDER BY id ASC`
    );
    const targetProjectIds = projectsRes.rows.map((r) => String(r.id));
    const expectedProjectCount = targetProjectIds.filter(
      (id) => id === EXPECTED_PROJECT_ID
    ).length;
    const unexpectedProjectIds = targetProjectIds.filter(
      (id) => id !== EXPECTED_PROJECT_ID
    );

    // Per-table SELECT COUNT(*) comparison
    const tableResults: TableAuditRow[] = [];
    let totalSourceRows = 0;
    let totalTargetRows = 0;
    let totalMissingRows = 0;
    let totalExcessRows = 0;

    for (const table of IMPORT_TABLE_ORDER) {
      const qTable = quoteIdent(table);
      const srcRes = await source.execute(`SELECT COUNT(*) AS cnt FROM ${qTable}`);
      const tgtRes = await target.execute(`SELECT COUNT(*) AS cnt FROM ${qTable}`);
      const sourceRows = Number(srcRes.rows[0]?.cnt ?? 0);
      const targetRows = Number(tgtRes.rows[0]?.cnt ?? 0);
      const delta = targetRows - sourceRows;

      let status: TableAuditStatus = "MATCH";
      if (delta < 0) {
        status = "MISSING";
        totalMissingRows += Math.abs(delta);
      } else if (delta > 0) {
        status = "EXCESS";
        totalExcessRows += delta;
      }

      totalSourceRows += sourceRows;
      totalTargetRows += targetRows;
      tableResults.push({ table, sourceRows, targetRows, delta, status });
    }

    // Read-only foreign-key consistency check (best-effort if supported on Turso HTTP)
    let foreignKeyCheckStatus: "OK" | "VIOLATIONS" | "UNSUPPORTED" = "UNSUPPORTED";
    let foreignKeyViolationCount: number | null = null;
    let foreignKeyCheckNote = "";

    try {
      const fkRes = await target.execute("PRAGMA foreign_key_check;");
      foreignKeyViolationCount = fkRes.rows.length;
      foreignKeyCheckStatus = fkRes.rows.length === 0 ? "OK" : "VIOLATIONS";
      foreignKeyCheckNote =
        fkRes.rows.length === 0
          ? "0 violations reported by PRAGMA foreign_key_check."
          : `${fkRes.rows.length} foreign-key violations detected.`;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      foreignKeyCheckStatus = "UNSUPPORTED";
      foreignKeyCheckNote = `Could not verify via PRAGMA foreign_key_check: ${redactDatabaseSecret(msg, rawToken)}`;
    }

    const byTable = new Map(tableResults.map((r) => [r.table, r]));
    const keyTables = [
      "projects",
      "documents",
      "pages",
      "validation_findings",
      "cross_doc_findings",
      "xlsx_sheet_rows",
      "kmz_geometries",
      "kmz_coordinate_blocks",
    ].map((name) => byTable.get(name)!);

    console.log("=== Preview Turso Read-Only Recovery Audit ===");
    console.log(`Target URL verified: ${EXPECTED_PREVIEW_URL}`);
    console.log(`Source DB: ${SOURCE_DB_PATH}`);
    console.log(
      `Migrations: source=${sourceMigrations}, target=${targetMigrations}`
    );
    console.log(
      `Expected project (${EXPECTED_PROJECT_ID}) count in target: ${expectedProjectCount} (total target projects: ${targetProjectIds.length})`
    );
    if (unexpectedProjectIds.length > 0) {
      console.log(
        `Unexpected project IDs in target: ${unexpectedProjectIds.join(", ")}`
      );
    }
    console.log(
      `Total rows: source=${totalSourceRows} (expected ${EXPECTED_TOTAL_SOURCE_ROWS}), target=${totalTargetRows}, missing=${totalMissingRows}, excess=${totalExcessRows}`
    );
    console.log(
      `Foreign-key check: ${foreignKeyCheckStatus} - ${foreignKeyCheckNote}`
    );

    console.log("\n--- Key Tables ---");
    for (const row of keyTables) {
      console.log(
        `  ${row.table.padEnd(28)} source=${String(row.sourceRows).padStart(6)}  target=${String(row.targetRows).padStart(6)}  status=${row.status} (${row.delta >= 0 ? "+" : ""}${row.delta})`
      );
    }

    const nonMatching = tableResults.filter((r) => r.status !== "MATCH");
    console.log(`\n--- Non-Matching Tables (${nonMatching.length}) ---`);
    for (const row of nonMatching) {
      console.log(
        `  ${row.table.padEnd(28)} source=${String(row.sourceRows).padStart(6)}  target=${String(row.targetRows).padStart(6)}  status=${row.status} (${row.delta >= 0 ? "+" : ""}${row.delta})`
      );
    }

    console.log("\n--- Full JSON Summary ---");
    console.log(
      JSON.stringify(
        {
          targetUrl: EXPECTED_PREVIEW_URL,
          sourceMigrations,
          targetMigrations,
          expectedProjectId: EXPECTED_PROJECT_ID,
          expectedProjectCount,
          unexpectedProjectIds,
          totalSourceRows,
          totalTargetRows,
          totalMissingRows,
          totalExcessRows,
          foreignKeyCheckStatus,
          foreignKeyViolationCount,
          foreignKeyCheckNote,
          nonMatchingTables: nonMatching,
        },
        null,
        2
      )
    );
  } finally {
    source.close();
    target.close();
  }
}

main().catch((err) => {
  const token = process.env.DATABASE_AUTH_TOKEN?.trim();
  const msg = err instanceof Error ? err.message : String(err);
  console.error(redactDatabaseSecret(msg, token));
  process.exit(1);
});
