import { runCuratedTursoImport } from "../src/db/curated-importer";
import { redactDatabaseSecret } from "../src/db/index";

function parseArgs(argv: string[]) {
  let source = "data/demo/nhai-dpr-demo-curated.db";
  let targetUrl = process.env.DATABASE_URL ?? "";
  let expectedTargetUrl: string | undefined;
  let dryRun = false;
  let skipMatching = false;
  let batchSize = 20;
  let maxBatchBytes = 128 * 1024;
  let maxRetries = 4;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--source" && argv[i + 1]) {
      source = argv[++i]!;
    } else if (arg === "--target-url" && argv[i + 1]) {
      targetUrl = argv[++i]!;
    } else if (arg === "--expected-target-url" && argv[i + 1]) {
      expectedTargetUrl = argv[++i]!;
    } else if (arg === "--batch-size" && argv[i + 1]) {
      batchSize = Number(argv[++i]!);
    } else if (arg === "--max-batch-bytes" && argv[i + 1]) {
      maxBatchBytes = Number(argv[++i]!);
    } else if (arg === "--max-retries" && argv[i + 1]) {
      maxRetries = Number(argv[++i]!);
    } else if (arg === "--skip-matching") {
      skipMatching = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    }
  }

  return {
    source,
    targetUrl,
    expectedTargetUrl,
    dryRun,
    skipMatching,
    batchSize,
    maxBatchBytes,
    maxRetries,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.targetUrl) {
    throw new Error(
      "Missing target database URL. Set DATABASE_URL or pass --target-url <url>."
    );
  }

  const token = process.env.DATABASE_AUTH_TOKEN;

  console.log("Curated Turso Importer");
  console.log(`Source: ${args.source}`);
  console.log(`Target: ${redactDatabaseSecret(args.targetUrl, token)}`);
  console.log(`Mode: ${args.dryRun ? "DRY RUN" : "WRITE"}`);
  console.log(
    `Batch size: ${args.batchSize}, Max batch bytes: ${args.maxBatchBytes}, Max retries: ${args.maxRetries}, Skip matching: ${args.skipMatching}`
  );

  const report = await runCuratedTursoImport({
    sourceDbPath: args.source,
    targetUrl: args.targetUrl,
    targetAuthToken: token,
    expectedTargetUrl: args.expectedTargetUrl,
    batchSize: args.batchSize,
    maxBatchBytes: args.maxBatchBytes,
    skipMatchingTables: args.skipMatching,
    maxRetries: args.maxRetries,
    dryRun: args.dryRun,
    onProgress: (table, processed, total) => {
      if (total > 0 && (processed === total || processed % 1000 === 0)) {
        console.log(`  [${table}] ${processed}/${total}`);
      }
    },
  });

  console.log(
    JSON.stringify(
      {
        dryRun: report.dryRun,
        sourceMigrationCount: report.sourceMigrationCount,
        targetMigrationCount: report.targetMigrationCount,
        totalSourceRows: report.totalSourceRows,
        totalRowsInserted: report.totalRowsInserted,
        totalEstimatedPayloadBytes: report.totalEstimatedPayloadBytes,
        totalBatches: report.totalBatches,
        foreignKeyViolations: report.foreignKeyViolations,
        durationMs: report.durationMs,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  const token = process.env.DATABASE_AUTH_TOKEN;
  const msg = err instanceof Error ? err.message : String(err);
  console.error(redactDatabaseSecret(msg, token));
  process.exit(1);
});
