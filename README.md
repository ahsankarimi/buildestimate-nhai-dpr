# BuildEstimate AI — NHAI DPR Intelligence & Validation System

Standalone **Next.js 16.4.6 + TypeScript + Tailwind CSS v4** application for National Highways Authority of India (NHAI) Detailed Project Report (DPR) intelligence, document ingestion, engineering standards validation, BOQ/schedule analysis, and audit tracking.

> **Current Scope:** **Module 1 (Foundation & Project Setup)**, **Module 2 (DPR Document Upload & PDF Processing)**, and **Module 3 (Gemini AI-Powered DPR Information Extraction)** are complete. Engineering compliance validation, MoRTH/IRC rules, BOQ arithmetic validation, and cross-document discrepancy detection (Modules 4–7) are not started yet.

---

## Tech Stack & Dependencies

- **Framework:** Next.js `16.4.6` (App Router, Cache Components, Turbopack), React `19.3.0`, TypeScript `5`
- **Styling:** Tailwind CSS `v4` (`@tailwindcss/turbopack`)
- **Database & ORM:** SQLite / LibSQL (`@libsql/client@^0.18.0`) with Drizzle ORM (`drizzle-orm@^0.45.4`)
- **Migrations:** Versioned SQL migrations via `drizzle-kit@^0.31.11` + programmatic migrator (`src/db/migrate.ts`)
- **PDF Processing:** `pdfjs-dist@^6.5.438` (legacy Node ESM parser for page count, metadata, page dimensions, reading-order text, coordinate-based table extraction, and image-operator detection)
- **AI Extraction:** `@google/genai@^3.6.1` (official Google Gen AI SDK with configurable model, timeout, exponential-backoff retries, and structured JSON output)
- **Validation:** `zod@^4.6.7` for environment variables, project inputs, document/page query schemas, and strict AI extraction output validation
- **Testing:** `vitest@^3.2.7` + `pdf-lib@^1.17.1` (dev dependency for generating real digital, multi-page, table, scanned image, and corrupted PDF test fixtures)

---

## Database & Migration Architecture

- **Engine:** SQLite via `@libsql/client` configured through `DATABASE_URL` (defaults to `file:./data/nhai-dpr.db`, and supports remote `libsql://` endpoints via `DATABASE_AUTH_TOKEN`).
- **Foreign Keys & WAL:** `PRAGMA foreign_keys = 1` is enforced on every database connection; local file databases also enable `WAL` mode and a 5s busy timeout.
- **Schema Entities (`src/db/schema/`):**
  1. `projects` — NHAI corridor metadata, contract mode (`HAM`, `EPC`, `BOT_TOLL`, `ITEM_RATE`), DPR stage, and cost estimates
  2. `documents` — DPR package metadata, SHA-256 checksums, storage keys, page/table counts, processing timestamps, PDF metadata JSON, and error status (with unique index `uq_documents_project_checksum` per project)
  3. `pages` — Per-page extracted text, dimensions (`width_points`, `height_points`, `rotation`), section heading, coordinate-extracted tables (`tables_json`), OCR status/language/text/confidence/errors, and extraction metadata
  4. `extracted_facts`, `boq_items`, `schedule_activities`, `standard_rules`, `validation_findings`, `observations`, `audit_logs`

---

## PDF Processing Architecture (Module 2)

```text
Browser Drag & Drop / File Picker
   │  (multipart/form-data, XHR progress)
   ▼
POST /api/projects/[projectId]/documents
   ├─ Validate project exists, filename safety, MIME, size <= MAX_UPLOAD_SIZE_BYTES
   ├─ Validate %PDF- magic bytes & %%EOF trailer, compute SHA-256 checksum
   ├─ Reject duplicate SHA-256 within the same project (409 Conflict)
   ├─ Write file via FileStorageAdapter (exclusive write, rollback on DB failure)
   └─ Persist `documents` row (`PENDING`) + `audit_logs` (`DOCUMENT_UPLOADED`)
   │
   ▼
POST /api/documents/[documentId]/process
   ├─ Set `ingestionStatus = PROCESSING`
   ├─ Parse PDF with `pdfjs-dist` (`processPdfDocument`)
   ├─ Reconstruct reading-order text + detect section headings & multi-column tables
   ├─ Detect scanned/image-only pages (< 25 non-whitespace chars + image operators)
   │    └─ Run `OcrAdapter` (Tesseract CLI + Poppler `pdftoppm`, or mark `OCR_UNAVAILABLE`)
   ├─ Upsert `pages` on `(documentId, pageNumber)` (idempotent retries, no duplicate pages)
   └─ Set `PARSED` (or `FAILED` with `processingError`) + write `audit_logs`
```

### Supported Document Categories

1. `MAIN_REPORT` — Main DPR Report
2. `BOQ` — BOQ
3. `GAD` — General Arrangement Drawing (GAD)
4. `SCHEDULE` — Technical Schedule
5. `ALIGNMENT_PLAN` — Alignment Plan
6. `STRUCTURES` — Bridge and Structure Drawings
7. `GEOTECH` — Geotechnical Investigation Report
8. `PAVEMENT_DESIGN` — Pavement Design Report
9. `OTHER` — Other Supporting Documents

*(Legacy schema categories `COST_ESTIMATE`, `TRAFFIC_STUDY`, `DRAWINGS`, `ANNEXURE` also remain accepted.)*

---

## Storage Location & Upload Limits

- **Storage Location:** Uploaded PDFs are persisted locally under `STORAGE_ROOT` (default `./storage/uploads`, gitignored via `/storage/`) using `LocalFileStorage` (`src/modules/documents/storage/local-storage.ts`), which implements `FileStorageAdapter` so local disk storage can be swapped with S3/R2/GCS object storage later.
- **Safety Guarantees:**
  - User filenames are sanitized for display only and never used in filesystem paths (`projects/<projectId>/<uuid>.pdf`).
  - Path traversal (`..`, null bytes, absolute paths) is rejected at both validation and storage layers.
  - Physical file writes use exclusive creation (`flag: "wx"`); failed DB transactions roll back written files immediately.
  - Original PDFs are served only via `GET /api/documents/[documentId]/file` with `X-Content-Type-Options: nosniff`.
- **Upload Limits:** Controlled via `MAX_UPLOAD_SIZE_BYTES` (default `52428800` bytes = **50 MB**; configurable up to `524288000` bytes). Oversized files are rejected with HTTP `413` without silent truncation.

---

## OCR Setup & Fallback Behavior

The OCR adapter (`src/modules/documents/ocr/adapter.ts`) supports optional local OCR via **Tesseract OCR** and **Poppler (`pdftoppm`)**:

- **Configuration:**
  - `OCR_PROVIDER`: `auto` (use `tesseract` + `pdftoppm` if present on `PATH`, otherwise fall back cleanly), `tesseract-cli`, or `disabled`.
  - `OCR_LANGUAGE`: Tesseract language code(s), e.g., `eng` or `eng+hin`.
- **Installing Local OCR Binaries (Optional):**
  - **Windows:** Install Tesseract OCR (UB Mannheim installer or `winget install UB-Mannheim.TesseractOCR`) and Poppler for Windows (`pdftoppm`), and add both `bin` directories to `PATH`.
  - **Ubuntu/Debian:** `sudo apt-get install -y tesseract-ocr poppler-utils`
  - **macOS:** `brew install tesseract poppler`
- **Fallback Behavior:** If `tesseract` or `pdftoppm` is not installed (or `OCR_PROVIDER="disabled"`), digital PDF extraction still runs normally, while scanned/image-only pages are marked `ocrRequired = true`, `ocrStatus = "OCR_UNAVAILABLE"`, and `extractionStatus = "NEEDS_REVIEW"` with a diagnostic `ocrError` — never inventing fake OCR text.

---

## Setup & Environment Variables

### 1. Configure Environment Variables

Copy `.env.example` to `.env` (`.env` is gitignored; never commit secrets):

```bash
cp .env.example .env
```

| Variable | Required | Description | Default / Example |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | SQLite file path (`file:...`), `:memory:`, or remote `libsql://...` URL | `file:./data/nhai-dpr.db` |
| `DATABASE_AUTH_TOKEN` | No | Auth token required only for remote `libsql://` endpoints | `""` |
| `APP_NAME` | No | Service identifier returned by `/api/health` | `BuildEstimate AI - NHAI DPR Intelligence` |
| `LOG_LEVEL` | No | Structured logger threshold (`debug`, `info`, `warn`, `error`) | `info` |
| `STORAGE_ROOT` | No | Local filesystem directory for uploaded DPR PDFs | `./storage/uploads` |
| `MAX_UPLOAD_SIZE_BYTES` | No | Maximum allowed size per PDF file in bytes | `52428800` |
| `OCR_PROVIDER` | No | OCR mode (`auto`, `tesseract-cli`, `disabled`) | `auto` |
| `OCR_LANGUAGE` | No | Tesseract language code(s) for scanned pages | `eng` |
| `GEMINI_API_KEY` | For Module 3 runtime | Google Gemini API key (never hardcoded or logged) | `""` |
| `GEMINI_MODEL` | No | Configurable Gemini model ID | `gemini-2.5-flash` |
| `GEMINI_TIMEOUT_MS` | No | Per-chunk Gemini request timeout in ms | `45000` |
| `GEMINI_MAX_RETRIES` | No | Max retries for transient `429`/timeout/`5xx` errors | `3` |
| `EXTRACTION_CHUNK_MAX_PAGES` | No | Max PDF pages per Gemini extraction chunk | `4` |
| `EXTRACTION_CHUNK_MAX_CHARS` | No | Max text characters per Gemini extraction chunk | `18000` |
| `EXTRACTION_LOW_CONFIDENCE_THRESHOLD` | No | Confidence threshold below which fields become `LOW_CONFIDENCE` | `0.7` |

### 2. Install Dependencies & Apply Migrations

```bash
npm install
npm run db:migrate
```

### 3. Run Development Server

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

---

## API Endpoints

### Module 1
- `GET /api/health` — Live DB connection & schema check (`200` ok, `503` degraded).
- `GET /api/projects` — List DPR projects with filtering and SQL aggregate summary.
- `POST /api/projects` — Create a DPR project with Zod validation and audit logging.

### Module 2
- `POST /api/projects/[projectId]/documents` — Upload one or more PDF documents (`multipart/form-data`), validating MIME, `%PDF-` signature, `%%EOF` trailer, size limit, and per-project SHA-256 uniqueness.
- `GET /api/projects/[projectId]/documents` — List uploaded documents and page extraction summary for a project.
- `GET /api/documents/[documentId]` — Get document details and page summary (supports `?projectId=` isolation check).
- `GET /api/documents/[documentId]/pages` — Paginated/filtered page extraction results (`?pageNumber=`, `?ocrStatus=`, `?hasTables=`, `?projectId=`).
- `POST /api/documents/[documentId]/process` — Run or retry PDF page, text, table, and OCR fallback extraction without creating duplicate pages.
- `GET /api/documents/[documentId]/file` — Stream or download (`?download=1`) the original PDF securely.
- `DELETE /api/documents/[documentId]` — Delete document record (cascading pages), write `DOCUMENT_DELETED` audit log, and remove the stored file.

### Module 3 (Gemini Extraction & Human Review)
- `POST /api/documents/[documentId]/extract` — Classify document, chunk processed pages, invoke Gemini API, run Zod + evidence verification, and persist job/results/domain tables (prevents duplicates unless `forceReextract: true`).
- `GET /api/documents/[documentId]/extract` — List extraction jobs and results for a document.
- `GET /api/projects/[projectId]/extractions` — Filterable extraction explorer (`documentId`, `category`, `extractionStatus`, `reviewStatus`) with review summary counts.
- `GET /api/extractions/jobs/[jobId]` — Inspect chunk progress, model name, prompt/schema version, and errors.
- `GET /api/extractions/results/[resultId]` — Inspect a single extracted item, evidence references, and review audit history.
- `PATCH /api/extractions/results/[resultId]/review` — Approve, reject, or edit an extracted value (preserving original AI extraction in `extractedValueJson`).

### Module 4 (Engineering Validation Engine & Findings Review)
- `POST /api/projects/[projectId]/validate` — Run deterministic BOQ arithmetic, geometric quantity, schedule logic, and configurable rule checks (prevents duplicate runs unless `forceRevalidate: true`).
- `GET /api/projects/[projectId]/validate` — List historical validation jobs for a project.
- `GET /api/validations/jobs/[jobId]` — Retrieve validation job progress, summary counts, and associated findings.
- `GET /api/projects/[projectId]/findings` — Query project validation findings filtered by `jobId`, `category`, `status`, `severity`, `reviewAction`, `documentId`, or `ruleCode`.
- `GET /api/findings/[findingId]` — Inspect detailed finding evidence, formula calculation breakdown, related extraction IDs, and review audit trail.
- `PATCH /api/findings/[findingId]/review` — Submit an engineer review decision (`ACKNOWLEDGED`, `ACCEPTED_OVERRIDE`, `DISMISSED`, `RESOLVED`) with comments and `validation_finding_reviews` + `audit_logs` tracking.
- `GET /api/validation/rules` & `POST /api/validation/rules` — List built-in/custom engineering rules and register custom declarative rules dynamically without changing the core engine.

---

## Deterministic Engineering Validation Engine (Module 4)

- **Dashboard Route:** `/projects/[projectId]/validations`
- **Phase 1 — BOQ Arithmetic Validation (`DET-BOQ-001` .. `DET-BOQ-005`):**
  - Verifies `Quantity × Rate = Amount` with configurable absolute and percentage rounding tolerances (`amountAbsoluteToleranceInr`, `amountPercentTolerance`).
  - Verifies section subtotals and BOQ Grand Total rows (or extracted project total cost facts) without ever modifying source values.
  - Detects missing Quantity/Rate/Unit/Amount, negative or non-numeric tokens, unrecognized units, and inconsistent unit alias formatting (`cum` vs `m3`).
- **Phase 2 — Geometric Quantity Validation (`DET-QTY-001` .. `DET-QTY-003`):**
  - Validates project length against start/end chainages, bridge span counts & total lengths from span expressions (`2x15m + 1x30m`), and explicit Euclidean Length / Area / Volume checks when source dimensions exist.
  - Never invents missing dimensions; emits `NEEDS_REVIEW` when dimensional data is insufficient.
- **Phase 3 — Technical Schedule Validation (`DET-SCH-001`, `DET-SCH-002`):**
  - Supports ISO dates (`YYYY-MM-DD`), `DD/MM/YYYY`, `Month YYYY`, and relative project timing (`Month N`, `Week N`, `Day N`).
  - Detects invalid dates, negative/zero durations, Start > End inversions, duration vs date span discrepancies, predecessor inversions, circular dependencies (DAG check), and milestone ordering inversions. Does not penalize omitted optional dependencies (`NEEDS_REVIEW`).
- **Phase 4 — Configurable Rule Library & Integrity Policy:**
  - All deterministic arithmetic, geometric, and schedule checks carry `verificationStatus: "VERIFIED"`.
  - Standard rules referencing IRC / MoRTH / BIS / NHAI publications without verified local clause limits (`STD-IRC-SP84-UNVERIFIED`, `STD-MORTH-5REV-UNVERIFIED`) are marked `UNVERIFIED` and strictly refuse to emit `PASS` or `FAIL` compliance verdicts.
  - Custom rules stored in `standard_rules` use declarative JSON expressions evaluated dynamically by the core engine.

---

## Gemini AI Extraction Architecture (Module 3)

```text
PARSED Document Pages (Module 2)
   │
   ▼
Document Classification (`classifier.ts`)
   │  (maps documentType + text signals → target categories A–G)
   ▼
Page-Aware Chunker (`chunker.ts`)
   │  (respects EXTRACTION_CHUNK_MAX_PAGES & EXTRACTION_CHUNK_MAX_CHARS; skips blank pages)
   ▼
Gemini SDK Client (`gemini-client.ts` via `@google/genai`)
   │  (configurable GEMINI_MODEL, timeout AbortController, exponential backoff retries)
   ▼
Strict Zod Validation (`schemas.ts`)
   │  (every field/item: extractedValue, sourceDocumentId, sourcePageNumber, evidenceSnippet, confidence, extractionStatus)
   ▼
Server-Side Evidence Verification (`verifier.ts`)
   │  ├─ Verifies sourceDocumentId & page existence in `pages`
   │  ├─ Exact & whitespace-normalized snippet matching against source page text/tables
   │  └─ Marks mismatches as NEEDS_REVIEW, low scores as LOW_CONFIDENCE, missing values as NOT_FOUND
   ▼
SQLite Persistence (`extraction_jobs`, `extraction_results`, `evidence_references`,
                    `extracted_facts`, `extracted_boq_items`, `extracted_structures`, `extracted_schedules`)
   │
   ▼
Human Review Dashboard (`/projects/[projectId]/extractions` & `extraction_review_history`)
```

### Supported Extraction Categories (A–G)
- **A. `PROJECT_METADATA`:** Project name, NH number, state, start/end locations, corridor length, design speed, lanes, project type, estimated cost, package info.
- **B. `HIGHWAY_ALIGNMENT`:** Chainage start/end, existing & proposed road length, alignment sections, major junctions, Right of Way (ROW).
- **C. `BOQ_INFORMATION`:** Item number, MoRTH spec reference (if explicit), description, unit, quantity, rate, amount, source page.
- **D. `BRIDGES_STRUCTURES`:** Bridge ID, chainage, structure type, span arrangement, total length, carriageway width, number of spans, foundation type, other dimensions.
- **E. `PAVEMENT_DESIGN`:** Pavement layer, material, layer thickness, CBR values, design parameters, source page.
- **F. `GEOTECHNICAL_INFORMATION`:** Soil type, borehole info, soil investigation results, groundwater level, CBR, laboratory test results, source page.
- **G. `TECHNICAL_SCHEDULE`:** Activity, duration, start/end info, dependencies, milestones.

### API Quota, Cost & Smoke Testing
- **Duplicate Prevention:** Re-running extraction for the same document, target categories, model, and schema version reuses the completed job unless `forceReextract: true` is passed.
- **Chunking Controls:** Tune `EXTRACTION_CHUNK_MAX_PAGES` and `EXTRACTION_CHUNK_MAX_CHARS` to keep prompts bounded on large DPR volumes and avoid single-request token overflows.
- **Automated Tests vs Live Smoke Test:** Routine `npm test` uses mocked Gemini responses and consumes **zero** API quota. An optional live smoke test ([gemini-live.smoke.test.ts](tests/optional/gemini-live.smoke.test.ts)) runs only when `RUN_LIVE_GEMINI_SMOKE=true` and `GEMINI_API_KEY` are explicitly set.

---

## Known Limitations (Module 1–4 Prototype)

- **Authentication / RBAC:** User authentication and role-based authorization are not yet implemented in this prototype. Document and validation finding endpoints (`/api/documents/[documentId]*`, `/api/findings/[findingId]*`) support explicit `?projectId=` scope checks (`404` on cross-project mismatch), but `projectId` query parameters and client-supplied reviewer labels (`triggeredBy`, `reviewerIdentity`) are **not authentication or verified user identities**. Full session-based access control will be added with user accounts later.
- **Table Extraction Scope & Coordinate Limitations:** Coordinate-based table extraction (`src/modules/documents/pdf/table-extractor.ts`) groups `pdfjs-dist` text spans by Y-line (`3.5 pt` tolerance), splits cells by horizontal gap (`> 11 pt`), and clusters column X-start anchors (`28 pt` tolerance). Known limitations:
  - Narrow adjacent columns spaced closer than `28 pt` (or gaps `<= 11 pt`) can merge into one column.
  - Strongly right-aligned numeric columns whose left edges drift `> 28 pt` from their header's left edge may split into separate column anchors.
  - Multi-line wrapped descriptions inside a single cell appear as separate rows rather than merged cells.
  - Rotated CAD/GAD drawing tables, complex merged headers, and scanned/image tables require OCR or future AI extraction modules.
- **OCR Availability:** Requires local `tesseract` and `pdftoppm` binaries on `PATH`; when absent, scanned pages are flagged `OCR_UNAVAILABLE` for review rather than failing digital extraction.
- **Windows Sandbox Note:** Running `next build` (Turbopack) inside a restricted Windows sandbox fails when creating NTFS junction points under `.next/node_modules/@libsql/client-*`; run `npm run build` in a normal terminal with symlink/junction permissions.

---

## Verification Scripts

| Command | Purpose |
| --- | --- |
| `npm run lint` | Run ESLint across the repository |
| `npm run typecheck` | Run TypeScript type checking (`tsc --noEmit`) |
| `npm test` | Run Vitest unit & integration test suites (`tests/unit`, `tests/integration`) |
| `npm run build` | Build production Next.js bundle |
| `npm run db:generate` | Generate SQL migration files from Drizzle schema |
| `npm run db:migrate` | Apply pending SQL migrations to `DATABASE_URL` |
