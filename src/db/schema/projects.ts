import { index, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const PROJECT_TYPES = ["HAM", "EPC", "BOT_TOLL", "ITEM_RATE"] as const;
export const DPR_STAGES = [
  "DRAFT",
  "IN_REVIEW",
  "VALIDATED",
  "APPROVED",
  "ARCHIVED",
] as const;
export const PROJECT_STATUSES = [
  "ACTIVE",
  "ON_HOLD",
  "COMPLETED",
  "ARCHIVED",
] as const;

export type ProjectType = (typeof PROJECT_TYPES)[number];
export type DprStage = (typeof DPR_STAGES)[number];
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const projects = sqliteTable(
  "projects",
  {
    id: text("id").primaryKey(),
    projectCode: text("project_code").notNull().unique(),
    name: text("name").notNull(),
    highwayNumber: text("highway_number").notNull(),
    state: text("state").notNull(),
    corridorLengthKm: real("corridor_length_km").notNull(),
    projectType: text("project_type", { enum: PROJECT_TYPES }).notNull(),
    dprStage: text("dpr_stage", { enum: DPR_STAGES })
      .notNull()
      .default("DRAFT"),
    consultantName: text("consultant_name"),
    estimatedCostCr: real("estimated_cost_cr"),
    status: text("status", { enum: PROJECT_STATUSES })
      .notNull()
      .default("ACTIVE"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_projects_status_created").on(table.status, table.createdAt),
    index("idx_projects_highway").on(table.highwayNumber),
  ]
);

export type ProjectRecord = typeof projects.$inferSelect;
export type NewProjectRecord = typeof projects.$inferInsert;
