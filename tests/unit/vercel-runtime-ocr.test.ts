import { NextRequest } from "next/server";
import { afterEach, describe, expect, it } from "vitest";
import * as extractRoute from "@/app/api/documents/[documentId]/extract/route";
import * as processRoute from "@/app/api/documents/[documentId]/process/route";
import { GET as healthGet } from "@/app/api/health/route";
import * as crossDocRunRoute from "@/app/api/projects/[projectId]/cross-doc/run/route";
import * as exportPdfRoute from "@/app/api/projects/[projectId]/export/pdf/route";
import * as exportXlsxRoute from "@/app/api/projects/[projectId]/export/xlsx/route";
import * as validateRoute from "@/app/api/projects/[projectId]/validate/route";
import {
  isServerlessRuntime,
  TesseractCliOcrAdapter,
} from "@/modules/documents/ocr/adapter";

describe("Phase 2V — Vercel Runtime, Route Constraints & OCR Safeguards", () => {
  const envBackup = { ...process.env };

  afterEach(() => {
    process.env = { ...envBackup };
  });

  it("detects Vercel and Lambda serverless runtimes", () => {
    expect(isServerlessRuntime({})).toBe(false);
    expect(isServerlessRuntime({ VERCEL: "1" })).toBe(true);
    expect(
      isServerlessRuntime({ AWS_LAMBDA_FUNCTION_NAME: "fn-123" })
    ).toBe(true);
  });

  it("disables local tesseract/pdftoppm binary execution in serverless runtime", async () => {
    const autoAdapter = new TesseractCliOcrAdapter({
      provider: "auto",
      language: "eng",
      serverless: true,
    });
    const autoAvail = await autoAdapter.getAvailability();
    expect(autoAvail.available).toBe(false);
    expect(autoAvail.provider).toBe("disabled");
    expect(autoAvail.reason).toMatch(/serverless/i);

    const cliAdapter = new TesseractCliOcrAdapter({
      provider: "tesseract-cli",
      language: "eng",
      serverless: true,
    });
    const cliAvail = await cliAdapter.getAvailability();
    expect(cliAvail.available).toBe(false);
    expect(cliAvail.reason).toMatch(/unavailable/i);

    const ocrResult = await cliAdapter.recognizePdfPage(Buffer.from("%PDF-1.7"), 1);
    expect(ocrResult.status).toBe("OCR_UNAVAILABLE");
    expect(ocrResult.text).toBeNull();
  });

  it("handles OCR_PROVIDER=disabled cleanly without attempting binary checks", async () => {
    const disabledAdapter = new TesseractCliOcrAdapter({
      provider: "disabled",
      language: "eng",
      serverless: false,
    });

    const availability = await disabledAdapter.getAvailability();
    expect(availability.available).toBe(false);
    expect(availability.provider).toBe("disabled");

    const fileResult = await disabledAdapter.recognizePdfFilePage(
      "non-existent.pdf",
      1
    );
    expect(fileResult.status).toBe("OCR_UNAVAILABLE");
  });

  it("declares maxDuration on compute-heavy API routes", () => {
    for (const routeModule of [
      processRoute,
      extractRoute,
      validateRoute,
      crossDocRunRoute,
      exportPdfRoute,
      exportXlsxRoute,
    ]) {
      expect(routeModule.maxDuration).toBe(60);
    }
  });

  it("exposes only minimal non-sensitive health status without secrets or internal error strings", async () => {
    process.env.DATABASE_URL = "libsql://missing-token.turso.io";
    delete process.env.DATABASE_AUTH_TOKEN;

    const res = await healthGet(new NextRequest("http://localhost:3000/api/health"));
    expect(res.status).toBe(503);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe("error");
    expect(typeof body.timestamp).toBe("string");
    expect(body.error).toBeUndefined();
    expect(body.service).toBeUndefined();
    expect(body.uptimeSeconds).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("turso.io");
  });
});
