import type { NextRequest } from "next/server";
import { checkDatabaseHealth } from "@/db";
import { jsonOk } from "@/lib/api-response";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";

export async function GET(request: NextRequest) {
  // Reading request.url marks this handler dynamic under Cache Components.
  void request.url;

  try {
    const env = getEnv();
    const database = await checkDatabaseHealth();
    const isHealthy = database.connected && database.schemaReady;

    return jsonOk(
      {
        status: isHealthy ? "ok" : "degraded",
        service: env.APP_NAME,
        timestamp: new Date().toISOString(),
        uptimeSeconds: Math.floor(process.uptime()),
        database,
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
        error:
          error instanceof Error
            ? error.message
            : "Environment or database check failed",
      },
      503
    );
  }
}
