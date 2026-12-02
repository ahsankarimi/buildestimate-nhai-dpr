# Live Demonstration Script (5–7 Minutes)

**Target URL:** `https://buildestimate-nhai-d0lq5yp9u-azmat-ahsan-karimi-s-projects.vercel.app`  
**Demo Project:** `NHAI-NH753B-2026-V01` (`81cac681-a30f-440d-8330-443059aa49e8`)  
**Total Planned Duration:** ~6 minutes  
**Pre-Demo Checklist:** Log in manually at `/login` before the timer starts (or keep an authenticated browser tab open). **Do NOT** click PDF upload, raw PDF download, OCR, or PDF reprocess buttons in Preview (`STORAGE_PROVIDER="disabled"` and `OCR_PROVIDER="disabled"` intentionally return HTTP `503`).

---

## Step 1: Opening & Problem Framing (0:00 – 0:45 | ~45s)
- **What to Click:** Stay on `/login` (or already-logged-in `/` project list).
- **What Evaluator Sees:** Clean Demo Access Gate / Project List showing `NHAI-NH753B-2026-V01`.
- **What to Say:**  
  *"Reviewing a highway DPR means cross-checking hundreds of PDF pages, multi-sheet Excel BOQs, curve reports, PATSC presentations, and KMZ alignments. BuildEstimate combines deterministic engineering validators with verified AI extraction so every flagged discrepancy links back to its exact source page, sheet, row, or slide—while keeping human engineers in final control."*
- **Fallback:** Show Slide 2–3 of `docs/NHAI_HACKATHON_PITCH_DECK.md`.

---

## Step 2: Login & Project Workspace Overview (0:45 – 1:30 | ~45s)
- **What to Click:** Sign in at `/login` (if not already logged in) and open project `NHAI-NH753B-2026-V01` (`/projects/81cac681-a30f-440d-8330-443059aa49e8`), then open `/projects/81cac681-a30f-440d-8330-443059aa49e8/review`.
- **What Evaluator Sees:**
  - Project document workspace listing the `11` parsed PDFs (`650` pages) and a clear notice that object storage is disabled in the hosted Preview.
  - Review Dashboard (`/review`) displaying overview cards for validation findings (`131`), cross-document findings, observations, and export buttons.
- **What to Say:**  
  *"In this hosted Preview, object storage and OCR are intentionally disabled, so we are inspecting the pre-ingested NH-753B dataset stored in Turso: 11 parsed PDFs across 650 pages, the Cost Estimate workbook, PATSC presentation, and KMZ alignment."*
- **Fallback:** Open `docs/TECHNICAL_DOCUMENTATION.md` Section 2 & 21 or local `npm run dev` against `data/demo/nhai-dpr-demo-curated.db`.

---

## Step 3: Dataset & Multi-Format Artifacts (1:30 – 2:15 | ~45s)
- **What to Click:** Briefly show `/projects/81cac681-a30f-440d-8330-443059aa49e8/datasets` (or `/xlsx` / `/pptx` / `/kmz`).
- **What Evaluator Sees:** Registered manifest files with SHA-256 verification, Cost Estimate workbook (`19,065` curated `xlsx_sheet_rows`), `39` PPTX slides, and `569` KMZ placemarks.
- **What to Say:**  
  *"Every source artifact is SHA-256 fingerprinted in the dataset manifest. Instead of treating DPRs as PDF-only text, streaming parsers ingest Excel formulas/cells, PowerPoint tables/notes, and KMZ geometries directly into a unified database."*
- **Fallback:** Mention the verified dataset counts from `PHASE_2AV_FINAL_PREVIEW_VERIFICATION_REPORT.md`.

---

## Step 4: BOQ Discrepancy Walkthrough (2:15 – 3:30 | ~75s)
- **What to Click:** Navigate to `/projects/81cac681-a30f-440d-8330-443059aa49e8/validations` and filter/search for `DET-BOQ-003` (or `Abs-SR(RE)`) and `DET-BOQ-004` (`Abs-Bus Bay`).
- **What Evaluator Sees:**
  - `DET-BOQ-003` (`CRITICAL` / `FAIL`): `Abs-SR(RE)` Row `9` showing `quantity = -86,398.63` and `amount = -₹1,28,53,524.19` with formula, expected/actual strip, and suggested action.
  - `DET-BOQ-004` (`MEDIUM` / `WARNING`): `Abs-Bus Bay` Row `8` with unit `"0"`.
- **What to Say:**  
  *"Here is a concrete BOQ anomaly: rule DET-BOQ-003 flags a negative quantity and negative amount on Abs-SR(RE) Row 9. Notice the system does not pretend this is a confirmed design error—it marks it for human engineer review with the exact workbook, sheet, row, and formula."*
- **Fallback:** Show `samples/SAMPLE_DISCREPANCY_HIGHLIGHTS.md` Findings 1–3 and `samples/nhai-dpr-report-NHAI-NH753B-2026-V01.xlsx` (`BOQ Findings` sheet).

---

## Step 5: Cross-Document & Schedule Check Walkthrough (3:30 – 4:30 | ~60s)
- **What to Click:** Open `/projects/81cac681-a30f-440d-8330-443059aa49e8/cross-doc`, click the `XDOC-META-001` finding (`NH-154` stray template) and `XDOC-BOQ-001` (`991.6169 Cr.` vs `991.62 Cr.`).
- **What Evaluator Sees:**
  - `XDOC-META-001` (`HIGH`, `POTENTIAL_DISCREPANCY`): `PATSC PPT (NH-753B) Netrang-Sagbara (R02).pptx` Slide `1` (`Rectangle 3`) containing leftover `NH-20 (New NH-154)` Bijni–Mandi tunnel text.
  - `XDOC-BOQ-001` (`INFORMATIONAL`, `NEEDS_REVIEW`): `RECAP (HAM)` `D31` (`991.6169 Cr.`) compared against PPTX Slide `26` Row `7` (`991.62 Cr.`), marked `NEEDS_REVIEW` pending Schedule B PDF ingestion.
- **What to Say:**  
  *"Cross-document checks compare Excel recaps, curve sheets, and PPTX slides. Here XDOC-META-001 catches a stray NH-154 template artifact on Slide 1 of the NH-753B presentation, while XDOC-BOQ-001 reconciles the ₹991.62 Cr. civil cost between RECAP (HAM) and PPTX Slide 26—explicitly holding it as NEEDS_REVIEW until Schedule B PDF is ingested."*
- **Fallback:** Show `samples/SAMPLE_DISCREPANCY_HIGHLIGHTS.md` Findings 6–8.

---

## Step 6: Severity, Human-Review Workflow & Audit Trail (4:30 – 5:15 | ~45s)
- **What to Click:** Point out the severity filter (`CRITICAL`/`HIGH`/`MEDIUM`/`LOW`/`INFO` mapped to `CRITICAL`/`MAJOR`/`MINOR`/`ADVISORY`) and review action controls (`ACKNOWLEDGED`, `ACCEPTED_OVERRIDE`, `DISMISSED`, `RESOLVED` with required comment) on `/validations` or `/cross-doc`, then return to `/review` to show the `Observations` and `Audit Logs` tabs. *(Avoid mutating live Preview rows unless intentionally demonstrating a test comment.)*
- **What Evaluator Sees:** Review statuses, append-only audit log entries (`37` existing `audit_logs` rows), and structured engineer observations.
- **What to Say:**  
  *"Every finding supports severity filtering and audited human-in-the-loop decisions—acknowledged, accepted override, dismissed, or resolved—persisted to append-only review tables and audit logs."*
- **Fallback:** Show `docs/TECHNICAL_DOCUMENTATION.md` Section 14.

---

## Step 7: PDF & Excel Report Download + Closing (5:15 – 6:00 | ~45s)
- **What to Click:** On `/projects/81cac681-a30f-440d-8330-443059aa49e8/review`, click **Export PDF** (`/api/projects/.../export/pdf`) and **Export Excel** (`/api/projects/.../export/xlsx`).
- **What Evaluator Sees:** Instant download of the 7-page PDF report and 7-sheet Excel workbook (with mandatory engineering disclosures and formula-escaped cells).
- **What to Say:**  
  *"Finally, reviewers can export a 7-page PDF summary and a 7-sheet Excel audit workbook directly from Turso. To be transparent about current prototype boundaries: IRC:SP:84 and MoRTH rules remain unverified placeholders until official thresholds are loaded, PDF content isn't yet cross-checked in cross-doc, and all findings require qualified NHAI engineer review. Thank you."*
- **Fallback:** Open pre-verified `samples/nhai-dpr-report-NHAI-NH753B-2026-V01.pdf` (`22,101` bytes) and `samples/nhai-dpr-report-NHAI-NH753B-2026-V01.xlsx` (`65,847` bytes) locally.
