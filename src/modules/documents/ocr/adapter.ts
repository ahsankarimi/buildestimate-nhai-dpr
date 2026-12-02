import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { OcrStatus } from "@/db/schema/documents";
import { getEnv } from "@/lib/env";

const execFileAsync = promisify(execFile);

export interface OcrAvailability {
  available: boolean;
  provider: string;
  language: string;
  reason?: string;
}

export interface OcrPageResult {
  status: Extract<
    OcrStatus,
    "OCR_COMPLETED" | "OCR_UNAVAILABLE" | "OCR_FAILED" | "OCR_REQUIRED"
  >;
  language: string;
  text: string | null;
  confidence: number | null;
  error: string | null;
}

export interface OcrAdapter {
  getAvailability(): Promise<OcrAvailability>;
  recognizePdfPage(
    pdfBuffer: Buffer,
    pageNumber: number
  ): Promise<OcrPageResult>;
  recognizePdfFilePage?(
    pdfFilePath: string,
    pageNumber: number
  ): Promise<OcrPageResult>;
}

async function commandExists(
  binary: string,
  args: string[]
): Promise<boolean> {
  try {
    await execFileAsync(binary, args, { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

function parseTesseractTsv(tsv: string): {
  text: string;
  confidence: number | null;
} {
  const lines = tsv.split(/\r?\n/).slice(1);
  const words: string[] = [];
  const confidences: number[] = [];

  for (const line of lines) {
    if (!line.trim()) continue;
    const cols = line.split("\t");
    if (cols.length < 12) continue;

    const conf = Number(cols[10]);
    const text = cols[11]?.trim() ?? "";

    if (text.length > 0) {
      words.push(text);
      if (Number.isFinite(conf) && conf >= 0) {
        confidences.push(conf);
      }
    }
  }

  const avgConfidence =
    confidences.length > 0
      ? Number(
          (
            confidences.reduce((sum, val) => sum + val, 0) /
            confidences.length /
            100
          ).toFixed(3)
        )
      : null;

  return {
    text: words.join(" ").trim(),
    confidence: avgConfidence,
  };
}

export function isServerlessRuntime(
  env: Record<string, string | undefined> = process.env
): boolean {
  return Boolean(env.VERCEL || env.AWS_LAMBDA_FUNCTION_NAME);
}

export class TesseractCliOcrAdapter implements OcrAdapter {
  private readonly provider: "auto" | "tesseract-cli" | "disabled";
  private readonly language: string;
  private readonly serverless: boolean;
  private cachedAvailability?: OcrAvailability;

  constructor(options?: {
    provider?: "auto" | "tesseract-cli" | "disabled";
    language?: string;
    serverless?: boolean;
  }) {
    const env = options?.provider && options?.language ? null : getEnv();
    this.provider = options?.provider ?? env!.OCR_PROVIDER;
    this.language = options?.language ?? env!.OCR_LANGUAGE;
    this.serverless = options?.serverless ?? isServerlessRuntime();
  }

  async getAvailability(): Promise<OcrAvailability> {
    if (this.cachedAvailability) {
      return this.cachedAvailability;
    }

    if (this.provider === "disabled") {
      this.cachedAvailability = {
        available: false,
        provider: "disabled",
        language: this.language,
        reason: "OCR is disabled via OCR_PROVIDER=disabled.",
      };
      return this.cachedAvailability;
    }

    if (this.serverless) {
      this.cachedAvailability = {
        available: false,
        provider: this.provider === "tesseract-cli" ? "tesseract-cli" : "disabled",
        language: this.language,
        reason:
          this.provider === "tesseract-cli"
            ? "OCR_PROVIDER=tesseract-cli is unavailable in serverless runtime because local tesseract and pdftoppm binaries are not present."
            : "Local Tesseract/Poppler OCR binaries are unavailable in serverless runtime. Set OCR_PROVIDER=disabled or configure an external OCR worker.",
      };
      return this.cachedAvailability;
    }

    const [hasTesseract, hasPdftoppm] = await Promise.all([
      commandExists("tesseract", ["--version"]),
      commandExists("pdftoppm", ["-v"]),
    ]);

    if (!hasTesseract || !hasPdftoppm) {
      const missing: string[] = [];
      if (!hasTesseract) missing.push("tesseract");
      if (!hasPdftoppm) missing.push("pdftoppm (Poppler)");

      this.cachedAvailability = {
        available: false,
        provider: "tesseract-cli",
        language: this.language,
        reason: `OCR binaries unavailable on host PATH: missing ${missing.join(
          " and "
        )}. Install Tesseract OCR and Poppler utils to enable scanned-page OCR.`,
      };
      return this.cachedAvailability;
    }

    this.cachedAvailability = {
      available: true,
      provider: "tesseract-cli",
      language: this.language,
    };
    return this.cachedAvailability;
  }

  private async runTesseractOnPdfFile(
    inputPdfPath: string,
    pageNumber: number,
    workDir: string
  ): Promise<OcrPageResult> {
    const outputPrefix = path.join(/*turbopackIgnore: true*/ workDir, "page");

    await execFileAsync(
      "pdftoppm",
      [
        "-png",
        "-r",
        "200",
        "-f",
        String(pageNumber),
        "-l",
        String(pageNumber),
        "-singlefile",
        inputPdfPath,
        outputPrefix,
      ],
      { timeout: 30_000 }
    );

    const files = await readdir(/*turbopackIgnore: true*/ workDir);
    const renderedPng = files.find((file) => file.endsWith(".png"));
    if (!renderedPng) {
      return {
        status: "OCR_FAILED",
        language: this.language,
        text: null,
        confidence: null,
        error: `pdftoppm did not emit a PNG image for page ${pageNumber}.`,
      };
    }

    const { stdout } = await execFileAsync(
      "tesseract",
      [
        path.join(/*turbopackIgnore: true*/ workDir, renderedPng),
        "stdout",
        "-l",
        this.language,
        "--psm",
        "6",
        "tsv",
      ],
      { timeout: 30_000, maxBuffer: 10 * 1024 * 1024 }
    );

    const parsed = parseTesseractTsv(stdout);
    return {
      status: "OCR_COMPLETED",
      language: this.language,
      text: parsed.text.length > 0 ? parsed.text : null,
      confidence: parsed.confidence,
      error: null,
    };
  }

  async recognizePdfFilePage(
    pdfFilePath: string,
    pageNumber: number
  ): Promise<OcrPageResult> {
    const availability = await this.getAvailability();

    if (!availability.available) {
      return {
        status: "OCR_UNAVAILABLE",
        language: this.language,
        text: null,
        confidence: null,
        error:
          availability.reason ??
          "OCR engine unavailable on host; page queued for OCR.",
      };
    }

    let workDir: string | null = null;
    try {
      workDir = await mkdtemp(path.join(os.tmpdir(), "nhai-dpr-ocr-"));
      return await this.runTesseractOnPdfFile(pdfFilePath, pageNumber, workDir);
    } catch (error) {
      return {
        status: "OCR_FAILED",
        language: this.language,
        text: null,
        confidence: null,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      if (workDir) {
        await rm(workDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  async recognizePdfPage(
    pdfBuffer: Buffer,
    pageNumber: number
  ): Promise<OcrPageResult> {
    const availability = await this.getAvailability();

    if (!availability.available) {
      return {
        status: "OCR_UNAVAILABLE",
        language: this.language,
        text: null,
        confidence: null,
        error:
          availability.reason ??
          "OCR engine unavailable on host; page queued for OCR.",
      };
    }

    let workDir: string | null = null;
    try {
      workDir = await mkdtemp(path.join(os.tmpdir(), "nhai-dpr-ocr-"));
      const inputPdf = path.join(workDir, "input.pdf");
      await writeFile(inputPdf, pdfBuffer);
      return await this.runTesseractOnPdfFile(inputPdf, pageNumber, workDir);
    } catch (error) {
      return {
        status: "OCR_FAILED",
        language: this.language,
        text: null,
        confidence: null,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      if (workDir) {
        await rm(workDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }
}

export function createDefaultOcrAdapter(): OcrAdapter {
  return new TesseractCliOcrAdapter();
}
