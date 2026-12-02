import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  serverExternalPackages: ["@libsql/client", "libsql", "pdfjs-dist"],
  outputFileTracingIncludes: {
    "/api/documents/[documentId]/process": [
      "./node_modules/pdfjs-dist/standard_fonts/**/*",
    ],
  },
  outputFileTracingExcludes: {
    "/**/*": [
      "./data/**",
      "./storage/**",
      "./**/*.db",
      "./**/*.db-wal",
      "./**/*.db-shm",
    ],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
