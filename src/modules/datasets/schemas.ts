import { z } from "zod";

export const registerDatasetSchema = z.object({
  datasetName: z
    .string()
    .trim()
    .min(2, "datasetName must be at least 2 characters.")
    .max(120)
    .default("NH-753B DPR Dataset"),
  datasetRoot: z
    .string()
    .trim()
    .min(1, "datasetRoot is required.")
    .max(240)
    .default("data/nhai-nh753b"),
});

export type RegisterDatasetInput = z.infer<typeof registerDatasetSchema>;
