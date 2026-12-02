# NHAI Innovation Hackathon 8.0 — Pitch Deck Outline

**Project:** BuildEstimate NHAI DPR Review Automation System  
**Repository:** `https://github.com/ahsankarimi/buildestimate-nhai-dpr`  
**Slide Count:** 12 Slides

---

## Slide 1: Title & Project Identity
- **Title:** BuildEstimate — NHAI DPR Review Automation System
- **Subtitle:** Hybrid Deterministic & AI-Assisted Engineering Review for Multi-Format Highway DPRs
- **Track:** NHAI Innovation Hackathon 8.0
- **Presenter / Team:** `[Placeholder: Team Name / Lead Presenter Name / Role / Organization]`
- **Preview URL:** `https://buildestimate-nhai-d0lq5yp9u-azmat-ahsan-karimi-s-projects.vercel.app`
- **Suggested Visual:** Clean title slide with project badge, NH-753B corridor icon, and multi-format input icons (`PDF`, `XLSX`, `PPTX`, `KMZ`).
- **Speaker Notes:** Introduce BuildEstimate as an evidence-first DPR review assistant built specifically for multi-format NHAI Detailed Project Reports, designed to support—not replace—domain engineers.

---

## Slide 2: Problem Statement & DPR Review Challenges
- **Key Points:**
  - Highway DPRs span hundreds of PDF pages, multi-sheet Excel BOQs & curve workbooks, PATSC PowerPoint decks, and KMZ/KML alignments.
  - Manual review across formats makes arithmetic slips, missing units, stray copy-paste artifacts, and schedule logic errors easy to miss.
  - Traditional review spreadsheets lack cell/page-level provenance and immutable human-review audit trails.
- **Suggested Visual:** 4-column diagram showing fragmented DPR files (`PDF`, `XLSX`, `PPTX`, `KMZ`) converging into a manual review bottleneck.
- **Speaker Notes:** Emphasize that real NHAI DPR packages are not single PDFs—critical numbers live across Excel recaps, curve sheets, and briefing decks.

---

## Slide 3: Proposed Solution
- **Key Points:**
  - Unified Next.js + TypeScript + LibSQL/Turso review platform combining **deterministic validators** with **verified AI extraction**.
  - **Zero-Hallucination Policy:**
    - Arithmetic, units, geometry, dates, and cross-document checks run in deterministic TypeScript—never LLM guesswork.
    - AI-extracted facts require exact or normalized source-page snippet verification.
    - Uncurated IRC/MoRTH rules remain `UNVERIFIED` rather than fabricating compliance verdicts.
- **Suggested Visual:** Two-layer trust diagram: *AI Extraction + Snippet Verifier* feeding *Deterministic Validation & Cross-Doc Engine*.
- **Speaker Notes:** Highlight our core engineering principle: LLMs extract candidates with page quotes, while deterministic code performs every calculation and comparison.

---

## Slide 4: System Architecture & Workflow
- **Key Points:**
  1. **Manifest & Checksums:** SHA-256 registration and drift detection (`dataset_manifests`).
  2. **Multi-Format Ingestion:** `pdfjs-dist` range reader (+ local CLI `Tesseract` OCR), streaming `yauzl`/`sax` parsers for XLSX/PPTX/KMZ.
  3. **Structured AI Extraction:** `@google/genai` (`gemini-2.5-flash`) + Zod + snippet verifier.
  4. **Deterministic & Cross-Doc Engines:** `11` built-in deterministic rules + `6` cross-document rules.
  5. **Human Review & Export:** Findings, observations, `audit_logs`, PDF (7 sections) & Excel (7 sheets).
- **Suggested Visual:** Left-to-right pipeline flowchart matching `docs/TECHNICAL_DOCUMENTATION.md` Section 3.
- **Speaker Notes:** Walk briefly from source registration to final PDF/Excel export, noting that all 40 SQLite/Turso tables share one Drizzle schema.

---

## Slide 5: Automated Extraction Capabilities (Requirement 1)
- **Key Points (Implemented):**
  - **PDF:** Byte-range streaming (`PDFDataRangeTransport`), CAD run guard (`>15,000` runs skip heavy table parsing), lease-fenced processing, local CLI OCR fallback.
  - **XLSX / PPTX / KMZ:** Streaming XML parsers preserving formulas, cached values, error cells, hidden sheets, slide tables, speaker notes, and KML geometries.
  - **AI Extraction:** Page-chunked Gemini extraction with `EXACT` / `WHITESPACE_NORMALIZED` snippet verification.
- **Caveat (Disclosed):** Hosted Vercel Preview uses pre-ingested Turso data (`STORAGE_PROVIDER="disabled"`, `OCR_PROVIDER="disabled"`).
- **Suggested Visual:** Format-to-table matrix showing PDF (`650` pages), XLSX (`19,065` curated rows), PPTX (`39` slides), KMZ (`569` placemarks).
- **Speaker Notes:** Explain how streaming parsers handle massive workbooks without memory crashes and how Preview serves pre-ingested records cleanly.

---

## Slide 6: Technical Validation & Cross-Document Checks (Requirements 2, 3, 4)
- **Key Points:**
  - **Implemented (`VERIFIED`):** `11` deterministic rules (`DET-BOQ-001..006` arithmetic/missing/negative/units/totals/duplicates; `DET-QTY-001..003` chainage & geometry; `DET-SCH-001..002` dates, durations, predecessors, DFS cycle detection).
  - **Implemented Cross-Doc (`6` rules):** `XDOC-META-001/002` (identity guard & manifest PDF parity), `XDOC-QUAL-001` (errors/hidden/partial/KMZ), `XDOC-CH-001` (PPTX vs `HCR`), `XDOC-BOQ-001` (`RECAP (HAM)` vs PPTX), `XDOC-STR-001` (Schedule B/C/D presence).
  - **Partial / Unverified (Explicit):** `STD-IRC-SP84-UNVERIFIED` and `STD-MORTH-5REV-UNVERIFIED` emit `UNVERIFIED` (no local thresholds loaded); `cross-doc` does not yet compare PDF extracted content.
- **Suggested Visual:** Split comparison card: *Verified Deterministic Rules (Active)* vs. *Uncurated IRC/MoRTH Placeholders (Held UNVERIFIED)*.
- **Speaker Notes:** Be completely transparent: we do not claim full IRC/MoRTH compliance; instead, we enforce deterministic checks today and provide a safe `UNVERIFIED` gate for future standards.

---

## Slide 7: Evidence-Linked Discrepancy Examples (NH-753B)
- **Real Findings from `samples/SAMPLE_DISCREPANCY_HIGHLIGHTS.md`:**
  1. **Negative BOQ Quantity & Amount (`DET-BOQ-003`, `CRITICAL` `FAIL`, Engineer Review Required):** `Cost Estimate - Road works (R4) (15.09.2026).xlsx` → `Abs-SR(RE)` Row `9`: `quantity = -86,398.63`, `amount = -₹1,28,53,524.19`.
  2. **Invalid Unit Literal (`DET-BOQ-004`, `MEDIUM` `WARNING`):** `Abs-Bus Bay` Row `8` (`Providing Bus Shelter with Marking`) has unit `"0"`.
  3. **Stray Template Artifact (`XDOC-META-001`, `HIGH` `NEEDS_REVIEW`):** `PATSC PPT (NH-753B) Netrang-Sagbara (R02).pptx` Slide `1` (`Rectangle 3`) contains `NH-20 (New NH-154)` Bijni–Mandi tunnel text.
  4. **BOQ & Chainage Disclosures (`XDOC-BOQ-001`, `XDOC-CH-001`):** `RECAP (HAM)` `D31` (`991.6169 Cr.`) vs. PPTX Slide `26` (`991.62 Cr.`) within `0.50%`, held `NEEDS_REVIEW` pending Schedule B PDF; `HCR` `J5`–`K347` (`56.22801 km`) disclosed as `PARTIAL` (`2,000 / 1,047,800` rows).
- **Suggested Visual:** 4 evidence cards showing exact Sheet/Row/Slide/Cell references and `NEEDS_REVIEW` / `ENGINEER_REVIEW_REQUIRED` badges.
- **Speaker Notes:** Walk through these four real NH-753B examples to show judges concrete, verifiable evidence rather than generic AI summaries.

---

## Slide 8: Human Review, Severity & Audit Trail (Requirement 5)
- **Key Points:**
  - **Severity Model:** `CRITICAL`, `HIGH`, `MEDIUM`, `LOW`, `INFO` mapped to `CRITICAL`, `MAJOR`, `MINOR`, `ADVISORY`.
  - **Human-in-the-Loop Actions:** `PENDING_REVIEW`, `ACKNOWLEDGED`, `ACCEPTED_OVERRIDE`, `DISMISSED`, `RESOLVED` with mandatory comments.
  - **Immutability & Exports:** Append-only review history tables + `audit_logs` + `observations` (`OPEN -> IN_DISCUSSION -> CLOSED`) + PDF (7 sections) & Excel (7 sheets, formula-injection escaped).
- **Suggested Visual:** Screenshot/wireframe of Validation Review modal + 7-sheet Excel export tabs (`Executive Summary` through `Coverage & Limitations`).
- **Speaker Notes:** Emphasize that every AI/automated flag is traceable and editable only through audited human decisions.

---

## Slide 9: Prototype Demonstration & Actual Test Evidence
- **Live Prototype State:**
  - Hosted Vercel Preview (`Ready`), `/api/health` (`database.connected: true`, `schemaReady: true`), Demo Access Gate active.
  - `44,286 / 44,286` curated NH-753B rows in Preview Turso (`0` FK violations): `11` PDFs (`650` pages), `131` validation findings, `69` cross-doc rows (`34` latest exported), `19,065` XLSX rows, `569` KMZ placemarks, `39` PPTX slides.
- **Automated Verification (`npx vitest run`, Dec 2, 2026):**
  - `58 passed | 1 skipped` test files (`258 passed | 1 skipped` tests)
  - `npm run typecheck` (`0` errors) & `npm run lint` (`0` errors)
  - Generated sample reports verified (`22,101`-byte 7-page PDF; `65,847`-byte 7-sheet XLSX).
- **Suggested Visual:** Verification badge card showing `258/259` tests passing, `44,286` Turso rows verified, and sample PDF/XLSX metrics.
- **Speaker Notes:** Present only verified numbers; note that no formal precision/recall benchmark dataset exists yet.

---

## Slide 10: Feasibility, Scalability & Roadmap
- **Feasibility:** Immediate time savings on BOQ arithmetic, missing fields, cross-file reconciliation, and audit-ready exports using deterministic compute (`$0` LLM cost for XLSX/PPTX/KMZ validation).
- **Scalability:** Drizzle ORM over SQLite/Turso; bounded Gemini RPM/chunking; extensible `standard_rules` catalog.
- **Roadmap (Planned):**
  1. Verified IRC/MoRTH/NHAI clause packs with engineer sign-off.
  2. PDF-to-XLSX/PPTX deep cross-document comparison (`Schedule A/B/C/D`).
  3. Cloud S3/R2 object storage + async worker queues for full serverless PDF/OCR.
  4. Enterprise RBAC/SSO + labeled precision/recall evaluation benchmark.
- **Suggested Visual:** 4-step horizontal roadmap (`Current Prototype` → `Verified Standards Pack` → `Deep PDF Cross-Doc` → `Cloud Workers & RBAC`).
- **Speaker Notes:** Show a realistic engineering path from hackathon prototype to NHAI-grade pilot.

---

## Slide 11: Limitations & Responsible Deployment
- **Explicit Disclosures:**
  - **Prototype Only:** Not production-ready; single-password Demo Access Gate in Preview; no multi-user RBAC.
  - **Preview Constraints:** `STORAGE_PROVIDER="disabled"` and `OCR_PROVIDER="disabled"` (PDF upload/download/processing return HTTP `503`; relies on pre-ingested Turso dataset).
  - **Standards & Coverage:** `STD-IRC-SP84-UNVERIFIED` / `STD-MORTH-5REV-UNVERIFIED` are placeholders; cross-doc XLSX scanner caps at `2,000` rows/sheet; no formal precision/recall score claimed.
  - **Human Authority:** Findings assist engineers and never constitute NHAI statutory clearance.
- **Suggested Visual:** Clear "Engineering Guardrails & Scope Boundaries" checklist card.
- **Speaker Notes:** Judges value honesty—being upfront about what is `VERIFIED` vs. `UNVERIFIED` and disabled Preview storage builds technical credibility.

---

## Slide 12: Conclusion & Expected Impact
- **Summary:**
  - Delivers an auditable, multi-format DPR review assistant tested on real NH-753B data (`44,286` curated records, `131` validation + `34` active cross-doc findings, `7`-page PDF & `7`-sheet Excel outputs).
  - Bridges the gap between manual spreadsheet checks and trustworthy engineering automation through strict evidence provenance and human-in-the-loop governance.
- **Closing:** `[Placeholder: Team Contact / GitHub QR / Live Preview Q&A]`
- **Suggested Visual:** Summary metric tiles (`11` PDFs, `650` pages, `131` findings, `34` cross-doc checks, `7`-sheet Excel export) + Q&A prompt.
- **Speaker Notes:** Thank the jury and invite questions on the architecture, NH-753B findings, or live Preview walkthrough.
