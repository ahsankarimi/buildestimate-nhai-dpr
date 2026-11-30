import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { formatZodErrors, jsonError } from "@/lib/api-response";
import { handleDocumentApiError } from "@/modules/documents/http-errors";
import { documentOwnershipQuerySchema } from "@/modules/documents/schemas";
import { getDocumentFileBuffer } from "@/modules/documents/service";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ documentId: string }> }
) {
  const { documentId } = await context.params;
  const url = new URL(request.url);
  const parsedQuery = documentOwnershipQuerySchema.safeParse({
    projectId: url.searchParams.get("projectId") ?? undefined,
  });

  if (!parsedQuery.success) {
    return jsonError(
      "Invalid query parameters.",
      400,
      formatZodErrors(parsedQuery.error)
    );
  }

  const download = url.searchParams.get("download") === "1";

  try {
    const { document, buffer } = await getDocumentFileBuffer(
      documentId,
      parsedQuery.data
    );

    const safeDispositionName = document.fileName.replace(/["\\\r\n]/g, "_");
    const dispositionType = download ? "attachment" : "inline";

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(buffer.byteLength),
        "Content-Disposition": `${dispositionType}; filename="${safeDispositionName}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    return handleDocumentApiError(error, "Failed to stream PDF document.");
  }
}
