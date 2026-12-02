# NH-753B DPR Review — Sample Discrepancy Highlights

**Project:** `NHAI-NH753B-2026-V01` (`81cac681-a30f-440d-8330-443059aa49e8`)  
**Generated From:** Read-only NH-753B curated dataset (`44,286` rows; exact parity with Preview Turso)  
**Accompanying Reports:**
- [nhai-dpr-report-NHAI-NH753B-2026-V01.pdf](file:///C:/Users/ahsan/Downloads/BuildEstimate-NHAI-DPR/samples/nhai-dpr-report-NHAI-NH753B-2026-V01.pdf) (`22,101` bytes, `7` pages)
- [nhai-dpr-report-NHAI-NH753B-2026-V01.xlsx](file:///C:/Users/ahsan/Downloads/BuildEstimate-NHAI-DPR/samples/nhai-dpr-report-NHAI-NH753B-2026-V01.xlsx) (`65,847` bytes, `7` worksheets)

> [!NOTE]
> All findings below are actual persisted outputs from the NH-753B DPR review dataset. `UNVERIFIED` and `NEEDS_REVIEW` items are explicitly labeled as requiring human engineer verification and do **not** represent confirmed engineering defects or statutory clearances.

---

## Representative Findings (8 Sample Cases)

### 1. Negative Quantity & Amount Flagged for Engineer Review (`DET-BOQ-003`)
- **Finding ID:** `34f0a1a1-2776-4505-bf3f-3c4f7ea22b09`
- **Finding Title:** Invalid or Negative BOQ Numeric Value — Item `Abs-SR(RE):4`: Embankment Construction with Material Obtained from Borrow Pit
- **Severity:** `CRITICAL` (`FAIL`)
- **Source Document:** `Cost Estimate - Road works (R4) (15.09.2026).xlsx`
- **Page / Table / Slide / Worksheet Reference:** Worksheet `Abs-SR(RE)`, Row `9` (`'Mes-SR(RE)'!I49` reference)
- **Extracted Evidence:** `quantity = -86398.62999999999`, `rate = 148.77`, `amount = -12853524.185099998`
- **Comparison Result:** Expected finite non-negative numbers (`>= 0`); actual `quantity=-86398.62999999999; amount=-12853524.185099998`
- **Review Status:** `PENDING_REVIEW`
- **Recommended Action:** Inspect source PDF table cell for OCR/extraction noise or negative sign error in DPR BOQ.
- **Verification Classification:** **Requires Human Review** (`ENGINEER_REVIEW_REQUIRED` — flagged for human engineer review; not a confirmed design defect)

---

### 2. Missing Required BOQ Fields (`DET-BOQ-002`)
- **Finding ID:** `f3876564-bc2c-4fbe-8457-ffe2415a7d4f`
- **Finding Title:** Missing BOQ Field(s) `[unit, quantity]` — Item `Abs-Misc:14`: Providing & Laying RCC Slab on open well
- **Severity:** `MEDIUM` (`WARNING`)
- **Source Document:** `Cost Estimate - Road works (R4) (15.09.2026).xlsx`
- **Page / Table / Slide / Worksheet Reference:** Worksheet `Abs-Misc`, Row `20`
- **Extracted Evidence:** `unit = null`, `rawQuantity = null`, `rawRate = "900"`, `rawAmount = "0"`
- **Comparison Result:** Expected complete `Unit`, `Quantity`, `Rate`, and `Amount`; actual `Missing: unit, quantity` (`Quantity × Rate` verification cannot complete)
- **Review Status:** `PENDING_REVIEW`
- **Recommended Action:** Verify missing `unit`, `quantity` in `Cost Estimate - Road works (R4) (15.09.2026).xlsx` (`Abs-Misc` row `20`).
- **Verification Classification:** **Requires Human Review** (`MISSING_SOURCE_INFORMATION`)

---

### 3. Unrecognized BOQ Unit Literal `"0"` (`DET-BOQ-004`)
- **Finding ID:** *(see `BOQ Findings` sheet in `nhai-dpr-report-NHAI-NH753B-2026-V01.xlsx`, `Abs-Bus Bay` Row `8`)*
- **Finding Title:** Unrecognized / Invalid BOQ Unit — Item `Abs-Bus Bay`: Providing Bus Shelter with Marking
- **Severity:** `MEDIUM` (`WARNING`)
- **Source Document:** `Cost Estimate - Road works (R4) (15.09.2026).xlsx`
- **Page / Table / Slide / Worksheet Reference:** Worksheet `Abs-Bus Bay`, Row `8`
- **Extracted Evidence:** `unit = "0"` (`actualValue: "0"`, item `"Providing Bus Shelter with Marking"`)
- **Comparison Result:** Expected a valid canonical engineering unit (`Nos`, `cum`, `sqm`, etc.); actual literal `"0"`
- **Review Status:** `PENDING_REVIEW`
- **Recommended Action:** Confirm whether unit abbreviation reflects a typo or specialized item unit.
- **Verification Classification:** **Deterministic Defect Flag / Requires Human Confirmation** (`LIKELY_VALID_SOURCE_DEFECT`)

---

### 4. Partial BOQ Grand Total Scope Disclosure (`DET-BOQ-005`)
- **Finding ID:** `d8f81c02-34bc-4f76-950e-0d4eb6da96af`
- **Finding Title:** BOQ Grand Total Row Not Found (Needs Review)
- **Severity:** `INFO` (`NEEDS_REVIEW`)
- **Source Document:** `Cost Estimate - Road works (R4) (15.09.2026).xlsx`
- **Page / Table / Slide / Worksheet Reference:** Visible `Abs-*` / `ABS *` sheets (`106` line items, anchored at `Abs-MCW(RE)` Row `6`; `12` of `17` `RECAP (HAM)` sub-estimates covered)
- **Extracted Evidence:** Computed sum of `106` BOQ line items = `₹5,72,07,36,665.54` (`572.07 Cr.`)
- **Comparison Result:** Expected extracted BOQ Grand Total row or project total cost fact; actual `Computed sum ₹5,72,07,36,665.54 (no comparison target)`
- **Review Status:** `PENDING_REVIEW`
- **Recommended Action:** Upload or extract the BOQ Grand Summary page to verify total summation.
- **Verification Classification:** **Requires Human Review — Insufficient Evidence / Partial Scope** (`INSUFFICIENT_EVIDENCE_PARTIAL_SCOPE`)

---

### 5. Verified Technical Schedule Ordering (`DET-SCH-001`)
- **Finding ID:** `6a20a8de-c1a8-4bdd-adb6-db76b95d3a9c`
- **Finding Title:** Schedule Start/End Ordering Verified — OD Near Sagbara Survey
- **Severity:** `INFO` (`PASS`)
- **Source Document:** `NH 753B Draft DPR (Main Report)-R1.pdf`
- **Page / Table / Slide / Worksheet Reference:** Page `15`
- **Extracted Evidence:** `startInfo = "2026-04-21"`, `endInfo = "2026-04-21"`, `spanDays = 0` (duration field omitted)
- **Comparison Result:** Expected `End >= Start`; actual `2026-04-21 -> 2026-04-21` (`difference = 0`)
- **Review Status:** `PENDING_REVIEW`
- **Recommended Action:** None (deterministic date ordering verified; duration field omitted)
- **Verification Classification:** **Verified Deterministic Pass** (`VERIFIED_PASS`)

---

### 6. Stray Presentation Template Artifact Detected Across Documents (`XDOC-META-001`)
- **Finding ID:** `3351529b-ab71-49c8-b571-5bacb3520b1a`
- **Finding Title:** Potential stray template artifact detected: `NH-154` in `PATSC PPT (NH-753B) Netrang-Sagbara (R02).pptx` Slide 1 (`Rectangle 3`)
- **Severity:** `HIGH` (`POTENTIAL_DISCREPANCY`, `NEEDS_REVIEW`)
- **Source Document:** `PATSC PPT (NH-753B) Netrang-Sagbara (R02).pptx`
- **Page / Table / Slide / Worksheet Reference:** Slide `1`, Shape `Rectangle 3` (`pptx_extracted_items`)
- **Extracted Evidence:** `"4-L+PS of Bijni to Mandi section from existing Km 202.815 to Km 208.000 of NH-20 (New NH-154) (Design Length 5.357 Km) including construction of Twin Tube Tunnel for a length of 3.500 Km"`
- **Comparison Result:** Expected `NH-753B` (primary DPR artifact consensus); actual `NH-154` / `NH-20`
- **Review Status:** `PENDING_REVIEW`
- **Recommended Action:** Verify whether this text is a leftover presentation template artifact.
- **Verification Classification:** **Requires Human Review** (`NEEDS_REVIEW`)

---

### 7. Cross-Document BOQ Total Comparison (`XDOC-BOQ-001`)
- **Finding ID:** `039a6cb3-80c6-4133-9f95-37f4c8fbe723`
- **Finding Title:** BOQ cross-check within tolerance (`boq-tot-b`, `NEEDS_REVIEW`): `(B) Total Estimated Civil Construction Cost with GST (A+i):`
- **Severity:** `INFORMATIONAL` (`UNVERIFIED_ENGINEERING_RULE`, `NEEDS_REVIEW`)
- **Source Documents:** `Cost Estimate - Road works (R4) (15.09.2026).xlsx` & `PATSC PPT (NH-753B) Netrang-Sagbara (R02).pptx`
- **Page / Table / Slide / Worksheet Reference:** XLSX `RECAP (HAM)` Row `31`, Cell `D31` vs. PPTX Slide `26`, Table `0`, Row `7` (`Table 1`)
- **Extracted Evidence:** XLSX `991.6168564952518` Cr. vs. PPTX `991.62` Cr.
- **Comparison Result:** Expected `991.6169 Cr.`; actual `991.62 Cr.`; difference `0.0031 Cr. (0.000%)` within `0.50%` application comparison tolerance (NOT an engineering standard)
- **Review Status:** `PENDING_REVIEW`
- **Recommended Action:** Verify against authoritative Schedule B PDF once ingested.
- **Verification Classification:** **Unverified / Requires Human Review** (`UNVERIFIED_ENGINEERING_RULE`, `NEEDS_REVIEW` due to un-ingested Schedule B PDF)

---

### 8. Cross-Document Corridor Length & Partial HCR Coverage (`XDOC-CH-001`)
- **Finding ID:** `c001b07a-1a40-41ba-ad5d-d0b48d4e7c7e`
- **Finding Title:** DPR corridor length cross-check (`PARTIAL` HCR coverage): PPTX `N/A km` vs. HCR `56.23 km`
- **Severity:** `INFORMATIONAL` (`EXTRACTION_UNCERTAINTY`, `NEEDS_REVIEW`)
- **Source Documents:** `Curve Reports NH-753B.xlsx` & `PATSC PPT (NH-753B) Netrang-Sagbara (R02).pptx`
- **Page / Table / Slide / Worksheet Reference:** XLSX `HCR ` Sheet Row `5` (`J5`: `116+670.00m`) to Row `347` (`K347`: `172+898.01m`, `PARTIAL` `2000/1047800` rows scanned)
- **Extracted Evidence:** Start station `116+670.00m`, observed end station `172+898.01m` (`56.22801 km`); PPTX corridor length `N/A`
- **Comparison Result:** PPTX reports `N/A km` vs. XLSX `HCR` observed span `56.22801 km`; complete-scope `PASS/FAIL` withheld due to partial HCR scan and missing Schedule A / Plan & Profile PDFs
- **Review Status:** `PENDING_REVIEW`
- **Recommended Action:** Ingest Schedule A and Plan & Profile PDFs for authoritative chainage verification.
- **Verification Classification:** **Unverified / Requires Human Review** (`EXTRACTION_UNCERTAINTY`, `NEEDS_REVIEW`)
