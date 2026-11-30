import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

// Valid 1x1 transparent PNG bytes for creating genuine image-only scanned PDF pages.
const ONE_BY_ONE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

export async function createDigitalTextPdf(options?: {
  title?: string;
  author?: string;
  bodyText?: string;
}): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(options?.title ?? "NHAI NH-44 Main DPR Report");
  doc.setAuthor(options?.author ?? "NHAI Technical Cell");
  doc.setProducer("BuildEstimate Test Fixture Generator");

  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);

  page.drawText("CHAPTER 1: EXECUTIVE SUMMARY", {
    x: 50,
    y: 780,
    size: 16,
    font,
    color: rgb(0, 0, 0),
  });
  page.drawText(
    options?.bodyText ??
      "Four-laning of NH-44 corridor section from Km 12.000 to Km 54.500 in Haryana under HAM mode.",
    {
      x: 50,
      y: 740,
      size: 11,
      font,
      color: rgb(0, 0, 0),
    }
  );

  return Buffer.from(await doc.save());
}

export async function createMultiPagePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle("NHAI Multi-Page DPR Package");
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const page1 = doc.addPage([595, 842]);
  page1.drawText("Section 1: Project Scope", { x: 50, y: 780, size: 14, font });
  page1.drawText("Total design length is 48.50 km on NH-44.", {
    x: 50,
    y: 745,
    size: 11,
    font,
  });

  const page2 = doc.addPage([595, 842]);
  page2.drawText("Section 2: Pavement Design", {
    x: 50,
    y: 780,
    size: 14,
    font,
  });
  page2.drawText("Design traffic is 45 MSA per IRC:37-2018 guidelines.", {
    x: 50,
    y: 745,
    size: 11,
    font,
  });

  // Distinct A3 landscape page dimensions to verify per-page viewport extraction.
  const page3 = doc.addPage([1190, 842]);
  page3.drawText("Annexure A: Alignment Key Plan", {
    x: 60,
    y: 780,
    size: 14,
    font,
  });
  page3.drawText("Major bridge across Yamuna tributary at Ch 24+300.", {
    x: 60,
    y: 745,
    size: 11,
    font,
  });

  return Buffer.from(await doc.save());
}

export async function createTablePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle("NHAI BOQ Abstract Table");
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);

  page.drawText("BOQ SUMMARY SCHEDULE", { x: 50, y: 740, size: 14, font });

  const tableRows = [
    ["Item No", "MoRTH Clause", "Description", "Unit", "Quantity"],
    ["1.01", "301.1", "Clearing and Grubbing", "Ha", "125.50"],
    ["2.04", "305.2", "Embankment Construction", "Cum", "450000"],
    ["4.01", "507.1", "Bituminous Concrete", "Cum", "32400"],
  ];

  const xPositions = [50, 120, 220, 410, 480];
  let y = 690;

  for (const row of tableRows) {
    row.forEach((cell, colIndex) => {
      page.drawText(cell, {
        x: xPositions[colIndex],
        y,
        size: 10,
        font,
      });
    });
    y -= 24;
  }

  return Buffer.from(await doc.save());
}

export async function createScannedImagePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle("Scanned GAD Drawing");
  const page = doc.addPage([595, 842]);
  const pngBytes = Buffer.from(ONE_BY_ONE_PNG_BASE64, "base64");
  const embedded = await doc.embedPng(pngBytes);

  page.drawImage(embedded, {
    x: 40,
    y: 120,
    width: 500,
    height: 600,
  });

  return Buffer.from(await doc.save());
}

export async function createMixedDigitalAndScannedPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const page1 = doc.addPage([595, 842]);
  page1.drawText("Chapter 1: Digital Cover Note", {
    x: 50,
    y: 780,
    size: 14,
    font,
  });
  page1.drawText("This page contains selectable digital text for NHAI DPR.", {
    x: 50,
    y: 745,
    size: 11,
    font,
  });

  const page2 = doc.addPage([595, 842]);
  const pngBytes = Buffer.from(ONE_BY_ONE_PNG_BASE64, "base64");
  const embedded = await doc.embedPng(pngBytes);
  page2.drawImage(embedded, {
    x: 50,
    y: 150,
    width: 480,
    height: 550,
  });

  return Buffer.from(await doc.save());
}

export function createCorruptedPdfWithHeaderAndEof(): Buffer {
  return Buffer.from(
    "%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 999 0 R >>\nendobj\nxref\ncorrupted-xref-table\n%%EOF\n",
    "latin1"
  );
}

export function createTruncatedCorruptedPdf(): Buffer {
  return Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog", "latin1");
}

export function createEmptyBuffer(): Buffer {
  return Buffer.alloc(0);
}

export function createInvalidFileTypeBuffer(): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from("NOT_A_PDF_DOCUMENT"),
  ]);
}

export function createOversizedPdfBuffer(limitBytes: number): Buffer {
  const header = Buffer.from("%PDF-1.7\n% oversized test fixture\n", "latin1");
  const trailer = Buffer.from("\n%%EOF\n", "latin1");
  const paddingSize = limitBytes - header.byteLength - trailer.byteLength + 1024;
  const padding = Buffer.alloc(Math.max(1024, paddingSize), 0x20);
  return Buffer.concat([header, padding, trailer]);
}

export async function createMultiPageBoqPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle("NHAI Multi-Page BOQ Schedule");
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const page1 = doc.addPage([700, 842]);
  page1.drawText("BILL OF QUANTITIES - EARTHWORK & SUBGRADE", {
    x: 40,
    y: 780,
    size: 13,
    font,
  });

  const p1Rows = [
    ["Item", "MoRTH", "Description", "Unit", "Quantity", "Rate"],
    ["1.01", "301.1", "Clearing & Grubbing", "Ha", "125.50", "45200.00"],
    ["2.01", "305.1", "Roadway Excavation", "Cum", "184250.25", "245.50"],
    ["2.02", "305.3", "Subgrade Compaction", "Cum", "96400.00", "410.00"],
  ];
  const xs = [40, 95, 165, 360, 425, 520];
  let y = 735;
  for (const row of p1Rows) {
    row.forEach((cell, idx) =>
      page1.drawText(cell, { x: xs[idx], y, size: 10, font })
    );
    y -= 24;
  }

  const page2 = doc.addPage([700, 842]);
  page2.drawText("BILL OF QUANTITIES - PAVEMENT & STRUCTURES", {
    x: 40,
    y: 780,
    size: 13,
    font,
  });

  const p2Rows = [
    ["Item", "MoRTH", "Description", "Unit", "Quantity", "Rate"],
    ["3.01", "401.1", "Granular Sub-Base", "Cum", "78500.75", "1680.00"],
    ["4.01", "507.1", "Bituminous Concrete", "Cum", "32400.00", "7450.25"],
    ["5.02", "1700", "RCC M35 Grade", "Cum", "4850.50", "8920.00"],
  ];
  y = 735;
  for (const row of p2Rows) {
    row.forEach((cell, idx) =>
      page2.drawText(cell, { x: xs[idx], y, size: 10, font })
    );
    y -= 24;
  }

  return Buffer.from(await doc.save());
}
