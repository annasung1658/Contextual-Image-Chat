import {
  pgTable,
  text,
  jsonb,
  uuid,
  timestamp,
  integer,
  pgEnum,
} from "drizzle-orm/pg-core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { sql, relations } from "drizzle-orm";
import { usersTable } from "./users";
import { photosTable } from "./photos";

export const analysisStatusEnum = pgEnum("analysis_status", [
  "pending",
  "processing",
  "completed",
  "failed",
]);

export const analysisQueueTable = pgTable("analysis_queue", {
  id: uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  photoId: uuid("photo_id")
    .notNull()
    .references(() => photosTable.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => usersTable.id, { onDelete: "cascade" }),

  bullmqJobId: text("bullmq_job_id"),
  bullmqQueueName: text("bullmq_queue_name").default("photo-analysis"),

  status: analysisStatusEnum("status").notNull().default("pending"),

  stepsCompleted: jsonb("steps_completed")
    .notNull()
    .default(sql`'{}'::jsonb`),

  attemptCount: integer("attempt_count").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),

  lastError: text("last_error"),
  lastErrorAt: timestamp("last_error_at", { withTimezone: true }),

  priority: integer("priority").notNull().default(0),

  options: jsonb("options")
    .notNull()
    .default(sql`'{}'::jsonb`),

  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .default(sql`NOW()`),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .default(sql`NOW()`),
});

export const analysisQueueRelations = relations(
  analysisQueueTable,
  ({ one }) => ({
    photo: one(photosTable, {
      fields: [analysisQueueTable.photoId],
      references: [photosTable.id],
    }),
    user: one(usersTable, {
      fields: [analysisQueueTable.userId],
      references: [usersTable.id],
    }),
  }),
);

export const AnalysisStepsSchema = z.object({
  exifExtracted: z.boolean().optional(),
  clipEmbedded: z.boolean().optional(),
  geminiAnalyzed: z.boolean().optional(),
});

export const AnalysisOptionsSchema = z.object({
  skipGemini: z.boolean().optional(),
  forceReanalyze: z.boolean().optional(),
});

export const insertAnalysisQueueSchema = createInsertSchema(
  analysisQueueTable,
).omit({ id: true, createdAt: true, updatedAt: true });

export const selectAnalysisQueueSchema = createSelectSchema(analysisQueueTable);

export type InsertAnalysisQueue = z.infer<typeof insertAnalysisQueueSchema>;
export type AnalysisQueue = typeof analysisQueueTable.$inferSelect;
export type AnalysisSteps = z.infer<typeof AnalysisStepsSchema>;
export type AnalysisOptions = z.infer<typeof AnalysisOptionsSchema>;
