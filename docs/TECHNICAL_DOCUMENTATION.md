# Technical Documentation — BuildEstimate NHAI DPR Review Automation System

**Repository:** `https://github.com/ahsankarimi/buildestimate-nhai-dpr`  
**Version:** `0.1.0` (Prototype — Not Production-Ready)  
**Target Evaluation Dataset:** NH-753B (`NHAI-NH753B-2026-V01`, Project ID `81cac681-a30f-440d-8330-443059aa49e8`)  
**Last Verified:** December 2, 2026

---

## 1. System Overview and Objectives

**BuildEstimate NHAI DPR Review Automation System** is a Next.js + TypeScript + LibSQL/SQLite platform designed to assist National Highways Authority of India (NHAI) engineers in auditing multi-format Detailed Project Reports (DPRs).

Primary technical objectives:
1. Ingest and normalize heterogeneous DPR artifacts (PDFs, `.xlsx` cost/curve workbooks, `.pptx` briefings, and `.kmz`/`.kml` alignment files).
2. Execute deterministic arithmetic, unit, geometric, and CPM schedule validations without LLM hallucination risk.
3. Cross-check key project metrics across manifests, workbooks, presentations, and geospatial summaries.
4. Preserve fine-grained source provenance (page, snippet offset, worksheet/row/cell, slide/shape, placemark, SHA-256 hash) with append-only human review and exportable PDF/Excel reports.

All automated outputs act as **decision-support aids** and do not replace NHAI domain experts or constitute statutory clearance.

---

## 2. Architecture and Major Modules

The application follows a modular Next.js App Router monolith under `src/modules/` backed by Drizzle ORM (`src/db/`):

```mermaid
flowchart LR
  UI["App Router Pages & Client Workspaces (src/app, src/components)"] --> API["REST API Routes (src/app/api)"]
  API --> DOCS["documents (PDF/OCR/Storage)"]
  API --> DATA["datasets (Manifest & SHA-256)"]
  API --> EXT["extraction (Gemini + Verifier)"]
  API --> MULTI["xlsx / pptx / kmz (Streaming Parsers)"]
  API --> VAL["validation (BOQ / Qty / Schedule / Rules)"]
  API --> XDOC["cross-doc (6 Cross-Format Rules)"]
  API --> REV["review-dashboard & reports (PDF / XLSX)"]
  DOCS & DATA & EXT & MULTI & VAL & XDOC & REV --> DB["Drizzle ORM + LibSQL / SQLite / Turso (src/db)"]
```

| Module Path | Responsibility |
|---|---|
| `src/modules/projects` | Project creation, listing, metadata, and corridor parameters (`projects`) |
| `src/modules/datasets` | Dataset manifest registration, SHA-256 checksum verification, and rescan drift detection (`dataset_manifests`, `dataset_manifest_files`) |
| `src/modules/documents` | PDF upload/download, storage abstraction (`local`, `s3`, `disabled`), lease-fenced PDF processing, table extraction, and optional CLI OCR |
| `src/modules/extraction` | Document classification, page chunking, Gemini JSON extraction (`@google/genai`), deterministic normalization, and snippet verification |
| `src/modules/xlsx` | Streaming ZIP + `sax` parser for Excel workbooks (`xlsx_workbooks`, `xlsx_worksheets`, `xlsx_sheet_rows`) |
| `src/modules/pptx` | Streaming parser for PowerPoint slides, tables, notes, charts, and media (`pptx_*` tables) |
| `src/modules/kmz` | Streaming KML/KMZ parser for placemarks, geometries, and coordinate blocks (`kmz_*` tables) |
| `src/modules/validation` | Deterministic BOQ, quantity/geometry, schedule, and declarative custom rule validators (`standard_rules`, `validation_jobs`, `validation_findings`) |
| `src/modules/cross-doc` | Cross-artifact identity guard, evidence collectors, and 6 cross-document rules (`cross_doc_*` tables) |
| `src/modules/review-dashboard` | Aggregated findings views, `observations` workflow, and `audit_logs` |
| `src/modules/reports` | `buildDprReviewReport` aggregator, `pdf-lib` PDF exporter, and `exceljs` 7-sheet XLSX exporter |

---

## 3. End-to-End Data Processing Workflow

```mermaid
flowchart TD
  A["1. Project & Manifest Registration (SHA-256)"] --> B["2. Multi-Format Ingestion"]
  B --> B1["PDFs: pdfjs-dist + Range Transport + Optional Tesseract OCR"]
  B --> B2["XLSX / PPTX / KMZ: Streaming yauzl + sax Parsers"]
  B1 --> C["3. Gemini Extraction + Snippet Verifier"]
  B1 & B2 & C --> D["4. Deterministic Validation (DET-BOQ / DET-QTY / DET-SCH)"]
  B & B2 --> E["5. Cross-Document Engine (XDOC-META / QUAL / CH / BOQ / STR)"]
  D & E --> F["6. Human Review, Observations & Audit Logs"]
  F --> G["7. PDF (7 Sections) & Excel (7 Sheets) Report Export"]
```

---

## 4. Supported Input Formats and Extraction Methods

| Format | Extraction Method | Key Safeguards |
|---|---|---|
| **PDF** (`.pdf`) | `pdfjs-dist` (`legacy/build/pdf.mjs`) with `PDFDataRangeTransport` + optional `TesseractCliOcrAdapter` (`pdftoppm` + `tesseract`) | Lease fencing (`PROCESSING` heartbeat + stale recovery), CAD table-extraction guard (`>15,000` runs skipped), OCR fallback disabled on serverless/Vercel |
| **Excel** (`.xlsx`) | Streaming ZIP (`yauzl`) + `sax` XML parser (`src/modules/xlsx/parser.ts`) | Preserves formulas, cached values, error literals, merged cells, and hidden sheet/row/col flags without full-DOM buffering |
| **PowerPoint** (`.pptx`) | Streaming ZIP + `sax` XML parser (`src/modules/pptx/parser.ts`) | Extracts slide text, tables (with merge flags), speaker notes, chart series, media refs, and flags OLE/SmartArt |
| **KMZ / KML** (`.kmz`, `.kml`) | Streaming ZIP + `sax` XML parser (`src/modules/kmz/parser.ts`) | Preserves `LookAt`, folders, placemarks, `ExtendedData`, geometries (`Point`/`LineString`/`Polygon`/`MultiGeometry`), and `(0,0)` tuple counts; never fetches external `NetworkLink`s |
| **Structured AI Facts** | `@google/genai` (`gemini-2.5-flash`, `v1beta`, `temperature: 0.1`) + Zod (`chunkExtractionResponseSchema`) | `maxRpm` pacing, per-run request cap, 429 abort threshold, and deterministic snippet verification (`EXACT` or `WHITESPACE_NORMALIZED`) |

---

## 5. PDF Page and Table Extraction

In `src/modules/documents/pdf/processor.ts` and `table-extractor.ts`:
- Extracts PDF metadata and per-page `PositionedTextRun[]` coordinates.
- If non-whitespace digital characters `< 25` (`SCANNED_TEXT_THRESHOLD`) and the page contains images (or zero text), routes to OCR (`OCR_UNAVAILABLE` when `OCR_PROVIDER="disabled"` or binaries are absent).
- Reconstructs tables from text-run geometry (`extractTablesFromLines`), automatically skipping table reconstruction when a page exceeds `15,000` text runs (typical of CAD drawings) to prevent CPU/memory stalls.
- Persists normalized text, `tablesJson`, `pageTextSource` (`DIGITAL` / `OCR` / `NONE`), and `ocrStatus` in `pages`.

---

## 6. XLSX, PPTX and KMZ/KML Processing

- **XLSX (`src/modules/xlsx/ingestion-service.ts`):** Stores workbook metadata (`xlsx_workbooks`), sheet metadata including `hidden` state (`xlsx_worksheets`), and cell/row JSON (`xlsx_sheet_rows`). Supports large workbooks such as `Cost Estimate - Road works (R4) (15.09.2026).xlsx` (`19,065` rows in curated DB) and `Curve Reports NH-753B.xlsx`.
- **PPTX (`src/modules/pptx/ingestion-service.ts`):** Persists slides (`pptx_slides`), extracted text shapes (`pptx_extracted_items`), tables (`pptx_tables`), speaker notes (`pptx_speaker_notes`), and media (`pptx_media_references`).
- **KMZ (`src/modules/kmz/kmz-ingestion-service.ts`):** Persists document stats (`kmz_documents`), placemarks (`kmz_placemarks`), self-referencing geometry hierarchies (`kmz_geometries.parent_geometry_id`), and coordinate blocks (`kmz_coordinate_blocks`).

---

## 7. Validation Engine Architecture

Implemented in `src/modules/validation/service.ts` and `rules/registry.ts`:
- **Inputs (`loadProjectValidationInputs`):** Reads `projects`, `extracted_boq_items` (falling back to visible `Abs-*` / `ABS *` sheets via `loadXlsxBoqValidationRows` when `extracted_boq_items` is empty), `extracted_facts` (excluding `REJECTED` extractions and applying `EDITED` human overrides), `extracted_structures`, and `extracted_schedules`.
- **Deduplication & Idempotency:** Each finding generates a deterministic `dedupKey`; jobs record `validation_jobs` status and counts, preventing duplicate active runs unless `force` is requested.
- **Zero-Hallucination Rule Guard:** `evaluateRuleDefinition` (`registry.ts:562-597`) refuses to emit `PASS` or `FAIL` for any rule whose `verificationStatus !== "VERIFIED"`, emitting `UNVERIFIED` instead.

---

## 8. Current Deterministic Rule Catalog

All `11` active built-in rules (`standardBody: "DETERMINISTIC"`, `verificationStatus: "VERIFIED"` in `src/modules/validation/rules/registry.ts`):

| Rule ID | Category | Default Severity | Purpose & Formula | Input Evidence | Limitations |
|---|---|---|---|---|---|
| `DET-BOQ-001` | `BOQ` | `HIGH` | Verifies `Amount = Quantity × Rate` (`±₹1` or `±0.5%`) | `extracted_boq_items` or visible `Abs-*` XLSX rows | Skips rows missing numeric fields (`DET-BOQ-002`) |
| `DET-BOQ-002` | `BOQ` | `HIGH` | Detects missing `unit`, `quantity`, `rate`, or `amount` (`LS` exempt from qty/rate) | Same as above | Depends on sheet column mapping |
| `DET-BOQ-003` | `BOQ` | `CRITICAL` | Flags negative or unparseable numeric tokens (`Qty/Rate/Amount >= 0`) | Raw & normalized BOQ tokens | Negative credits/adjustments require human engineer review |
| `DET-BOQ-004` | `BOQ` | `MEDIUM` | Normalizes civil units (`cum`, `sqm`, `rmt`, `MT`, `Nos`, etc.) and flags unknown tokens/aliases | `unit`, `description` | Formatting differences (e.g. `Sqmt` vs `sqm`) are non-substantive notices |
| `DET-BOQ-005` | `BOQ` | `HIGH` | Checks `Total = Σ(Line Amounts)` against extracted totals/facts (`±₹5`) | Visible `Abs-*` items & cost facts | Marks `NEEDS_REVIEW` when Grand Total row is absent or sheet scope is partial |
| `DET-BOQ-006` | `BOQ` | `MEDIUM` | Detects duplicate `itemNumber` across regular BOQ rows | `itemNumber`, `description` | Multi-section numbering can trigger review |
| `DET-QTY-001` | `QUANTITY` | `HIGH` | Compares `corridorLengthKm` vs `|To_km - From_km|` (`±2%`, min `0.05 km`) | `projects`, `extracted_facts` chainages | Marks `NEEDS_REVIEW` if chainage bounds are missing |
| `DET-QTY-002` | `QUANTITY` | `MEDIUM` | Verifies structure `totalLength` vs `Σ(spans × spanLength)` | `extracted_structures` | Requires explicit `spanArrangement` and `totalLength` |
| `DET-QTY-003` | `QUANTITY` | `MEDIUM` | Checks span count, `Area = L×W`, `Volume = L×W×H`, pavement area | `extracted_structures`, `extracted_facts` | Marks `NEEDS_REVIEW` when explicit dimensions are absent |
| `DET-SCH-001` | `SCHEDULE` | `HIGH` | Checks date/duration syntax, `End >= Start`, duration vs span (`±2 days`) | `extracted_schedules` | Mixed date formats marked `NEEDS_REVIEW` |
| `DET-SCH-002` | `SCHEDULE` | `HIGH` | Validates predecessors, Finish-to-Start ordering, cycles (DFS), milestones | `extracted_schedules` | Omitted dependencies emit non-fatal `INFO`/`NEEDS_REVIEW` |

---

## 9. IRC / MoRTH / NHAI Standards Coverage

- **Verified External Standard Rules Currently Loaded:** **0**.
- **Unverified Placeholders (`src/modules/validation/rules/registry.ts:246-284`):**
  - `STD-IRC-SP84-UNVERIFIED` (`standardBody: "IRC"`, `clauseRef: "Clause text not loaded locally (Pending Verification)"`, `verificationStatus: "UNVERIFIED"`, `severity: "INFO"`).
  - `STD-MORTH-5REV-UNVERIFIED` (`standardBody: "MORTH"`, `clauseRef: "Clause text not loaded locally (Pending Verification)"`, `verificationStatus: "UNVERIFIED"`, `severity: "INFO"`).
- **Custom Rules:** `POST /api/validation/rules` (`createCustomRuleSchema` in `src/modules/validation/schemas.ts`) allows engineers to define declarative rules tagged `IRC`, `MORTH`, `NHAI`, `BIS`, `MOEF`, or `DETERMINISTIC`, defaulting to `UNVERIFIED` unless explicitly verified.
- **Policy:** `STD-IRC-SP84-UNVERIFIED` and `STD-MORTH-5REV-UNVERIFIED` are **not** compliance checks and never emit `PASS` or `FAIL`.

---

## 10. Technical Schedule Validation Coverage

Implemented in `src/modules/validation/validators/schedule-validator.ts`:
- Parses ISO (`YYYY-MM-DD`), `DD/MM/YYYY`, `Month YYYY`, and relative (`Month N`, `Week N`, `Day N`) timelines.
- Detects negative durations, zero durations on non-milestones, `End < Start`, mixed date precisions (`NEEDS_REVIEW`), duplicate activity names, unresolved/ambiguous predecessors, Finish-to-Start inversions, circular dependencies via DFS, and milestone ordering inversions.
- **Scope Note:** Operates on `extracted_schedules` within a project; does not directly compare schedule dates/durations across PDF ↔ XLSX ↔ PPTX in `cross-doc`.

---

## 11. Cross-Document Validation Matrix

Implemented in `src/modules/cross-doc/rules.ts` (`CROSS_DOC_RULE_SET_VERSION = "1.0.0"`):

| Rule ID | Domain | Documents / Sources Compared | Fields / Logic | Limitations / Unsupported Comparisons |
|---|---|---|---|---|
| `XDOC-META-001` | `PROJECT_METADATA` | `projects` ↔ Manifest ↔ XLSX (`HCR!B1`, `RECAP (HAM)!A1`) ↔ PPTX Slide 1 | Highway code & state consensus; isolates stray template shapes (`Rectangle 3`) | Blocks project-anchored engineering checks on `MISMATCH_BLOCKED` / `UNRESOLVED` |
| `XDOC-META-002` | `PROJECT_METADATA` / `SOURCE_QUALITY` | `dataset_manifest_files` ↔ `documents` | SHA-256 & `ingestion_status = 'PARSED'` parity for manifest PDFs | Checks file ingestion status only, not PDF text |
| `XDOC-QUAL-001` | `SOURCE_QUALITY` | XLSX + KMZ | Excel error cells, hidden sheets, `PARTIAL` row scan (`2,000` rows/sheet), KMZ zero-origin tuples & `LookAt rawRange="inf"` | `cross-doc` XLSX scanner caps at `2,000` rows/sheet |
| `XDOC-CH-001` | `ALIGNMENT_CHAINAGE` | PPTX (Slides 1, 3) ↔ XLSX (`HCR` `J5`..`K*`) | Corridor length comparison (`±0.1 km` tolerance) | Does **not** compare KMZ geometry length or PDF alignment text |
| `XDOC-BOQ-001` | `BOQ_QUANTITY` | XLSX (`RECAP (HAM)` 23 mapped rows) ↔ PPTX (Slides 25–27) | Cost comparison (`±0.5%` tolerance) | Does **not** compare PDF BOQ tables; excludes `RECAP (EPC)` |
| `XDOC-STR-001` | `STRUCTURE_ASSET` | PPTX (Slide 18) ↔ `documents` | Checks whether Schedule B/C/D PDFs are `PARSED` | Checks PDF filename presence only, not structure dimensions |

**Explicit Gap:** `src/modules/cross-doc/` adapters do **not** read PDF `pages`, `extracted_facts`, `extracted_boq_items`, `extracted_structures`, or `extracted_schedules`.

---

## 12. Completeness and Consistency Checks

- **File-Level Completeness:** `dataset_manifests` + `dataset_manifest_files` track SHA-256 checksums, duplicate hashes, missing files, and changed files (`XDOC-META-002`).
- **BOQ Completeness & Totals:** `DET-BOQ-002` (missing unit/qty/rate/amount), `DET-BOQ-004` (unit taxonomy), `DET-BOQ-005` (subtotal/grand-total check), `DET-BOQ-006` (duplicate item numbers).
- **Coverage Disclosures:** `buildDprReviewReport` discloses when visible `Abs-*` sheets cover only `12` of `17` `RECAP (HAM)` sub-estimates (`₹572.07 Cr.` vs `₹790.08 Cr.`).

---

## 13. Evidence Traceability and Source References

- **AI Extraction (`evidence_references`):** `documentId`, `pageId`, `pageNumber`, `evidenceSnippet`, `verificationMethod` (`EXACT`, `WHITESPACE_NORMALIZED`, `NOT_FOUND`, `PAGE_MISSING`, `UNVERIFIED`), `matchOffset`.
- **Validation (`validation_findings`):** `documentId`, `pageId`, `sourcePageNumber`, `expectedValue`, `actualValue`, `differenceValue`, `calculationFormula`, `calculationEvidenceJson` (including XLSX `workbookId`, `fileName`, `worksheetId`, `sheetName`, `rowNumber`).
- **Cross-Document (`cross_doc_evidence_items`):** `sourceKind`, `sourceLocationJson` (file, sheet/row/cell, slide/table/row/shape, or KMZ placemark), `originalValue`, `normalizedValue`, and SHA-256 `provenanceHash`, linked via `PRIMARY`, `COUNTERPART`, and `CONTEXT` roles.

---

## 14. Severity Classification and Review Workflow

- **Validation Severities (`src/db/schema/validation.ts`):** `FINDING_SEVERITIES` (`CRITICAL`, `HIGH`, `MEDIUM`, `LOW`, `INFO`) mapped deterministically in `registry.ts:287-319` to legacy `RULE_SEVERITIES` (`CRITICAL`, `MAJOR`, `MINOR`, `ADVISORY`). Cross-doc uses `CRITICAL`, `HIGH`, `MEDIUM`, `LOW`, `INFORMATIONAL`.
- **Human Review States:** `PENDING_REVIEW`, `ACKNOWLEDGED`, `ACCEPTED_OVERRIDE`, `DISMISSED`, `RESOLVED` (with mandatory comment and append-only `validation_finding_reviews` / `cross_doc_finding_reviews` / `extraction_review_history` + `audit_logs`).
- **Observations (`observations`):** `TECHNICAL_QUERY`, `NON_CONFORMANCE`, `DATA_GAP`, `REVIEW_NOTE` with immutable initial comment and transitions `OPEN -> IN_DISCUSSION -> CLOSED`.
- **UI Note:** Finding accept/dismiss/resolve actions live in `ValidationDashboardClient.tsx` and `CrossDocExplorerClient.tsx`; `ReviewDashboardClient.tsx` displays overview cards, filtered validation findings, observations, audit logs, and export buttons.

---

## 15. PDF and Excel Reporting

Implemented in `src/modules/reports/` (`GET /api/projects/[projectId]/export/pdf` and `/export/xlsx`):
- **Aggregation (`dpr-report-builder.ts`):** Collects all `COMPLETED` validation jobs (deduplicated by `dedupKey`) and latest non-archived `COMPLETED` cross-doc job (`34` findings in the latest active job, vs `69` total historical rows in `cross_doc_findings`). Attaches `6` `MANDATORY_ENGINEERING_DISCLOSURES`.
- **PDF Exporter (`pdf-exporter.ts`, `pdf-lib`):** 7 sections with `toPdfSafeText()` WinAnsi sanitization (`₹` -> `Rs. `). Omits `PASS` BOQ line items and `suggestedAction` text (directing users to Excel for full rows).
- **Excel Exporter (`xlsx-exporter.ts`, `exceljs`):** 7 worksheets (`Executive Summary`, `All Findings`, `BOQ Findings`, `Schedule Findings`, `Cross-Document Findings`, `Evidence & Calculation Details`, `Coverage & Limitations`) with `escapeExcelCellText()` formula-injection protection.

---

## 16. Database Design and Data Integrity Controls

- **Schema & Migrations:** `40` SQLite/LibSQL tables (`39` data tables + `__drizzle_migrations`) managed via `10` Drizzle migrations (`0000_thankful_anthem.sql` through `0009_sweet_multiple_man.sql` in `src/db/migrations/`).
- **Integrity Controls:** `PRAGMA foreign_keys = ON`, `UNIQUE` constraints on project codes and document SHA-256 per project, lease-fenced `PROCESSING` locks, and SQLite append-only triggers preventing `UPDATE`/`DELETE` on `cross_doc_finding_reviews`.
- **Curated Preview Dataset (`NH-753B`):** `44,286` rows imported idempotently (`0` missing, `0` excess, `0` FK violations) with `1` project, `11` PDFs (`650` pages), `131` validation findings, `69` cross-doc rows (`34` latest job), `19,065` `xlsx_sheet_rows`, `569` KMZ placemarks, `11,522` KMZ geometries, `11,517` coordinate blocks, and `39` PPTX slides.

---

## 17. Security, Privacy and Deployment Architecture

- **Authentication (`src/lib/auth.ts`, `src/proxy.ts`):** Cookie-based Demo Access Gate (`DEMO_ACCESS_PASSWORD` + HMAC-signed `DEMO_SESSION_SECRET`) enforced in production/Preview when configured; local development defaults to unauthenticated demo mode (`unauthenticated-local-demo`). Multi-user RBAC/SSO is **not** implemented.
- **Input & Output Safety:** Zod request validation, parameterized Drizzle/LibSQL queries, `redactDatabaseSecret()` in error logs, and `escapeExcelCellText()` against CSV/Excel formula injection.
- **Deployment Architecture:** Vercel Next.js serverless runtime connected to Turso (`libsql://`).

---

## 18. Test Strategy and Actual Test Results

Verified by running `npx vitest run` on December 2, 2026:

| Suite / Area | Actual Result | Notes |
|---|---|---|
| **Full Vitest Suite (`npx vitest run`)** | **58 passed \| 1 skipped (59 files)** | **258 passed \| 1 skipped (259 tests)** |
| TypeScript (`npm run typecheck`) | Passed (`exit 0`) | Verified on latest codebase |
| ESLint (`npm run lint`) | Passed (`exit 0`) | Verified on latest codebase |
| Optional Live Gemini Smoke Test | `1 skipped` | `tests/optional/gemini-live.smoke.test.ts` (requires live API key) |
| Report Exporters (`dpr-report-export.test.ts`) | `5 passed` | Verifies PDF/XLSX generation + formula escaping |
| Curated Turso Importer (`curated-turso-importer.test.ts`) | `4 passed` | Verifies `44,286`-row import, FK integrity, resume, and app loading |

---

## 19. Performance and Accuracy Assessment

- **Honest Assessment:** No formal ground-truth precision, recall, F1, or confusion-matrix benchmark exists in the repository.
- **Implemented Accuracy Safeguards:** Deterministic arithmetic/geometry/CPM evaluation, snippet verification against source pages, `UNVERIFIED` gating for uncurated standards, and mandatory human-review disclosures (e.g., `Abs-SR(RE)` Row 9 negative quantity flagged as `ENGINEER_REVIEW_REQUIRED`, not asserted as a design defect).
- **Performance Safeguards:** `PDFDataRangeTransport` range reads, `>15,000`-run CAD table-extraction skip guard, streaming `sax` parsers, and `2,000`-row/sheet cap in cross-doc XLSX scanning.

---

## 20. Limitations and Known Failure Cases

1. **Not Production-Ready:** Lacks multi-user RBAC, background job queues, and full IRC/MoRTH clause digitization.
2. **Large-Sheet & Large-PDF Bounds:** Cross-doc XLSX scanning stops at `2,000` rows per sheet (`PARTIAL` coverage); CAD pages `>15,000` text runs skip table extraction; local Gemini extraction is subject to API rate limits (`429`).
3. **Partial Cross-Document Coverage:** PDF extracted content (`pages`, `extracted_*`) is not compared in `cross-doc`.
4. **Report Export Distinctions:** `cross_doc_findings` table holds `69` rows across jobs, while `buildDprReviewReport` exports the `34` findings from the latest active `COMPLETED` job.

---

## 21. Preview Deployment Configuration and Disabled Storage/OCR Limitations

- **Preview URL:** `https://buildestimate-nhai-d0lq5yp9u-azmat-ahsan-karimi-s-projects.vercel.app` (`Ready`, `/api/health` -> `connected: true, schemaReady: true`).
- **Configured Preview Mode:** `STORAGE_PROVIDER="disabled"` and `OCR_PROVIDER="disabled"` with pre-ingested NH-753B Turso data (`44,286` rows).
- **Impact:** PDF uploads, raw PDF downloads, and PDF processing/OCR endpoints intentionally return **HTTP `503`**, and `DocumentUploadWorkspace` displays a storage-unavailable notice. All Turso-backed dashboards, findings, workbooks, KMZ/PPTX views, and PDF/Excel report exports remain operational.

---

## 22. Reproducibility and Local Setup Instructions

```powershell
# 1. Install dependencies
npm install

# 2. Configure .env (copy from .env.example; keep DATABASE_URL="file:./data/nhai-dpr.db" for local SQLite)
Copy-Item .env.example .env

# 3. Apply Drizzle migrations (0000-0009)
npm run db:migrate

# 4. Run verification checks
npm run typecheck
npm run lint
npx vitest run

# 5. Start local server
npm run dev
```

*(For local demo data, point `DATABASE_URL` to `file:./data/demo/nhai-dpr-demo-curated.db` or `file:./data/demo/nhai-dpr-demo.db`.)*

---

## 23. Future Development Roadmap

1. **Curated IRC/MoRTH/NHAI Rule Pack:** Digitization and domain verification of engineering thresholds before switching rules from `UNVERIFIED` to `VERIFIED`.
2. **PDF-to-XLSX/PPTX Cross-Document Reconciliation:** Connect `extracted_boq_items`, `extracted_schedules`, and `extracted_structures` to `cross-doc` adapters.
3. **Cloud Object Storage & Worker Queue:** Enable S3/R2 storage and async workers for serverless PDF/OCR ingestion.
4. **Enterprise RBAC & Benchmark Suite:** Add multi-user roles and a labeled NHAI DPR evaluation dataset for quantitative precision/recall measurement.
