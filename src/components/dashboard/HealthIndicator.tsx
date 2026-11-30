"use client";

import type { DatabaseHealthResult } from "@/db";
import { useState } from "react";

interface HealthPayload {
  status: "ok" | "degraded" | "error";
  service?: string;
  timestamp: string;
  uptimeSeconds?: number;
  database?: DatabaseHealthResult;
  error?: string;
}

interface HealthIndicatorProps {
  initialHealth: HealthPayload;
}

export function HealthIndicator({ initialHealth }: HealthIndicatorProps) {
  const [health, setHealth] = useState<HealthPayload>(initialHealth);
  const [checking, setChecking] = useState(false);

  async function handleRefreshHealth() {
    setChecking(true);
    try {
      const response = await fetch("/api/health", { cache: "no-store" });
      const data = (await response.json()) as HealthPayload;
      setHealth(data);
    } catch {
      setHealth({
        status: "error",
        timestamp: new Date().toISOString(),
        error: "Unable to reach /api/health",
      });
    } finally {
      setChecking(false);
    }
  }

  const isOk = health.status === "ok" && health.database?.connected;

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2 shadow-xs">
      <div className="flex items-center gap-2">
        <span
          className={`h-2.5 w-2.5 rounded-full ${
            isOk ? "bg-emerald-500" : "bg-rose-500"
          }`}
          aria-hidden="true"
        />
        <div className="text-xs leading-tight">
          <p className="font-semibold text-slate-900">
            {isOk ? "System & DB Healthy" : "System Degraded"}
          </p>
          <p className="text-slate-500">
            {health.database
              ? `${health.database.dialect.toUpperCase()} · ${health.database.latencyMs} ms · Schema ${
                  health.database.schemaReady ? "Ready" : "Pending"
                }`
              : health.error ?? "Check failed"}
          </p>
        </div>
      </div>

      <button
        type="button"
        onClick={handleRefreshHealth}
        disabled={checking}
        className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {checking ? "Checking..." : "Check Health"}
      </button>
    </div>
  );
}
