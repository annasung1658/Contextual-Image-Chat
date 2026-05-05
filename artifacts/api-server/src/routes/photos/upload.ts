import { Router, type IRouter } from "express";
import multer from "multer";
import { eq } from "drizzle-orm";
import { v4 as uuidv4 } from "uuid";
import { db, photosTable, analysisQueueTable } from "@workspace/db";
import { requireApiKey } from "../../middlewares/apiKey";
import { uploadToR2 } from "../../lib/r2";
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

    const locationName = exif.locationName ?? null;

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
          locationName: locationName ?? undefined,  // 추가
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

    const { desc } = await import("drizzle-orm");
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

export default router;
