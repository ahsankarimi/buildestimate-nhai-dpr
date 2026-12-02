# Public Interactive Demo Implementation Report (Option 2)

**Status:** Implemented & Tested Locally (Awaiting Explicit Approval Before GitHub Push, Vercel Env Change, or Deployment)  
**Canonical Showcase Project ID (Immutable for Public):** `81cac681-a30f-440d-8330-443059aa49e8` (`NHAI-NH753B-2026-V01`)  
**Shared Disposable Sandbox Project ID:** `d0000000-0000-4000-8000-000000000002` (`NHAI-DEMO-SANDBOX-01`)

---

## 1. Architecture & Fail-Closed Guard

- **Deployment Gate (`src/lib/public-demo.ts` `isPublicInteractiveDemoActive`):**
  - Enabled **only** when `PUBLIC_INTERACTIVE_DEMO === true` AND `VERCEL_ENV !== "production"` (and when `NODE_ENV === "production"`, strictly requires `VERCEL_ENV === "preview"`).
  - **Production never permits public access** even if `PUBLIC_INTERACTIVE_DEMO` were misconfigured.
- **UI Experience (`src/components/demo/PublicDemoBanner.tsx` in `src/app/layout.tsx`, `src/app/page.tsx`):**
  - Displays a prominent NHAI Hackathon Preview banner with quick-switch buttons (**Explore NH-753B Showcase** / **Try Interactive Sandbox**), explicit warning (`"Shared Temporary Sandbox — changes are visible to other demo visitors and may be reset"`), honest notice that PDF upload/download/OCR/Gemini extraction are disabled, **Reviewer Sign In**, and an **Admin Reset Sandbox** button visible only to authenticated reviewers.

---

## 2. Database Initialization & Project-Scope Enforcement

- **Idempotent Sandbox Seeding (`src/modules/demo-sandbox/service.ts` `ensureSandboxInitialized`):**
  - Creates self-contained synthetic baseline rows strictly under `d0000000-0000-4000-8000-000000000002` (`projects`, `documents`, `pages`, `extraction_jobs`, `extraction_results`, `evidence_references`, `extracted_facts`, `extracted_boq_items`, `extracted_structures`, `extracted_schedules`, `dataset_manifests`, `dataset_manifest_files`, `xlsx_workbooks`, `xlsx_worksheets`, `xlsx_sheet_rows`, `pptx_presentations`, `pptx_slides`, `pptx_extracted_items`, `pptx_tables`, `observations`) using `onConflictDoNothing()`, then runs deterministic validation and cross-document audit.
  - Never copies from or modifies `81cac681-a30f-440d-8330-443059aa49e8`.
- **Server-Side IDOR & Scope Enforcement (`src/proxy.ts` + `enforcePublicProjectScope`):**
  - `GET /api/projects` and `src/app/page.tsx` filter visible projects strictly to `[canonicalProjectId, sandboxProjectId]` for unauthenticated visitors.
  - `src/app/documents/[documentId]/page.tsx` returns `404` if a document belongs to any other project.
  - Non-`[projectId]` API routes (`findings/[findingId]`, `findings/[findingId]/review`, `extractions/results/[resultId]`, `extractions/results/[resultId]/review`, `extractions/jobs/[jobId]`, `validations/jobs/[jobId]`, `datasets/[datasetId]`, `documents/[documentId]`, `pages`, `extract`) verify the target DB record's `projectId` server-side before reading (`canonical | sandbox`) or mutating (`sandbox` only, `403` on canonical/other).

---

## 3. Public Allowlist vs. Protected Endpoints

- **Public `GET`/`HEAD` Pages:** `/`, `/login`, `/documents/[documentId]`, and `/projects/[projectId](/review|/validations|/cross-doc|/datasets|/extractions|/xlsx|/pptx|/kmz)` for `canonicalProjectId` and `sandboxProjectId` only (`403` on other projects).
- **Public `GET`/`HEAD` APIs (Rate-limited: `180/60s` reads, `15/5m` exports):** `/api/health`, `/api/demo/status`, `/api/projects`, `/api/validation/rules`, `/api/projects/[canonical|sandbox]/...` read routes, `/api/projects/[canonical|sandbox]/export/pdf` & `/export/xlsx`, and scoped non-`[projectId]` `GET` routes.
- **Public Sandbox-Only `POST`/`PATCH` APIs (Rate-limited: `10/5m` runs, `30/5m` writes; `403` on canonical NH-753B or other projects):**
  - `POST /api/projects/[sandboxId]/validate`, `POST /api/projects/[sandboxId]/cross-doc/run`
  - `PATCH /api/findings/[findingId]/review`, `POST /api/projects/[sandboxId]/cross-doc/findings/[findingId]/review`, `PATCH /api/extractions/results/[resultId]/review`
  - `POST /api/projects/[sandboxId]/observations`, `PATCH /api/projects/[sandboxId]/observations/[observationId]`
- **Always Protected (`401` Without `nhai_dpr_demo_session`):**
  - `POST /api/demo/sandbox/reset`
  - `POST /api/projects`, `POST /api/validation/rules`, `GET /api/documents/[id]/file`, `DELETE /api/documents/[id]`
  - `POST /api/projects/[id]/documents*`, `POST /api/documents/[id]/process`, `POST /api/documents/[id]/extract`
  - `POST /api/projects/[id]/datasets/*`, `POST /api/projects/[id]/(xlsx|pptx|kmz)/*/ingest`

---

## 4. Admin-Only Reset Design (`POST /api/demo/sandbox/reset`)

- Enforces both `validateSameOriginRequest` and `isRequestAuthenticatedSession` (`401` if unauthenticated) in addition to `proxy.ts`.
- Archives prior sandbox `cross_doc_jobs` (`archived_at`) and resets `cross_doc_findings.reviewer_action = 'PENDING_REVIEW'` without deleting `cross_doc_finding_reviews` (respecting SQLite's `trg_cross_doc_finding_reviews_no_delete` trigger).
- Deletes mutable sandbox `observations`, `validation_finding_reviews`, `validation_findings`, `validation_jobs`, `extraction_review_history`, and `audit_logs`, resets `extraction_results`/`extracted_facts` review status, restores baseline sandbox observation, re-runs validation + cross-doc audit, and logs `SANDBOX_RESET` in `audit_logs`.

---

## 5. Verification & Test Results

| Check | Result |
|---|---|
| `npm run typecheck` | Passed (`exit 0`) |
| `npm run lint` | Passed (`exit 0`) |
| `npx vitest run tests/integration/public-interactive-demo.test.ts` | Passed (`7/7` tests covering all 14 mandatory security & functional scenarios) |
| Regression (`env`, `auth-security`, `storage-disabled-mode`, `api-routes`, `documents-api`, `validation-api`, `cross-doc-api-and-ui`) | Passed (`7/7` files, `28/28` tests) |

---

## 6. Remaining Limitations & Preview Environment Variables

- **Limitations:** Shared sandbox edits are visible across concurrent anonymous visitors until reset by an authenticated admin; PDF upload, raw PDF download, OCR, and Gemini extraction remain disabled (`STORAGE_PROVIDER="disabled"`, `OCR_PROVIDER="disabled"`).
- **Exact Preview-Only Env Var Needed Later (Do NOT set in Production):**
  - `PUBLIC_INTERACTIVE_DEMO="true"`
  - *(Optional; defaults already match)* `PUBLIC_CANONICAL_PROJECT_ID="81cac681-a30f-440d-8330-443059aa49e8"`, `PUBLIC_SANDBOX_PROJECT_ID="d0000000-0000-4000-8000-000000000002"`
- **Manual Verification Steps (After Future Approved Push & Preview Env Update):**
  1. Open Preview URL in an incognito browser (no login): verify banner, `NH-753B` read-only browsing, and PDF/XLSX downloads.
  2. Switch to **Try Interactive Sandbox**: run validation, run cross-doc, submit a finding review + observation.
  3. Sign in at `/login` and click **Admin Reset Sandbox** to confirm clean reset while `NH-753B` remains untouched.
