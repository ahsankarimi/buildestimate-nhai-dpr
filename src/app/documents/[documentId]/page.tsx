import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { DocumentViewerClient } from "@/components/documents/DocumentViewerClient";
import { getEnv } from "@/lib/env";
import {
  isAllowedPublicProjectId,
  isPublicInteractiveDemoActive,
  isRequestAuthenticatedSession,
} from "@/lib/public-demo";
import {
  DocumentNotFoundError,
  getDocumentPages,
} from "@/modules/documents/service";

async function DocumentViewerLoader({
  params,
  searchParams,
}: {
  params: Promise<{ documentId: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  await connection();
  const { documentId } = await params;
  const resolvedSearch = await searchParams;
  const parsedPage = resolvedSearch.page ? Number(resolvedSearch.page) : undefined;
  const initialPageNumber =
    parsedPage && Number.isInteger(parsedPage) && parsedPage > 0
      ? parsedPage
      : undefined;

  let result: Awaited<ReturnType<typeof getDocumentPages>>;
  try {
    result = await getDocumentPages(documentId, {
      limit: 200,
      offset: 0,
    });
  } catch (error) {
    if (error instanceof DocumentNotFoundError) {
      notFound();
    }
    throw error;
  }

  const env = getEnv();
  if (
    isPublicInteractiveDemoActive(env) &&
    !(await isRequestAuthenticatedSession()) &&
    !isAllowedPublicProjectId(result.document.projectId, env)
  ) {
    notFound();
  }

  return (
    <DocumentViewerClient
      initialDocument={result.document}
      initialPages={result.pages}
      initialPageNumber={initialPageNumber}
    />
  );
}

function ViewerFallback() {
  return (
    <div className="min-h-screen bg-slate-50 p-6 sm:p-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <div className="h-28 animate-pulse rounded-2xl bg-slate-200/70" />
        <div className="h-96 animate-pulse rounded-2xl bg-slate-200/70" />
      </div>
    </div>
  );
}

export default function DocumentViewerPage({
  params,
  searchParams,
}: {
  params: Promise<{ documentId: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  return (
    <Suspense fallback={<ViewerFallback />}>
      <DocumentViewerLoader params={params} searchParams={searchParams} />
    </Suspense>
  );
}
