import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { projects } from "./projects";

export const WORKSPACE_STATUSES = ["ACTIVE", "EXPIRED", "DELETED"] as const;
export type WorkspaceStatus = (typeof WORKSPACE_STATUSES)[number];

export const visitorWorkspaces = sqliteTable(
  "visitor_workspaces",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .unique()
      .references(() => projects.id, { onDelete: "cascade" }),
    ownerTokenHash: text("owner_token_hash").notNull(),
    createdByIpHash: text("created_by_ip_hash"),
    status: text("status", { enum: WORKSPACE_STATUSES })
      .notNull()
      .default("ACTIVE"),
    expiresAt: text("expires_at").notNull(),
    lastAccessedAt: text("last_accessed_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_visitor_workspaces_status_expires").on(
      table.status,
      table.expiresAt
    ),
    index("idx_visitor_workspaces_ip_status").on(
      table.createdByIpHash,
      table.status
    ),
  ]
);

export type VisitorWorkspaceRecord = typeof visitorWorkspaces.$inferSelect;
export type NewVisitorWorkspaceRecord = typeof visitorWorkspaces.$inferInsert;
