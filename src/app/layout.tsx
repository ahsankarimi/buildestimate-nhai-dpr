import { Suspense, type CSSProperties } from "react";
import type { Metadata } from "next";
import { PublicDemoBanner } from "@/components/demo/PublicDemoBanner";
import "./globals.css";

const systemFontVariables = {
  "--font-geist-sans":
    'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  "--font-geist-mono":
    'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
} as CSSProperties;

export const metadata: Metadata = {
  title: "BuildEstimate AI — NHAI DPR Intelligence & Validation",
  description:
    "Standalone NHAI Detailed Project Report (DPR) intelligence, engineering validation, and audit workspace.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" style={systemFontVariables} className="h-full antialiased">
      <body className="min-h-full flex flex-col bg-slate-50 font-sans text-slate-900">
        <Suspense fallback={null}>
          <PublicDemoBanner />
        </Suspense>
        {children}
      </body>
    </html>
  );
}
