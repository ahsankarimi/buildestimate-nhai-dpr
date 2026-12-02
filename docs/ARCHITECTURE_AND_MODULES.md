# Architecture & Modules Guide (Modules 1–7)

## End-to-End Pipeline

```text
Approved Local Dataset (data/nhai-nh753b/) / Browser Upload (<= 50 MiB)
   │
   ├──► Module 1: Dataset Manifest Registration (SHA-256 + Path Guard)
   ├──► Module 2: Resilient PDF Ingestion & Range Processing
   │      ├─ StorageRangeReader + pdfjs-dist PDFDataRangeTransport (disableAutoFetch)
   │      ├─ 5-Page Batched Upserts + 30s Heartbeat + processing_started_at Lease Fencing
   │      ├─ O(N log N) Line Builder + 15,000-Run CAD Bypass (rawText preserved)
   │      └─ Optional Tesseract/Poppler OCR or OCR_UNAVAILABLE fallback
   ├──► Module 3: Gemini AI Extraction (Chunked, Zod-Verified, 429 Circuit Breaker)
   ├──► Module 5: Streaming XLSX (250-row), PPTX, KMZ & Cross-Document Engine
   ├──► Module 4: Deterministic BOQ (DET-BOQ-001..006), Schedule & Quantity Validation
   ├──► Module 6: Review Dashboard, Observations & Transactional Audit Logs
   └──► Module 7: Audit-Ready PDF (pdf-lib) & 7-Sheet Excel (exceljs) Exporters
```

## Key Engineering Safeguards

1. **Zero-Hallucination Deterministic Validation:** `DET-BOQ-001..006`, `DET-SCH-001..002`, and `DET-QTY-001..003` run deterministically with source workbook/sheet/row/formula evidence. `STD-IRC-*` and `STD-MORTH-*` rules remain `UNVERIFIED` until authoritative clause tables are verified.
2. **Large-PDF & CAD Stability:**
   - `buildLinesAndText()` uses `textParts: string[]` accumulation (`O(N log N)`), avoiding `O(N²)` string reallocation on dense AutoCAD sheets (`166,072` runs/page).
   - Pages exceeding `15,000` text runs skip heuristic table clustering (`HIGH_TEXT_RUN_DENSITY_CAD`) while preserving complete `rawText`.
   - `registerManifestPdfDocument()` + `createFileRangeReader()` stream-verify `%PDF-`, `%%EOF`, and SHA-256 and read `280–356 MiB` drawings in place via `PDFDataRangeTransport` without full-file buffering.
3. **Concurrency & Crash Recovery:** `processDocumentById()` enforces atomic conditional claims, `30s` heartbeats, `processing_started_at` lease fencing, `409 Conflict` for active jobs, and `COUNT(*)` page-count completeness before marking `PARSED`.
