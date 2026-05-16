import { pgTable, text, jsonb, uuid, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { sql } from "drizzle-orm";

export const usersTable = pgTable("users", {
  id: uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  email: text("email").notNull().unique(),
  displayName: text("display_name"),
  avatarUrl: text("avatar_url"),

  passwordHash: text("password_hash").notNull(),

  timelinePeriods: jsonb("timeline_periods")
    .notNull()
    .default(sql`'[]'::jsonb`),

  preferences: jsonb("preferences")
    .notNull()
    .default(sql`'{}'::jsonb`),

  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .default(sql`NOW()`),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .default(sql`NOW()`),
});

export const TimelinePeriodSchema = z.object({
  label: z.string(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  color: z.string().optional(),
});

export type TimelinePeriod = z.infer<typeof TimelinePeriodSchema>;

export const insertUserSchema = createInsertSchema(usersTable, {
  email: z.email(),
}).omit({ id: true, createdAt: true, updatedAt: true });

export const selectUserSchema = createSelectSchema(usersTable);

export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof usersTable.$inferSelect;
