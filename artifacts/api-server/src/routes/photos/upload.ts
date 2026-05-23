import { Router, type IRouter } from "express";
import multer from "multer";
import { and, desc, eq, inArray } from "drizzle-orm";
import { v4 as uuidv4 } from "uuid";
import {
  db,
  photosTable,
  analysisQueueTable,
  foldersTable,
  photoFoldersTable,
} from "@workspace/db";
import { requireApiKey } from "../../middlewares/apiKey";
import { deleteFromR2, uploadToR2 } from "../../lib/r2";
import { extractExif } from "../../lib/exif";
import { enqueuePhotoAnalysis } from "../../lib/queue";

const router: IRouter = Router();

const MAX_FILE_SIZE_MB = 30;
const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "image/tiff",
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_MB * 1024 * 1024,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME_TYPES.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error(`Unsupported file type: ${file.mimetype}`));
    }
  },
});

router.post(
  "/photos/upload",
  requireApiKey,
  upload.single("photo"),
  async (req, res): Promise<void> => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: "No photo file provided (field name: 'photo')" });
      return;
    }

    const rawUserId = req.headers["x-user-id"];
    const userId = Array.isArray(rawUserId) ? rawUserId[0] : rawUserId;
    if (!userId) {
      res.status(400).json({ error: "Missing x-user-id header" });
      return;
    }

    const photoId = uuidv4();
    const ext = file.originalname.split(".").pop()?.toLowerCase() ?? "jpg";
    const storageKey = `users/${userId}/photos/${photoId}.${ext}`;

    req.log.info(
      { photoId, userId, size: file.size, mime: file.mimetype },
      "Processing photo upload",
    );

    let uploadResult;
    try {
      uploadResult = await uploadToR2(file.buffer, storageKey, file.mimetype);
    } catch (err) {
      req.log.error({ err, storageKey }, "R2 upload failed");
      res.status(502).json({ error: "Failed to upload photo to storage" });
      return;
    }

    const exif = await extractExif(file.buffer);

    let photo;
    let queueRecord;
    try {
      [photo] = await db
        .insert(photosTable)
        .values({
          id: photoId,
          userId,
          storageUrl: uploadResult.storageUrl,
          storageKey: uploadResult.storageKey,
          exifMetadata: exif.raw,
          takenAt: exif.takenAt ?? undefined,
          takenAtSource: exif.takenAtSource,
          latitude: exif.latitude ?? undefined,
          longitude: exif.longitude ?? undefined,
          fileName: file.originalname,
          fileSizeBytes: file.size,
          mimeType: file.mimetype,
          searchKeywords: [],
        })
        .returning();

      [queueRecord] = await db
        .insert(analysisQueueTable)
        .values({
          photoId,
          userId,
          status: "pending",
          stepsCompleted: {
            exif_extracted:
              exif.takenAt !== null || Object.keys(exif.raw).length > 0,
            clip_embedded: false,
            gemini_analyzed: false,
          },
          options: {
            skip_gemini: false,
          },
        })
        .returning();
    } catch (err) {
      req.log.error({ err, photoId }, "DB insert failed after R2 upload");
      res.status(500).json({ error: "Failed to save photo metadata" });
      return;
    }

    try {
      await enqueuePhotoAnalysis(photoId, userId, queueRecord.id);
    } catch (err) {
      req.log.warn(
        { err, photoId },
        "BullMQ enqueue failed — photo saved but not queued for analysis",
      );
    }

    req.log.info(
      {
        photoId,
        takenAtSource: exif.takenAtSource,
        hasGps: exif.latitude !== null,
        queueId: queueRecord.id,
      },
      "Photo upload completed",
    );

    res.status(201).json({
      photoId: photo.id,
      storageUrl: photo.storageUrl,
      takenAt: photo.takenAt,
      takenAtSource: photo.takenAtSource,
      latitude: photo.latitude,
      longitude: photo.longitude,
      queueId: queueRecord.id,
      analysisStatus: queueRecord.status,
    });
  },
);

// ── GET /api/photos — List all photos for a user ──────────────────────────────
router.get(
  "/photos",
  requireApiKey,
  async (req, res): Promise<void> => {
    const rawUserId = req.headers["x-user-id"];
    const userId = Array.isArray(rawUserId) ? rawUserId[0] : rawUserId;
    if (!userId) {
      res.status(400).json({ error: "Missing x-user-id header" });
      return;
    }

    const { limit = "100", offset = "0" } = req.query as Record<string, string>;
    const limitNum = Math.min(parseInt(limit, 10) || 100, 500);
    const offsetNum = parseInt(offset, 10) || 0;

    const photos = await db
      .select({
        id: photosTable.id,
        storageUrl: photosTable.storageUrl,
        thumbnailUrl: photosTable.thumbnailUrl,
        takenAt: photosTable.takenAt,
        searchKeywords: photosTable.searchKeywords,
        geminiAnalysis: photosTable.geminiAnalysis,
        locationName: photosTable.locationName,
        latitude: photosTable.latitude,
        longitude: photosTable.longitude,
        isFavorite: photosTable.isFavorite,
        createdAt: photosTable.createdAt,
      })
      .from(photosTable)
      .where(eq(photosTable.userId, userId))
      .orderBy(desc(photosTable.takenAt), desc(photosTable.createdAt))
      .limit(limitNum)
      .offset(offsetNum);

    res.json({ photos, limit: limitNum, offset: offsetNum });
  },
);

// ── GET /api/photos/:photoId/status ───────────────────────────────────────────
router.get(
  "/photos/:photoId/status",
  requireApiKey,
  async (req, res): Promise<void> => {
    const rawId = Array.isArray(req.params.photoId)
      ? req.params.photoId[0]
      : req.params.photoId;

    if (!rawId) {
      res.status(400).json({ error: "Missing photoId" });
      return;
    }

    const [photo] = await db
      .select({
        id: photosTable.id,
        storageUrl: photosTable.storageUrl,
        takenAt: photosTable.takenAt,
        takenAtSource: photosTable.takenAtSource,
        searchKeywords: photosTable.searchKeywords,
      })
      .from(photosTable)
      .where(eq(photosTable.id, rawId));

    if (!photo) {
      res.status(404).json({ error: "Photo not found" });
      return;
    }

    const [queueRecord] = await db
      .select({
        status: analysisQueueTable.status,
        stepsCompleted: analysisQueueTable.stepsCompleted,
        bullmqJobId: analysisQueueTable.bullmqJobId,
        attemptCount: analysisQueueTable.attemptCount,
        lastError: analysisQueueTable.lastError,
      })
      .from(analysisQueueTable)
      .where(eq(analysisQueueTable.photoId, rawId));

    res.json({
      photo,
      queue: queueRecord ?? null,
    });
  },
);
// ── DELETE /api/photos/:photoId — Delete a photo ─────────────────────────────
router.delete(
  "/photos/:photoId",
  requireApiKey,
  async (req, res): Promise<void> => {
    const rawUserId = req.headers["x-user-id"];
    const userId = Array.isArray(rawUserId) ? rawUserId[0] : rawUserId;

    if (!userId) {
      res.status(400).json({ error: "Missing x-user-id header" });
      return;
    }

    const rawPhotoId = Array.isArray(req.params.photoId)
      ? req.params.photoId[0]
      : req.params.photoId;

    if (!rawPhotoId) {
      res.status(400).json({ error: "Missing photoId" });
      return;
    }

    const [photo] = await db
      .select({
        id: photosTable.id,
        storageKey: photosTable.storageKey,
      })
      .from(photosTable)
      .where(and(eq(photosTable.id, rawPhotoId), eq(photosTable.userId, userId)));

    if (!photo) {
      res.status(404).json({ error: "Photo not found" });
      return;
    }

    try {
      await db
        .delete(photosTable)
        .where(and(eq(photosTable.id, rawPhotoId), eq(photosTable.userId, userId)));
    } catch (err) {
      req.log.error({ err, photoId: rawPhotoId }, "DB delete failed");
      res.status(500).json({ error: "Failed to delete photo metadata" });
      return;
    }

    try {
      await deleteFromR2(photo.storageKey);
    } catch (err) {
      req.log.warn(
        { err, photoId: rawPhotoId, storageKey: photo.storageKey },
        "R2 delete failed after DB delete",
      );
    }

    res.json({ ok: true, photoId: rawPhotoId });
  },
);
// ── POST /api/photos/:photoId/favorite — Toggle favorite ─────────────────────
router.post(
  "/photos/:photoId/favorite",
  requireApiKey,
  async (req, res): Promise<void> => {
    const rawUserId = req.headers["x-user-id"];
    const userId = Array.isArray(rawUserId) ? rawUserId[0] : rawUserId;

    if (!userId) {
      res.status(400).json({ error: "Missing x-user-id header" });
      return;
    }

    const rawPhotoId = Array.isArray(req.params.photoId)
      ? req.params.photoId[0]
      : req.params.photoId;

    if (!rawPhotoId) {
      res.status(400).json({ error: "Missing photoId" });
      return;
    }

    const [photo] = await db
      .select({
        id: photosTable.id,
        isFavorite: photosTable.isFavorite,
      })
      .from(photosTable)
      .where(and(eq(photosTable.id, rawPhotoId), eq(photosTable.userId, userId)));

    if (!photo) {
      res.status(404).json({ error: "Photo not found" });
      return;
    }

    const nextFavorite = !photo.isFavorite;

    const [updatedPhoto] = await db
      .update(photosTable)
      .set({
        isFavorite: nextFavorite,
      })
      .where(and(eq(photosTable.id, rawPhotoId), eq(photosTable.userId, userId)))
      .returning({
        id: photosTable.id,
        isFavorite: photosTable.isFavorite,
      });

    res.json({
      ok: true,
      photoId: updatedPhoto.id,
      isFavorite: updatedPhoto.isFavorite,
    });
  },
);
// ── GET /api/folders — List folders ──────────────────────────────────────────
router.get(
  "/folders",
  requireApiKey,
  async (req, res): Promise<void> => {
    const rawUserId = req.headers["x-user-id"];
    const userId = Array.isArray(rawUserId) ? rawUserId[0] : rawUserId;

    if (!userId) {
      res.status(400).json({ error: "Missing x-user-id header" });
      return;
    }

    const folders = await db
      .select({
        id: foldersTable.id,
        name: foldersTable.name,
        createdAt: foldersTable.createdAt,
      })
      .from(foldersTable)
      .where(eq(foldersTable.userId, userId))
      .orderBy(desc(foldersTable.createdAt));

    res.json({ folders });
  },
);

// ── POST /api/folders — Create folder with selected photos ───────────────────
router.post(
  "/folders",
  requireApiKey,
  async (req, res): Promise<void> => {
    const rawUserId = req.headers["x-user-id"];
    const userId = Array.isArray(rawUserId) ? rawUserId[0] : rawUserId;

    if (!userId) {
      res.status(400).json({ error: "Missing x-user-id header" });
      return;
    }

    const { name, photoIds } = req.body as {
      name?: string;
      photoIds?: string[];
    };

    const folderName = name?.trim();

    if (!folderName) {
      res.status(400).json({ error: "Folder name is required" });
      return;
    }

    if (!Array.isArray(photoIds) || photoIds.length === 0) {
      res.status(400).json({ error: "photoIds must be a non-empty array" });
      return;
    }

    const uniquePhotoIds = Array.from(new Set(photoIds));

    const ownedPhotos = await db
      .select({ id: photosTable.id })
      .from(photosTable)
      .where(
        and(
          eq(photosTable.userId, userId),
          inArray(photosTable.id, uniquePhotoIds),
        ),
      );

    if (ownedPhotos.length === 0) {
      res.status(400).json({ error: "No valid photos selected" });
      return;
    }

    const validPhotoIds = ownedPhotos.map((photo) => photo.id);

    const [folder] = await db
      .insert(foldersTable)
      .values({
        userId,
        name: folderName,
      })
      .returning({
        id: foldersTable.id,
        name: foldersTable.name,
        createdAt: foldersTable.createdAt,
      });

    await db.insert(photoFoldersTable).values(
      validPhotoIds.map((photoId) => ({
        folderId: folder.id,
        photoId,
      })),
    );

    res.status(201).json({
      folder,
      photoCount: validPhotoIds.length,
    });
  },
);

// ── GET /api/folders/:folderId/photos — List photos in folder ────────────────
router.get(
  "/folders/:folderId/photos",
  requireApiKey,
  async (req, res): Promise<void> => {
    const rawUserId = req.headers["x-user-id"];
    const userId = Array.isArray(rawUserId) ? rawUserId[0] : rawUserId;

    if (!userId) {
      res.status(400).json({ error: "Missing x-user-id header" });
      return;
    }

    const folderId = Array.isArray(req.params.folderId)
      ? req.params.folderId[0]
      : req.params.folderId;

    if (!folderId) {
      res.status(400).json({ error: "Missing folderId" });
      return;
    }

    const [folder] = await db
      .select({
        id: foldersTable.id,
        name: foldersTable.name,
      })
      .from(foldersTable)
      .where(and(eq(foldersTable.id, folderId), eq(foldersTable.userId, userId)));

    if (!folder) {
      res.status(404).json({ error: "Folder not found" });
      return;
    }

    const photos = await db
      .select({
        id: photosTable.id,
        storageUrl: photosTable.storageUrl,
        thumbnailUrl: photosTable.thumbnailUrl,
        takenAt: photosTable.takenAt,
        searchKeywords: photosTable.searchKeywords,
        geminiAnalysis: photosTable.geminiAnalysis,
        locationName: photosTable.locationName,
        latitude: photosTable.latitude,
        longitude: photosTable.longitude,
        isFavorite: photosTable.isFavorite,
        createdAt: photosTable.createdAt,
      })
      .from(photoFoldersTable)
      .innerJoin(photosTable, eq(photoFoldersTable.photoId, photosTable.id))
      .where(eq(photoFoldersTable.folderId, folderId))
      .orderBy(desc(photosTable.takenAt), desc(photosTable.createdAt));

    res.json({
      folder,
      photos,
    });
  },
);

// ── POST /api/folders/:folderId/photos — Add photos to existing folder ───────
router.post(
  "/folders/:folderId/photos",
  requireApiKey,
  async (req, res): Promise<void> => {
    const rawUserId = req.headers["x-user-id"];
    const userId = Array.isArray(rawUserId) ? rawUserId[0] : rawUserId;

    if (!userId) {
      res.status(400).json({ error: "Missing x-user-id header" });
      return;
    }

    const folderId = Array.isArray(req.params.folderId)
      ? req.params.folderId[0]
      : req.params.folderId;

    if (!folderId) {
      res.status(400).json({ error: "Missing folderId" });
      return;
    }

    const { photoIds } = req.body as {
      photoIds?: string[];
    };

    if (!Array.isArray(photoIds) || photoIds.length === 0) {
      res.status(400).json({ error: "photoIds must be a non-empty array" });
      return;
    }

    const [folder] = await db
      .select({ id: foldersTable.id })
      .from(foldersTable)
      .where(and(eq(foldersTable.id, folderId), eq(foldersTable.userId, userId)));

    if (!folder) {
      res.status(404).json({ error: "Folder not found" });
      return;
    }

    const uniquePhotoIds = Array.from(new Set(photoIds));

    const ownedPhotos = await db
      .select({ id: photosTable.id })
      .from(photosTable)
      .where(
        and(
          eq(photosTable.userId, userId),
          inArray(photosTable.id, uniquePhotoIds),
        ),
      );

    if (ownedPhotos.length === 0) {
      res.status(400).json({ error: "No valid photos selected" });
      return;
    }

    const values = ownedPhotos.map((photo) => ({
      folderId,
      photoId: photo.id,
    }));

    await db
      .insert(photoFoldersTable)
      .values(values)
      .onConflictDoNothing();

    res.json({
      ok: true,
      folderId,
      photoCount: ownedPhotos.length,
    });
  },
);
// ── PATCH /api/folders/:folderId — Rename folder ─────────────────────────────
router.patch(
  "/folders/:folderId",
  requireApiKey,
  async (req, res): Promise<void> => {
    const rawUserId = req.headers["x-user-id"];
    const userId = Array.isArray(rawUserId) ? rawUserId[0] : rawUserId;

    if (!userId) {
      res.status(400).json({ error: "Missing x-user-id header" });
      return;
    }

    const folderId = Array.isArray(req.params.folderId)
      ? req.params.folderId[0]
      : req.params.folderId;

    if (!folderId) {
      res.status(400).json({ error: "Missing folderId" });
      return;
    }

    const { name } = req.body as { name?: string };
    const folderName = name?.trim();

    if (!folderName) {
      res.status(400).json({ error: "Folder name is required" });
      return;
    }

    const [updatedFolder] = await db
      .update(foldersTable)
      .set({
        name: folderName,
        updatedAt: new Date(),
      })
      .where(and(eq(foldersTable.id, folderId), eq(foldersTable.userId, userId)))
      .returning({
        id: foldersTable.id,
        name: foldersTable.name,
        createdAt: foldersTable.createdAt,
      });

    if (!updatedFolder) {
      res.status(404).json({ error: "Folder not found" });
      return;
    }

    res.json({
      ok: true,
      folder: updatedFolder,
    });
  },
);
// ── DELETE /api/folders/:folderId — Delete folder ────────────────────────────
router.delete(
  "/folders/:folderId",
  requireApiKey,
  async (req, res): Promise<void> => {
    const rawUserId = req.headers["x-user-id"];
    const userId = Array.isArray(rawUserId) ? rawUserId[0] : rawUserId;

    if (!userId) {
      res.status(400).json({ error: "Missing x-user-id header" });
      return;
    }

    const folderId = Array.isArray(req.params.folderId)
      ? req.params.folderId[0]
      : req.params.folderId;

    if (!folderId) {
      res.status(400).json({ error: "Missing folderId" });
      return;
    }

    const [deletedFolder] = await db
      .delete(foldersTable)
      .where(and(eq(foldersTable.id, folderId), eq(foldersTable.userId, userId)))
      .returning({
        id: foldersTable.id,
      });

    if (!deletedFolder) {
      res.status(404).json({ error: "Folder not found" });
      return;
    }

    res.json({
      ok: true,
      folderId: deletedFolder.id,
    });
  },
);
// ── DELETE /api/folders/:folderId/photos — Remove photos from folder ─────────
router.delete(
  "/folders/:folderId/photos",
  requireApiKey,
  async (req, res): Promise<void> => {
    const rawUserId = req.headers["x-user-id"];
    const userId = Array.isArray(rawUserId) ? rawUserId[0] : rawUserId;

    if (!userId) {
      res.status(400).json({ error: "Missing x-user-id header" });
      return;
    }

    const folderId = Array.isArray(req.params.folderId)
      ? req.params.folderId[0]
      : req.params.folderId;

    if (!folderId) {
      res.status(400).json({ error: "Missing folderId" });
      return;
    }

    const { photoIds } = req.body as { photoIds?: string[] };

    if (!Array.isArray(photoIds) || photoIds.length === 0) {
      res.status(400).json({ error: "photoIds must be a non-empty array" });
      return;
    }

    const [folder] = await db
      .select({ id: foldersTable.id })
      .from(foldersTable)
      .where(and(eq(foldersTable.id, folderId), eq(foldersTable.userId, userId)));

    if (!folder) {
      res.status(404).json({ error: "Folder not found" });
      return;
    }

    const uniquePhotoIds = Array.from(new Set(photoIds));

    await db
      .delete(photoFoldersTable)
      .where(
        and(
          eq(photoFoldersTable.folderId, folderId),
          inArray(photoFoldersTable.photoId, uniquePhotoIds),
        ),
      );

    res.json({
      ok: true,
      folderId,
      removedCount: uniquePhotoIds.length,
    });
  },
);
export default router;
