import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createClient } from "@libsql/client";
import {
  planR2MigrationDryRun,
  type MigrationDocumentInput,
  type MigrationManifestFileInput,
  type R2MigrationManifest,
} from "../src/modules/documents/storage/migration-planner";

async function main() {
  const workspaceRoot = process.cwd();
  const dbPath = path.resolve(
    workspaceRoot,
    process.argv[2] ?? "data/demo/nhai-dpr-demo-consolidated.db"
  );
  const storageRoot = path.resolve(workspaceRoot, "storage/uploads");
  const outManifestPath = path.resolve(
    workspaceRoot,
    "data/migrations/nhai-dpr-r2-migration-manifest.json"
  );
  const outReportPath = path.resolve(
    workspaceRoot,
    "data/migrations/nhai-dpr-r2-dry-run-report.json"
  );

  if (!existsSync(dbPath)) {
    throw new Error(`Database file not found: ${dbPath}`);
  }

  const client = createClient({
    url: `file:${dbPath}`,
  });

  try {
    await client.execute("PRAGMA query_only = ON;");

    const docsRes = await client.execute(
      `SELECT id, project_id, file_name, storage_key, mime_type, file_size_bytes, sha256_checksum
       FROM documents
       ORDER BY created_at ASC;`
    );

    const mfRes = await client.execute(
      `SELECT dmf.id, dm.project_id, dm.dataset_root, dmf.relative_path, dmf.file_size_bytes, dmf.sha256
       FROM dataset_manifest_files dmf
       JOIN dataset_manifests dm ON dm.id = dmf.manifest_id;`
    );

    const docs: MigrationDocumentInput[] = docsRes.rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      fileName: String(r.file_name),
      storageKey: String(r.storage_key),
      mimeType: String(r.mime_type),
      fileSizeBytes: Number(r.file_size_bytes),
      sha256Checksum: String(r.sha256_checksum),
    }));

    const manifestFiles: MigrationManifestFileInput[] = mfRes.rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      datasetRoot: String(r.dataset_root),
      relativePath: String(r.relative_path),
      fileSizeBytes: Number(r.file_size_bytes),
      sha256: String(r.sha256),
    }));

    let existingManifest: R2MigrationManifest | null = null;
    if (existsSync(outManifestPath)) {
      const raw = await readFile(outManifestPath, "utf8");
      existingManifest = JSON.parse(raw) as R2MigrationManifest;
    }

    const manifest = await planR2MigrationDryRun({
      documents: docs,
      manifestFiles,
      workspaceRoot,
      storageRoot,
      existingManifest,
      overwriteExisting: false,
    });

    await mkdir(path.dirname(outManifestPath), { recursive: true });
    await writeFile(
      outManifestPath,
      JSON.stringify(manifest, null, 2) + "\n",
      "utf8"
    );

    const summaryReport = {
      dryRun: true,
      generatedAt: manifest.generatedAt,
      totalDocuments: manifest.totalDocuments,
      totalReadyBytes: manifest.totalReadyBytes,
      summary: manifest.summary,
      manifestFile: "data/migrations/nhai-dpr-r2-migration-manifest.json",
    };

    await writeFile(
      outReportPath,
      JSON.stringify(summaryReport, null, 2) + "\n",
      "utf8"
    );

    console.info(JSON.stringify(summaryReport, null, 2));
  } finally {
    client.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
