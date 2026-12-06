"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

interface DemoStatusPayload {
  publicInteractiveDemo: boolean;
  authenticated: boolean;
  canonicalProjectId: string;
  sandboxProjectId: string;
  visitorWorkspaceProjectId?: string | null;
  visitorWorkspaceExpiresAt?: string | null;
  storageDisabled: boolean;
  ocrDisabled: boolean;
}

export function PublicDemoBanner() {
  const pathname = usePathname();
  const router = useRouter();
  const [status, setStatus] = useState<DemoStatusPayload | null>(null);
  const [resetting, setResetting] = useState(false);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [resetMessage, setResetMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/demo/status", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: DemoStatusPayload | null) => {
        if (active && data) {
          setStatus(data);
        }
      })
      .catch(() => {
        // Non-fatal: banner stays hidden if status cannot be fetched
      });
    return () => {
      active = false;
    };
  }, [pathname]);

  if (!status?.publicInteractiveDemo || pathname === "/login") {
    return null;
  }

  const inWorkspace = Boolean(
    status.visitorWorkspaceProjectId &&
      pathname.includes(status.visitorWorkspaceProjectId)
  );
  const inCanonical = pathname.includes(status.canonicalProjectId);

  async function handleCreateWorkspace() {
    setWorkspaceBusy(true);
    setResetMessage(null);
    try {
      const res = await fetch("/api/demo/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seedSampleData: true }),
      });
      const body = (await res.json().catch(() => null)) as {
        project?: { id: string };
        error?: string;
      } | null;
      if (!res.ok || !body?.project?.id) {
        setResetMessage(body?.error ?? "Failed to create isolated workspace.");
        return;
      }
      setStatus((prev) =>
        prev ? { ...prev, visitorWorkspaceProjectId: body.project!.id } : prev
      );
      router.push(`/projects/${body.project.id}/review`);
    } catch {
      setResetMessage("Network error while creating workspace.");
    } finally {
      setWorkspaceBusy(false);
    }
  }

  async function handleDeleteWorkspace() {
    setWorkspaceBusy(true);
    setResetMessage(null);
    try {
      const res = await fetch("/api/demo/workspace", { method: "DELETE" });
      if (!res.ok) {
        setResetMessage("Failed to close workspace.");
        return;
      }
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              visitorWorkspaceProjectId: null,
              visitorWorkspaceExpiresAt: null,
            }
          : prev
      );
      if (inWorkspace) {
        router.push("/");
      } else {
        router.refresh();
      }
    } catch {
      setResetMessage("Network error while closing workspace.");
    } finally {
      setWorkspaceBusy(false);
    }
  }

  async function handleAdminReset() {
    setResetting(true);
    setResetMessage(null);
    try {
      const res = await fetch("/api/demo/sandbox/reset", {
        method: "POST",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setResetMessage(body?.error ?? "Reset failed.");
        return;
      }
      setResetMessage("Sandbox reset complete.");
      router.refresh();
    } catch {
      setResetMessage("Network error while resetting sandbox.");
    } finally {
      setResetting(false);
    }
  }

  return (
    <div
      role="region"
      aria-label="NHAI Hackathon Public Demo Banner"
      className="border-b border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-950"
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2 font-semibold">
            <span className="rounded bg-amber-200 px-1.5 py-0.5 text-[11px] uppercase tracking-wide text-amber-900">
              NHAI Hackathon Preview
            </span>
            {inWorkspace ? (
              <span>
                Isolated Visitor Workspace — private to your browser session
                (auto-expires after 4 hours).
              </span>
            ) : inCanonical ? (
              <span>
                Canonical NH-753B Showcase (Read-Only) — create your own
                isolated workspace to run validation, cross-doc checks, and
                reviews.
              </span>
            ) : (
              <span>
                Public Interactive Preview — explore NH-753B (read-only) or
                create your own isolated workspace.
              </span>
            )}
          </div>
          {(status.storageDisabled || status.ocrDisabled) && (
            <p className="text-[11px] text-amber-900/90">
              Note: Anonymous PDF upload, raw PDF download, OCR, and live Gemini
              extraction are disabled in this hosted Preview.
            </p>
          )}
          {resetMessage && (
            <p className="text-[11px] font-medium text-emerald-800">
              {resetMessage}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/projects/${status.canonicalProjectId}/review`}
            className="rounded-md border border-amber-400 bg-white px-2.5 py-1 font-medium text-amber-950 hover:bg-amber-100"
          >
            Explore NH-753B Showcase
          </Link>
          {status.visitorWorkspaceProjectId ? (
            <>
              <Link
                href={`/projects/${status.visitorWorkspaceProjectId}/review`}
                className="rounded-md bg-slate-900 px-2.5 py-1 font-medium text-white hover:bg-slate-800"
              >
                Open My Workspace
              </Link>
              <button
                type="button"
                onClick={handleDeleteWorkspace}
                disabled={workspaceBusy}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                {workspaceBusy ? "Closing..." : "Close Workspace"}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={handleCreateWorkspace}
              disabled={workspaceBusy}
              className="rounded-md bg-slate-900 px-2.5 py-1 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {workspaceBusy ? "Creating..." : "Create My Workspace"}
            </button>
          )}
          {status.authenticated ? (
            <button
              type="button"
              onClick={handleAdminReset}
              disabled={resetting}
              className="rounded-md border border-rose-400 bg-rose-50 px-2.5 py-1 font-medium text-rose-900 hover:bg-rose-100 disabled:opacity-50"
            >
              {resetting ? "Resetting..." : "Admin Reset Sandbox"}
            </button>
          ) : (
            <Link
              href="/login"
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
            >
              Reviewer Sign In
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
