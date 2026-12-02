# Deployment Readiness & Known Limitations

## 1. Local Offline Demo (Ready)
- Tested against SQLite (`file:`) with pre-ingested NH-753B data (`11/11` PDFs `PARSED`, `650` pages, `1,068,639` XLSX rows, `39` PPTX slides, `569` KMZ placemarks, `131` validation findings, `34` cross-document findings).
- Build locally with `npx next build --webpack` and run with `npm run start` (or `npm run dev`).

## 2. Vercel & Cloud Deployment Requirements (Not Yet Ready)
1. **Remote Database:** Local `file:` SQLite does not persist on Vercel serverless. Provision a remote `libsql://` (Turso) database, set `DATABASE_URL` + `DATABASE_AUTH_TOKEN`, and seed/migrate schema (verify `1,068,639` `xlsx_sheet_rows` against Turso plan quotas).
2. **Authentication & Protection:** All API routes currently run without session auth/RBAC (`"unauthenticated-local-demo"`). Enable **Vercel Deployment Protection** for previews or implement authentication/RBAC before public hosting.
3. **File Storage & Serverless Limits:** `./storage/` and `./data/` are gitignored and unavailable on Vercel. Pre-ingested DB dashboards and PDF/Excel exports work from Turso alone, while live `>4.5 MB` PDF uploads, `/api/documents/[documentId]/file`, and dataset re-scans require external object storage (Vercel Blob / S3).
4. **Bundle Tracing & Node Version:** Set Vercel Node.js version to `22.x` or `24.x` (`>=20.12.0`). Consider adding `/*turbopackIgnore: true*/` to `src/modules/datasets/scanner.ts` (4 non-fatal Turbopack tracing warnings) before production serverless bundling.

## 3. Engineering & Runtime Limitations
- **OCR Binaries:** `tesseract` and `pdftoppm` are optional host dependencies; when absent, scanned pages record `OCR_UNAVAILABLE` (`NEEDS_REVIEW`).
- **AI Quota:** Live Gemini extraction requires a paid `GEMINI_API_KEY` tier; free-tier quota limits trigger the `429` circuit breaker.
- **Non-Certification Disclosure:** Reports flag anomalies for engineer review and do not certify IRC/MoRTH compliance.
