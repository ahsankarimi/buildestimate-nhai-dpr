import path from "node:path";
import { migrate } from "drizzle-orm/libsql/migrator";
import {
  configureSqlitePragmas,
  createDatabaseConnection,
  type DatabaseConnection,
} from "./index";

export async function runMigrations(
  connection?: DatabaseConnection,
  migrationsFolder = path.resolve(process.cwd(), "src/db/migrations")
): Promise<void> {
  const conn = connection ?? createDatabaseConnection();
  const shouldClose = !connection;

  try {
    await configureSqlitePragmas(conn.client, conn.url);
    await migrate(conn.db, { migrationsFolder });
  } finally {
    if (shouldClose) {
      conn.client.close();
    }
  }
}

const isDirectExecution =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectExecution) {
  runMigrations()
    .then(() => {
      console.info("Database migrations applied successfully.");
      process.exit(0);
    })
    .catch((error) => {
      console.error("Failed to apply database migrations:", error);
      process.exit(1);
    });
}
