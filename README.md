# BuildEstimate AI — NHAI DPR Intelligence & Validation System

Standalone **Next.js 16.4.6 + TypeScript + Tailwind CSS v4** application for National Highways Authority of India (NHAI) Detailed Project Report (DPR) ingestion, multi-format engineering intelligence, deterministic BOQ/schedule validation, cross-document consistency checks, human-in-the-loop review, and audit-ready PDF/Excel reporting.

> **Current Status:** **Modules 1–7** are implemented and verified offline (`50` test files / `214` tests passing sequentially, `tsc` `0` errors, `eslint` `0` errors, Webpack production build `PASS`). See [docs/ARCHITECTURE_AND_MODULES.md](docs/ARCHITECTURE_AND_MODULES.md) and [docs/DEPLOYMENT_AND_LIMITATIONS.md](docs/DEPLOYMENT_AND_LIMITATIONS.md) for full details.

---

## Features & Modules (1–7)

1. **Module 1 — Project & Dataset Manifest:** NHAI corridor CRUD (`HAM`, `EPC`, `BOT_TOLL`, `ITEM_RATE`) and SHA-256 dataset manifest registration/rescan (`dataset_manifests`, `dataset_manifest_files`).
2. **Module 2 — Resilient PDF Ingestion & Range Processing:**
   - Multipart PDF upload (`<= 50 MiB` via `MAX_UPLOAD_SIZE_BYTES`) and manifest-referenced large PDF registration (`registerManifestPdfDocument`) using streaming SHA-256 and `pdfjs-dist` `PDFDataRangeTransport` (verified on `280.37 MiB` / `355.75 MiB` civil drawings).
   - `5`-page batched persistence (`onConflictDoUpdate`), `30s` heartbeat, `processing_started_at` lease fencing, `COUNT(*)` page-count integrity verification, `O(N log N)` CAD text line reconstruction, `15,000`-run CAD table-extraction bypass, and optional Tesseract/Poppler OCR fallback.
3. **Module 3 — Gemini AI Extraction Framework:** Chunked structured extraction (`@google/genai`, Zod verification, evidence attribution, human review workflow, RPM pacing, and `429` circuit breaker).
4. **Module 4 — Deterministic & Technical Validation:** BOQ arithmetic/unit/negative/header-guard rules (`DET-BOQ-001..006`), technical schedule checks (`DET-SCH-001..002`), quantity checks (`DET-QTY-001..003`), and XLSX-to-BOQ adapter. `STD-IRC-*` / `STD-MORTH-*` rules are explicitly tagged `UNVERIFIED` until authoritative clause verification.
5. **Module 5 — Multi-Format Ingestion & Cross-Document Engine:** Secure streaming XLSX (`250`-row batches), PPTX (slides/tables/notes/charts), KMZ/KML (`569` placemarks), and Cross-Document discrepancy detection (`34` findings across Cost Estimate `RECAP (HAM)`, PATSC PPTX, Curve Reports `HCR`, and KMZ).
6. **Module 6 — Review Dashboard, Observations & Audit Logs:** Filterable/searchable findings with expandable Calculation Evidence (`workbook`, `sheet`, `row`, `formula`), engineer observations, status transitions, and transactional audit logs.
7. **Module 7 — Final DPR Report Exporters:** Downloadable audit-ready PDF (`pdf-lib`) and 7-sheet Excel (`exceljs`) reports with mandatory coverage and non-certification disclosures.

---

## Architecture & Tech Stack

- **Framework:** Next.js `16.4.6` (App Router, Cache Components, Partial Prefetching), React `19.3.0`, TypeScript `5`
- **Styling:** Tailwind CSS `v4` (`@tailwindcss/turbopack`), offline-safe system font variables in `src/app/layout.tsx`
- **Database & ORM:** SQLite / LibSQL (`@libsql/client@^0.18.0`) + Drizzle ORM (`drizzle-orm@^0.45.4`, `drizzle-kit@^0.31.11`, `10` SQL migrations in `src/db/migrations/`)
- **Document & Report Engines:** `pdfjs-dist@^6.5.438`, `exceljs@^4.4.0`, `pdf-lib@^1.17.1`, `sax@^1.6.1`, `yauzl@^3.4.0`, `zod@^4.6.7`
- **AI Extraction:** `@google/genai@^3.6.1`
- **Testing:** `vitest@^3.2.7`

---

## Prerequisites & Installation

- **Node.js:** `>= 20.12.0` (tested on `v24.15.0`; uses `process.loadEnvFile`)
- **Optional OCR Binaries:** `tesseract` and `pdftoppm` (Poppler) on `PATH` for scanned-PDF OCR; without them, digital extraction still succeeds and scanned pages are marked `OCR_UNAVAILABLE` (`NEEDS_REVIEW`).

```bash
npm install
cp .env.example .env
```

---

## Environment Variables

Configure `.env` (never commit `.env`; see `.env.example` for all supported keys and safe defaults):

| Variable | Required | Default / Example | Purpose |
|---|---|---|---|
| `DATABASE_URL` | **Yes** | `file:./data/nhai-dpr.db` | Local SQLite file (`file:`), `:memory:`, or remote `libsql://` |
| `DATABASE_AUTH_TOKEN` | Remote DB only | `""` | Turso / LibSQL auth token |
| `STORAGE_ROOT` | No | `./storage/uploads` | Local PDF upload directory (gitignored) |
| `MAX_UPLOAD_SIZE_BYTES` | No | `52428800` | HTTP multipart PDF upload cap (`50 MiB`) |
| `OCR_PROVIDER` | No | `auto` | `auto` \| `tesseract-cli` \| `disabled` |
| `GEMINI_API_KEY` | AI Extraction only | `""` | Google Gemini API key |

---

## Running Locally & Production Build

```bash
# Apply SQLite migrations (for a fresh local DB)
npm run db:migrate

# Start development server
npm run dev

# Production build (Webpack — verified offline & on Windows)
npx next build --webpack

# Production build (Turbopack — Linux / Vercel)
npm run build

# Start production server
npm run start
```

> **Windows Sandbox Note:** On Windows sandboxes that restrict NTFS junction creation (`os error 5`), use `npx next build --webpack` for offline production builds.

---

## Testing & Quality Checks

```bash
# TypeScript & ESLint
npm run typecheck
npm run lint

# Full sequential test suite (recommended to avoid SQLite/child-process worker contention)
npx vitest run --fileParallelism=false
```

---

## Database & File-Storage Architecture

- **SQLite / LibSQL (`src/db/index.ts`):** Enforces `PRAGMA foreign_keys = ON;`, `PRAGMA journal_mode = WAL;`, and `PRAGMA busy_timeout = 5000;` on local `file:` databases.
- **Storage (`src/modules/documents/storage/`):** `LocalFileStorage` implements `FileStorageAdapter` (`put`, `read`, `delete`, `exists`, `stat`, `openRangeReader`) with path-traversal protection. Large manifest-registered PDFs use `manifest-file:<manifestFileId>` keys and `createFileRangeReader()` so `280–356 MiB` drawings are read via `PDFDataRangeTransport` without duplicating bytes into `storage/`.

---

## Known Limitations & Deployment Status

- **Offline Hackathon MVP:** Ready locally with pre-ingested SQLite demo data.
- **Production / Vercel Deployment:** **Not yet production-ready** — requires provisioning a remote `libsql://` (Turso) database, enabling authentication/RBAC (or Vercel Deployment Protection), configuring object storage for `>4.5 MB` uploads/source files, and paid Gemini API quota for live PDF AI extraction. See [docs/DEPLOYMENT_AND_LIMITATIONS.md](docs/DEPLOYMENT_AND_LIMITATIONS.md).
