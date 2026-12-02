import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { copyFile, mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { createClient } from "@libsql/client";

const DEFAULT_SOURCE_DB = "data/demo/nhai-dpr-demo-consolidated.db";
const DEFAULT_TARGET_DB = "data/demo/nhai-dpr-demo-curated.db";
const DEFAULT_PROJECT_ID = "81cac681-a30f-440d-8330-443059aa49e8";

async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex").toUpperCase()));
  });
}

async function main() {
  const workspaceRoot = process.cwd();
  const sourcePath = path.resolve(
    workspaceRoot,
    process.argv[2] ?? DEFAULT_SOURCE_DB
  );
  const targetPath = path.resolve(
    workspaceRoot,
    process.argv[3] ?? DEFAULT_TARGET_DB
  );
  const projectId = process.argv[4] ?? DEFAULT_PROJECT_ID;

  if (!existsSync(sourcePath)) {
    throw new Error(`Source database not found: ${sourcePath}`);
  }
  if (sourcePath === targetPath) {
    throw new Error("Refusing to overwrite source database in-place.");
  }

  const sourceShaBefore = await sha256File(sourcePath);

  await mkdir(path.dirname(targetPath), { recursive: true });
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    await rm(`${targetPath}${suffix}`, { force: true });
  }

  // Copy only the source .db file to a disposable target before pruning.
  await copyFile(sourcePath, targetPath);

  const client = createClient({
    url: `file:${targetPath}`,
  });

  try {
    await client.execute("PRAGMA foreign_keys = ON;");
    await client.execute("PRAGMA busy_timeout = 10000;");

    const projectCheck = await client.execute({
      sql: "SELECT id, project_code, name FROM projects WHERE id = ?;",
      args: [projectId],
    });
    if (projectCheck.rows.length !== 1) {
      throw new Error(`Target project "${projectId}" not found in source DB.`);
    }

    // Remove non-cascading / RESTRICT child rows for unrelated projects first.
    await client.execute({
      sql: "DELETE FROM extracted_facts WHERE project_id != ?;",
      args: [projectId],
    });
    await client.execute({
      sql: "DELETE FROM validation_findings WHERE project_id != ?;",
      args: [projectId],
    });
    await client.execute({
      sql: "DELETE FROM cross_doc_finding_reviews WHERE project_id != ?;",
      args: [projectId],
    });
    await client.execute({
      sql: "DELETE FROM audit_logs WHERE project_id IS NULL OR project_id != ?;",
      args: [projectId],
    });

    // Cascade-delete all unrelated projects and their remaining child records.
    await client.execute({
      sql: "DELETE FROM projects WHERE id != ?;",
      args: [projectId],
    });

    // Exclude redundant large Curve Reports workbook (>1.04M rows) for target project.
    await client.execute({
      sql: "DELETE FROM xlsx_workbooks WHERE project_id = ? AND file_name LIKE 'Curve Reports%';",
      args: [projectId],
    });

    // Compact into a single standalone SQLite file with zero freelist pages.
    await client.execute("PRAGMA wal_checkpoint(TRUNCATE);");
    await client.execute("PRAGMA journal_mode = DELETE;");
    await client.execute("VACUUM;");

    const integrityRes = await client.execute("PRAGMA integrity_check;");
    const fkRes = await client.execute("PRAGMA foreign_key_check;");

    const tablesRes = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name;"
    );

    const tableCounts: Record<string, number> = {};
    for (const row of tablesRes.rows) {
      const tableName = String(row.name);
      const countRes = await client.execute(
        `SELECT COUNT(*) AS cnt FROM "${tableName}";`
      );
      tableCounts[tableName] = Number(countRes.rows[0].cnt);
    }

    const targetStat = await stat(targetPath);
    const targetSha = await sha256File(targetPath);
    const sourceShaAfter = await sha256File(sourcePath);

    if (sourceShaBefore !== sourceShaAfter) {
      throw new Error("CRITICAL: Source database checksum changed!");
    }

    const summary = {
      projectId,
      targetFile: path.relative(workspaceRoot, targetPath).replaceAll("\\", "/"),
      targetSizeBytes: targetStat.size,
      targetSizeMiB: Number((targetStat.size / (1024 * 1024)).toFixed(2)),
      targetSha256: targetSha,
      sourceSha256Unchanged: sourceShaBefore === sourceShaAfter,
      integrityCheck: integrityRes.rows.map((r) => Object.values(r)[0]),
      foreignKeyViolations: fkRes.rows.length,
      tableCount: Object.keys(tableCounts).length,
      tableCounts,
    };

    console.info(JSON.stringify(summary, null, 2));
  } finally {
    client.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
