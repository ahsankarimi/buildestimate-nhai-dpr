import { Suspense } from "react";
import { DemoLoginForm } from "@/components/auth/DemoLoginForm";

export default function DemoLoginPage() {
  return (
    <main className="min-h-screen flex items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="mb-6">
          <p className="text-xs font-semibold uppercase tracking-wider text-blue-700">
            BuildEstimate AI — NHAI DPR
          </p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">
            Private Demo Access
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            Enter the shared hackathon demo password to access project
            dashboards, engineering evidence, and report exports.
          </p>
        </div>

        <Suspense
          fallback={
            <div className="text-sm text-slate-500 py-4">
              Loading access gate...
            </div>
          }
        >
          <DemoLoginForm />
        </Suspense>
      </div>
    </main>
  );
}
