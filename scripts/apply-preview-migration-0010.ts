import { readFile } from "node:fs/promises";
import path from "node:path";
import { migrate } from "drizzle-orm/libsql/migrator";
import {
  createDatabaseConnection,
  redactDatabaseSecret,
} from "../src/db";

const EXPECTED_PREVIEW_HOST = "nhai-dpr-preview-ahsankarimi.aws-ap-south-1.turso.io";
const CANONICAL_PROJECT_ID = "81cac681-a30f-440d-8330-443059aa49e8";
const EXPECTED_PRE_MIGRATION_COUNT = 10;
const EXPECTED_POST_MIGRATION_COUNT = 11;
const EXPECTED_INDEXES = [
  "idx_visitor_workspaces_ip_status",
  "idx_visitor_workspaces_status_expires",
  "visitor_workspaces_project_id_unique",
];

async function assertPreflightEnv(): Promise<{ url: string; authToken: string }> {
  const rawUrl = process.env.DATABASE_URL?.trim() ?? "";
  const rawToken = process.env.DATABASE_AUTH_TOKEN?.trim() ?? "";

  if (!rawUrl || rawUrl.startsWith("file:")) {
    throw new Error(
      "ABORT: DATABASE_URL must be explicitly set to the remote Preview Turso URL."
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("ABORT: DATABASE_URL is not a valid URL.");
  }

  if (parsed.hostname.toLowerCase() !== EXPECTED_PREVIEW_HOST) {
    throw new Error(
      `ABORT: Refusing to run against host '${parsed.hostname}'. Expected '${EXPECTED_PREVIEW_HOST}'.`
    );
  }

  if (!rawToken || rawToken === "[SENSITIVE]") {
    throw new Error(
      "ABORT: DATABASE_AUTH_TOKEN must be set to a valid Preview Turso token."
    );
  }

  const tokenDiagnostics = {
    tokenLength: rawToken.length,
    hasLeadingOrTrailingWhitespace: rawToken !== rawToken.trim(),
    hasInternalWhitespace: /\s/.test(rawToken.trim()),
    hasCrLf: /[\r\n]/.test(rawToken),
    hasControlOrNonAscii: /[\u0000-\u001f\u007f-\uffff]/.test(rawToken),
    hasBearerPrefix: /^bearer\s+/i.test(rawToken.trim()),
    hasQuotes: /^["']|["']$/.test(rawToken.trim()),
    looksLikeJwt: /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(
      rawToken.trim()
    ),
  };

  console.info(
    JSON.stringify({
      stage: "TOKEN_FORMAT_CHECK",
      ...tokenDiagnostics,
    })
  );

  if (
    tokenDiagnostics.hasCrLf ||
    tokenDiagnostics.hasInternalWhitespace ||
    tokenDiagnostics.hasControlOrNonAscii ||
    tokenDiagnostics.hasBearerPrefix ||
    tokenDiagnostics.hasQuotes ||
    !tokenDiagnostics.looksLikeJwt
  ) {
    throw new Error(
      "ABORT: DATABASE_AUTH_TOKEN failed format validation (must be a single-line raw JWT without quotes, Bearer prefix, whitespace, or control characters)."
    );
  }

  // Verify local journal ends at 0010_broad_kinsey_walden
  const journalPath = path.resolve(
    process.cwd(),
    "src/db/migrations/meta/_journal.json"
  );
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as {
    entries: Array<{ idx: number; tag: string }>;
  };
  if (
    journal.entries.length !== EXPECTED_POST_MIGRATION_COUNT ||
    journal.entries[EXPECTED_POST_MIGRATION_COUNT - 1]?.tag !==
      "0010_broad_kinsey_walden"
  ) {
    throw new Error(
      "ABORT: Migration journal does not match expected 0000..0010 state."
    );
  }

  return { url: rawUrl, authToken: rawToken };
}

async function main(): Promise<void> {
  let currentStage = "PREFLIGHT_ENV";
  let authTokenForRedaction = "";

  try {
    const { url, authToken } = await assertPreflightEnv();
    authTokenForRedaction = authToken;
    const conn = createDatabaseConnection({ url, authToken });

    try {
      console.info(
        JSON.stringify({
          stage: "PREFLIGHT_OK",
          host: EXPECTED_PREVIEW_HOST,
          protocol: new URL(url).protocol,
          tokenPresent: authToken.length > 0 && authToken !== "[SENSITIVE]",
        })
      );

      currentStage = "READ_PRE_MIGRATIONS";
      const preMigs = await conn.client.execute(
        "SELECT count(*) AS cnt FROM __drizzle_migrations"
      );
      const preMigrationCount = Number(preMigs.rows[0]?.cnt ?? 0);

      currentStage = "READ_PRE_COUNTS";
      const preProjects = await conn.client.execute(
        "SELECT count(*) AS cnt FROM projects"
      );
      const preProjectCount = Number(preProjects.rows[0]?.cnt ?? 0);

      const preDocs = await conn.client.execute(
        "SELECT count(*) AS cnt FROM documents"
      );
      const preDocCount = Number(preDocs.rows[0]?.cnt ?? 0);

      currentStage = "READ_CANONICAL_PROJECT";
      const canonicalPre = await conn.client.execute({
        sql: "SELECT id, project_code FROM projects WHERE id = ?",
        args: [CANONICAL_PROJECT_ID],
      });
      if (canonicalPre.rows.length !== 1) {
        throw new Error(
          `ABORT: Canonical project ${CANONICAL_PROJECT_ID} not found on target database.`
        );
      }

      currentStage = "READ_TABLE_CHECK";
      const existingTable = await conn.client.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'visitor_workspaces'"
      );

      if (
        preMigrationCount === EXPECTED_POST_MIGRATION_COUNT &&
        existingTable.rows.length === 1
      ) {
        console.info(
          "Migration 0010 already recorded and visitor_workspaces already exists. Running post-verification only."
        );
      } else if (
        preMigrationCount === EXPECTED_PRE_MIGRATION_COUNT &&
        existingTable.rows.length === 0
      ) {
        currentStage = "APPLY_PRAGMA_FOREIGN_KEYS";
        await conn.client.execute("PRAGMA foreign_keys = ON;");
        currentStage = "APPLY_MIGRATION_0010";
        await migrate(conn.db, {
          migrationsFolder: path.resolve(process.cwd(), "src/db/migrations"),
        });
        console.info("Applied migration 0010_broad_kinsey_walden via Drizzle migrator.");
      } else {
        throw new Error(
          `ABORT: Unexpected pre-migration state (migrations=${preMigrationCount}, visitor_workspaces_exists=${existingTable.rows.length === 1}).`
        );
      }

      currentStage = "POST_VERIFY";
      const postMigs = await conn.client.execute(
        "SELECT count(*) AS cnt FROM __drizzle_migrations"
      );
      const postMigrationCount = Number(postMigs.rows[0]?.cnt ?? 0);
      if (postMigrationCount !== EXPECTED_POST_MIGRATION_COUNT) {
        throw new Error(
          `VERIFICATION FAILED: Expected ${EXPECTED_POST_MIGRATION_COUNT} migrations, found ${postMigrationCount}.`
        );
      }

      const postTable = await conn.client.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'visitor_workspaces'"
      );
      if (postTable.rows.length !== 1) {
        throw new Error("VERIFICATION FAILED: visitor_workspaces table missing.");
      }

      const postIndexes = await conn.client.execute(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'visitor_workspaces' ORDER BY name"
      );
      const foundIndexes = postIndexes.rows.map((r) => String(r.name)).sort();
      for (const expectedIdx of EXPECTED_INDEXES) {
        if (!foundIndexes.includes(expectedIdx)) {
          throw new Error(
            `VERIFICATION FAILED: Expected index '${expectedIdx}' missing.`
          );
        }
      }

      const fkList = await conn.client.execute(
        "PRAGMA foreign_key_list('visitor_workspaces')"
      );
      const hasCascadeProjectFk = fkList.rows.some(
        (r) =>
          String(r.table) === "projects" &&
          String(r.from) === "project_id" &&
          String(r.to) === "id" &&
          String(r.on_delete).toUpperCase() === "CASCADE"
      );
      if (!hasCascadeProjectFk) {
        throw new Error(
          "VERIFICATION FAILED: Expected ON DELETE CASCADE foreign key to projects(id) missing."
        );
      }

      const postProjects = await conn.client.execute(
        "SELECT count(*) AS cnt FROM projects"
      );
      const postDocs = await conn.client.execute(
        "SELECT count(*) AS cnt FROM documents"
      );
      if (
        Number(postProjects.rows[0]?.cnt ?? -1) !== preProjectCount ||
        Number(postDocs.rows[0]?.cnt ?? -1) !== preDocCount
      ) {
        throw new Error(
          "VERIFICATION FAILED: Existing projects/documents row counts changed unexpectedly."
        );
      }

      console.info(
        JSON.stringify({
          status: "VERIFIED",
          host: EXPECTED_PREVIEW_HOST,
          migrationCount: postMigrationCount,
          table: "visitor_workspaces",
          indexes: foundIndexes,
          foreignKeyCascade: hasCascadeProjectFk,
          projectsCount: preProjectCount,
          documentsCount: preDocCount,
          canonicalProjectCode: String(canonicalPre.rows[0]?.project_code),
        })
      );
    } finally {
      conn.client.close();
    }
  } catch (error) {
    const errObj = error as {
      name?: string;
      message?: string;
      code?: string;
      cause?: { code?: string; message?: string; errno?: unknown; syscall?: string };
    };
    const safeMessage = redactDatabaseSecret(
      errObj?.message ?? String(error),
      authTokenForRedaction
    );
    const safeCauseMessage = errObj?.cause?.message
      ? redactDatabaseSecret(errObj.cause.message, authTokenForRedaction)
      : undefined;

    console.error(
      JSON.stringify({
        status: "FAILED",
        stage: currentStage,
        errorName: errObj?.name ?? "Error",
        errorCode: errObj?.code ?? null,
        errorMessage: safeMessage,
        causeCode: errObj?.cause?.code ?? null,
        causeSyscall: errObj?.cause?.syscall ?? null,
        causeMessage: safeCauseMessage ?? null,
      })
    );
    process.exitCode = 1;
  }
}

void main();
