import type { NextRequest } from "next/server";
import { checkDatabaseHealth } from "@/db";
import { jsonOk } from "@/lib/api-response";
import { logger } from "@/lib/logger";

export async function GET(request: NextRequest) {
  // Reading request.url marks this handler dynamic under Cache Components.
  void request.url;

  try {
    const database = await checkDatabaseHealth();
    const isHealthy = database.connected && database.schemaReady;

    return jsonOk(
      {
        status: isHealthy ? "ok" : "degraded",
        timestamp: new Date().toISOString(),
        database: {
          connected: database.connected,
          schemaReady: database.schemaReady,
        },
      },
      isHealthy ? 200 : 503
    );
  } catch (error) {
    logger.error("Health check failed", {
      error: error instanceof Error ? error.message : String(error),
    });

    return jsonOk(
      {
        status: "error",
        timestamp: new Date().toISOString(),
      },
      503
    );
  }
}
