import { mkdirSync } from "node:fs";
import path from "node:path";
import { createClient, type Client } from "@libsql/client";
import { sql } from "drizzle-orm";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import { getEnv } from "@/lib/env";
import * as schema from "./schema";

export type AppDatabase = LibSQLDatabase<typeof schema>;

export interface DatabaseConnection {
  client: Client;
  db: AppDatabase;
  url: string;
}

interface GlobalDbCache {
  __nhaiDprDb?: DatabaseConnection;
}

const globalForDb = globalThis as unknown as GlobalDbCache;

function ensureLocalSqliteDirectory(databaseUrl: string): void {
  if (!databaseUrl.startsWith("file:") || databaseUrl === "file::memory:") {
    return;
  }

  const rawPath = databaseUrl.replace(/^file:(\/\/)?/, "");
  if (!rawPath || rawPath === ":memory:") {
    return;
  }

  const resolvedPath = path.isAbsolute(rawPath)
    ? rawPath
    : path.resolve(/*turbopackIgnore: true*/ process.cwd(), rawPath);

  mkdirSync(path.dirname(resolvedPath), { recursive: true });
}

export async function configureSqlitePragmas(client: Client, url: string): Promise<void> {
  await client.execute("PRAGMA foreign_keys = ON;");
  if (url.startsWith("file:") && url !== "file::memory:") {
    await client.execute("PRAGMA journal_mode = WAL;");
    await client.execute("PRAGMA busy_timeout = 5000;");
  }
}

export function createDatabaseConnection(options?: {
  url?: string;
  authToken?: string;
}): DatabaseConnection {
  const env = options?.url ? null : getEnv();
  const url = options?.url ?? env!.DATABASE_URL;
  const authToken = options?.authToken ?? env?.DATABASE_AUTH_TOKEN;

  ensureLocalSqliteDirectory(url);

  const client = createClient({
    url,
    ...(authToken ? { authToken } : {}),
  });

  const db = drizzle(client, { schema });

  return { client, db, url };
}

export function getDatabaseConnection(): DatabaseConnection {
  const env = getEnv();
  const cached = globalForDb.__nhaiDprDb;

  if (cached && cached.url === env.DATABASE_URL) {
    return cached;
  }

  if (cached && cached.url !== env.DATABASE_URL) {
    cached.client.close();
  }

  const connection = createDatabaseConnection({
    url: env.DATABASE_URL,
    authToken: env.DATABASE_AUTH_TOKEN,
  });

  globalForDb.__nhaiDprDb = connection;

  return connection;
}

export function getDb(): AppDatabase {
  return getDatabaseConnection().db;
}

export interface DatabaseHealthResult {
  connected: boolean;
  schemaReady: boolean;
  latencyMs: number;
  dialect: "sqlite";
  error?: string;
}

export async function checkDatabaseHealth(
  connection: DatabaseConnection = getDatabaseConnection()
): Promise<DatabaseHealthResult> {
  const startedAt = performance.now();

  try {
    await configureSqlitePragmas(connection.client, connection.url);
    await connection.db.run(sql`SELECT 1 AS ok`);

    const tableCheck = await connection.client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'projects';"
    );

    const latencyMs = Number((performance.now() - startedAt).toFixed(2));
    return {
      connected: true,
      schemaReady: tableCheck.rows.length > 0,
      latencyMs,
      dialect: "sqlite",
    };
  } catch (error) {
    const latencyMs = Number((performance.now() - startedAt).toFixed(2));
    return {
      connected: false,
      schemaReady: false,
      latencyMs,
      dialect: "sqlite",
      error:
        error instanceof Error ? error.message : "Unknown database error",
    };
  }
}
