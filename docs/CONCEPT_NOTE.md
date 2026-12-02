# Concept Note — BuildEstimate NHAI DPR Review Automation System

**Submission Track:** NHAI Innovation Hackathon 8.0  
**Project Name:** BuildEstimate NHAI DPR Review Automation System  
**Repository:** `https://github.com/ahsankarimi/buildestimate-nhai-dpr`  
**Current Stage:** Working Prototype (Offline Full Pipeline + Protected Cloud Preview; Not Production-Ready)  
**Date:** December 2, 2026

---

## 1. Executive Summary

Highway Detailed Project Reports (DPRs) submitted to the National Highways Authority of India (NHAI) span hundreds of PDF pages, multi-sheet BOQ and curve workbooks (`.xlsx`), presentation summaries (`.pptx`), and geospatial alignment files (`.kmz`/`.kml`). Manual review across these heterogeneous artifacts is slow, error-prone, and difficult to audit.

**BuildEstimate NHAI DPR Review Automation System** is a hybrid deterministic-and-AI review platform built to assist NHAI engineers in extracting structured DPR data, validating arithmetic, quantity, and technical schedule consistency, cross-checking figures across formats, and generating evidence-linked review observations and exportable reports.

Rather than treating an LLM as an unverified authority, the system enforces a strict **zero-hallucination engineering boundary**: deterministic TypeScript validators execute all arithmetic, date/CPM, unit, and cross-document comparisons; AI-extracted facts require source-page snippet verification; and unverified IRC/MoRTH standards are explicitly held as `UNVERIFIED` until authoritative clause thresholds are loaded and verified. All outputs are designed to **assist human engineers**, never to replace NHAI domain experts or issue statutory approval.

---

## 2. Problem Statement and Existing DPR Review Challenges

Reviewing a multi-volume highway DPR presents five recurring operational bottlenecks:

1. **Multi-Format Fragmentation:** Critical project parameters—corridor length, chainages, structure schedules, BOQ quantities, and cost recaps—are split across scanned/digital PDFs, complex Excel abstracts (`Abs-*`, `RECAP (HAM)`), large curve workbooks (`HCR`), PATSC PowerPoint decks, and KMZ alignment files.
2. **Manual Arithmetic & Unit Errors:** Large BOQs contain hundreds of line items across multiple sub-estimates where missing units, negative values, formatting inconsistencies, or formula discrepancies are easily overlooked.
3. **Cross-Document Drift & Copy-Paste Artifacts:** Executive presentations and summary sheets frequently diverge from underlying cost workbooks or retain stray copy-paste text from prior highway projects.
4. **Schedule & Dependency Blind Spots:** Technical schedules require checking start/end date ordering, duration-versus-span arithmetic, predecessor existence, and circular dependencies.
5. **Weak Auditability:** Traditional spreadsheet review notes rarely preserve exact provenance (document, page, snippet offset, worksheet, cell address, slide, or SHA-256 hash) or an immutable human-review audit trail.

---

## 3. Proposed Solution

BuildEstimate provides an end-to-end, evidence-first DPR review workspace:

- **Multi-Format Ingestion:** Parses digital PDFs (including byte-range streaming for large files), runs local CLI OCR (`pdftoppm` + `tesseract`) on scanned pages when available, and deterministically streams `.xlsx`, `.pptx`, and `.kmz`/`.kml` archives without loading entire workbooks into memory.
- **Verified Structured Extraction:** Uses Gemini structured JSON extraction (`@google/genai`) with Zod schema validation and deterministic source-page snippet verification (`EXACT` or `WHITESPACE_NORMALIZED`).
- **Deterministic Validation & Cross-Document Engine:** Executes 11 built-in deterministic rules (`DET-BOQ-001..006`, `DET-QTY-001..003`, `DET-SCH-001..002`) and 6 cross-document rules (`XDOC-META-001/002`, `XDOC-QUAL-001`, `XDOC-CH-001`, `XDOC-BOQ-001`, `XDOC-STR-001`), plus configurable declarative rules.
- **Human-in-the-Loop Review & Reporting:** Surfaces findings with exact source pointers, severity levels, suggested actions, append-only review histories, formal observations (`TECHNICAL_QUERY`, `NON_CONFORMANCE`, `DATA_GAP`, `REVIEW_NOTE`), immutable audit logs, and one-click PDF and 7-sheet Excel exports.

---

## 4. Key Features and Five NHAI Problem Areas

| NHAI Hackathon Problem Area | Current Status | Implemented Capability |
|---|---|---|
| **1. Automated Information Extraction** | **Implemented** | PDF range/table extraction (`pdfjs-dist`), local `Tesseract` OCR adapter, Gemini chunked extraction + snippet verifier, and streaming `sax`/`yauzl` parsers for XLSX, PPTX, and KMZ. *(Preview runs on pre-ingested Turso data with storage/OCR disabled.)* |
| **2. Technical Validation (IRC, MoRTH, NHAI)** | **Partially Implemented** | 11 `VERIFIED` deterministic BOQ, quantity/geometry, and schedule rules; `CRITICAL/MAJOR/MINOR/ADVISORY` severity mapping; custom declarative rule builder. Built-in `IRC:SP:84` and `MoRTH 5th Rev` placeholders emit `UNVERIFIED` until verified clause thresholds are loaded. |
| **3. Technical Schedule Validation & Cross-Document Checking** | **Partially Implemented** | Within-project schedule validation (`DET-SCH-001/002`) and 6 cross-doc rules comparing Manifest ↔ XLSX ↔ PPTX ↔ KMZ. Cross-doc does **not** yet inspect PDF page text/extracted tables or compare schedule/structure dimensions across formats. |
| **4. Completeness and Consistency Checks** | **Implemented** | SHA-256 dataset manifest drift/duplicate checks, missing BOQ field checks, unit canonicalization, subtotal/grand-total checks, metadata identity guard, and source-quality error/coverage checks. |
| **5. Automated Review Observations with Evidence & Source References** | **Implemented** | Page/snippet offsets, XLSX workbook/sheet/row/cell pointers, PPTX slide/shape pointers, KMZ placemark provenance, `remediationHint` / `recommendedAction`, append-only human review, `audit_logs`, and PDF/XLSX exports. |

---

## 5. Technical Approach and Workflow

1. **Project & Dataset Registration:** Engineers register a project (`NHAI-NH753B-2026-V01`) and manifest files (`dataset_manifests`, `dataset_manifest_files`) with SHA-256 checksums to detect missing, duplicate, or modified source files.
2. **Document Parsing:**
   - PDFs are processed with atomic lease fencing (`PROCESSING` heartbeat + stale recovery) and `PDFDataRangeTransport` range reads; pages with `< 25` digital characters and images are routed to OCR when local OCR is enabled, while CAD-dense pages (`> 15,000` text runs) bypass heavy table reconstruction.
   - XLSX, PPTX, and KMZ files are parsed via streaming XML (`sax` + `yauzl`) preserving formulas, cached values, error cells, merged cells, hidden sheets, speaker notes, and KML coordinate blocks.
3. **Structured AI Extraction & Verification:** Eligible PDFs are classified (`PROJECT_METADATA`, `BOQ_INFORMATION`, `BRIDGES_STRUCTURES`, `TECHNICAL_SCHEDULE`, etc.), chunked by page/character budget, extracted via Gemini (`temperature: 0.1`), and verified against source page text.
4. **Deterministic Validation & Cross-Document Audit:** Validators run against extracted tables and visible `Abs-*` / `RECAP (HAM)` / `HCR` / PPTX / KMZ records, writing deduplicated findings with formulas and evidence links.
5. **Human Review & Export:** Engineers inspect findings, log observations or `ACCEPTED_OVERRIDE` / `DISMISSED` / `RESOLVED` decisions, and export PDF or 7-sheet Excel reports.

---

## 6. Technology Stack

Verified from `package.json`:

- **Application Framework:** Next.js `16.4.6` (App Router, React `19.3.0`, TypeScript `^5`, Tailwind CSS `4.3.3`)
- **Database & ORM:** LibSQL / SQLite (`@libsql/client` `^0.18.0`, Drizzle ORM `^0.45.4`, `drizzle-kit` `^0.31.11`), supporting local SQLite and remote Turso
- **AI & Schema Validation:** Google GenAI SDK (`@google/genai` `^3.6.1`), Zod (`^4.6.7`)
- **Document & Archive Parsers:** `pdfjs-dist` (`^6.5.438`), `yauzl` (`^3.4.0`), `sax` (`^1.6.1`), local CLI `pdftoppm` + `tesseract` (optional OCR)
- **Report Exporters:** `pdf-lib` (`^1.17.1`), `exceljs` (`^4.4.0`) with formula-injection escaping
- **Testing & Quality:** Vitest (`^3.2.7`), ESLint (`^9`), TypeScript (`tsc --noEmit`)

---

## 7. Technical Schedule and Cross-Document Validation Approach

- **Schedule Validation (`src/modules/validation/validators/schedule-validator.ts`):**
  - `DET-SCH-001`: Parses ISO dates, `DD/MM/YYYY`, `Month YYYY`, and relative `Month N` / `Week N` / `Day N` tokens; flags syntax errors, negative/zero non-milestone durations, `End < Start`, mixed date formats (`NEEDS_REVIEW`), and duration-versus-span discrepancies beyond `2` days.
  - `DET-SCH-002`: Checks duplicate activity names, unresolved/ambiguous predecessors, Finish-to-Start ordering (`Successor Start >= Predecessor End`), circular dependencies via DFS cycle detection, and chronological milestone inversions.
- **Quantity & Structure Checks (`quantity-validator.ts`):** Checks `corridorLengthKm` vs. chainage span (`DET-QTY-001`), span arrangement vs. total length (`DET-QTY-002`), and span count, area (`L × W`), and volume (`L × W × H`) (`DET-QTY-003`).
- **Cross-Document Rules (`src/modules/cross-doc/rules.ts`):**
  - `XDOC-META-001`: Identity guard comparing `projects.highway_number` and `state` against Manifest, XLSX (`HCR!B1`, `RECAP (HAM)!A1`), and PPTX Slide 1; isolates stray template text and blocks downstream project-anchored checks on mismatch.
  - `XDOC-META-002`: Verifies manifest PDFs against `PARSED` rows in `documents` by SHA-256.
  - `XDOC-QUAL-001`: Surfaces XLSX error cells, hidden sheets, `PARTIAL` row-scan limits (`2,000` rows/sheet in cross-doc), and KMZ zero-origin tuples.
  - `XDOC-CH-001`: Compares PPTX length against XLSX `HCR` chainage span (`±0.1 km` tolerance).
  - `XDOC-BOQ-001`: Compares 23 `RECAP (HAM)` rows against PPTX Slides 25–27 (`0.5%` tolerance).
  - `XDOC-STR-001`: Flags missing `Schedule B/C/D` PDFs when PPTX Slide 18 structure rows are present.

---

## 8. Evidence-Based Review Observations

Every finding and observation is anchored to persisted provenance:

- **PDF Evidence:** `evidence_references` records `documentId`, `pageId`, `pageNumber`, `evidenceSnippet`, `verificationMethod` (`EXACT`, `WHITESPACE_NORMALIZED`, etc.), and `matchOffset`.
- **Calculation & BOQ Evidence:** `validation_findings` stores `expectedValue`, `actualValue`, `differenceValue`, `calculationFormula`, and JSON `calculationEvidence` (including XLSX `workbookId`, `fileName`, `worksheetId`, `sheetName`, `rowNumber`).
- **Cross-Document Evidence:** `cross_doc_evidence_items` stores `sourceKind`, `sourceLocationJson` (file, sheet/cell, slide/table/row/shape, or KMZ placemark), `originalValue`, `normalizedValue`, and SHA-256 `provenanceHash`, linked via `PRIMARY`, `COUNTERPART`, and `CONTEXT` roles.
- **Disclosures:** `buildDprReviewReport` attaches 6 mandatory engineering disclosures—explicitly distinguishing formatting-only unit notices from substantive defects and disclosing partial sheet coverage (`12` of `17` `RECAP (HAM)` sub-estimates in visible `Abs-*` sheets).

---

## 9. Explainability and Human-in-the-Loop Review

- **Dual Severity Model:** Supports `CRITICAL`, `HIGH`, `MEDIUM`, `LOW`, `INFO` mapped to legacy `CRITICAL`, `MAJOR`, `MINOR`, `ADVISORY`.
- **Mandatory Human Review States:** Findings and extractions support `PENDING_REVIEW`, `ACKNOWLEDGED`, `ACCEPTED_OVERRIDE`, `DISMISSED`, and `RESOLVED` (or `APPROVED`/`REJECTED`/`EDITED` for AI extractions). Decisions require reviewer comments and write to append-only history tables (`validation_finding_reviews`, `cross_doc_finding_reviews`, `extraction_review_history`) and `audit_logs`.
- **Observations Workflow:** Engineers can raise `TECHNICAL_QUERY`, `NON_CONFORMANCE`, `DATA_GAP`, or `REVIEW_NOTE` observations with immutable initial comments and enforced status transitions (`OPEN -> IN_DISCUSSION -> CLOSED`).
- **Decision-Support Role:** Automated outputs highlight anomalies and cross-file mismatches for review; they do **not** certify designs or replace NHAI domain judgment.

---

## 10. Innovation and Differentiation

1. **Zero-Hallucination Deterministic Boundary:** LLMs are restricted to structured extraction with snippet verification; all math, units, dates, and cross-document comparisons are deterministic TypeScript, and unverified engineering standards are blocked from emitting `PASS`/`FAIL`.
2. **True Multi-Modal DPR Coverage:** Combines PDF, Excel, PowerPoint, and KMZ/KML parsing in one unified evidence graph rather than treating DPRs as PDF-only text.
3. **Resilience on Real Engineering Files:** Built-in CAD text-run guards, `PDFDataRangeTransport` streaming, lease-fenced processing, Excel formula-injection escaping, and `toPdfSafeText()` WinAnsi sanitization address real-world NHAI DPR edge cases.

---

## 11. Feasibility and Practical Utility

- **Immediate Utility:** Even without full IRC/MoRTH clause digitization, DPR reviewers save substantial effort on BOQ arithmetic checks, missing-field detection, workbook-versus-PPTX reconciliation, stray template detection, and structured PDF/Excel audit packs.
- **Existing Code & Test Foundation:** As of December 2, 2026, `58` of `59` Vitest test files (`258` of `259` tests, `1` optional live-Gemini smoke test skipped), `tsc --noEmit`, and `eslint` pass cleanly.

---

## 12. Scalability and Sustainability

- **Storage & Compute Architecture:** Uses Drizzle ORM over LibSQL/Turso, allowing the same schema (`0000`–`0009`) to run locally on SQLite or remotely on Turso. Heavy PDFs and workbooks require external object storage (e.g., S3/R2-compatible storage) and background/worker execution outside serverless request limits.
- **Cost Sustainability:** Deterministic parsers (XLSX/PPTX/KMZ) and deterministic validators incur zero LLM token cost. Gemini API calls are bounded by chunking, `maxRpm` pacing, and per-run budgets, making recurring review costs predictable.
- **Extensibility:** New verified IRC/MoRTH/NHAI rules can be added via `standard_rules` declarative expressions without rewriting core UI or reporting pipelines.

---

## 13. Current Prototype Demonstration and NH-753B Sample Dataset

- **Hosted Preview:** `https://buildestimate-nhai-d0lq5yp9u-azmat-ahsan-karimi-s-projects.vercel.app` (protected by Demo Access Gate; `/api/health` verified `connected: true`, `schemaReady: true`).
- **Curated NH-753B Dataset in Preview Turso (`44,286` rows across `39` tables, `0` FK violations):**
  - `1` project (`NHAI-NH753B-2026-V01`, `81cac681-a30f-440d-8330-443059aa49e8`)
  - `11` parsed PDFs (`650` pages), `1` Cost Estimate workbook (`19,065` `xlsx_sheet_rows`), `1` KMZ (`569` placemarks, `11,522` geometries, `11,517` coordinate blocks), `1` PPTX (`39` slides, `147` items)
  - `131` validation findings (`114` `PASS`, `14` `WARNING`, `2` `NEEDS_REVIEW`, `1` `FAIL`) and `34` exported cross-document findings (`69` total persisted cross-doc rows across runs)
- **Representative Sample Findings (from `samples/SAMPLE_DISCREPANCY_HIGHLIGHTS.md`):**
  - **Negative BOQ Quantity/Amount (`DET-BOQ-003`, `CRITICAL` `FAIL`, Engineer Review Required):** `Abs-SR(RE)` Row 9 (`'Mes-SR(RE)'!I49`) flagged with `quantity = -86,398.63` and `amount = -1,28,53,524.19`.
  - **Missing BOQ Fields (`DET-BOQ-002`, `MEDIUM` `WARNING`, Needs Review):** `Abs-Misc` Row 20 (`Providing & Laying RCC Slab on open well`) missing `unit` and `quantity`.
  - **Invalid Unit Literal (`DET-BOQ-004`, `MEDIUM` `WARNING`):** `Abs-Bus Bay` Row 8 (`Providing Bus Shelter with Marking`) has literal unit `"0"`.
  - **Partial BOQ Grand Total Disclosure (`DET-BOQ-005`, `INFO` `NEEDS_REVIEW`):** `106` visible `Abs-*` items sum to `₹572.07 Cr.`, disclosed as partial scope (`12` of `17` `RECAP (HAM)` sub-estimates) with no extracted Grand Total comparison row.
  - **Verified Schedule Ordering (`DET-SCH-001`, `INFO` `PASS`):** `NH 753B Draft DPR (Main Report)-R1.pdf` Page 15 (`OD Near Sagbara Survey`, `2026-04-21`).
  - **Stray Template Artifact (`XDOC-META-001`, `HIGH` `POTENTIAL_DISCREPANCY`, `NEEDS_REVIEW`):** `PATSC PPT (NH-753B) Netrang-Sagbara (R02).pptx` Slide 1 (`Rectangle 3`) references `NH-20 (New NH-154)` Bijni–Mandi tunnel text, conflicting with `NH-753B`.
  - **Cross-Document BOQ Check (`XDOC-BOQ-001`, `INFORMATIONAL`, `UNVERIFIED_ENGINEERING_RULE`, `NEEDS_REVIEW`):** `RECAP (HAM)` `D31` (`991.6169 Cr.`) aligns with PPTX Slide 26 Row 7 (`991.62 Cr.`) within `0.50%`, marked `NEEDS_REVIEW` pending Schedule B PDF ingestion.
  - **Corridor Span Partial Coverage (`XDOC-CH-001`, `INFORMATIONAL`, `EXTRACTION_UNCERTAINTY`, `NEEDS_REVIEW`):** `Curve Reports NH-753B.xlsx` `HCR` `J5` (`116+670.00m`) to `K347` (`172+898.01m`, `56.22801 km`) flagged with `PARTIAL` row coverage (`2,000 / 1,047,800` rows scanned) and missing Schedule A / Plan & Profile PDFs.
- **Sample Export Artifacts:** [samples/nhai-dpr-report-NHAI-NH753B-2026-V01.pdf](file:///C:/Users/ahsan/Downloads/BuildEstimate-NHAI-DPR/samples/nhai-dpr-report-NHAI-NH753B-2026-V01.pdf) (`22,101` bytes, `7` pages) and [samples/nhai-dpr-report-NHAI-NH753B-2026-V01.xlsx](file:///C:/Users/ahsan/Downloads/BuildEstimate-NHAI-DPR/samples/nhai-dpr-report-NHAI-NH753B-2026-V01.xlsx) (`65,847` bytes, `7` worksheets).

---

## 14. Limitations and Current Development Gaps

- **Not Production-Ready:** The system is a hackathon prototype and lacks multi-user RBAC/SSO authentication (Preview uses a single-password Demo Access Gate; local review actions record `unauthenticated-local-demo`).
- **Hosted Preview Storage & OCR Disabled:** In the Vercel Preview deployment, `STORAGE_PROVIDER="disabled"` and `OCR_PROVIDER="disabled"`. Pre-ingested NH-753B data is served from Turso; PDF upload, download, and processing endpoints intentionally return HTTP `503`.
- **Unverified IRC/MoRTH/NHAI Clauses:** No verified IRC, MoRTH, or NHAI engineering thresholds are preloaded; `STD-IRC-SP84-UNVERIFIED` and `STD-MORTH-5REV-UNVERIFIED` emit `UNVERIFIED`.
- **Cross-Document PDF Gap:** `src/modules/cross-doc/` does not yet compare extracted PDF page text, schedules, or structure dimensions against XLSX/PPTX/KMZ, and its XLSX scanner caps at `2,000` rows per sheet.
- **No Formal Precision/Recall Benchmark:** No curated ground-truth precision/recall/F1 evaluation benchmark exists yet.

---

## 15. Future Roadmap

1. **Verified Standards Pack:** Curate and verify domain-reviewed IRC (`IRC:SP:84`, `IRC:SP:73`, `IRC:37`), MoRTH, and NHAI clause rules with engineer sign-off.
2. **Deep Cross-Document PDF Reconciliation:** Connect `extracted_boq_items`, `extracted_schedules`, and `extracted_structures` into `cross-doc` adapters for Schedule A/B/C/D cross-checks.
3. **Production Cloud Storage & Async Workers:** Enable S3/R2 object storage and background queue workers for large PDF/XLSX ingestion and cloud OCR.
4. **Enterprise Auth & Evaluation Benchmark:** Add role-based access control (NHAI Reviewer / Approver / Consultant), plus a labeled DPR benchmark for quantitative precision/recall tracking.
