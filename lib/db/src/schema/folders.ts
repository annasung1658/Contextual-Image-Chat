import {
  pgTable,
  uuid,
  text,
  timestamp,
  primaryKey,
} from "drizzle-orm/pg-core";
import { sql, relations } from "drizzle-orm";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";
import { photosTable } from "./photos";

export const foldersTable = pgTable("folders", {
  id: uuid("id")
    .primaryKey()
    .default(sql`gen_random_uuid()`),

  userId: uuid("user_id")
    .notNull()
    .references(() => usersTable.id, { onDelete: "cascade" }),

  name: text("name").notNull(),

  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .default(sql`NOW()`),

  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .default(sql`NOW()`),
});

export const photoFoldersTable = pgTable(
  "photo_folders",
  {
    folderId: uuid("folder_id")
      .notNull()
      .references(() => foldersTable.id, { onDelete: "cascade" }),

    photoId: uuid("photo_id")
      .notNull()
      .references(() => photosTable.id, { onDelete: "cascade" }),

    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`NOW()`),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.folderId, table.photoId] }),
  }),
);

export const foldersRelations = relations(foldersTable, ({ one, many }) => ({
  user: one(usersTable, {
    fields: [foldersTable.userId],
    references: [usersTable.id],
  }),
  photoFolders: many(photoFoldersTable),
}));

export const photoFoldersRelations = relations(photoFoldersTable, ({ one }) => ({
  folder: one(foldersTable, {
    fields: [photoFoldersTable.folderId],
    references: [foldersTable.id],
  }),
  photo: one(photosTable, {
    fields: [photoFoldersTable.photoId],
    references: [photosTable.id],
  }),
}));

export const insertFolderSchema = createInsertSchema(foldersTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const selectFolderSchema = createSelectSchema(foldersTable);

export type Folder = typeof foldersTable.$inferSelect;
export type InsertFolder = z.infer<typeof insertFolderSchema>;