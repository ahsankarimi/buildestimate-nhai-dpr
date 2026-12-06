import { connection } from "next/server";
import { Suspense } from "react";
import { DprDashboard } from "@/components/dashboard/DprDashboard";
import { loadDashboardData } from "@/modules/workspaces/ssr-loaders";

async function DashboardDataShell() {
  await connection();
  const { listing, initialHealth, maxUploadSizeBytes } =
    await loadDashboardData();

  return (
    <DprDashboard
      initialProjects={listing.projects}
      initialTotal={listing.total}
      initialSummary={listing.summary}
      initialHealth={initialHealth}
      maxUploadSizeBytes={maxUploadSizeBytes}
    />
  );
}

function DashboardFallback() {
  return (
    <div className="min-h-screen bg-slate-50 p-6 sm:p-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <div className="h-20 animate-pulse rounded-2xl bg-slate-200/70" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="h-24 animate-pulse rounded-2xl bg-slate-200/70" />
          <div className="h-24 animate-pulse rounded-2xl bg-slate-200/70" />
          <div className="h-24 animate-pulse rounded-2xl bg-slate-200/70" />
          <div className="h-24 animate-pulse rounded-2xl bg-slate-200/70" />
        </div>
        <div className="h-96 animate-pulse rounded-2xl bg-slate-200/70" />
      </div>
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense fallback={<DashboardFallback />}>
      <DashboardDataShell />
    </Suspense>
  );
}
