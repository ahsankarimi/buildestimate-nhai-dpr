"use client";

import { useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";

function getSafeClientNext(rawNext: string | null): string {
  if (
    !rawNext ||
    !rawNext.startsWith("/") ||
    rawNext.startsWith("//") ||
    rawNext.startsWith("/\\") ||
    rawNext === "/login" ||
    rawNext.startsWith("/login?")
  ) {
    return "/";
  }
  return rawNext;
}

export function DemoLoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const nextPath = getSafeClientNext(searchParams.get("next"));

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          password,
          next: nextPath,
        }),
      });

      const payload = (await response.json().catch(() => null)) as
        | { authenticated?: boolean; redirectTo?: string; error?: string }
        | null;

      if (!response.ok || !payload?.authenticated) {
        setError(payload?.error ?? "Invalid access password.");
        setSubmitting(false);
        return;
      }

      setPassword("");
      router.replace(getSafeClientNext(payload.redirectTo ?? nextPath));
      router.refresh();
    } catch {
      setError("Unable to reach authentication service.");
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label
          htmlFor="demo-access-password"
          className="block text-sm font-medium text-slate-700 mb-1"
        >
          Demo Access Password
        </label>
        <input
          id="demo-access-password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={submitting}
          placeholder="Enter private demo password"
          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
        />
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      <button
        type="submit"
        disabled={submitting || password.length === 0}
        className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 transition-colors"
      >
        {submitting ? "Verifying..." : "Unlock Private Demo"}
      </button>
    </form>
  );
}
