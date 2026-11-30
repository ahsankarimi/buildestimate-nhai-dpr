import type {
  XlsxWorkbookDetailDto,
  XlsxWorksheetRowsPageDto,
} from "@/modules/xlsx/ingestion-service";

export type RetryDescriptor =
  | {
      type: "rows";
      workbookId: string;
      worksheetId: string;
      page: number;
      limit: number;
      onlyErrors: boolean;
    }
  | { type: "workbook"; workbookId: string };

export interface RequestHandle {
  seq: number;
  signal: AbortSignal;
  isLatest: () => boolean;
}

export interface XlsxRequestCoordinator {
  beginWorkbookRequest: () => RequestHandle;
  beginRowsRequest: () => RequestHandle;
  invalidateAll: () => void;
  hasActiveWorkbookRequest: () => boolean;
  hasActiveRowsRequest: () => boolean;
}

export function createXlsxRequestCoordinator(): XlsxRequestCoordinator {
  let workbookSeq = 0;
  let rowsSeq = 0;
  let workbookController: AbortController | null = null;
  let rowsController: AbortController | null = null;

  return {
    beginWorkbookRequest() {
      workbookController?.abort();
      rowsController?.abort();
      rowsController = null;
      workbookSeq += 1;
      rowsSeq += 1;
      const seq = workbookSeq;
      const controller = new AbortController();
      workbookController = controller;
      return {
        seq,
        signal: controller.signal,
        isLatest: () => seq === workbookSeq,
      };
    },
    beginRowsRequest() {
      rowsController?.abort();
      rowsSeq += 1;
      const seq = rowsSeq;
      const wbSeqAtStart = workbookSeq;
      const controller = new AbortController();
      rowsController = controller;
      return {
        seq,
        signal: controller.signal,
        isLatest: () => seq === rowsSeq && wbSeqAtStart === workbookSeq,
      };
    },
    invalidateAll() {
      workbookController?.abort();
      rowsController?.abort();
      workbookController = null;
      rowsController = null;
      workbookSeq += 1;
      rowsSeq += 1;
    },
    hasActiveWorkbookRequest() {
      return workbookController !== null && !workbookController.signal.aborted;
    },
    hasActiveRowsRequest() {
      return rowsController !== null && !rowsController.signal.aborted;
    },
  };
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === "AbortError") ||
    (typeof DOMException !== "undefined" &&
      error instanceof DOMException &&
      error.name === "AbortError")
  );
}

export interface RowsFetchCallbacks {
  setLoadingRows: (loading: boolean) => void;
  setErrorMessage: (message: string | null) => void;
  setRetryRequest: (retry: RetryDescriptor | null) => void;
  setSelectedWorksheetId: (worksheetId: string | null) => void;
  setPage: (page: number) => void;
  setLimit: (limit: number) => void;
  setOnlyErrors: (onlyErrors: boolean) => void;
  setRowsPage: (pageData: XlsxWorksheetRowsPageDto | null) => void;
}

export async function executeLoadWorksheetRows(
  coordinator: XlsxRequestCoordinator,
  params: {
    projectId: string;
    workbookId: string;
    worksheetId: string;
    nextPage: number;
    nextLimit: number;
    nextOnlyErrors: boolean;
  },
  callbacks: RowsFetchCallbacks,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  const req = coordinator.beginRowsRequest();
  callbacks.setLoadingRows(true);
  callbacks.setErrorMessage(null);
  callbacks.setRetryRequest({
    type: "rows",
    workbookId: params.workbookId,
    worksheetId: params.worksheetId,
    page: params.nextPage,
    limit: params.nextLimit,
    onlyErrors: params.nextOnlyErrors,
  });

  try {
    const query = new URLSearchParams({
      page: String(params.nextPage),
      limit: String(params.nextLimit),
      onlyErrors: String(params.nextOnlyErrors),
    });
    const res = await fetchImpl(
      `/api/projects/${params.projectId}/xlsx/${params.workbookId}/worksheets/${params.worksheetId}/rows?${query.toString()}`,
      { cache: "no-store", signal: req.signal }
    );
    const body = await res.json();
    if (!req.isLatest()) {
      return false;
    }
    if (!res.ok) {
      throw new Error(
        body?.error?.message ?? "Failed to load worksheet rows."
      );
    }

    callbacks.setSelectedWorksheetId(params.worksheetId);
    callbacks.setPage(params.nextPage);
    callbacks.setLimit(params.nextLimit);
    callbacks.setOnlyErrors(params.nextOnlyErrors);
    callbacks.setRowsPage(body as XlsxWorksheetRowsPageDto);
    callbacks.setRetryRequest(null);
    return true;
  } catch (err) {
    if (isAbortError(err) || !req.isLatest()) {
      return false;
    }
    callbacks.setErrorMessage(
      err instanceof Error ? err.message : "Failed to load worksheet rows."
    );
    return false;
  } finally {
    if (req.isLatest()) {
      callbacks.setLoadingRows(false);
    }
  }
}

export interface WorkbookFetchCallbacks extends RowsFetchCallbacks {
  setLoadingWorkbook: (loading: boolean) => void;
  setSelectedWorkbook: (detail: XlsxWorkbookDetailDto | null) => void;
}

export async function executeLoadWorkbookDetail(
  coordinator: XlsxRequestCoordinator,
  params: {
    projectId: string;
    workbookId: string;
    limit: number;
  },
  callbacks: WorkbookFetchCallbacks,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  const req = coordinator.beginWorkbookRequest();
  callbacks.setLoadingWorkbook(true);
  callbacks.setLoadingRows(false);
  callbacks.setSelectedWorksheetId(null);
  callbacks.setRowsPage(null);
  callbacks.setErrorMessage(null);
  callbacks.setRetryRequest({
    type: "workbook",
    workbookId: params.workbookId,
  });

  try {
    const res = await fetchImpl(
      `/api/projects/${params.projectId}/xlsx/${params.workbookId}`,
      { cache: "no-store", signal: req.signal }
    );
    const body = await res.json();
    if (!req.isLatest()) {
      return false;
    }
    if (!res.ok) {
      throw new Error(
        body?.error?.message ?? "Failed to load workbook detail."
      );
    }

    const detail = body as XlsxWorkbookDetailDto;
    callbacks.setSelectedWorkbook(detail);
    callbacks.setSelectedWorksheetId(null);
    callbacks.setRowsPage(null);
    callbacks.setRetryRequest(null);

    if (detail.worksheets.length > 0 && req.isLatest()) {
      await executeLoadWorksheetRows(
        coordinator,
        {
          projectId: params.projectId,
          workbookId: detail.workbook.id,
          worksheetId: detail.worksheets[0].id,
          nextPage: 1,
          nextLimit: params.limit,
          nextOnlyErrors: false,
        },
        callbacks,
        fetchImpl
      );
    }
    return true;
  } catch (err) {
    if (isAbortError(err) || !req.isLatest()) {
      return false;
    }
    callbacks.setErrorMessage(
      err instanceof Error ? err.message : "Failed to load workbook detail."
    );
    return false;
  } finally {
    if (req.isLatest()) {
      callbacks.setLoadingWorkbook(false);
    }
  }
}
