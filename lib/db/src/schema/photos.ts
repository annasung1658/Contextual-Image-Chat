import {
  pgTable,
  text,
  jsonb,
  uuid,
  timestamp,
  doublePrecision,
  integer,
  boolean,
  customType,
  check,
} from "drizzle-orm/pg-core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { sql, relations } from "drizzle-orm";
import { usersTable } from "./users";

const vector = customType<{ data: number[]; driverData: string }>({
  dataType(config) {
    const dim = (config as { dimensions?: number })?.dimensions ?? 512;
    return `vector(${dim})`;
  },
  toDriver(value: number[]): string {
    return `[${value.join(",")}]`;
  },
  fromDriver(value: string): number[] {
    return value
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map(Number);
  },
});

export const photosTable = pgTable(
  "photos",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),

    storageUrl: text("storage_url").notNull(),
    storageKey: text("storage_key").notNull().unique(),
    thumbnailUrl: text("thumbnail_url"),

    exifMetadata: jsonb("exif_metadata")
      .notNull()
      .default(sql`'{}'::jsonb`),

    takenAt: timestamp("taken_at", { withTimezone: true }),
    takenAtSource: text("taken_at_source").default("upload_time"),

    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    locationName: text("location_name"),

    geminiAnalysis: jsonb("gemini_analysis"),

    searchKeywords: jsonb("search_keywords")
      .notNull()
      .default(sql`'[]'::jsonb`),

    clipEmbedding: vector("clip_embedding", { dimensions: 512 } as {
      dimensions?: number;
    }),

    fileName: text("file_name"),
    fileSizeBytes: integer("file_size_bytes"),
    mimeType: text("mime_type").default("image/jpeg"),
    widthPx: integer("width_px"),
    heightPx: integer("height_px"),

    caption: text("caption"),
    isFavorite: boolean("is_favorite").notNull().default(false),

    timelineLabel: text("timeline_label"),

    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`NOW()`),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .default(sql`NOW()`),
  },
);

export const photosRelations = relations(photosTable, ({ one }) => ({
  user: one(usersTable, {
    fields: [photosTable.userId],
    references: [usersTable.id],
  }),
}));

export const ExifMetadataSchema = z.object({
  takenAt: z.string().optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  altitude: z.number().optional(),
  cameraMake: z.string().optional(),
  cameraModel: z.string().optional(),
  focalLength: z.string().optional(),
  exposureTime: z.string().optional(),
  fNumber: z.string().optional(),
  iso: z.number().optional(),
  orientation: z.number().optional(),
});

export const GeminiAnalysisSchema = z.object({
  scene: z.string().optional(),
  objects: z.array(z.string()).optional(),
  peopleCount: z.number().optional(),
  mood: z.string().optional(),
  periodGuess: z.string().optional(),
  keywords: z.array(z.string()),
});

export const insertPhotoSchema = createInsertSchema(photosTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const selectPhotoSchema = createSelectSchema(photosTable);

export type InsertPhoto = z.infer<typeof insertPhotoSchema>;
export type Photo = typeof photosTable.$inferSelect;
export type ExifMetadata = z.infer<typeof ExifMetadataSchema>;
export type GeminiAnalysis = z.infer<typeof GeminiAnalysisSchema>;
