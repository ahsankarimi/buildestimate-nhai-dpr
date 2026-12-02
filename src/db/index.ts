import { mkdirSync } from "node:fs";
import path from "node:path";
import { createClient, type Client } from "@libsql/client";
import { sql } from "drizzle-orm";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import { getEnv, validateDatabaseConfig } from "@/lib/env";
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
const connectionAuthTokens = new WeakMap<DatabaseConnection, string | undefined>();

export function redactDatabaseSecret(
  message: string,
  authToken?: string
): string {
  let sanitized = message.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]");
  if (authToken && authToken.trim().length > 0) {
    sanitized = sanitized.split(authToken).join("[REDACTED]");
  }
  return sanitized;
}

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
  const env = options?.url !== undefined ? null : getEnv();
  const url = (options?.url ?? env!.DATABASE_URL).trim();
  const rawToken =
    options?.url !== undefined ? options.authToken : env?.DATABASE_AUTH_TOKEN;
  const authToken =
    rawToken && rawToken.trim().length > 0 ? rawToken.trim() : undefined;

  const configError = validateDatabaseConfig(url, authToken);
  if (configError) {
    throw new Error(`Invalid database configuration: ${configError}`);
  }

  ensureLocalSqliteDirectory(url);

  try {
    const client = createClient({
      url,
      ...(authToken ? { authToken } : {}),
    });

    const db = drizzle(client, { schema });
    const connection: DatabaseConnection = { client, db, url };
    connectionAuthTokens.set(connection, authToken);

    return connection;
  } catch (error) {
    const rawMessage =
      error instanceof Error ? error.message : "Unknown database error";
    throw new Error(redactDatabaseSecret(rawMessage, authToken));
  }
}

export function getDatabaseConnection(): DatabaseConnection {
  const env = getEnv();
  const cached = globalForDb.__nhaiDprDb;

  if (
    cached &&
    cached.url === env.DATABASE_URL &&
    (!connectionAuthTokens.has(cached) ||
      connectionAuthTokens.get(cached) === env.DATABASE_AUTH_TOKEN)
  ) {
    return cached;
  }

  if (cached) {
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
    const authToken = connectionAuthTokens.get(connection);
    const rawMessage =
      error instanceof Error ? error.message : "Unknown database error";
    return {
      connected: false,
      schemaReady: false,
      latencyMs,
      dialect: "sqlite",
      error: redactDatabaseSecret(rawMessage, authToken),
    };
  }
}
