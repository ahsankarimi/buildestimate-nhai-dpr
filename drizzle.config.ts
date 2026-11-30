import { defineConfig } from "drizzle-kit";
import { getEnv } from "./src/lib/env";

const env = getEnv();

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema/index.ts",
  out: "./src/db/migrations",
  dbCredentials: {
    url: env.DATABASE_URL,
  },
  strict: true,
  verbose: true,
});
