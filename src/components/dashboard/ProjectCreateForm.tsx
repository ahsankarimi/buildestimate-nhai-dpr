"use client";

import { useState, type FormEvent } from "react";
import {
  DPR_STAGES,
  PROJECT_TYPES,
  type DprStage,
  type ProjectRecord,
  type ProjectType,
} from "@/db/schema/projects";

interface ApiFieldError {
  field: string;
  message: string;
}

interface ProjectCreateFormProps {
  onProjectCreated: (project: ProjectRecord) => void;
}

const PROJECT_TYPE_LABELS: Record<ProjectType, string> = {
  HAM: "HAM (Hybrid Annuity Mode)",
  EPC: "EPC (Engineering, Procurement & Construction)",
  BOT_TOLL: "BOT (Toll)",
  ITEM_RATE: "Item Rate",
};

const DPR_STAGE_LABELS: Record<DprStage, string> = {
  DRAFT: "Draft",
  IN_REVIEW: "In Review",
  VALIDATED: "Validated",
  APPROVED: "Approved",
  ARCHIVED: "Archived",
};

export function ProjectCreateForm({
  onProjectCreated,
}: ProjectCreateFormProps) {
  const [projectCode, setProjectCode] = useState("");
  const [name, setName] = useState("");
  const [highwayNumber, setHighwayNumber] = useState("");
  const [stateName, setStateName] = useState("");
  const [corridorLengthKm, setCorridorLengthKm] = useState("");
  const [projectType, setProjectType] = useState<ProjectType>("HAM");
  const [dprStage, setDprStage] = useState<DprStage>("DRAFT");
  const [consultantName, setConsultantName] = useState("");
  const [estimatedCostCr, setEstimatedCostCr] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setFormError(null);
    setFieldErrors({});
    setSuccessMessage(null);

    const parsedLength = Number(corridorLengthKm);
    const parsedCost =
      estimatedCostCr.trim() === "" ? null : Number(estimatedCostCr);

    const payload = {
      projectCode,
      name,
      highwayNumber,
      state: stateName,
      corridorLengthKm: Number.isFinite(parsedLength) ? parsedLength : NaN,
      projectType,
      dprStage,
      consultantName: consultantName.trim() === "" ? null : consultantName,
      estimatedCostCr: parsedCost,
    };

    try {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = (await response.json()) as {
        project?: ProjectRecord;
        error?: { message: string; details?: ApiFieldError[] };
      };

      if (!response.ok || !data.project) {
        const nextFieldErrors: Record<string, string> = {};
        for (const detail of data.error?.details ?? []) {
          if (!nextFieldErrors[detail.field]) {
            nextFieldErrors[detail.field] = detail.message;
          }
        }
        setFieldErrors(nextFieldErrors);
        setFormError(data.error?.message ?? "Failed to create DPR project.");
        return;
      }

      onProjectCreated(data.project);
      setSuccessMessage(
        `Registered ${data.project.projectCode} (${data.project.highwayNumber}).`
      );
      setProjectCode("");
      setName("");
      setHighwayNumber("");
      setStateName("");
      setCorridorLengthKm("");
      setProjectType("HAM");
      setDprStage("DRAFT");
      setConsultantName("");
      setEstimatedCostCr("");
    } catch {
      setFormError("Network error while registering DPR project.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
      <div className="mb-5 border-b border-slate-100 pb-4">
        <h2 className="text-base font-semibold text-slate-900">
          Register DPR Project
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          Create a tracked NHAI corridor record before uploading DPR packages in
          Module 2.
        </p>
      </div>

      {formError && (
        <div
          role="alert"
          className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
        >
          {formError}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800"
        >
          {successMessage}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div>
          <label
            htmlFor="projectCode"
            className="block text-xs font-medium text-slate-700"
          >
            Project Code <span className="text-rose-500">*</span>
          </label>
          <input
            id="projectCode"
            name="projectCode"
            type="text"
            required
            placeholder="NHAI-NH44-2026-001"
            value={projectCode}
            onChange={(e) => setProjectCode(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 uppercase placeholder:normal-case placeholder:text-slate-400 focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20 focus:outline-none"
          />
          {fieldErrors.projectCode && (
            <p className="mt-1 text-xs text-rose-600">
              {fieldErrors.projectCode}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="name"
            className="block text-xs font-medium text-slate-700"
          >
            Corridor / Package Name <span className="text-rose-500">*</span>
          </label>
          <input
            id="name"
            name="name"
            type="text"
            required
            placeholder="4-Laning of Ambala – Kaithal Section"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20 focus:outline-none"
          />
          {fieldErrors.name && (
            <p className="mt-1 text-xs text-rose-600">{fieldErrors.name}</p>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="highwayNumber"
              className="block text-xs font-medium text-slate-700"
            >
              Highway Number <span className="text-rose-500">*</span>
            </label>
            <input
              id="highwayNumber"
              name="highwayNumber"
              type="text"
              required
              placeholder="NH-44"
              value={highwayNumber}
              onChange={(e) => setHighwayNumber(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20 focus:outline-none"
            />
            {fieldErrors.highwayNumber && (
              <p className="mt-1 text-xs text-rose-600">
                {fieldErrors.highwayNumber}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="state"
              className="block text-xs font-medium text-slate-700"
            >
              State / UT <span className="text-rose-500">*</span>
            </label>
            <input
              id="state"
              name="state"
              type="text"
              required
              placeholder="Haryana"
              value={stateName}
              onChange={(e) => setStateName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20 focus:outline-none"
            />
            {fieldErrors.state && (
              <p className="mt-1 text-xs text-rose-600">{fieldErrors.state}</p>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="corridorLengthKm"
              className="block text-xs font-medium text-slate-700"
            >
              Length (km) <span className="text-rose-500">*</span>
            </label>
            <input
              id="corridorLengthKm"
              name="corridorLengthKm"
              type="number"
              step="0.01"
              min="0.01"
              required
              placeholder="48.5"
              value={corridorLengthKm}
              onChange={(e) => setCorridorLengthKm(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20 focus:outline-none"
            />
            {fieldErrors.corridorLengthKm && (
              <p className="mt-1 text-xs text-rose-600">
                {fieldErrors.corridorLengthKm}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="estimatedCostCr"
              className="block text-xs font-medium text-slate-700"
            >
              Estimated Cost (₹ Cr)
            </label>
            <input
              id="estimatedCostCr"
              name="estimatedCostCr"
              type="number"
              step="0.01"
              min="0.01"
              placeholder="1240.00"
              value={estimatedCostCr}
              onChange={(e) => setEstimatedCostCr(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20 focus:outline-none"
            />
            {fieldErrors.estimatedCostCr && (
              <p className="mt-1 text-xs text-rose-600">
                {fieldErrors.estimatedCostCr}
              </p>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="projectType"
              className="block text-xs font-medium text-slate-700"
            >
              Contract Mode <span className="text-rose-500">*</span>
            </label>
            <select
              id="projectType"
              name="projectType"
              value={projectType}
              onChange={(e) => setProjectType(e.target.value as ProjectType)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20 focus:outline-none"
            >
              {PROJECT_TYPES.map((type) => (
                <option key={type} value={type}>
                  {PROJECT_TYPE_LABELS[type]}
                </option>
              ))}
            </select>
            {fieldErrors.projectType && (
              <p className="mt-1 text-xs text-rose-600">
                {fieldErrors.projectType}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="dprStage"
              className="block text-xs font-medium text-slate-700"
            >
              DPR Stage
            </label>
            <select
              id="dprStage"
              name="dprStage"
              value={dprStage}
              onChange={(e) => setDprStage(e.target.value as DprStage)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20 focus:outline-none"
            >
              {DPR_STAGES.map((stage) => (
                <option key={stage} value={stage}>
                  {DPR_STAGE_LABELS[stage]}
                </option>
              ))}
            </select>
            {fieldErrors.dprStage && (
              <p className="mt-1 text-xs text-rose-600">
                {fieldErrors.dprStage}
              </p>
            )}
          </div>
        </div>

        <div>
          <label
            htmlFor="consultantName"
            className="block text-xs font-medium text-slate-700"
          >
            DPR Consultant
          </label>
          <input
            id="consultantName"
            name="consultantName"
            type="text"
            placeholder="Optional — e.g. Highway Design Consultants Pvt. Ltd."
            value={consultantName}
            onChange={(e) => setConsultantName(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20 focus:outline-none"
          />
          {fieldErrors.consultantName && (
            <p className="mt-1 text-xs text-rose-600">
              {fieldErrors.consultantName}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="w-full rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {submitting ? "Registering Project..." : "Create DPR Project"}
        </button>
      </form>
    </section>
  );
}
