import { defineConfig } from "drizzle-kit";
import { getEnv, isRemoteDatabaseUrl } from "./src/lib/env";

const env = getEnv();
const isRemote = isRemoteDatabaseUrl(env.DATABASE_URL);

export default defineConfig(
  isRemote
    ? {
        dialect: "turso",
        schema: "./src/db/schema/index.ts",
        out: "./src/db/migrations",
        dbCredentials: {
          url: env.DATABASE_URL,
          authToken: env.DATABASE_AUTH_TOKEN,
        },
        strict: true,
        verbose: true,
      }
    : {
        dialect: "sqlite",
        schema: "./src/db/schema/index.ts",
        out: "./src/db/migrations",
        dbCredentials: {
          url: env.DATABASE_URL,
        },
        strict: true,
        verbose: true,
      }
);
